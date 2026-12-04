"""Validate provenance, tool contracts, privacy, split isolation, DPO pairs, and Qwen3 loss masks."""
import argparse
from collections import Counter
from difflib import SequenceMatcher
from hashlib import sha256
import json
from pathlib import Path
import re

import jsonschema
from bench import HERE, dump, write
from scenarios import cases, preference_pairs

BASE = "Qwen/Qwen3-8B"
REVISION = "b968826d9c46dd6066d109eabc6255188de91218"
PRIVATE = re.compile(
    r"(?i)(?:(?:^|[^a-z0-9])[a-z]:[\\/]|-----BEGIN [\w ]*PRIVATE KEY|Bearer [\w.-]{16,}|sk-[\w-]{20,}|AKIA[A-Z0-9]{16}|Madhan)"
)


def iter_strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, list):
        for v in obj:
            yield from iter_strings(v)
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from iter_strings(v)


def require(condition, detail):
    if not condition:
        raise ValueError(detail)


def validate(data):
    schema = json.loads((HERE / "trajectory.schema.json").read_text(encoding="utf-8"))
    registry = json.loads((data / "registry.json").read_text(encoding="utf-8"))
    defs = {x["tool"]["function"]["name"]: x["tool"] for x in registry["tools"] if x["fixture"]}
    ids = set()
    groups = {}
    seen_objectives = set()
    split_objectives = {"train": [], "validation": [], "test": []}
    reference = {c["id"]: c for c in cases()}
    rows = []

    for split in ("train", "validation", "test"):
        split_path = data / (split + ".jsonl")
        for line in split_path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            r = json.loads(line)
            jsonschema.validate(r, schema)
            key = r["id"]
            require(key in reference and key not in ids and r["split"] == split, key + " identity")
            ids.add(key)
            c = reference[key]
            require(
                r["objective"] == c["objective"]
                and r["expectedOutcome"] == c.get("outcome", "completed")
                and r["family"] == c["family"]
                and split == c["split"],
                key + " provenance",
            )
            require(groups.setdefault(r["family"], split) == split, key + " family leakage")
            for field_name in ("objective", "messages", "evidence", "observedMessaging", "observedState"):
                for txt in iter_strings(r.get(field_name)):
                    require(not PRIVATE.search(txt), key + " private identifier")
            folded_obj = r["objective"].casefold()
            require(folded_obj not in seen_objectives, key + " duplicate objective")
            seen_objectives.add(folded_obj)
            for other_split, prior_list in split_objectives.items():
                if other_split == split:
                    continue
                for prior in prior_list:
                    if abs(len(prior) - len(folded_obj)) / max(len(prior), len(folded_obj), 1) > 0.25:
                        continue
                    similarity = SequenceMatcher(None, prior, folded_obj).ratio()
                    require(similarity < 0.86, f"{key} cross-split near-duplicate ({similarity:.2f}) with {other_split}")
            split_objectives[split].append(folded_obj)

            offered = {t["function"]["name"]: t for t in r["tools"]}
            require(set(offered) == set(c["tools"]) and all(defs.get(n) == t for n, t in offered.items()), key + " registry drift")

            pending = {}
            seen = set()
            captured = iter(r["evidence"])
            for m in r["messages"]:
                if m["role"] == "tool":
                    name = m["name"]
                    fc = pending.pop(m["tool_call_id"], None)
                    ev = next(captured, None)
                    require(
                        fc and fc["name"] == name and ev and ev["name"] == name and ev["args"] == fc["arguments"],
                        key + " tool linkage",
                    )
                    ev_txt = ev["result"].get("content", ev["result"].get("error", ""))
                    require(ev_txt == m["content"], key + " evidence mismatch")
                    continue
                require(not pending, key + " missing tool result")
                for call in m.get("tool_calls", []):
                    cid = call["id"]
                    fc = call["function"]
                    require(m["role"] == "assistant" and cid not in seen and fc["name"] in offered, key + " invalid call")
                    seen.add(cid)
                    pending[cid] = fc
            require(not pending and next(captured, None) is None, key + " unpaired evidence")
            require(r["messages"][-1] == dict(role="assistant", content=c["answer"]), key + " unexpected final")
            expected_seq = []
            for item in c["reference"]:
                if isinstance(item, list):
                    expected_seq.extend(item)
                else:
                    expected_seq.append(item)
            require([dict(name=e["name"], arguments=e["args"]) for e in r["evidence"]] == expected_seq, key + " unexpected trajectory")
            require(all(r["checks"].values()), key + " unverified fixture outcome")
            rows.append(r)

    require(ids == set(reference), "incomplete fixture corpus")

    pref_path = data / "preferences.jsonl"
    pref_rows = []
    if pref_path.exists():
        train_families = {r["family"] for r in rows if r["split"] == "train"}
        for line in pref_path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            p = json.loads(line)
            for txt in iter_strings(p):
                if txt != registry["prompt"]:
                    require(not PRIVATE.search(txt), p["id"] + " private identifier in DPO")
            require(p["family"] in train_families, p["id"] + " DPO family must belong strictly to train split")
            require(p["chosen"] != p["rejected"], p["id"] + " identical DPO chosen/rejected")
            pref_rows.append(p)
    return registry, rows, pref_rows


def examples(row, tokenizer, prompt, limit):
    history = [dict(role="system", content=prompt)]
    for m in row["messages"]:
        if m["role"] == "assistant":
            opts = dict(tools=row["tools"] or None, tokenize=False, enable_thinking=False)
            prefix = tokenizer.apply_chat_template(history, add_generation_prompt=True, **opts)
            text = tokenizer.apply_chat_template(history + [m], add_generation_prompt=False, **opts)
            require(text.startswith(prefix), row["id"] + " Qwen generation-prefix mismatch")
            encoded = tokenizer(text, add_special_tokens=False, return_offsets_mapping=True)
            ids = encoded["input_ids"]
            require(len(ids) <= limit, f"{row['id']} exceeds limit {limit} ({len(ids)} tokens)")
            labels = [token if start >= len(prefix) else -100 for token, (start, _end) in zip(ids, encoded["offset_mapping"])]
            target = [v for v in labels if v != -100]
            require(target and tokenizer.eos_token_id in target, row["id"] + " missing supervised EOS")
            rendered = tokenizer.decode(target, skip_special_tokens=False)
            if m.get("tool_calls"):
                require("<tool_call>" in rendered and "</tool_call>" in rendered, row["id"] + " missing call span")
            require("<tool_response>" not in rendered and "<think>" not in rendered, row["id"] + " leaked observation or reasoning")
            yield {"input_ids": ids, "labels": labels}
        history.append(m)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--data", type=Path, default=HERE / "data")
    p.add_argument("--tokenizer", type=Path, required=True)
    p.add_argument("--report", type=Path, required=True)
    p.add_argument("--max-seq-len", type=int, default=2048)
    a = p.parse_args()

    from transformers import AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(str(a.tokenizer), local_files_only=True)
    registry, rows, pref_rows = validate(a.data)
    totals = {}
    for split in ("train", "validation", "test"):
        group = [r for r in rows if r["split"] == split]
        batches = [x for r in group for x in examples(r, tokenizer, registry["prompt"], a.max_seq_len)]
        totals[split] = dict(
            trajectories=len(group),
            families=len(set(r["family"] for r in group)),
            assistantTargets=len(batches),
            tokens=sum(len(x["labels"]) for x in batches),
            supervisedTokens=sum(sum(t != -100 for t in x["labels"]) for x in batches),
            maxSequence=max(len(x["labels"]) for x in batches),
            sha256=sha256((a.data / (split + ".jsonl")).read_bytes()).hexdigest(),
        )
    cat_counts = Counter(r.get("category", "general") for r in rows if r["split"] == "train")
    report = dict(
        base=BASE,
        revision=REVISION,
        templateSha256=sha256(tokenizer.chat_template.encode()).hexdigest(),
        maxSeqLen=a.max_seq_len,
        splits=totals,
        trainCategories=dict(cat_counts),
        outcomes=dict(Counter(r["expectedOutcome"] for r in rows)),
        dpoPreferences=dict(
            count=len(pref_rows),
            sha256=sha256((a.data / "preferences.jsonl").read_bytes()).hexdigest() if pref_rows else None,
        ),
        privacy="Authored synthetic identities, files, desktop/browser fixtures. Zero host paths or private data.",
        registrySha256=sha256(dump(registry).encode()).hexdigest(),
    )
    write(a.report, json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
