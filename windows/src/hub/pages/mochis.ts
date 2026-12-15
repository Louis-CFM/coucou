// The Mochis in the Coucou window: the team (yours, and the ready-made ones to hire), what
// they wrote and what waits for your click, and the Cloud that keeps them working while the
// PC sleeps. Port of FlowHubMochis.swift, FlowHubMochiBoard.swift and FlowHubMochiCloud.swift;
// brain runs them (`brain mochi … --json`), Coucou wakes it every 15 minutes (brain.rs).
// Nothing is posted on GitHub without a click here.

import { h, clear } from "../../views/dom";
import { t } from "../../i18n/i18n";
import { Bridge } from "../../core/bridge";
import {
  Brain, type CloudStatus, type DeviceCode, type Mochi, type MochiPreset, type MochiRun, type Proposal, type ProposalState,
} from "../../core/brain";
import type { HubContext } from "../shell";
import { emptyState, liveMochi } from "../hero";
import { button, card, divider, iconButton, label, row, toggle } from "../ui";
import { errorCard, loading, shortDate, withBrain } from "./brain-setup";

interface MochiList {
  scheduler: boolean;
  mochis: Mochi[];
}

async function list(): Promise<Mochi[]> {
  return (await Brain.json<MochiList>(["mochi", "list", "--json"])).mochis ?? [];
}

/** A small live Mochi in its colour, for a card. */
function avatar(color: string, size = 34): HTMLElement {
  const c = h("canvas", { class: "mochi-avatar", style: `width:${size}px;height:${size}px` }) as HTMLCanvasElement;
  liveMochi(c, color || "#F5F6F8");
  return c;
}

/** When it wakes up, in the Mac's words. */
function when(m: Mochi): string {
  const on: Record<string, string> = {
    "ci-failed": t("When CI fails"),
    "pr-opened": t("On every new PR"),
    "issue-opened": t("On every new issue"),
    "issue-label": t("Issues labelled “{0}”", { 0: m.label }),
    after: t("After another Mochi"),
  };
  if (m.kind === "watch") return t("Every 15 minutes");
  if (m.kind === "mail") return t("When a mail arrives");
  const parts: string[] = [];
  if (on[m.on]) parts.push(on[m.on]);
  const s = m.schedule ?? "manual";
  const daily = /^daily (\d\d:\d\d)$/.exec(s);
  const weekdays = /^weekdays (\d\d:\d\d)$/.exec(s);
  if (daily) parts.push(t("Every day at {0}", { 0: daily[1] }));
  else if (weekdays) parts.push(t("Weekdays at {0}", { 0: weekdays[1] }));
  else if (s !== "manual") parts.push(s);
  else if (!parts.length) parts.push(t("On demand"));
  return parts.join(" + ");
}

function lastLine(m: Mochi): string {
  if (!m.last) return t("Never run");
  const state = m.last.status === "ok" ? "" : m.last.status === "skipped" ? ` · ${t("Nothing to do")}` : ` · ${t("Error")}`;
  return `${t("Last run {0}", { 0: shortDate(m.last.t, true) })}${state}`;
}

// ── Team ─────────────────────────────────────────────────────────────────────

export async function mochisTeamPage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("mochisTeam", t("Team"), t("These Mochis work for you on their own. Hire the ones you want.")));
  const st = await withBrain(page, () => ctx.navigate("mochisTeam"));
  if (!st) return;
  const redraw = () => ctx.navigate("mochisTeam");

  const mine = h("div", {}, loading());
  const presets = h("div", {}, loading());
  page.append(label(t("Your Mochis")), mine);
  page.append(label(t("Ready-made Mochis")),
    h("div", { class: "hub-note brain-under", text: t("Agents for your dev environment. Add one, pick its repository, turn it on: nothing is pushed or posted without your click.") }),
    presets);

  // The key: optional, the Mochis use Claude Code otherwise.
  const keyField = h("input", { class: "hub-input", type: "password", placeholder: t("sk-ant-…") }) as HTMLInputElement;
  keyField.style.flex = "1";
  const keyNote = h("div", { class: "hub-note", text: st.mochiKey ? t("Key checked and encrypted") : "" });
  page.append(label(t("Your Anthropic API key")), card(
    h("div", { class: "hub-note", text: t("Optional: without a key, the Mochis use your Claude plan through Claude Code. The key stays in this PC's keystore.") }),
    h("div", { class: "brain-actions" }, keyField,
      button(t("Save"), async () => {
        try {
          await Brain.setSecret("mochi", keyField.value.trim());
          keyField.value = "";
          keyNote.textContent = t("Saved");
        } catch (err) {
          keyNote.textContent = t("That didn't work: {0}", { 0: (err as Error).message });
        }
      }, "primary", true),
      st.mochiKey ? button(t("Remove"), async () => {
        await Brain.setSecret("mochi", "").catch(() => undefined);
        redraw();
      }, "", true) : null),
    keyNote));

  let mochis: Mochi[];
  try {
    mochis = await list();
  } catch (err) {
    clear(mine);
    clear(presets);
    mine.append(errorCard((err as Error).message, redraw));
    return;
  }
  clear(mine);
  if (!mochis.length) {
    mine.append(emptyState(t("No Mochi yet."), "sleeping"));
  } else {
    const grid = h("div", { class: "mochi-grid" });
    for (const m of mochis) grid.append(mochiCard(m, redraw));
    mine.append(grid);
  }

  let all: MochiPreset[];
  try {
    all = await Brain.json<MochiPreset[]>(["mochi", "presets", "--json"]);
  } catch (err) {
    clear(presets);
    presets.append(errorCard((err as Error).message, redraw));
    return;
  }
  clear(presets);
  const grid = h("div", { class: "mochi-grid" });
  for (const p of all) grid.append(presetCard(p, redraw));
  presets.append(grid);
}

function mochiCard(m: Mochi, redraw: () => void): HTMLElement {
  const note = h("div", { class: "hub-note" });
  const run = button(t("Run now"), async () => {
    run.disabled = true;
    run.textContent = t("Working…");
    try {
      const r = await Brain.json<MochiRun & { error?: string }>(["mochi", "run", m.id, "--json"]);
      note.textContent = r.status === "ok" ? t("{0} is done", { 0: m.name }) : r.status === "skipped" ? (r.output ?? t("Nothing to do")) : t("Didn't work: {0}", { 0: r.error ?? "?" });
    } catch (err) {
      note.textContent = t("Didn't work: {0}", { 0: (err as Error).message });
    }
    run.disabled = false;
    run.textContent = t("Run now");
  }, "", true);
  const remove = iconButton("trash", t("Remove"), () => {
    clear(note);
    note.append(h("span", { text: `${t("Remove {0}?", { 0: m.name })} ` }),
      button(t("Cancel"), () => clear(note), "", true),
      button(t("Remove"), async () => {
        await Brain.text(["mochi", "remove", m.id, "--json"]).catch(() => "");
        redraw();
      }, "danger", true));
  });
  const el = h("div", { class: m.enabled ? "mochi-card" : "mochi-card off", style: `--c:${m.color || "#F5F6F8"}` },
    h("div", { class: "mochi-card-head" },
      avatar(m.color),
      h("div", { class: "mochi-card-name" },
        h("div", { class: "title", text: m.name }),
        h("div", { class: "hub-note", text: [m.team, m.repo?.split(/[\\/]/).pop()].filter(Boolean).join(" · ") })),
      m.cloud ? h("span", { class: "mochi-badge", text: t("Cloud") }) : null,
      toggle(m.enabled, async (on) => {
        el.classList.toggle("off", !on);
        await Brain.text(["mochi", "enable", m.id, on ? "on" : "off", "--json"]).catch(() => "");
      })),
    h("div", { class: "mochi-when", text: when(m) }),
    h("div", { class: "hub-note", text: lastLine(m) }),
    m.waiting.length ? h("div", { class: "mochi-waiting", text: `${t("Waiting for your OK")} · ${m.waiting.length}` }) : null,
    h("div", { class: "brain-actions" }, run, remove),
    note);
  return el;
}

function presetCard(p: MochiPreset, redraw: () => void): HTMLElement {
  const note = h("div", { class: "hub-note" });
  const add = async () => {
    const args = ["mochi", "add", p.id, "--json"];
    if (p.needsRepo) {
      const repo = await Bridge.pickFolder(null);
      if (!repo) return;
      args.push("--repo", repo);
    }
    try {
      const r = await Brain.json<{ id?: string; error?: string }>(args);
      if (r.error) {
        note.textContent = r.error;
        return;
      }
      redraw();
    } catch (err) {
      note.textContent = (err as Error).message;
    }
  };
  return h("div", { class: "mochi-card preset", style: `--c:${p.color || "#F5F6F8"}` },
    h("div", { class: "mochi-card-head" },
      avatar(p.color, 30),
      h("div", { class: "mochi-card-name" }, h("div", { class: "title", text: p.name })),
      p.added ? h("span", { class: "mochi-badge", text: t("Added") }) : button(t("Add"), () => void add(), "primary", true)),
    h("div", { class: "mochi-pitch", text: p.pitch }),
    note);
}

// ── Results ──────────────────────────────────────────────────────────────────

interface Entry {
  mochi: Mochi;
  run: MochiRun;
}

export async function mochisResultsPage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("mochisResults", t("Results"), t("Everything your Mochis wrote, newest first.")));
  if (!(await withBrain(page, () => ctx.navigate("mochisResults")))) return;
  const redraw = () => ctx.navigate("mochisResults");
  const body = h("div", {}, loading());
  page.append(body);

  let mochis: Mochi[];
  try {
    mochis = await list();
  } catch (err) {
    clear(body);
    body.append(errorCard((err as Error).message, redraw));
    return;
  }

  // What waits for a click first, as on the Mac's board.
  const waiting = mochis.flatMap((m) => m.waiting.map((w) => ({ m, w })))
    .sort((a, b) => b.w.t.localeCompare(a.w.t));
  const runs: Entry[] = [];
  await Promise.all(mochis.map(async (m) => {
    try {
      for (const run of await Brain.json<MochiRun[]>(["mochi", "runs", m.id, "--json"])) runs.push({ mochi: m, run });
    } catch { /* a Mochi without runs */ }
  }));
  runs.sort((a, b) => b.run.t.localeCompare(a.run.t));
  clear(body);

  if (waiting.length) {
    body.append(label(t("Waiting for your OK")));
    for (const { m, w } of waiting.slice(0, 20)) body.append(proposalCard(m, w.t, w.proposal, w.item, redraw));
  }

  const shown = runs.filter((e) => e.run.status !== "skipped").slice(0, 60);
  if (!shown.length && !waiting.length) {
    body.append(emptyState(t("No results yet. Run a Mochi from Team to see what it writes.")));
    return;
  }
  if (shown.length) body.append(label(t("Latest runs")));
  for (const e of shown) body.append(runCard(e));
}

function proposalTitle(m: Mochi, p: Proposal, auto = false): string {
  switch (p.type) {
    case "pr":
      return auto ? t("{0} opened a draft PR", { 0: m.name }) : t("{0} has a PR ready", { 0: m.name });
    case "review":
      return t("{0} reviewed PR #{1}", { 0: m.name, 1: p.pr });
    case "issue-comment":
      return t("{0} answered issue #{1}", { 0: m.name, 1: p.issue });
    case "close":
      return t("{0} sorted the PRs: {1} to close", { 0: m.name, 1: p.prs.length });
  }
}

function applyLabel(p: Proposal): string {
  switch (p.type) {
    case "pr":
      return t("Open the PR");
    case "review":
      return t("Post the review");
    case "issue-comment":
      return t("Post the reply");
    case "close":
      return t("Close them");
  }
}

function proposalCard(m: Mochi, at: string, p: Proposal, item: MochiRun["item"] | undefined, redraw: () => void): HTMLElement {
  const note = h("div", { class: "hub-note" });
  const decide = async (apply: boolean, b: HTMLButtonElement) => {
    b.disabled = true;
    try {
      const st = await Brain.json<ProposalState>(["mochi", apply ? "apply" : "discard", m.id, at, "--json"]);
      if (st.state === "failed") {
        note.textContent = t("Didn't work: {0}", { 0: st.error ?? "?" });
        b.disabled = false;
        return;
      }
      if (st.url) void Bridge.openUrl(st.url);
      redraw();
    } catch (err) {
      note.textContent = t("Didn't work: {0}", { 0: (err as Error).message });
      b.disabled = false;
    }
  };
  const body = p.type === "pr" ? `${p.title}\n\n${p.body}` : p.type === "close"
    ? `${p.body}\n\n${p.prs.map((x) => `#${x.number} ${x.title}`).join("\n")}` : p.body;
  const text = h("div", { class: "mochi-proposal-body", text: body.slice(0, 1600) });
  const applyBtn: HTMLButtonElement = button(applyLabel(p), () => void decide(true, applyBtn), "primary", true);
  const discardBtn: HTMLButtonElement = button(t("Discard"), () => void decide(false, discardBtn), "", true);
  return h("div", { class: "mochi-card wide", style: `--c:${m.color || "#F5F6F8"}` },
    h("div", { class: "mochi-card-head" },
      avatar(m.color, 30),
      h("div", { class: "mochi-card-name" },
        h("div", { class: "title", text: proposalTitle(m, p) }),
        h("div", { class: "hub-note", text: [item?.title, shortDate(at, true)].filter(Boolean).join(" · ") })),
      item?.url ? button(t("Open"), () => void Bridge.openUrl(item.url!), "", true) : null),
    text,
    h("div", { class: "brain-actions" }, applyBtn, discardBtn),
    note);
}

function runCard(e: Entry): HTMLElement {
  const { mochi: m, run } = e;
  const text = h("div", { class: "mochi-result" });
  let open = false;
  const read = button(t("Read"), async () => {
    open = !open;
    clear(text);
    text.classList.toggle("open", open);
    if (!open) return;
    if (!run.file) {
      text.textContent = run.output ?? run.error ?? "";
      return;
    }
    try {
      text.textContent = await Brain.read(run.file);
    } catch (err) {
      text.textContent = (err as Error).message;
    }
  }, "", true);
  const state = run.status === "error" ? h("span", { class: "brain-status bad", text: t("Error") })
    : run.auto?.state === "applied" ? h("span", { class: "brain-status", text: t("Posted on its own") }) : null;
  return h("div", { class: "mochi-card wide", style: `--c:${m.color || "#F5F6F8"}` },
    h("div", { class: "mochi-card-head" },
      avatar(m.color, 28),
      h("div", { class: "mochi-card-name" },
        h("div", { class: "title", text: run.item?.title ? `${m.name} · ${run.item.title}` : m.name }),
        h("div", { class: "hub-note", text: [shortDate(run.t, true), run.usage ? `$${run.usage.costUsd.toFixed(2)}` : "", run.error ?? ""].filter(Boolean).join(" · ") })),
      state,
      run.file || run.output ? read : null),
    text);
}

// ── Cloud ────────────────────────────────────────────────────────────────────

export async function mochisCloudPage(page: HTMLElement, ctx: HubContext) {
  page.append(ctx.hero("mochisCloud", t("Cloud"), t("Your Mochis keep working while your PC sleeps. They run on your Anthropic key, and nothing is posted without your click.")));
  if (!(await withBrain(page, () => ctx.navigate("mochisCloud")))) return;
  const redraw = () => ctx.navigate("mochisCloud");
  const body = h("div", {}, loading());
  page.append(body);
  let st: CloudStatus;
  try {
    st = await Brain.json<CloudStatus>(["cloud", "status", "--json"]);
  } catch (err) {
    clear(body);
    body.append(errorCard(t("Couldn't read the Cloud's state. Is brain installed and up to date?"), redraw));
    console.error(err);
    return;
  }
  clear(body);

  if (!st.signedIn) {
    body.append(label(t("Getting started")), card(row(t("Connect GitHub"), t("Coucou Cloud reads your pull requests and posts what you approve, nothing else."),
      signInButton(body, redraw))));
    return;
  }

  const status = st.reachable ? t("Cloud online") : t("Cloud unreachable: {0}", { 0: st.error ?? "?" });
  body.append(card(row(t("Signed in as {0}", { 0: st.login ?? "?" }), status, st.reachable ? h("span", { class: "brain-dot on" }) : null)));

  // The steps: the GitHub app, the key.
  const installRow = row(t("Install the GitHub app"),
    st.installations.length ? t("Installed for {0}", { 0: st.installations.join(", ") }) : t("Pick the repositories where Cloud Mochis may work."),
    st.installUrl ? button(st.installations.length ? t("Manage on GitHub") : t("Install on GitHub"), () => void Bridge.openUrl(st.installUrl!), st.installations.length ? "" : "primary", true) : null,
    st.installations.length ? null : button(t("I've installed it"), redraw, "", true));
  const keyField = h("input", { class: "hub-input", type: "password", placeholder: t("sk-ant-…") }) as HTMLInputElement;
  keyField.style.flex = "1";
  const keyNote = h("div", { class: "hub-note", text: st.keyInCloud ? t("Key checked and encrypted") : t("No Anthropic key in the Cloud yet") });
  const sendKey = button(st.keyInCloud ? t("Change") : t("Send"), async () => {
    const key = keyField.value.trim();
    if (!key) return;
    sendKey.disabled = true;
    try {
      const r = await Brain.json<{ ok?: boolean; error?: string }>(["cloud", "key", "--stdin", "--json"], key);
      keyField.value = "";
      if (r.error) keyNote.textContent = t("The key wasn't accepted: {0}", { 0: r.error });
      else redraw();
    } catch (err) {
      keyNote.textContent = t("The key wasn't accepted: {0}", { 0: (err as Error).message });
    }
    sendKey.disabled = false;
  }, "primary", true);
  body.append(label(t("Getting started")), card(installRow, divider(),
    row(t("Your Anthropic API key"), t("Cloud Mochis run on your key: you pay Anthropic directly. The Cloud checks it, then keeps it encrypted.")),
    h("div", { class: "brain-actions" }, keyField, sendKey), keyNote));

  // The month.
  const tile = (value: string, title: string) => h("div", { class: "brain-tile" },
    h("div", { class: "brain-tile-value", text: value }), h("div", { class: "brain-tile-title", text: title }));
  body.append(h("div", { class: "brain-tiles" },
    tile(String(st.month.runs), t("Runs this month")),
    tile(`$${st.month.costUsd.toFixed(2)}`, t("Spent this month")),
    tile(String(st.month.waiting), t("Waiting for your click"))));

  // Which Mochis run there.
  body.append(label(t("Mochis in the Cloud")), h("div", { class: "hub-note brain-under", text: t("A Mochi in the Cloud works even with the PC closed; the PC stops watching GitHub for it.") }));
  if (!st.mochis.length) {
    body.append(card(h("div", { class: "hub-note", text: t("Add a ready-made Mochi in Team (PR Reviewer, Night Shift, CI Fixer, Prod Watch…) to move it to the Cloud.") })));
    return;
  }
  const box = card();
  st.mochis.forEach((m, i) => {
    if (i) box.append(divider());
    const ready = m.ready && st.keyInCloud && st.installations.length > 0;
    const detail = m.cloud ? t("In the Cloud") : m.ready ? t("On the PC") : (m.reason ?? t("This Mochi works from what stays on your PC (your memory, your mails): it runs on your PC."));
    const r = row(m.name, detail, m.ready ? toggle(m.cloud, async (on) => {
      await Brain.text(["cloud", on ? "add" : "remove", m.id, "--json"]).catch(() => "");
      redraw();
    }) : null);
    if (!ready && !m.cloud && m.ready) r.querySelector(".detail")!.textContent = t("Finish the setup above first");
    r.prepend(avatar(m.color, 26));
    box.append(r);
  });
  body.append(box);
}

/** GitHub's device sign-in: the code to type, then the wait. Shared with the Plans page. */
export function signInButton(host: HTMLElement, done: () => void): HTMLButtonElement {
  const b: HTMLButtonElement = button(t("Sign in with GitHub"), () => void signIn(host, b, done), "primary", true);
  return b;
}

export async function signIn(host: HTMLElement, b: HTMLButtonElement | null, done: () => void): Promise<boolean> {
  if (b) b.disabled = true;
  let code: DeviceCode;
  try {
    code = await Brain.json<DeviceCode>(["cloud", "login-start"]);
  } catch (err) {
    host.prepend(errorCard(t("Couldn't sign in: {0}", { 0: (err as Error).message }), done));
    if (b) b.disabled = false;
    return false;
  }
  if (!code.deviceCode || !code.userCode) {
    host.prepend(errorCard(t("Couldn't sign in: {0}", { 0: code.error ?? "?" }), done));
    if (b) b.disabled = false;
    return false;
  }
  const box = h("div", { class: "cloud-code" },
    h("div", {},
      h("div", { class: "title", text: t("First, sign in with GitHub") }),
      h("div", { class: "hub-note", text: t("Type this code on GitHub to let Coucou Cloud in.") })),
    h("div", { class: "cloud-code-value", text: code.userCode }),
    button(t("Copy and open GitHub"), () => {
      void navigator.clipboard.writeText(code.userCode!);
      if (code.verificationUri) void Bridge.openUrl(code.verificationUri);
    }, "primary", true),
    loading(t("Waiting for GitHub…")));
  host.prepend(box);
  try {
    const r = await Brain.json<{ login?: string; error?: string }>(["cloud", "login-finish", code.deviceCode,
      "--interval", String(code.interval ?? 5), "--expires-in", String(code.expiresIn ?? 900)]);
    box.remove();
    if (!r.login) {
      host.prepend(errorCard(t("Couldn't sign in: {0}", { 0: r.error ?? "?" }), done));
      if (b) b.disabled = false;
      return false;
    }
    done();
    return true;
  } catch (err) {
    box.remove();
    host.prepend(errorCard(t("Couldn't sign in: {0}", { 0: (err as Error).message }), done));
    if (b) b.disabled = false;
    return false;
  }
}
