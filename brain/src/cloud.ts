/**
 * Coucou Cloud, prototype: a repo Mochi runs on Claude Managed Agents (Anthropic's hosted agent and
 * sandbox) instead of Claude Code on the Mac. For trying only (`brain cloud try`): it uses the API key
 * in the Keychain, posts nothing, and prints and saves what the Mochi wrote and what it cost.
 *
 * The repository is cloned by Anthropic into the session (public repositories need no token), on the
 * PR's head commit. The PR's diff is in the first message, as on the Mac.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { BrainConfig } from "./config.js";
import { DIFF_SKIP, githubRepo, realSh, repoPrompt, type Sh, type WorkItem } from "./agents.js";
import { loadMochi, readApiKey, repoSystemPrompt } from "./mochis.js";
import { expandHome } from "./utils.js";

const BETA = "managed-agents-2026-04-01";
const DIFF_MAX = 60_000;
const MOUNT = "/workspace/repo";

/** The Mochi's model names, as Managed Agents knows them. */
export const CLOUD_MODELS: Record<string, string> = {
  haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5", opus: "claude-opus-5-5",
};

export type Api = (method: "GET" | "POST", route: string, body?: unknown) => Promise<any>;

/** A tiny client for the Managed Agents endpoints: no SDK, just fetch. */
export function managedAgentsApi(key: string, base = process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com", f: typeof fetch = fetch): Api {
  return async (method, route, body) => {
    const res = await f(`${base}${route}`, {
      method,
      headers: {
        "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-beta": BETA,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Managed Agents ${method} ${route} : ${res.status} ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : null;
  };
}

// ── What is sent ──────────────────────────────────────────────────────────────

function skipped(file: string): boolean {
  const name = path.basename(file);
  return DIFF_SKIP.some(p => (p.startsWith("*.") ? name.endsWith(p.slice(1)) : name === p));
}

/** A unified diff without the files the Mochi doesn't need to read (lockfiles, generated files…). */
export function filterDiff(diff: string): string {
  const blocks = diff.split(/(?=^diff --git )/m);
  return blocks.filter(b => {
    const m = /^diff --git a\/(\S+) b\/(\S+)/.exec(b);
    return !m || !skipped(m[2]!);
  }).join("");
}

/** The diff section of the prompt, from GitHub (no local copy needed). */
export function cloudDiffSection(files: string[], diff: string, base: string): string {
  const kept = filterDiff(diff);
  const cut = kept.length > DIFF_MAX ? `${kept.slice(0, DIFF_MAX)}\n… (diff coupé : lis la suite avec git diff dans le dépôt)` : kept;
  return [
    `Calculé contre ${base}. Pars de lui : ne le recalcule pas, et n'ouvre un fichier que pour le contexte qu'il te faut, sans parcourir tout le dépôt. Les fichiers générés (lockfiles, traductions, projet Xcode) ne sont pas dans le diff : la liste dit s'ils ont changé.`,
    "Fichiers modifiés :\n" + files.map(f => `- ${f}`).join("\n"),
    "```diff\n" + cut.replace(/```/g, "ˋˋˋ") + "\n```",
  ].join("\n\n");
}

// ── Agent and environment, made once and remembered ───────────────────────────

function idsPath(config: BrainConfig): string {
  return path.join(expandHome(config.brainPath), ".state", "cloud", "ids.json");
}
function readIds(config: BrainConfig): Record<string, string> {
  try { return JSON.parse(fs.readFileSync(idsPath(config), "utf8")); } catch { return {}; }
}
function writeIds(config: BrainConfig, ids: Record<string, string>): void {
  fs.mkdirSync(path.dirname(idsPath(config)), { recursive: true });
  fs.writeFileSync(idsPath(config), JSON.stringify(ids, null, 2), "utf8");
}

/** One agent per Mochi, model and system prompt: a new one only when one of them changes. */
async function ensureAgent(api: Api, config: BrainConfig, name: string, model: string, system: string): Promise<string> {
  const ids = readIds(config);
  const key = `agent:${model}:${createHash("sha256").update(system).digest("hex").slice(0, 12)}`;
  if (ids[key]) return ids[key]!;
  const agent = await api("POST", "/v1/agents", {
    name, model, system,
    tools: [{
      type: "agent_toolset_20260401",
      default_config: { permission_policy: { type: "always_allow" } },
      configs: [{ name: "web_search", enabled: false }, { name: "web_fetch", enabled: false }],
    }],
    metadata: { app: "coucou", stage: "prototype" },
  });
  writeIds(config, { ...ids, [key]: agent.id });
  return agent.id;
}

/** The sandbox: package registries and GitHub, nothing else. */
async function ensureEnvironment(api: Api, config: BrainConfig): Promise<string> {
  const ids = readIds(config);
  if (ids.environment) return ids.environment;
  const env = await api("POST", "/v1/environments", {
    name: "coucou-mochis",
    config: { type: "cloud", networking: { type: "limited", allow_package_managers: true, allowed_hosts: ["github.com", "codeload.github.com"] } },
    metadata: { app: "coucou" },
  });
  writeIds(config, { ...ids, environment: env.id });
  return env.id;
}

// ── A run ─────────────────────────────────────────────────────────────────────

export interface CloudRun {
  sessionId: string;
  status: string;
  stopReason: string | null;
  text: string;
  costUsd: number | null;
  activeSeconds: number | null;
  durationSeconds: number | null;
  turns: number;
  tools: string[];
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Read every event of a session, oldest first. */
async function allEvents(api: Api, sessionId: string): Promise<any[]> {
  const out: any[] = [];
  let page: string | null = null;
  for (let i = 0; i < 50; i++) {
    const q = new URLSearchParams({ limit: "100", order: "asc", ...(page ? { page } : {}) });
    const r = await api("GET", `/v1/sessions/${sessionId}/events?${q}`);
    out.push(...(r?.data ?? []));
    page = r?.next_page ?? null;
    if (!page) break;
  }
  return out;
}

/** What a finished session says: its last message, its cost, how many model calls and which tools. */
export function summarize(session: any, events: any[]): Omit<CloudRun, "sessionId"> {
  const messages = events.filter(e => e.type === "agent.message");
  const last = messages.at(-1);
  const text = (last?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("").trim();
  const idle = [...events].reverse().find(e => e.type === "session.status_idle");
  const cost = session?.usage?.list_cost?.amount;
  return {
    status: String(session?.status ?? "?"),
    stopReason: idle?.stop_reason?.type ?? null,
    text,
    costUsd: cost !== undefined && cost !== null ? Number(cost) / 100 : null,
    activeSeconds: session?.usage?.active_seconds ?? session?.stats?.active_seconds ?? null,
    durationSeconds: session?.stats?.duration_seconds ?? null,
    turns: events.filter(e => e.type === "span.model_request_end").length,
    tools: events.filter(e => e.type === "agent.tool_use").map(e => String(e.name)),
  };
}

export interface TryOptions {
  pr?: number;
  budgetCents?: number;
  timeoutMs?: number;
  api?: Api;
  sh?: Sh;
  log?: (line: string) => void;
}

/** Run a repo Mochi once on Managed Agents, on one PR (or as a plain run), and wait for its answer. */
export async function tryOnCloud(config: BrainConfig, mochiId: string, opts: TryOptions = {}): Promise<CloudRun> {
  const sh = opts.sh ?? realSh;
  const log = opts.log ?? (() => {});
  const m = loadMochi(config, mochiId);
  if (!m) throw new Error(`Mochi introuvable : ${mochiId}`);
  if (m.kind !== "repo" || !m.repo) throw new Error("le prototype ne fait tourner que les Mochis qui travaillent dans un dépôt");
  const slug = githubRepo(sh, m.repo);
  if (!slug) throw new Error(`pas de dépôt GitHub pour ${m.repo}`);
  const api = opts.api ?? managedAgentsApi(readApiKey() ?? (() => { throw new Error("pas de clé API dans le Trousseau : lance « brain mochi key »"); })());

  let item: WorkItem = { type: "none", key: "cloud", title: m.name };
  let diff = "";
  let sha: string | undefined;
  if (opts.pr) {
    const v = sh("gh", ["pr", "view", String(opts.pr), "-R", slug, "--json", "number,title,body,url,headRefOid,baseRefName"], { timeout: 60_000 });
    if (v.status !== 0) throw new Error(`GitHub : ${(v.stderr || v.stdout).trim().slice(0, 200)}`);
    const p = JSON.parse(v.stdout) as { number: number; title: string; body: string; url: string; headRefOid: string; baseRefName: string };
    sha = p.headRefOid;
    item = { type: "pr", key: `pr#${p.number}@${sha}`, number: p.number, title: p.title, url: p.url, body: p.body };
    const names = sh("gh", ["pr", "diff", String(p.number), "-R", slug, "--name-only"], { timeout: 60_000 }).stdout.split("\n").filter(Boolean);
    const patch = sh("gh", ["pr", "diff", String(p.number), "-R", slug], { timeout: 120_000 }).stdout;
    diff = cloudDiffSection(names, patch, p.baseRefName);
  }

  const where = [
    "# Où tu es",
    `- Le dépôt est dans ${MOUNT}.` + (sha && opts.pr
      ? ` Il devrait être sur le commit ${sha.slice(0, 12)} de la PR. Vérifie avec git rev-parse HEAD ; sinon : git fetch origin pull/${opts.pr}/head && git checkout FETCH_HEAD.`
      : ""),
    "- Tu tournes dans un environnement neuf : les outils ne sont pas tous installés. Ce qui manque pour lancer les tests, dis-le en une ligne plutôt que de l'installer longuement.",
  ].join("\n");
  const prompt = `${repoPrompt(config, { instructions: m.instructions, item, diff })}\n\n${where}`;

  const model = CLOUD_MODELS[m.model] ?? m.model;
  log(`agent et environnement…`);
  const agentId = await ensureAgent(api, config, `Coucou ${m.name}`, model, repoSystemPrompt(config));
  const environmentId = await ensureEnvironment(api, config);

  log(`session sur ${slug}${opts.pr ? ` (PR #${opts.pr})` : ""}, modèle ${model}…`);
  const session = await api("POST", "/v1/sessions", {
    agent: agentId,
    environment_id: environmentId,
    title: `${m.name}${opts.pr ? ` · PR #${opts.pr}` : ""}`,
    budget: { type: "limit", max_list_cost: { amount: String(opts.budgetCents ?? 100), currency: "USD" } },
    resources: [{
      type: "github_repository", url: `https://github.com/${slug}`, mount_path: MOUNT,
      ...(sha ? { checkout: { type: "commit", sha } } : {}),
    }],
    initial_events: [{ type: "user.message", content: [{ type: "text", text: prompt }] }],
    metadata: { app: "coucou", mochi: m.id, ...(opts.pr ? { pr: String(opts.pr) } : {}) },
  });

  const deadline = Date.now() + (opts.timeoutMs ?? 25 * 60_000);
  let s = session;
  let seen = "";
  while (Date.now() < deadline) {
    await sleep(5_000);
    s = await api("GET", `/v1/sessions/${session.id}`);
    if (s.status !== seen) { log(`… ${s.status}`); seen = s.status; }
    if (s.status === "idle" || s.status === "terminated") break;
  }
  if (s.status === "running" || s.status === "rescheduling") {
    log("… trop long, arrêté");
    try { await api("POST", `/v1/sessions/${session.id}/events`, { events: [{ type: "user.interrupt" }] }); } catch { /* reported below */ }
  }
  const events = await allEvents(api, session.id);
  const run: CloudRun = { sessionId: session.id, ...summarize(s, events) };

  const out = path.join(expandHome(config.brainPath), ".state", "cloud", "runs", `${new Date().toISOString().replace(/[:.]/g, "-")}_${m.id}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ mochi: m.id, pr: opts.pr ?? null, model, ...run }, null, 2), "utf8");
  try { await api("POST", `/v1/sessions/${session.id}/archive`, {}); } catch { /* kept, it only takes space */ }
  return run;
}
