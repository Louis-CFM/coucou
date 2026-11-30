/**
 * Coucou Cloud, tried from the Mac: a repo Mochi runs once on Claude Managed Agents (Anthropic's hosted
 * agent and sandbox) instead of Claude Code on the Mac (`brain cloud try`). It uses the API key in the
 * Keychain, posts nothing, and prints and saves what the Mochi wrote and what it cost. The Cloud itself
 * (cloud/ in the repository) runs the same requests, built by cloud-core.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { BrainConfig } from "./config.js";
import { githubRepo, realSh, repoPrompt, type Sh, type WorkItem } from "./agents.js";
import { loadMochi, readApiKey, repoSystemPrompt } from "./mochis.js";
import { expandHome } from "./utils.js";
import {
  agentParams, allEvents, diffSection, environmentParams, filterDiff, isDone, managedAgentsApi, sessionParams, summarize, whereSection,
  CLOUD_MODELS, type Api, type SessionResult,
} from "./cloud-core.js";

export { filterDiff, summarize, CLOUD_MODELS, type Api };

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

/** One agent per model and system prompt, and one environment: made once, remembered. */
async function ensureIds(api: Api, config: BrainConfig, name: string, model: string, system: string): Promise<{ agentId: string; environmentId: string }> {
  let ids = readIds(config);
  const key = `agent:${CLOUD_MODELS[model] ?? model}:${createHash("sha256").update(system).digest("hex").slice(0, 12)}`;
  if (!ids[key]) { ids = { ...ids, [key]: (await api("POST", "/v1/agents", agentParams(name, model, system))).id }; writeIds(config, ids); }
  if (!ids.environment) { ids = { ...ids, environment: (await api("POST", "/v1/environments", environmentParams())).id }; writeIds(config, ids); }
  return { agentId: ids[key]!, environmentId: ids.environment! };
}

export interface CloudRun extends SessionResult { sessionId: string }

export interface TryOptions {
  pr?: number;
  budgetCents?: number;
  timeoutMs?: number;
  pollMs?: number;
  api?: Api;
  sh?: Sh;
  log?: (line: string) => void;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Run a repo Mochi once on Managed Agents, on one PR (or as a plain run), and wait for its answer. */
export async function tryOnCloud(config: BrainConfig, mochiId: string, opts: TryOptions = {}): Promise<CloudRun> {
  const sh = opts.sh ?? realSh;
  const log = opts.log ?? (() => {});
  const m = loadMochi(config, mochiId);
  if (!m) throw new Error(`Mochi introuvable : ${mochiId}`);
  if (m.kind !== "repo" || !m.repo) throw new Error("le prototype ne fait tourner que les Mochis qui travaillent dans un dépôt");
  const slug = githubRepo(sh, m.repo);
  if (!slug) throw new Error(`pas de dépôt GitHub pour ${m.repo}`);
  const api = opts.api ?? managedAgentsApi(readApiKey() ?? (() => { throw new Error("pas de clé API dans le Trousseau : lance « brain mochi key »"); })(),
    process.env.ANTHROPIC_BASE_URL ?? undefined);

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
    diff = diffSection(names, patch, p.baseRefName);
  }
  const prompt = `${repoPrompt(config, { instructions: m.instructions, item, diff })}\n\n${whereSection(sha, opts.pr)}`;

  log("agent et environnement…");
  const { agentId, environmentId } = await ensureIds(api, config, `Coucou ${m.name}`, m.model, repoSystemPrompt(config));
  log(`session sur ${slug}${opts.pr ? ` (PR #${opts.pr})` : ""}, modèle ${CLOUD_MODELS[m.model] ?? m.model}…`);
  const session = await api("POST", "/v1/sessions", sessionParams({
    agentId, environmentId, title: `${m.name}${opts.pr ? ` · PR #${opts.pr}` : ""}`, repo: slug, sha, prompt,
    budgetCents: opts.budgetCents ?? 100, metadata: { mochi: m.id, ...(opts.pr ? { pr: String(opts.pr) } : {}) },
  }));

  const deadline = Date.now() + (opts.timeoutMs ?? 25 * 60_000);
  let s = session;
  let seen = "";
  while (Date.now() < deadline) {
    await sleep(opts.pollMs ?? 5_000);
    s = await api("GET", `/v1/sessions/${session.id}`);
    if (s.status !== seen) { log(`… ${s.status}`); seen = s.status; }
    if (isDone(s.status)) break;
  }
  if (!isDone(s.status)) {
    log("… trop long, arrêté");
    try { await api("POST", `/v1/sessions/${session.id}/events`, { events: [{ type: "user.interrupt" }] }); } catch { /* reported below */ }
  }
  const run: CloudRun = { sessionId: session.id, ...summarize(s, await allEvents(api, session.id)) };

  const out = path.join(expandHome(config.brainPath), ".state", "cloud", "runs", `${new Date().toISOString().replace(/[:.]/g, "-")}_${m.id}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ mochi: m.id, pr: opts.pr ?? null, ...run }, null, 2), "utf8");
  try { await api("POST", `/v1/sessions/${session.id}/archive`, {}); } catch { /* kept, it only takes space */ }
  return run;
}
