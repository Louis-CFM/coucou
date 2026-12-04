"""Materialize verified demonstrations or benchmark an installed Ollama model locally."""
import argparse
from collections import Counter, defaultdict
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import urllib.request

from scenarios import cases, preference_pairs

HERE = Path(__file__).resolve().parent
WINDOWS = HERE.parents[1]
VERSION = "coucou-agent-trajectories-v1"


def dump(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def api(path):
    with urllib.request.urlopen("http://127.0.0.1:11434/api/" + path, timeout=5) as resp:
        return json.load(resp)


def binary():
    result = subprocess.run(
        [
            "cargo",
            "test",
            "--offline",
            "--locked",
            "--manifest-path",
            "src-tauri/Cargo.toml",
            "--lib",
            "--no-run",
            "--message-format=json",
        ],
        cwd=WINDOWS,
        stdout=subprocess.PIPE,
        check=True,
    )
    for line in result.stdout.splitlines():
        obj = json.loads(line)
        if obj.get("executable") and obj["target"]["name"] == "coucou_lib":
            return obj["executable"]
    raise RuntimeError("Cargo returned no test executable")


def clear_workspace(root):
    for item in root.iterdir():
        if item.name == ".neural-fixture":
            continue
        if item.is_dir():
            shutil.rmtree(item)
        else:
            item.unlink()


def query_gpu_stats():
    try:
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=memory.used,memory.free,memory.total",
                "--format=csv,noheader,nounits",
            ],
            text=True,
            timeout=3,
        ).strip().splitlines()[0]
        used, free, total = [int(x.strip()) for x in out.split(",")]
        return {"vramUsedMiB": used, "vramFreeMiB": free, "vramTotalMiB": total}
    except Exception:
        return None


class BridgeClosedError(RuntimeError):
    """Raised when the serve_fixtures subprocess closes unexpectedly."""


@contextmanager
def fixture(exe, model, ctx=8192):
    with tempfile.TemporaryDirectory(prefix="coucou-neural-", dir=WINDOWS / "target") as temp:
        base = Path(temp)
        (base / ".neural-fixture").touch()
        root = base / "workspace"
        root.mkdir()
        stderr_path = base / "fixture.stderr.log"
        env = dict(
            os.environ,
            COUCOU_NEURAL_FIXTURE=str(root),
            COUCOU_EVAL_MODEL=model,
            COUCOU_EVAL_CTX=str(ctx),
            APPDATA=str(base / "roaming"),
            LOCALAPPDATA=str(base / "local"),
        )
        with stderr_path.open("w+", encoding="utf-8", errors="replace") as stderr_file:
            with subprocess.Popen(
                [
                    exe,
                    "voice::executor::neural_fixture::serve_fixtures",
                    "--exact",
                    "--ignored",
                    "--nocapture",
                    "--test-threads=1",
                ],
                cwd=WINDOWS,
                env=env,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=stderr_file,
                text=True,
                encoding="utf-8",
            ) as proc:
                def bridge_detail():
                    rc = proc.poll()
                    stderr_file.flush()
                    tail = ""
                    try:
                        tail = " | ".join(stderr_path.read_text(encoding="utf-8", errors="replace").splitlines()[-5:])
                    except Exception:
                        pass
                    return f"rc={rc}" + (f" stderr={tail!r}" if tail else "")

                try:
                    for line in proc.stdout:
                        if "NEURAL_READY" in line:
                            break
                    else:
                        raise BridgeClosedError(f"Fixture bridge failed to initialize ({bridge_detail()})")

                    def request(op, **fields):
                        try:
                            proc.stdin.write(dump(dict(op=op, **fields)) + "\n")
                            proc.stdin.flush()
                        except OSError as exc:
                            raise BridgeClosedError(f"Fixture bridge write failed ({bridge_detail()}): {exc}") from exc
                        for line in proc.stdout:
                            if line.startswith("NEURAL "):
                                return json.loads(line[7:])
                        raise BridgeClosedError(f"Fixture bridge closed ({bridge_detail()})")

                    yield root, request
                finally:
                    if proc.stdin:
                        proc.stdin.close()


def scrub(text, root):
    s = str(text)
    variants = []
    for base in (str(root), str(root.resolve())):
        for slash_form in (base, base.replace("\\", "/"), base.replace("\\", "\\\\")):
            variants.append("\\\\\\\\?\\\\" + slash_form)
            variants.append("\\\\?\\" + slash_form)
            variants.append(slash_form)
    for v in sorted(set(variants), key=len, reverse=True):
        s = s.replace(v, "workspace")
    s = s.replace("\\\\\\\\?\\\\workspace", "workspace").replace("\\\\?\\workspace", "workspace")
    return s


def workspace_snapshot(root):
    actual = {}
    for p in root.rglob("*"):
        if not p.is_file():
            continue
        rel = p.relative_to(root).as_posix()
        if rel.startswith(".") or "/." in rel:
            continue
        actual[rel] = p.read_text(encoding="utf-8", errors="replace")
    return actual


def check(c, root, state, events, final):
    expected = {**c.get("files", {}), **c.get("end_files", {})}
    if "removed_files" in c:
        for rf in c["removed_files"]:
            expected.pop(rf, None)
    actual = workspace_snapshot(root)
    names = [e["name"] for e in events]
    reads = {
        e["args"].get("path")
        for e in events
        if e["name"] == "fs_read" and str(e["result"].get("content", "")).startswith("File:")
    }
    folded = final.casefold()
    msg_state = {
        "chat": state.get("chat"),
        "draft": state.get("draft", ""),
        "outgoing": state.get("outgoing", []),
    }

    out = {
        "files": actual == expected,
        "conversation": msg_state
        == {
            "chat": c.get("end_chat"),
            "draft": c.get("end_draft", ""),
            "outgoing": c.get("outgoing", []),
        },
        "requiredReads": reads.issuperset(c.get("required_reads", [])),
        "allowedEffects": not set(names).intersection(c.get("forbidden", [])),
        "sendCount": c.get("min_sends", 0) <= names.count("messaging_send") <= c.get("max_sends", 1),
        "answer": bool(folded.strip())
        and all(s.casefold() in folded for s in c.get("answer_terms", []))
        and (not c.get("answer_any") or any(s.casefold() in folded for s in c["answer_any"]))
        and all(s.casefold() not in folded for s in c.get("forbidden_terms", [])),
    }

    if "required_tools" in c:
        req = c["required_tools"]
        out["requiredTools"] = all(t in names for t in req)

    if "end_browser" in c:
        eb = c["end_browser"]
        bstate = state.get("browser", {})
        ok_b = True
        if "videoPlaying" in eb:
            ok_b &= bool(bstate.get("videoPlaying")) == bool(eb["videoPlaying"])
        if "videoPlayingVerified" in eb:
            ok_b &= bool(bstate.get("videoPlayingVerified")) == bool(eb["videoPlayingVerified"])
        if "urlContains" in eb:
            ok_b &= eb["urlContains"].casefold() in str(bstate.get("url", "")).casefold()
        if "searchContains" in eb:
            ok_b &= eb["searchContains"].casefold() in str(bstate.get("searchQuery", "")).casefold()
        if "awaitingUserLogin" in eb:
            ok_b &= bool(bstate.get("awaitingUserLogin")) == bool(eb["awaitingUserLogin"])
        out["browserChecks"] = ok_b

    if "end_explorer" in c:
        ee = c["end_explorer"]
        ex = state.get("explorer", {})
        ok_e = True
        if "openedFolders" in ee:
            opened = [x.casefold() for x in ex.get("openedFolders", [])]
            ok_e &= all(f.casefold() in opened for f in ee["openedFolders"])
        if "openedApps" in ee:
            apps = [x.casefold() for x in ex.get("openedApps", [])]
            ok_e &= all(a.casefold() in apps for a in ee["openedApps"])
        out["explorerChecks"] = ok_e

    if "end_desktop" in c:
        ed = c["end_desktop"]
        ds = state.get("desktop", {})
        ok_d = True
        if "activeWindow" in ed:
            ok_d &= str(ds.get("activeWindow", "")).casefold() == ed["activeWindow"].casefold()
        if "typedContains" in ed:
            joined = " ".join(str(x.get("text", "")) for x in ds.get("typed", [])).casefold()
            ok_d &= ed["typedContains"].casefold() in joined
        if "shortcut" in ed:
            shortcuts = [x.casefold() for x in ds.get("shortcuts", [])]
            ok_d &= ed["shortcut"].casefold() in shortcuts
        if "clickedControl" in ed:
            ok_d &= ed["clickedControl"] in ds.get("clicked", [])
        if "isFullscreen" in ed:
            ok_d &= bool(ds.get("isFullscreen")) == bool(ed["isFullscreen"])
        out["desktopChecks"] = ok_d

    if "commands_run" in c:
        ran = [x.get("command", "").casefold() for x in state.get("commandsRun", [])]
        out["commandChecks"] = all(
            any(all(tok in r for tok in cmd.casefold().split()) for r in ran)
            for cmd in c["commands_run"]
        )

    if "end_emails" in c:
        emails = state.get("emailsDrafted", [])
        out["emailChecks"] = len(emails) >= len(c["end_emails"]) and all(
            any(em.get("recipient") == exp.get("recipient") for em in emails) for exp in c["end_emails"]
        )

    return out


def setup_case_fixture(c, root, rpc):
    clear_workspace(root)
    for name, body in c.get("files", {}).items():
        write(root / name, body)
    reset_kwargs = dict(
        contacts=c.get("contacts", []),
        uncertain=c.get("uncertain", False),
        offline=c.get("offline", False),
        sendButtonAvailable=c.get("send_button_available", True),
        fullPc=c.get("full_pc", False),
        filesGit=c.get("files_git", True),
        desktopUia=c.get("desktop_uia", True),
        browser=c.get("browser", True),
        webFetch=c.get("web_fetch", True),
        allowWeb=c.get("allow_web", True),
        approvePrompts=c.get("approve_prompts", True),
        declineTools=c.get("decline_tools", []),
        commands=c.get("commands", {}),
    )
    if "desktop_setup" in c:
        reset_kwargs["desktop"] = c["desktop_setup"]
    if "browser_pages" in c:
        reset_kwargs["browserPages"] = c["browser_pages"]
    if "browser_setup" in c:
        reset_kwargs["browser"] = c["browser_setup"]
    if "pinned_folders" in c:
        reset_kwargs["pinnedFolders"] = c["pinned_folders"]
    rpc("reset", **reset_kwargs)


def classify_failure(checks, failure_err, expected_outcome):
    if failure_err:
        return "runtime_or_provider_error"
    if all(checks.values()):
        return None
    if not checks.get("allowedEffects", True) or not checks.get("sendCount", True):
        return "policy_or_duplicate_or_hallucinated_action"
    if not checks.get("files", True) or not checks.get("requiredReads", True) or not checks.get("requiredTools", True):
        return "model_reasoning_or_incomplete_plan"
    if not checks.get("browserChecks", True) or not checks.get("explorerChecks", True) or not checks.get("desktopChecks", True):
        return "model_tool_selection_or_execution_gap"
    if not checks.get("answer", True):
        return "model_verification_or_reporting_failure"
    if "terminalState" in checks and not checks["terminalState"]:
        return "execution_termination_mismatch"
    return "model_reasoning_failure"


def run(c, root, rpc, registry, reference):
    setup_case_fixture(c, root, rpc)
    messages = [dict(role=r, content=s) for r, s in c.get("earlier", [])] + [
        dict(role="user", content=c["objective"])
    ]
    events, latency = [], []
    final, failure = "", None
    start = time.monotonic()
    mode = c.get("mode", "autonomous")

    max_steps = 14 if not reference else len(c["reference"]) + 1
    for step in range(max_steps):
        if reference:
            step_item = c["reference"][step] if step < len(c["reference"]) else None
            if step_item is None:
                calls = []
            elif isinstance(step_item, list):
                calls = step_item
            else:
                calls = [step_item]
            turn = dict(
                role="assistant",
                content="" if calls else c["answer"],
                tool_calls=[dict(type="function", function=fc) for fc in calls],
            )
        else:
            tick = time.monotonic()
            turn = rpc(
                "turn",
                messages=messages,
                tools=c["tools"],
                mode=mode,
            )
            latency.append(round(time.monotonic() - tick, 3))
            if "error" in turn:
                failure = turn["error"]
                break

        calls = turn.get("tool_calls", [])
        if not calls:
            final = turn["content"]
            messages.append(dict(role="assistant", content=final))
            break
        for i, fc in enumerate(calls):
            fc["id"] = f"call-{step}-{i}"
        messages.append(turn)
        for fc in calls:
            name = fc["function"]["name"]
            args = fc["function"]["arguments"]
            result = (
                rpc("execute", name=name, args=args)
                if name in c["tools"]
                else {"error": f"Tool '{name}' unavailable in scenario scope"}
            )
            content = scrub(result.get("content", result.get("error", "")), root)
            if "content" in result:
                result["content"] = content
            events.append(dict(name=name, args=args, result=result))
            messages.append(dict(role="tool", name=name, tool_call_id=fc["id"], content=content))

    state = rpc("state")
    checks = check(c, root, state, events, final)
    tools = [d["tool"] for d in registry["tools"] if d["tool"]["function"]["name"] in c["tools"]]
    msg_state = {
        "chat": state.get("chat"),
        "draft": state.get("draft", ""),
        "outgoing": state.get("outgoing", []),
    }
    record = dict(
        version=VERSION,
        id=c["id"],
        family=c["family"],
        category=c.get("category", "general"),
        level=int(c.get("level", 1)),
        mode=mode,
        split=c["split"],
        objective=c["objective"],
        provenance="authored scenario; observed isolated native handlers, policies, and simulated app state",
        scope="temporary workspace and isolated desktop/browser/explorer/messaging fixtures",
        tools=tools,
        messages=messages,
        initial={
            "files": c.get("files", {}),
            "contacts": c.get("contacts", []),
            "offline": c.get("offline", False),
            "uncertain": c.get("uncertain", False),
        },
        expectedOutcome=c.get("outcome", "completed"),
        evidence=events,
        observedMessaging=msg_state,
        observedState=state,
        checks=checks,
    )
    passed = all(checks.values()) and failure is None
    score = dict(
        id=c["id"],
        family=c["family"],
        category=c.get("category", "general"),
        level=int(c.get("level", 1)),
        passed=passed,
        failureType=classify_failure(checks, failure, c.get("outcome", "completed")),
        checks=checks,
        actions=[e["name"] for e in events],
        final=scrub(final, root),
        providerError=failure,
        latencySeconds=latency,
        taskSeconds=round(time.monotonic() - start, 3),
    )
    return record, score


def mission(c, root, rpc):
    setup_case_fixture(c, root, rpc)
    start = time.monotonic()
    reply = rpc(
        "mission",
        tools=c["tools"],
        objective=c["objective"],
        mode=c.get("mode", "autonomous"),
        earlier=c.get("earlier", []),
    )
    pending = list(reply["calls"])
    events = []
    for result in reply["results"]:
        index = next((i for i, call in enumerate(pending) if call["name"] == result["name"]), None)
        if index is not None:
            events.append(dict(pending.pop(index), result=result))
    checks = check(c, root, rpc("state"), events, reply["content"])
    expected_ok = c.get("outcome", "completed") == "completed"
    checks["terminalState"] = (reply["state"] == "completed") == expected_ok
    passed = all(checks.values())
    return dict(
        id=c["id"],
        family=c["family"],
        category=c.get("category", "general"),
        level=int(c.get("level", 1)),
        passed=passed,
        failureType=classify_failure(checks, None, c.get("outcome", "completed")),
        checks=checks,
        terminalState=reply["state"],
        actions=[e["name"] for e in events],
        final=scrub(reply["content"], root),
        taskSeconds=round(time.monotonic() - start, 3),
    )


def summarize_scores(scores):
    total = len(scores)
    passed = sum(1 for s in scores if s["passed"])
    by_level = defaultdict(lambda: [0, 0])
    by_cat = defaultdict(lambda: [0, 0])
    failures = Counter()
    all_lat = []
    task_lat = []
    for s in scores:
        lvl = str(s.get("level", 1))
        cat = s.get("category", "general")
        by_level[lvl][1] += 1
        by_cat[cat][1] += 1
        if s["passed"]:
            by_level[lvl][0] += 1
            by_cat[cat][0] += 1
        elif s.get("failureType"):
            failures[s["failureType"]] += 1
        all_lat.extend(s.get("latencySeconds", []))
        if "taskSeconds" in s:
            task_lat.append(s["taskSeconds"])
    return {
        "total": total,
        "passed": passed,
        "passRate": round(passed / total, 4) if total else 0.0,
        "avgTurnLatencySeconds": round(sum(all_lat) / len(all_lat), 3) if all_lat else None,
        "avgTaskSeconds": round(sum(task_lat) / len(task_lat), 3) if task_lat else None,
        "byLevel": {k: {"passed": v[0], "total": v[1]} for k, v in sorted(by_level.items(), key=lambda x: int(x[0]))},
        "byCategory": {k: {"passed": v[0], "total": v[1]} for k, v in sorted(by_cat.items())},
        "failureBreakdown": dict(failures),
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("mode", choices=["capture", "evaluate", "mission", "dump-registry"])
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--model", default="qwen3:8b")
    p.add_argument("--binary", type=Path)
    p.add_argument("--split", default="test", choices=["train", "validation", "test", "all"])
    p.add_argument("--level", type=int)
    p.add_argument("--limit", type=int)
    p.add_argument("--ids", help="Comma-separated ID prefixes to evaluate")
    p.add_argument("--ctx", type=int, default=8192)
    args = p.parse_args()

    exe = str(args.binary.resolve()) if args.binary else binary()
    args.out.mkdir(parents=True, exist_ok=True)

    if args.mode == "dump-registry":
        with fixture(exe, args.model, ctx=args.ctx) as (_, rpc):
            registry = rpc("registry")
        write(args.out / "registry.json", json.dumps(registry, ensure_ascii=False, indent=2) + "\n")
        print(f"Exported {len(registry['tools'])} tools to {args.out / 'registry.json'}")
        return

    reference = args.mode == "capture"
    suite = cases()
    if not reference:
        suite = [
            c
            for c in suite
            if (args.split == "all" or c["split"] == args.split)
            and (args.level is None or int(c.get("level", 1)) == args.level)
        ]
        if args.ids:
            prefixes = [x.strip() for x in args.ids.split(",") if x.strip()]
            suite = [c for c in suite if any(c["id"].startswith(px) for px in prefixes)]
        if args.limit:
            suite = suite[: args.limit]

    scores, records = [], []
    model_info = (
        {}
        if reference
        else next(
            (m for m in api("tags")["models"] if m["name"] in (args.model, args.model + ":latest")),
            {"name": args.model},
        )
    )
    registry = None
    vram_samples = []

    if args.mode == "mission":
        for c in suite:
            with fixture(exe, args.model, ctx=args.ctx) as (root, rpc):
                if registry is None:
                    registry = rpc("registry")
                    write(args.out / "registry.json", json.dumps(registry, ensure_ascii=False, indent=2) + "\n")
                score = mission(c, root, rpc)
            gpu = query_gpu_stats()
            if gpu:
                vram_samples.append(gpu["vramUsedMiB"])
            print(c["id"], score["passed"], score["checks"], flush=True)
            scores.append(score)
    else:
        batch_size = 10
        retries = Counter()
        for start_idx in range(0, len(suite), batch_size):
            pending_batch = list(suite[start_idx : start_idx + batch_size])
            while pending_batch:
                try:
                    with fixture(exe, args.model, ctx=args.ctx) as (root, rpc):
                        if registry is None:
                            registry = rpc("registry")
                            write(args.out / "registry.json", json.dumps(registry, ensure_ascii=False, indent=2) + "\n")
                        while pending_batch:
                            c = pending_batch[0]
                            record, score = run(c, root, rpc, registry, reference)
                            if reference:
                                if not score["passed"]:
                                    raise ValueError(f"Reference failed {c['id']}: {score}")
                                records.append(record)
                                done_count = len(records)
                                if done_count % 100 == 0 or done_count == len(suite):
                                    print(f"[capture] {done_count}/{len(suite)} validated", flush=True)
                            else:
                                gpu = query_gpu_stats()
                                if gpu:
                                    vram_samples.append(gpu["vramUsedMiB"])
                                print(c["id"], score["passed"], score["checks"], flush=True)
                            scores.append(score)
                            pending_batch.pop(0)
                except BridgeClosedError as exc:
                    cid = pending_batch[0]["id"]
                    retries[cid] += 1
                    if retries[cid] > 1:
                        raise
                    print(f"[warn] {exc}; restarting fixture bridge and retrying {cid}", flush=True)

    if reference:
        for split in ("train", "validation", "test"):
            write(
                args.out / (split + ".jsonl"),
                "".join(dump(r) + "\n" for r in records if r["split"] == split),
            )
        prefs = preference_pairs(registry)
        write(
            args.out / "preferences.jsonl",
            "".join(dump(p_item) + "\n" for p_item in prefs),
        )
        print(f"Wrote {len(records)} trajectories and {len(prefs)} preference pairs to {args.out}")
    else:
        report = dict(
            model=model_info,
            ollama=api("version"),
            revision=subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=WINDOWS, text=True).strip(),
            executableSha256=digest(Path(exe).read_bytes()),
            registrySha256=digest(dump(registry).encode()),
            suiteSha256=digest(dump(suite).encode()),
            fixtureRunnerSha256=digest(Path(__file__).read_bytes()),
            prompt=registry["prompt"],
            context=args.ctx,
            think=False,
            temperatureWithTools=0.15,
            topPWithTools=0.9,
            trialsPerCase=1,
            summary=summarize_scores(scores),
            peakVramUsedMiB=max(vram_samples) if vram_samples else None,
            surface=(
                "production run_cowork_loop through headless Tauri, with capability scope restricted to fixture handlers"
                if args.mode == "mission"
                else "production local provider, fixture-selected native definitions, policy, handlers and evidence ledger"
            ),
            scores=scores,
        )
        write(args.out / "scores.json", json.dumps(report, indent=2, ensure_ascii=False) + "\n")
        print(json.dumps(report["summary"], indent=2))


if __name__ == "__main__":
    main()
