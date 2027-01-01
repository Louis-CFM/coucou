/**
 * The engine. Every ready-made Mochi but Memory Gardener (your memory stays on your Mac) runs here, on
 * Claude Managed Agents with the user's own Anthropic key:
 *   - a GitHub event starts it: a new PR (PR Reviewer), a new issue (Issue Triage), an issue labelled
 *     for it (Night Shift without a schedule), a failed CI run on the default branch (CI Fixer);
 *   - its schedule, in the user's time zone (Night Shift, Deps & Security, Ship Log);
 *   - a click on the Mac (Release Prep, or any of them "now");
 *   - Prod Watch looks at its addresses every 15 minutes, with no AI.
 * Every minute the finished sessions are collected. What a Mochi made waits for a click — a review, a
 * reply on the issue, or a draft PR made from the files it changed — or an autonomous Mochi does it.
 */
import { entitled } from "./billing.js";
import {
  agentParams, allEvents, diffSection, dueSlot, environmentParams, isDone, looksLikeReport, managedAgentsApi, packMessage,
  PACK_MOUNT, PACK_SCRIPT, PACK_VERSION, readChanges, replyPart, sessionParams, summarize, watchChanges, whereSection, withoutNotes,
  type Api, type Changes, type UrlCheck,
} from "../../brain/src/cloud-core.js";
import { buildRepoPrompt, repoSystem } from "../../brain/src/prompt-core.js";
import { open } from "./crypto.js";
import {
  branchSha, commitsSince, failedLog, installationToken, labelledIssues, openChangesPr, postIssueComment, postReview, prChanges, repoInfo,
} from "./github.js";

export interface Env {
  DB: D1Database;
  GITHUB_APP_ID: string;
  GITHUB_APP_PRIVATE_KEY: string;
  GITHUB_WEBHOOK_SECRET: string;
  KEY_ENCRYPTION_KEY: string;
  ANTHROPIC_BASE_URL?: string;
  /** Stripe (billing.ts). Without it, billing is off and every signed-in user may run (development). */
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** "1": Stripe Tax computes VAT (the day Coucou leaves the franchise) */
  STRIPE_TAX?: string;
  /** The line on every invoice, e.g. "TVA non applicable, article 293 B du CGI" */
  INVOICE_FOOTER?: string;
  /** GitHub logins the Cloud is offered to, comma-separated */
  COMP_LOGINS?: string;
}

export interface UserRow { id: number; github_id: number; login: string; anthropic_key: string | null; language: string; plan_status?: string | null }
export interface MochiRow {
  user_id: number; id: string; name: string; repo: string; trigger: string; instructions: string; model: string; budget_cents: number; enabled: number;
  autonomous?: number;
  /** repo (works in a copy of the repo), brief (writes, Ship Log), watch (Prod Watch) */
  kind?: string;
  /** write: may change files (its changes become a PR) · read: only reads */
  tools?: string;
  /** "daily 01:30", "weekly mon 03:00"… or "manual" */
  schedule?: string;
  /** Night Shift: the label it picks issues by */
  label?: string;
  /** Prod Watch: its addresses, JSON */
  urls?: string;
  /** The user's time zone, for the schedule */
  tz?: string;
  /** Runs a day at most */
  per_day?: number;
}
export interface RunRow {
  id: string; user_id: number; mochi_id: string; repo: string; item_type: string; item_number: number | null; item_title: string | null;
  sha: string | null; session_id: string | null; status: string; started_at: string; finished_at: string | null; cost_usd: number | null;
  turns: number | null; active_seconds: number | null; text: string | null; proposal: string | null; proposal_state: string | null;
  proposal_url: string | null; error: string | null; auto?: number | null;
  base_sha?: string | null; base_ref?: string | null; changes?: string | null; report?: string | null; item_url?: string | null; trigger?: string | null;
}

/** Columns added after the first deploy: added here, once per Worker instance, so an existing
 *  database needs no command (a fresh one gets them from schema.sql). */
const schemaChecked = new WeakSet<object>();
export async function ensureSchema(env: Env): Promise<void> {
  if (schemaChecked.has(env.DB)) return;
  const has = async (table: string, col: string) =>
    ((await env.DB.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>()).results ?? []).some(c => c.name === col);
  const add = async (table: string, col: string, def: string) => {
    if (!(await has(table, col))) await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`).run();
  };
  await add("mochis", "autonomous", "INTEGER NOT NULL DEFAULT 0");
  for (const [col, def] of [["kind", "TEXT NOT NULL DEFAULT 'repo'"], ["tools", "TEXT NOT NULL DEFAULT 'read'"], ["schedule", "TEXT NOT NULL DEFAULT 'manual'"],
    ["label", "TEXT NOT NULL DEFAULT 'mochi'"], ["urls", "TEXT NOT NULL DEFAULT '[]'"], ["tz", "TEXT NOT NULL DEFAULT 'UTC'"], ["per_day", "INTEGER NOT NULL DEFAULT 10"]] as const) {
    await add("mochis", col, def);
  }
  await add("runs", "auto", "INTEGER");
  for (const col of ["base_sha", "base_ref", "changes", "report", "item_url", "trigger"]) await add("runs", col, "TEXT");
  for (const [col, type] of [["stripe_customer_id", "TEXT"], ["plan", "TEXT"], ["plan_status", "TEXT"], ["plan_renews_at", "TEXT"], ["plan_cancels", "INTEGER"]]) {
    await add("users", col!, type!);
  }
  schemaChecked.add(env.DB);
}

/** A run that hasn't finished after this long is stopped: a reader has 30 minutes, a Mochi that changes files an hour. */
const runLimitMs = (tools?: string | null) => (tools === "write" ? 60 : 30) * 60_000;
/** A Mochi's changes kept for the click: beyond this, they are too big for a Cloud PR. */
const CHANGES_MAX = 1_500_000;

export interface PullRequestEvent {
  action: string;
  installation?: { id: number };
  repository: { full_name: string; private: boolean };
  pull_request: { number: number; title: string; body: string | null; html_url: string; draft: boolean; head: { sha: string; ref?: string }; base: { ref: string } };
}

export interface IssuesEvent {
  action: string;
  installation?: { id: number };
  repository: { full_name: string; private: boolean; default_branch?: string };
  issue: { number: number; title: string; body: string | null; html_url: string; pull_request?: unknown };
  label?: { name: string };
}

export interface WorkflowRunEvent {
  action: string;
  installation?: { id: number };
  repository: { full_name: string; private: boolean; default_branch?: string };
  workflow_run: { id: number; name: string; display_title?: string; head_sha: string; head_branch: string; html_url: string; conclusion: string | null };
}

/** What a run works on. `key` keeps it to once (the PR's commit, the issue, the CI run, the slot). */
export interface WorkItem {
  type: "pr" | "issue" | "ci" | "none";
  key: string;
  number?: number;
  title: string;
  url?: string;
  body?: string;
  /** the commit to check out (else the default branch's head) */
  sha?: string;
  /** a PR: its base branch and its diff */
  baseRef?: string;
}

export interface Target { user: UserRow; mochi: MochiRow }

async function apiFor(env: Env, user: UserRow): Promise<Api> {
  if (!user.anthropic_key) throw new Error("no Anthropic key");
  return managedAgentsApi(await open(env.KEY_ENCRYPTION_KEY, user.anthropic_key), env.ANTHROPIC_BASE_URL ?? undefined);
}

/** The agent for this model and language, and the environment, in the user's own Anthropic organization. */
async function ensureIds(env: Env, api: Api, user: UserRow, model: string): Promise<{ agentId: string; environmentId: string }> {
  const system = repoSystem(user.language);
  const agentKey = `agent:${model}:${user.language}`;
  let agentId = await getId(env, user.id, agentKey);
  if (!agentId) { agentId = (await api("POST", "/v1/agents", agentParams("Coucou Mochi", model, system))).id as string; await putId(env, user.id, agentKey, agentId); }
  let environmentId = await getId(env, user.id, "environment");
  if (!environmentId) { environmentId = (await api("POST", "/v1/environments", environmentParams())).id as string; await putId(env, user.id, "environment", environmentId); }
  return { agentId, environmentId };
}

const getId = async (env: Env, userId: number, key: string) =>
  (await env.DB.prepare("SELECT value FROM ids WHERE user_id = ? AND key = ?").bind(userId, key).first<{ value: string }>())?.value;
const putId = (env: Env, userId: number, key: string, value: string) =>
  env.DB.prepare("INSERT OR REPLACE INTO ids (user_id, key, value) VALUES (?, ?, ?)").bind(userId, key, value).run();

/** The pack script, uploaded once to the user's organization, mounted in the sessions of Mochis that change files. */
async function packFile(env: Env, user: UserRow): Promise<string> {
  const known = await getId(env, user.id, PACK_VERSION);
  if (known) return known;
  const form = new FormData();
  form.append("file", new Blob([PACK_SCRIPT], { type: "text/x-python" }), "coucou-pack.py");
  const res = await fetch(`${env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com"}/v1/files`, {
    method: "POST", body: form,
    headers: { "x-api-key": await open(env.KEY_ENCRYPTION_KEY, user.anthropic_key!), "anthropic-version": "2023-06-01", "anthropic-beta": "managed-agents-2026-04-01,files-api-2025-04-14" },
  });
  if (!res.ok) throw new Error(`Files API : ${res.status} ${(await res.text()).slice(0, 200)}`);
  const id = ((await res.json()) as { id: string }).id;
  await putId(env, user.id, PACK_VERSION, id);
  return id;
}

const MOCHI_COLS = `m.*, u.github_id, u.login, u.anthropic_key, u.language, u.plan_status`;
type Joined = MochiRow & UserRow & { plan_status: string | null };
const split = (r: Joined): Target => ({
  user: { id: r.user_id, github_id: r.github_id, login: r.login, anthropic_key: r.anthropic_key, language: r.language },
  mochi: {
    user_id: r.user_id, id: r.id, name: r.name, repo: r.repo, trigger: r.trigger, instructions: r.instructions, model: r.model,
    budget_cents: r.budget_cents, enabled: r.enabled, autonomous: r.autonomous, kind: r.kind, tools: r.tools, schedule: r.schedule,
    label: r.label, urls: r.urls, tz: r.tz, per_day: r.per_day,
  },
});

/**
 * The Mochis a GitHub event starts: on that repository, with that trigger, and only those of whoever
 * installed the app where the event comes from (anyone else naming the repository gets nothing).
 */
async function mochisForEvent(env: Env, installationId: number | undefined, repo: string, trigger: string): Promise<Target[]> {
  if (!installationId) return [];
  const rows = await env.DB.prepare(
    `SELECT ${MOCHI_COLS} FROM mochis m
     JOIN users u ON u.id = m.user_id
     JOIN installations i ON i.user_id = m.user_id AND i.id = ?
     WHERE lower(m.repo) = lower(?) AND m.trigger = ? AND m.enabled = 1 AND u.anthropic_key IS NOT NULL`,
  ).bind(installationId, repo, trigger).all<Joined>();
  // only those whose offer includes the Cloud
  return (rows.results ?? []).filter(r => entitled(env, r)).map(split);
}

/** The PR Mochis that should look at this pull request. */
export async function mochisForPullRequest(env: Env, ev: PullRequestEvent): Promise<Target[]> {
  if (!["opened", "reopened", "synchronize", "ready_for_review"].includes(ev.action) || ev.pull_request.draft) return [];
  // a Mochi doesn't review the PRs the Mochis opened
  if ((ev.pull_request.head.ref ?? "").startsWith("mochi/")) return [];
  return mochisForEvent(env, ev.installation?.id, ev.repository.full_name, "pr-opened");
}

export function pullRequestItem(ev: PullRequestEvent): WorkItem {
  const pr = ev.pull_request;
  return { type: "pr", key: pr.head.sha, number: pr.number, title: pr.title, url: pr.html_url, body: pr.body ?? "", sha: pr.head.sha, baseRef: pr.base.ref };
}

/** A new issue (Issue Triage), or an issue labelled for a Mochi that doesn't wait for its schedule (Night Shift). */
export async function mochisForIssue(env: Env, ev: IssuesEvent): Promise<Target[]> {
  if (ev.issue.pull_request) return [];
  if (ev.action === "opened") return mochisForEvent(env, ev.installation?.id, ev.repository.full_name, "issue-opened");
  if (ev.action === "labeled" && ev.label) {
    const all = await mochisForEvent(env, ev.installation?.id, ev.repository.full_name, "issue-label");
    return all.filter(t => (t.mochi.label ?? "mochi").toLowerCase() === ev.label!.name.toLowerCase() && !dueSchedule(t.mochi));
  }
  return [];
}

export function issueItem(i: { number: number; title: string; body: string | null; html_url?: string; url?: string }): WorkItem {
  return { type: "issue", key: `issue#${i.number}`, number: i.number, title: i.title, url: i.html_url ?? i.url, body: i.body ?? "" };
}

/** A failed CI run on the default branch (CI Fixer). */
export async function mochisForWorkflowRun(env: Env, ev: WorkflowRunEvent): Promise<Target[]> {
  const w = ev.workflow_run;
  if (ev.action !== "completed" || w.conclusion !== "failure") return [];
  if (ev.repository.default_branch && w.head_branch !== ev.repository.default_branch) return [];
  return mochisForEvent(env, ev.installation?.id, ev.repository.full_name, "ci-failed");
}

const dueSchedule = (m: MochiRow) => !!m.schedule && m.schedule !== "manual" && /\d:\d\d/.test(m.schedule);

/** The installation of the app on the repository's owner, for this user. */
async function installationFor(env: Env, userId: number, repo: string): Promise<number | null> {
  const owner = repo.split("/")[0]!;
  return (await env.DB.prepare("SELECT id FROM installations WHERE user_id = ? AND lower(account) = lower(?)").bind(userId, owner).first<{ id: number }>())?.id ?? null;
}

/** A token on one repository, with only the permissions asked for. */
async function repoToken(env: Env, installationId: number, repo: string, permissions: Record<string, "read" | "write">): Promise<string> {
  return installationToken(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY, installationId, { repositories: [repo.split("/")[1]!], permissions });
}

const sameDay = (iso: string, at: number) => at - Date.parse(iso) < 86_400_000;

/**
 * Start one run of one Mochi on one thing. Once per item (a second delivery does nothing), and no
 * more than its runs a day. A run that can't start is kept as failed, with the reason.
 */
export async function startRun(env: Env, t: Target, item: WorkItem, trigger: string, opts: { installationId?: number; private?: boolean; at?: number } = {}): Promise<RunRow | null> {
  const { user, mochi } = t;
  const at = opts.at ?? Date.now();
  const today = await env.DB.prepare("SELECT started_at FROM runs WHERE user_id = ? AND mochi_id = ? ORDER BY started_at DESC LIMIT 50").bind(user.id, mochi.id).all<{ started_at: string }>();
  if ((today.results ?? []).filter(r => sameDay(r.started_at, at)).length >= Math.max(mochi.per_day ?? 10, 1)) return null;

  const runId = crypto.randomUUID();
  const claimed = await env.DB.prepare(
    `INSERT OR IGNORE INTO runs (id, user_id, mochi_id, repo, item_type, item_number, item_title, item_url, sha, status, started_at, trigger)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'starting', ?, ?)`,
  ).bind(runId, user.id, mochi.id, mochi.repo, item.type, item.number ?? null, item.title, item.url ?? null, item.key, new Date(at).toISOString(), trigger).run();
  if (!claimed.meta.changes) return null;

  try {
    const installationId = opts.installationId ?? await installationFor(env, user.id, mochi.repo);
    if (!installationId) throw new Error("the Coucou Cloud app isn't installed on this repository");
    // Narrow tokens: the Worker reads, the sandbox clones (private only), read-only. Neither can post or push.
    const gh = await repoToken(env, installationId, mochi.repo, {
      contents: "read",
      ...(item.type === "pr" ? { pull_requests: "read" } : item.type === "issue" ? { issues: "read" } : item.type === "ci" ? { actions: "read" } : {}),
    } as Record<string, "read">);
    const info = await repoInfo(gh, mochi.repo);
    const isPrivate = opts.private ?? info.private;
    const cloneToken = isPrivate ? await repoToken(env, installationId, mochi.repo, { contents: "read" }) : undefined;
    const sha = item.sha ?? await branchSha(gh, mochi.repo, info.defaultBranch);

    let diff: string | undefined;
    if (item.type === "pr" && item.number) {
      const c = await prChanges(gh, mochi.repo, item.number);
      diff = diffSection(c.files, c.diff, item.baseRef ?? info.defaultBranch);
    }
    if (item.type === "ci" && item.number && !item.body) item.body = await failedLog(gh, mochi.repo, item.number);
    const memory = mochi.kind === "brief"
      ? `Les commits des 7 derniers jours sur ${info.defaultBranch} :\n${await commitsSince(gh, mochi.repo, new Date(at - 7 * 86_400_000))}\n\n(ta mémoire reste sur ton Mac : seuls les commits sont là)`
      : "- (la mémoire de ton Mac n'est pas envoyée au Cloud)";
    const prompt = buildRepoPrompt({
      instructions: mochi.instructions,
      item: { type: item.type, number: item.number, title: item.title, url: item.url, body: item.body },
      diff, memory, language: user.language,
      where: whereSection(sha, item.type === "pr" ? item.number : undefined),
    });
    const api = await apiFor(env, user);
    const { agentId, environmentId } = await ensureIds(env, api, user, mochi.model);
    const files = writes(mochi, item) ? [{ fileId: await packFile(env, user), mountPath: PACK_MOUNT }] : [];
    const label = item.number ? `${mochi.repo}#${item.number}` : mochi.repo;
    const session = await api("POST", "/v1/sessions", sessionParams({
      agentId, environmentId, title: `${mochi.name} · ${label}`, repo: mochi.repo, sha,
      token: cloneToken, prompt, budgetCents: mochi.budget_cents, files,
      metadata: { mochi: mochi.id, run: runId },
    }));
    await env.DB.prepare("UPDATE runs SET session_id = ?, status = 'running', base_sha = ?, base_ref = ? WHERE id = ?")
      .bind(session.id, sha, info.defaultBranch, runId).run();
  } catch (e) {
    await env.DB.prepare("UPDATE runs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?").bind(new Date(at).toISOString(), String((e as Error).message).slice(0, 500), runId).run();
  }
  return env.DB.prepare("SELECT * FROM runs WHERE id = ?").bind(runId).first<RunRow>();
}

/** A Mochi whose changes become a PR: it may change files, and it isn't reviewing someone's PR. */
const writes = (m: Pick<MochiRow, "tools" | "kind">, item: Pick<WorkItem, "type">) => m.tools === "write" && (m.kind ?? "repo") === "repo" && item.type !== "pr";

/** Kept for the webhook: a PR's review. */
export async function startPullRequestRun(env: Env, user: UserRow, mochi: MochiRow, ev: PullRequestEvent): Promise<RunRow | null> {
  return startRun(env, { user, mochi }, pullRequestItem(ev), "github", { installationId: ev.installation?.id, private: ev.repository.private });
}

/** Night Shift picks the oldest open issue with its label that it hasn't worked on yet. */
async function nextLabelledIssue(env: Env, t: Target): Promise<WorkItem | null> {
  const inst = await installationFor(env, t.user.id, t.mochi.repo);
  if (!inst) return null;
  const gh = await repoToken(env, inst, t.mochi.repo, { issues: "read" });
  const done = new Set(((await env.DB.prepare("SELECT item_number FROM runs WHERE user_id = ? AND mochi_id = ? AND item_type = 'issue'")
    .bind(t.user.id, t.mochi.id).all<{ item_number: number }>()).results ?? []).map(r => r.item_number));
  const next = (await labelledIssues(gh, t.mochi.repo, t.mochi.label || "mochi")).find(i => !done.has(i.number));
  return next ? issueItem(next) : null;
}

/** What a run started by a schedule or a click works on. */
async function itemFor(env: Env, t: Target, key: string): Promise<WorkItem | null | "nothing"> {
  if (t.mochi.trigger === "issue-label") return (await nextLabelledIssue(env, t)) ?? "nothing";
  if (["schedule", "manual"].includes(t.mochi.trigger)) return { type: "none", key, title: t.mochi.name };
  return null;
}

/** Every minute: the Mochis whose time has come, where their user lives. Once per slot. */
export async function scheduledRuns(env: Env, at = Date.now()): Promise<number> {
  const rows = await env.DB.prepare(
    `SELECT ${MOCHI_COLS} FROM mochis m JOIN users u ON u.id = m.user_id
     WHERE m.enabled = 1 AND m.kind != 'watch' AND m.trigger IN ('schedule', 'issue-label') AND m.schedule != 'manual' AND u.anthropic_key IS NOT NULL`,
  ).all<Joined>();
  let started = 0;
  for (const r of (rows.results ?? []).filter(r => entitled(env, r))) {
    const t = split(r);
    const slot = dueSlot(t.mochi.schedule ?? "", t.mochi.tz ?? "UTC", new Date(at));
    if (!slot) continue;
    const mark = `slot:${t.mochi.id}`;
    if ((await getId(env, t.user.id, mark)) === slot) continue;
    await putId(env, t.user.id, mark, slot);
    try {
      const item = await itemFor(env, t, `sched:${slot}`);
      if (item && item !== "nothing" && await startRun(env, t, item, "schedule", { at })) started++;
    } catch { /* GitHub couldn't be asked: the next slot tries again */ }
  }
  return started;
}

/** A click on the Mac: run this Cloud Mochi now. */
export async function runNow(env: Env, userId: number, mochiId: string, at = Date.now()): Promise<RunRow | { nothing: true }> {
  const r = await env.DB.prepare(`SELECT ${MOCHI_COLS} FROM mochis m JOIN users u ON u.id = m.user_id WHERE m.user_id = ? AND m.id = ?`).bind(userId, mochiId).first<Joined>();
  if (!r) throw new Error("this Mochi isn't in the Cloud");
  if (!entitled(env, r)) throw new Error("subscription");
  if (!r.anthropic_key) throw new Error("no Anthropic key in the Cloud");
  const t = split(r);
  if (t.mochi.kind === "watch") throw new Error("Prod Watch checks its addresses on its own every 15 minutes");
  const item = await itemFor(env, t, `manual:${new Date(at).toISOString()}`);
  if (item === "nothing") return { nothing: true };
  if (!item) throw new Error("this Mochi starts on its own when GitHub tells the Cloud (a new PR, a new issue, a failed CI)");
  const run = await startRun(env, t, item, "manual", { at });
  if (!run) throw new Error("already done today as many times as it may");
  return run;
}

// ── Prod Watch ──────────────────────────────────────────────────────────────────────────────────

async function checkUrl(url: string): Promise<UrlCheck> {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(15_000), headers: { "user-agent": "Coucou Prod Watch" } });
    return { url, ok: r.status >= 200 && r.status < 400, status: r.status, ms: Date.now() - t0 };
  } catch (e) {
    return { url, ok: false, ms: Date.now() - t0, error: (e as Error).name === "TimeoutError" || (e as Error).name === "AbortError" ? "timeout" : (e as Error).message.slice(0, 120) };
  }
}

/** Every 15 minutes: each Prod Watch looks at its addresses; a run is kept only when one went down or came back. */
export async function runWatches(env: Env, at = Date.now()): Promise<number> {
  const rows = await env.DB.prepare(`SELECT ${MOCHI_COLS} FROM mochis m JOIN users u ON u.id = m.user_id WHERE m.enabled = 1 AND m.kind = 'watch'`).all<Joined>();
  let changed = 0;
  for (const r of (rows.results ?? []).filter(r => entitled(env, r))) {
    const t = split(r);
    let urls: string[] = [];
    try { urls = (JSON.parse(t.mochi.urls ?? "[]") as string[]).filter(u => /^https?:\/\//.test(u)).slice(0, 20); } catch { /* none */ }
    if (!urls.length) continue;
    const checks = await Promise.all(urls.map(checkUrl));
    const key = `watch:${t.mochi.id}`;
    let prev: Record<string, boolean> = {};
    try { prev = JSON.parse((await getId(env, t.user.id, key)) ?? "{}") as Record<string, boolean>; } catch { /* first look */ }
    const { report, state } = watchChanges(prev, checks, (t.user.language ?? "fr").startsWith("fr"));
    await putId(env, t.user.id, key, JSON.stringify(state));
    if (!report) continue;
    const iso = new Date(at).toISOString();
    await env.DB.prepare(
      `INSERT OR IGNORE INTO runs (id, user_id, mochi_id, repo, item_type, item_title, sha, status, started_at, finished_at, cost_usd, turns, text, trigger)
       VALUES (?, ?, ?, ?, 'none', ?, ?, 'done', ?, ?, 0, 0, ?, 'watch')`,
    ).bind(crypto.randomUUID(), t.user.id, t.mochi.id, t.mochi.repo ?? "", t.mochi.name, `watch:${iso}`, iso, iso, report).run();
    changed++;
  }
  return changed;
}

// ── Collecting ──────────────────────────────────────────────────────────────────────────────────

/** The changes a session left in its outputs (changes.json), or null. */
async function downloadChanges(api: Api, sessionId: string): Promise<Changes | null> {
  const list = await api("GET", `/v1/files?scope_id=${encodeURIComponent(sessionId)}&limit=100`);
  const f = ((list?.data ?? []) as { id: string; filename: string }[]).filter(x => x.filename === "changes.json" || x.filename?.endsWith("/changes.json")).at(-1);
  if (!f) return null;
  return readChanges(await api("GET", `/v1/files/${f.id}/content`));
}

/**
 * Every minute: the sessions that finished become results. A review becomes a proposal, a triage its
 * reply; a Mochi that changes files is asked to pack them once its report is written, and they
 * become a draft PR to open.
 */
export async function collectRuns(env: Env, at = Date.now()): Promise<number> {
  const running = (await env.DB.prepare(
    `SELECT r.*, u.anthropic_key, u.language, u.github_id, u.login, m.autonomous, m.tools, m.kind, m.name AS mochi_name FROM runs r JOIN users u ON u.id = r.user_id
     LEFT JOIN mochis m ON m.user_id = r.user_id AND m.id = r.mochi_id WHERE r.status IN ('running', 'packing') LIMIT 50`,
  ).all<RunRow & UserRow & { autonomous: number | null; tools: string | null; kind: string | null; mochi_name: string | null }>()).results ?? [];
  let done = 0;
  for (const r of running) {
    try {
      const api = await apiFor(env, { id: r.user_id, github_id: r.github_id, login: r.login, anthropic_key: r.anthropic_key, language: r.language });
      let s = await api("GET", `/v1/sessions/${r.session_id}`);
      const tooLong = at - Date.parse(r.started_at) > runLimitMs(r.tools);
      if (!isDone(s.status) && !tooLong) continue;
      if (!isDone(s.status)) {
        await api("POST", `/v1/sessions/${r.session_id}/events`, { events: [{ type: "user.interrupt" }] }).catch(() => {});
        s = await api("GET", `/v1/sessions/${r.session_id}`);
      }
      const res = summarize(s, await allEvents(api, r.session_id!));
      const item = { type: r.item_type as WorkItem["type"] };
      const changing = writes({ tools: r.tools ?? undefined, kind: r.kind ?? undefined }, item);

      // its report is written: it packs its changes, then this run is collected again
      if (r.status === "running" && changing && looksLikeReport(res.text) && !tooLong) {
        await api("POST", `/v1/sessions/${r.session_id}/events`, { events: [{ type: "user.message", content: [{ type: "text", text: packMessage(r.base_sha ?? "HEAD") }] }] });
        await env.DB.prepare("UPDATE runs SET status = 'packing', report = ? WHERE id = ?").bind(res.text, r.id).run();
        continue;
      }

      const text = r.status === "packing" ? (r.report ?? "") : res.text;
      const report = looksLikeReport(text);
      let proposal: string | null = null;
      let changes: string | null = null;
      let error: string | null = report ? null : (tooLong ? `stopped after ${runLimitMs(r.tools) / 60_000} minutes` : `no report (${res.stopReason ?? res.status})`);
      if (report && r.item_type === "pr" && r.item_number) {
        proposal = JSON.stringify({ type: "review", pr: r.item_number, body: withoutNotes(text) });
      } else if (report && r.item_type === "issue" && r.item_number && !changing) {
        proposal = JSON.stringify({ type: "issue-comment", issue: r.item_number, body: replyPart(text) });
      } else if (report && changing && r.status === "packing") {
        const c = await downloadChanges(api, r.session_id!).catch(() => null);
        const n = c ? Object.keys(c.files).length : 0;
        if (c && n) {
          changes = JSON.stringify(c);
          if (changes.length > CHANGES_MAX) { changes = null; error = "these changes are too big for a Cloud PR"; }
          else {
            const title = r.item_type === "issue" ? (r.item_title ?? "") : r.item_type === "ci" ? `Fix CI: ${r.item_title}` : `${r.mochi_name ?? r.mochi_id}: ${new Date(at).toISOString().slice(0, 10)}`;
            const closes = r.item_type === "issue" && r.item_number ? `\n\nCloses #${r.item_number}` : "";
            proposal = JSON.stringify({
              type: "pr", branch: `mochi/${r.mochi_id}/${new Date(at).toISOString().slice(0, 19).replace(/[-:T]/g, "")}`, base: r.base_ref ?? "main", title,
              body: `${withoutNotes(text)}${closes}\n\n---\nPrepared by the ${r.mochi_name ?? r.mochi_id} Mochi in Coucou Cloud, reviewed before opening.`,
              files: n,
            });
          }
        }
      }
      await env.DB.prepare(
        `UPDATE runs SET status = ?, finished_at = ?, cost_usd = ?, turns = ?, active_seconds = ?, text = ?, proposal = ?, proposal_state = ?, changes = ?, error = ? WHERE id = ?`,
      ).bind(
        report ? "done" : "failed", new Date(at).toISOString(), res.costUsd, res.turns, res.activeSeconds, text,
        proposal, proposal ? "waiting" : null, changes, error, r.id,
      ).run();
      await api("POST", `/v1/sessions/${r.session_id}/archive`, {}).catch(() => {});
      // an autonomous Mochi does it now; if GitHub says no, it waits for the click instead
      if (proposal && r.autonomous) {
        await env.DB.prepare("UPDATE runs SET auto = 1 WHERE id = ?").bind(r.id).run();
        await applyRun(env, r.user_id, r.id).catch(() => {});
      }
      done++;
    } catch (e) {
      await env.DB.prepare("UPDATE runs SET error = ? WHERE id = ?").bind(String((e as Error).message).slice(0, 500), r.id).run();
    }
  }
  return done;
}

type Proposal =
  | { type: "review"; pr: number; body: string }
  | { type: "issue-comment"; issue: number; body: string }
  | { type: "pr"; branch: string; base: string; title: string; body: string };

/** The click: post the review or the reply, or open the draft PR, as the Coucou Cloud app. */
export async function applyRun(env: Env, userId: number, runId: string): Promise<{ url: string }> {
  const r = await env.DB.prepare("SELECT * FROM runs WHERE id = ? AND user_id = ?").bind(runId, userId).first<RunRow>();
  // waiting for the click, or an autonomous post that failed and is tried again by hand
  if (!r?.proposal || !(r.proposal_state === "waiting" || (r.proposal_state === "failed" && r.auto))) throw new Error("nothing waiting");
  const p = JSON.parse(r.proposal) as Proposal;
  const inst = await installationFor(env, userId, r.repo);
  if (!inst) throw new Error(`the Coucou Cloud app isn't installed for ${r.repo.split("/")[0]}`);
  try {
    let url: string;
    if (p.type === "review") {
      url = await postReview(await repoToken(env, inst, r.repo, { pull_requests: "write" }), r.repo, p.pr, withoutNotes(p.body));
    } else if (p.type === "issue-comment") {
      url = await postIssueComment(await repoToken(env, inst, r.repo, { issues: "write" }), r.repo, p.issue, p.body);
    } else {
      const c = readChanges(JSON.parse(r.changes ?? "null"));
      if (!c || !r.base_sha) throw new Error("the changes of this run are gone");
      const gh = await repoToken(env, inst, r.repo, { contents: "write", pull_requests: "write" });
      url = await openChangesPr(gh, r.repo, {
        baseSha: r.base_sha, baseRef: p.base, branch: p.branch, title: p.title, body: p.body, files: c.files,
        message: `${p.title}\n\nPrepared by a Mochi in Coucou Cloud.`,
      });
    }
    await env.DB.prepare("UPDATE runs SET proposal_state = 'applied', proposal_url = ?, changes = NULL WHERE id = ?").bind(url, runId).run();
    return { url };
  } catch (e) {
    await env.DB.prepare("UPDATE runs SET proposal_state = 'failed', error = ? WHERE id = ?").bind(String((e as Error).message).slice(0, 500), runId).run();
    throw e;
  }
}

/** What the privacy policy promises: a run is deleted after 12 months, and an account 12 months after its
 *  subscription ended (or after it was made, if it never had one). Subscribers and the logins the Cloud is
 *  offered to are kept. Invoices stay at Stripe, which the law asks for. */
export async function purge(env: Env, nowMs: number, keep: (u: UserRow) => boolean): Promise<{ runs: number; users: number }> {
  const d = new Date(nowMs);
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  const cutoff = d.toISOString();
  const runs = await env.DB.prepare("DELETE FROM runs WHERE COALESCE(finished_at, started_at) < ?").bind(cutoff).run();
  const old = (await env.DB.prepare("SELECT * FROM users WHERE COALESCE(plan_renews_at, created_at) < ?").bind(cutoff).all<UserRow>()).results ?? [];
  const gone = old.filter(u => !keep(u));
  for (const u of gone) {
    await env.DB.batch([
      ...["runs", "mochis", "ids", "installations"].map(table => env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(u.id)),
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(u.id),
    ]);
  }
  return { runs: runs.meta?.changes ?? 0, users: gone.length };
}
