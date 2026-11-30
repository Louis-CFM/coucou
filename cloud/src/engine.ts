/**
 * The engine: a PR arrives → the user's PR Mochi starts a Managed Agents session on the user's own
 * Anthropic key → every minute the finished sessions are collected → the review waits for a click,
 * or an autonomous Mochi posts it (a comment, never an approval).
 */
import { entitled } from "./billing.js";
import {
  agentParams, allEvents, diffSection, environmentParams, isDone, looksLikeReport, managedAgentsApi, sessionParams,
  summarize, whereSection, withoutNotes, type Api,
} from "../../brain/src/cloud-core.js";
import { buildRepoPrompt, repoSystem } from "../../brain/src/prompt-core.js";
import { open } from "./crypto.js";
import { installationToken, postReview, prChanges } from "./github.js";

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
export interface MochiRow { user_id: number; id: string; name: string; repo: string; trigger: string; instructions: string; model: string; budget_cents: number; enabled: number; autonomous?: number }
export interface RunRow {
  id: string; user_id: number; mochi_id: string; repo: string; item_type: string; item_number: number | null; item_title: string | null;
  sha: string | null; session_id: string | null; status: string; started_at: string; finished_at: string | null; cost_usd: number | null;
  turns: number | null; active_seconds: number | null; text: string | null; proposal: string | null; proposal_state: string | null;
  proposal_url: string | null; error: string | null; auto?: number | null;
}

/** Columns added after the first deploy: added here, once per Worker instance, so an existing
 *  database needs no command (a fresh one gets them from schema.sql). */
const schemaChecked = new WeakSet<object>();
export async function ensureSchema(env: Env): Promise<void> {
  if (schemaChecked.has(env.DB)) return;
  const has = async (table: string, col: string) =>
    ((await env.DB.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>()).results ?? []).some(c => c.name === col);
  if (!(await has("mochis", "autonomous"))) await env.DB.prepare("ALTER TABLE mochis ADD COLUMN autonomous INTEGER NOT NULL DEFAULT 0").run();
  if (!(await has("runs", "auto"))) await env.DB.prepare("ALTER TABLE runs ADD COLUMN auto INTEGER").run();
  for (const [col, type] of [["stripe_customer_id", "TEXT"], ["plan", "TEXT"], ["plan_status", "TEXT"], ["plan_renews_at", "TEXT"], ["plan_cancels", "INTEGER"]]) {
    if (!(await has("users", col!))) await env.DB.prepare(`ALTER TABLE users ADD COLUMN ${col} ${type}`).run();
  }
  schemaChecked.add(env.DB);
}

/** A run that hasn't finished after this long is stopped. */
const RUN_LIMIT_MS = 30 * 60_000;

export interface PullRequestEvent {
  action: string;
  installation?: { id: number };
  repository: { full_name: string; private: boolean };
  pull_request: { number: number; title: string; body: string | null; html_url: string; draft: boolean; head: { sha: string }; base: { ref: string } };
}

const now = () => new Date().toISOString();

async function apiFor(env: Env, user: UserRow): Promise<Api> {
  if (!user.anthropic_key) throw new Error("no Anthropic key");
  return managedAgentsApi(await open(env.KEY_ENCRYPTION_KEY, user.anthropic_key), env.ANTHROPIC_BASE_URL ?? undefined);
}

/** The agent for this model and language, and the environment, in the user's own Anthropic organization. */
async function ensureIds(env: Env, api: Api, user: UserRow, model: string): Promise<{ agentId: string; environmentId: string }> {
  const system = repoSystem(user.language);
  const get = async (key: string) => (await env.DB.prepare("SELECT value FROM ids WHERE user_id = ? AND key = ?").bind(user.id, key).first<{ value: string }>())?.value;
  const put = (key: string, value: string) => env.DB.prepare("INSERT OR REPLACE INTO ids (user_id, key, value) VALUES (?, ?, ?)").bind(user.id, key, value).run();
  const agentKey = `agent:${model}:${user.language}`;
  let agentId = await get(agentKey);
  if (!agentId) { agentId = (await api("POST", "/v1/agents", agentParams("Coucou Mochi", model, system))).id as string; await put(agentKey, agentId); }
  let environmentId = await get("environment");
  if (!environmentId) { environmentId = (await api("POST", "/v1/environments", environmentParams())).id as string; await put("environment", environmentId); }
  return { agentId, environmentId };
}

/** The PR Mochis that should look at this pull request. */
export async function mochisForPullRequest(env: Env, ev: PullRequestEvent): Promise<{ user: UserRow; mochi: MochiRow }[]> {
  if (!["opened", "reopened", "synchronize", "ready_for_review"].includes(ev.action) || ev.pull_request.draft) return [];
  // Only the Mochis of whoever installed the app where the event comes from: anyone else naming
  // this repository gets nothing (no session, no token, no code).
  if (!ev.installation) return [];
  const rows = await env.DB.prepare(
    `SELECT m.*, u.github_id, u.login, u.anthropic_key, u.language, u.plan_status FROM mochis m
     JOIN users u ON u.id = m.user_id
     JOIN installations i ON i.user_id = m.user_id AND i.id = ?
     WHERE lower(m.repo) = lower(?) AND m.trigger = 'pr-opened' AND m.enabled = 1 AND u.anthropic_key IS NOT NULL`,
  ).bind(ev.installation.id, ev.repository.full_name).all<MochiRow & UserRow & { plan_status: string | null }>();
  // only those whose offer includes the Cloud
  return (rows.results ?? []).filter(r => entitled(env, r)).map(r => ({
    user: { id: r.user_id, github_id: r.github_id, login: r.login, anthropic_key: r.anthropic_key, language: r.language },
    mochi: { user_id: r.user_id, id: r.id, name: r.name, repo: r.repo, trigger: r.trigger, instructions: r.instructions, model: r.model, budget_cents: r.budget_cents, enabled: r.enabled, autonomous: r.autonomous },
  }));
}

/** Start the review of one PR by one Mochi. Once per PR head commit: a second delivery does nothing. */
export async function startPullRequestRun(env: Env, user: UserRow, mochi: MochiRow, ev: PullRequestEvent): Promise<RunRow | null> {
  const pr = ev.pull_request;
  const runId = crypto.randomUUID();
  const claimed = await env.DB.prepare(
    `INSERT OR IGNORE INTO runs (id, user_id, mochi_id, repo, item_type, item_number, item_title, sha, status, started_at)
     VALUES (?, ?, ?, ?, 'pr', ?, ?, ?, 'starting', ?)`,
  ).bind(runId, user.id, mochi.id, mochi.repo, pr.number, pr.title, pr.head.sha, now()).run();
  if (!claimed.meta.changes) return null;

  try {
    if (!ev.installation) throw new Error("the Coucou Cloud app isn't installed on this repository");
    // Two narrow tokens: one for the Worker to read the PR, one for the sandbox to clone this one
    // repository (private only), read-only. Neither can post or push.
    const repoName = mochi.repo.split("/")[1]!;
    const gh = await installationToken(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY, ev.installation.id,
      { repositories: [repoName], permissions: { pull_requests: "read", contents: "read" } });
    const cloneToken = ev.repository.private
      ? await installationToken(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY, ev.installation.id, { repositories: [repoName], permissions: { contents: "read" } })
      : undefined;
    const { files, diff } = await prChanges(gh, mochi.repo, pr.number);
    const prompt = buildRepoPrompt({
      instructions: mochi.instructions,
      item: { type: "pr", number: pr.number, title: pr.title, url: pr.html_url, body: pr.body ?? "" },
      diff: diffSection(files, diff, pr.base.ref),
      memory: "- (la mémoire de ton Mac n'est pas encore envoyée au Cloud)",
      language: user.language,
      where: whereSection(pr.head.sha, pr.number),
    });
    const api = await apiFor(env, user);
    const { agentId, environmentId } = await ensureIds(env, api, user, mochi.model);
    const session = await api("POST", "/v1/sessions", sessionParams({
      agentId, environmentId, title: `${mochi.name} · ${mochi.repo}#${pr.number}`, repo: mochi.repo, sha: pr.head.sha,
      token: cloneToken, prompt, budgetCents: mochi.budget_cents,
      metadata: { mochi: mochi.id, run: runId },
    }));
    await env.DB.prepare("UPDATE runs SET session_id = ?, status = 'running' WHERE id = ?").bind(session.id, runId).run();
  } catch (e) {
    await env.DB.prepare("UPDATE runs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?").bind(now(), String((e as Error).message).slice(0, 500), runId).run();
  }
  return env.DB.prepare("SELECT * FROM runs WHERE id = ?").bind(runId).first<RunRow>();
}

/** Every minute: the sessions that finished become results, and a review becomes a proposal. */
export async function collectRuns(env: Env, at = Date.now()): Promise<number> {
  const running = (await env.DB.prepare(
    `SELECT r.*, u.anthropic_key, u.language, u.github_id, u.login, m.autonomous FROM runs r JOIN users u ON u.id = r.user_id
     LEFT JOIN mochis m ON m.user_id = r.user_id AND m.id = r.mochi_id WHERE r.status = 'running' LIMIT 50`,
  ).all<RunRow & UserRow & { autonomous: number | null }>()).results ?? [];
  let done = 0;
  for (const r of running) {
    try {
      const api = await apiFor(env, { id: r.user_id, github_id: r.github_id, login: r.login, anthropic_key: r.anthropic_key, language: r.language });
      let s = await api("GET", `/v1/sessions/${r.session_id}`);
      const tooLong = at - Date.parse(r.started_at) > RUN_LIMIT_MS;
      if (!isDone(s.status) && !tooLong) continue;
      if (!isDone(s.status)) {
        await api("POST", `/v1/sessions/${r.session_id}/events`, { events: [{ type: "user.interrupt" }] }).catch(() => {});
        s = await api("GET", `/v1/sessions/${r.session_id}`);
      }
      const res = summarize(s, await allEvents(api, r.session_id!));
      const report = looksLikeReport(res.text);
      const proposal = report && r.item_type === "pr" ? JSON.stringify({ type: "review", pr: r.item_number, body: withoutNotes(res.text) }) : null;
      await env.DB.prepare(
        `UPDATE runs SET status = ?, finished_at = ?, cost_usd = ?, turns = ?, active_seconds = ?, text = ?, proposal = ?, proposal_state = ?, error = ? WHERE id = ?`,
      ).bind(
        report ? "done" : "failed", new Date(at).toISOString(), res.costUsd, res.turns, res.activeSeconds, res.text,
        proposal, proposal ? "waiting" : null, report ? null : (tooLong ? "stopped after 30 minutes" : `no report (${res.stopReason ?? res.status})`), r.id,
      ).run();
      await api("POST", `/v1/sessions/${r.session_id}/archive`, {}).catch(() => {});
      // an autonomous Mochi posts it now; if GitHub says no, it waits for the click instead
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

/** The click: post the review on GitHub, as the Coucou Cloud app. */
export async function applyRun(env: Env, userId: number, runId: string): Promise<{ url: string }> {
  const r = await env.DB.prepare("SELECT * FROM runs WHERE id = ? AND user_id = ?").bind(runId, userId).first<RunRow>();
  // waiting for the click, or an autonomous post that failed and is tried again by hand
  if (!r?.proposal || !(r.proposal_state === "waiting" || (r.proposal_state === "failed" && r.auto))) throw new Error("nothing waiting");
  const p = JSON.parse(r.proposal) as { type: "review"; pr: number; body: string };
  const owner = r.repo.split("/")[0]!;
  const inst = await env.DB.prepare("SELECT id FROM installations WHERE user_id = ? AND lower(account) = lower(?)").bind(userId, owner).first<{ id: number }>();
  if (!inst) throw new Error(`the Coucou Cloud app isn't installed for ${owner}`);
  const gh = await installationToken(env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY, inst.id);
  try {
    const url = await postReview(gh, r.repo, p.pr, withoutNotes(p.body));
    await env.DB.prepare("UPDATE runs SET proposal_state = 'applied', proposal_url = ? WHERE id = ?").bind(url, runId).run();
    return { url };
  } catch (e) {
    await env.DB.prepare("UPDATE runs SET proposal_state = 'failed', error = ? WHERE id = ?").bind(String((e as Error).message).slice(0, 500), runId).run();
    throw e;
  }
}
