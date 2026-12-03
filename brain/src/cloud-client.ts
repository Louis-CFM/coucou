/**
 * The Mac's side of Coucou Cloud (`brain cloud …`): sign in with GitHub, hand over the Anthropic key,
 * choose which Mochis run in the Cloud, see their runs, click to post.
 *
 * The Cloud's address and the GitHub App's client id live in .state/cloud/config.json; the Cloud
 * token lives in the Keychain ("Coucou Cloud"), never on disk.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { BrainConfig } from "./config.js";
import { githubRepo, realSh, type Sh } from "./agents.js";
import { appendRun, loadMochi, loadMochis, mochiStateDir, readApiKey, readRuns, setCloud, withStyle, type Mochi, type MochiRun } from "./mochis.js";
import { readProposalStates, setProposalState, type ProposalState } from "./agents.js";
import { expandHome } from "./utils.js";

export interface CloudConfig { url: string; clientId: string; login?: string }

export interface TokenStore { read(): string | null; write(token: string): void }

const KEYCHAIN_SERVICE = "Coucou Cloud";

/** The Keychain on a Mac (the token never goes through argv: `security -i` reads it from stdin). */
export const keychainStore: TokenStore = {
  read() {
    if (process.platform !== "darwin") return process.env.COUCOU_CLOUD_TOKEN ?? null;
    const r = spawnSync("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", "token", "-w"], { encoding: "utf8" });
    return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
  },
  write(token) {
    if (!/^[0-9a-f]{64}$/.test(token)) throw new Error("jeton Cloud illisible");
    if (process.platform !== "darwin") { console.error(`export COUCOU_CLOUD_TOKEN=${token}`); return; }
    const r = spawnSync("security", ["-i"], { input: `add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a token -w ${token}\n`, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`Trousseau : ${(r.stderr || r.stdout).trim().slice(0, 200)}`);
  },
};

function configPath(config: BrainConfig): string {
  return path.join(expandHome(config.brainPath), ".state", "cloud", "config.json");
}

export function readCloudConfig(config: BrainConfig): CloudConfig | null {
  try { return JSON.parse(fs.readFileSync(configPath(config), "utf8")) as CloudConfig; } catch { return null; }
}

function writeCloudConfig(config: BrainConfig, c: CloudConfig): void {
  fs.mkdirSync(path.dirname(configPath(config)), { recursive: true });
  fs.writeFileSync(configPath(config), JSON.stringify(c, null, 2), "utf8");
}

export interface ClientDeps { fetch?: typeof fetch; store?: TokenStore; sh?: Sh; sleep?: (ms: number) => Promise<void>; say?: (line: string) => void }

async function cloudCall(config: BrainConfig, deps: ClientDeps, method: string, route: string, body?: unknown): Promise<any> {
  const c = readCloudConfig(config);
  const token = (deps.store ?? keychainStore).read();
  if (!c || !token) throw new Error("pas connecté au Cloud : lance « brain cloud login »");
  const res = await (deps.fetch ?? fetch)(`${c.url.replace(/\/+$/, "")}${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({})) as any;
  if (!res.ok) throw new Error(`Cloud : ${j.error ?? res.status}`);
  return j;
}

export interface DeviceCode { deviceCode: string; userCode: string; verificationUri: string; interval: number; expiresIn: number }

const form = (o: Record<string, string>) => ({ method: "POST", headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });

function cloudTarget(config: BrainConfig, input: { url?: string; clientId?: string }): { url: string; clientId: string } {
  const url = (input.url ?? config.cloudUrl ?? readCloudConfig(config)?.url ?? "").replace(/\/+$/, "");
  const clientId = input.clientId ?? config.cloudClientId ?? readCloudConfig(config)?.clientId ?? "";
  if (!url || !clientId) throw new Error("adresse du Cloud ou client id manquant (--url, --client-id)");
  return { url, clientId };
}

/** First half of the device flow: the code to type on github.com (the app shows it, the terminal prints it). */
export async function cloudLoginStart(config: BrainConfig, input: { url?: string; clientId?: string } = {}, deps: ClientDeps = {}): Promise<DeviceCode> {
  const { clientId } = cloudTarget(config, input);
  const code = await (await (deps.fetch ?? fetch)("https://github.com/login/device/code", form({ client_id: clientId }))).json() as
    { device_code: string; user_code: string; verification_uri: string; interval: number; expires_in: number; error?: string };
  if (!code.device_code) throw new Error(`GitHub : ${code.error ?? "pas de code"}`);
  return { deviceCode: code.device_code, userCode: code.user_code, verificationUri: code.verification_uri, interval: code.interval ?? 5, expiresIn: code.expires_in ?? 900 };
}

/**
 * Second half: wait until the code is typed, then the Cloud swaps the GitHub token for its own
 * (in the Keychain). The GitHub token is not kept.
 */
export async function cloudLoginFinish(config: BrainConfig, code: Pick<DeviceCode, "deviceCode" | "interval" | "expiresIn">,
  input: { url?: string; clientId?: string } = {}, deps: ClientDeps = {}): Promise<{ login: string; installations: string[] }> {
  const { url, clientId } = cloudTarget(config, input);
  const f = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise(r => setTimeout(r, ms)));
  let interval = Math.max(code.interval, 1) * 1000;
  const deadline = Date.now() + code.expiresIn * 1000;
  let ghToken = "";
  while (!ghToken && Date.now() < deadline) {
    await sleep(interval);
    const t = await (await f("https://github.com/login/oauth/access_token", form({
      client_id: clientId, device_code: code.deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }))).json() as { access_token?: string; error?: string; interval?: number };
    if (t.access_token) ghToken = t.access_token;
    else if (t.error === "slow_down") interval = (t.interval ?? interval / 1000 + 5) * 1000;
    else if (t.error && t.error !== "authorization_pending") throw new Error(`GitHub : ${t.error}`);
  }
  if (!ghToken) throw new Error("GitHub : le code a expiré, recommence");

  const res = await f(`${url}/v1/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ github_token: ghToken }) });
  const j = await res.json() as { token?: string; login?: string; installations?: string[]; error?: string };
  if (!res.ok || !j.token) throw new Error(`Cloud : ${j.error ?? res.status}`);
  (deps.store ?? keychainStore).write(j.token);
  writeCloudConfig(config, { url, clientId, login: j.login });
  return { login: j.login ?? "?", installations: j.installations ?? [] };
}

/** Both halves, for the terminal: prints the code, opens the page on a Mac, waits. */
export async function cloudLogin(config: BrainConfig, input: { url?: string; clientId?: string } = {}, deps: ClientDeps = {}): Promise<{ login: string; installations: string[] }> {
  const code = await cloudLoginStart(config, input, deps);
  (deps.say ?? console.error)(`Ouvre ${code.verificationUri} et tape le code : ${code.userCode}`);
  if (process.platform === "darwin" && !deps.fetch) spawnSync("open", [code.verificationUri]);
  return cloudLoginFinish(config, code, input, deps);
}

/** Hand the Cloud the Anthropic key from the Keychain (`brain mochi key`): the Cloud checks it, then seals it. */
export async function cloudKey(config: BrainConfig, deps: ClientDeps = {}, key = readApiKey()): Promise<void> {
  if (!key) throw new Error("pas de clé API dans le Trousseau : lance « brain mochi key »");
  await cloudCall(config, deps, "PUT", "/v1/anthropic-key", { key, language: config.language ?? "fr" });
}

/**
 * What the Cloud can run: the repo Mochis (whatever starts them), Ship Log (it writes from the
 * repository's commits) and Prod Watch. What works from what stays on the Mac — your memory, your
 * mails — stays there. Null when it can go, else why not.
 */
export function cloudReady(m: Mochi, fr = true): string | null {
  if (m.on === "after") return fr ? "ce Mochi suit un autre Mochi : la chaîne tourne sur ton Mac" : "this Mochi follows another one: the chain runs on your Mac";
  if (m.on === "pr-queue") return fr ? "PR Triage lit toute la file des PR avec gh : il tourne sur ton Mac" : "PR Triage reads the whole PR queue with gh: it runs on your Mac";
  if (m.lead) return fr ? "un chef d'équipe envoie les Mochis de ton Mac : il tourne sur ton Mac" : "a Team Lead sends the Mochis on your Mac: it runs on your Mac";
  if (m.kind === "mail") return fr ? "ce Mochi répond à tes mails : Mail est sur ton Mac" : "this Mochi answers your mails: Mail is on your Mac";
  if (m.kind === "watch") return m.urls.length ? null : (fr ? "donne-lui d'abord ses adresses" : "give it its addresses first");
  if (!m.repo) return m.kind === "brief"
    ? (fr ? "ce Mochi écrit à partir de ta mémoire, qui reste sur ton Mac" : "this Mochi writes from your memory, which stays on your Mac")
    : (fr ? "ce Mochi n'a pas de dépôt" : "this Mochi has no repository");
  return null;
}

/** The user's time zone, for the Mochis that run on a schedule. */
const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };

/** Send the Cloud the whole list of Cloud Mochis (it replaces what it had). */
async function pushMochis(config: BrainConfig, deps: ClientDeps): Promise<number> {
  const sh = deps.sh ?? realSh;
  const list = loadMochis(config).filter(m => m.cloud && !cloudReady(m)).map(m => {
    const repo = m.kind === "watch" ? "" : githubRepo(sh, m.repo!);
    if (repo === null) throw new Error(`pas de dépôt GitHub pour ${m.repo}`);
    return {
      id: m.id, name: m.name, repo, trigger: m.on, instructions: withStyle(m, (config.language ?? "fr").toLowerCase().startsWith("fr")), model: m.model, enabled: m.enabled,
      autonomous: m.level === "autonome", kind: m.kind, tools: m.tools, schedule: m.schedule, label: m.label, urls: m.urls,
      // a run's spend ceiling: a Mochi that changes files works longer
      budget_cents: m.tools === "write" ? 300 : 100,
      per_day: m.budget,
    };
  });
  const r = await cloudCall(config, deps, "PUT", "/v1/mochis", { tz: timeZone(), mochis: list });
  const refused: string[] = r.refused ?? [];
  if (refused.length) throw new Error(`l'app GitHub Coucou Cloud n'est pas installée pour ${[...new Set(refused)].join(", ")} : installe-la, puis relance « brain cloud login »`);
  if (r.over) throw new Error(`ton offre fait tourner ${r.cap} Mochis dans le Cloud au plus`);
  return r.mochis as number;
}

/** Run a Cloud Mochi now (a click in Coucou): the Cloud starts it, its result comes back like the others. */
export async function cloudRunNow(config: BrainConfig, id: string, deps: ClientDeps = {}): Promise<{ started: boolean }> {
  const r = await cloudCall(config, deps, "POST", `/v1/mochis/${encodeURIComponent(id)}/run`);
  return { started: !r.nothing };
}

/** A Cloud Mochi was changed on the Mac (its level, its instructions…): the Cloud gets the new list. Nothing when signed out. */
export async function syncCloudMochis(config: BrainConfig, deps: ClientDeps = {}): Promise<number | null> {
  if (!readCloudConfig(config)?.url || !(deps.store ?? keychainStore).read()) return null;
  return pushMochis(config, deps);
}

/** Move a Mochi to the Cloud (or back to the Mac). The Mac stops watching GitHub for it while it's there. */
export async function cloudMove(config: BrainConfig, id: string, toCloud: boolean, deps: ClientDeps = {}): Promise<number> {
  const m = loadMochi(config, id);
  if (!m) throw new Error(`Mochi introuvable : ${id}`);
  if (toCloud) { const why = cloudReady(m, (config.language ?? "fr").startsWith("fr")); if (why) throw new Error(why); }
  setCloud(config, id, toCloud);
  try {
    return await pushMochis(config, deps);
  } catch (e) {
    setCloud(config, id, !toCloud);   // the Cloud didn't take it: the Mac keeps watching
    throw e;
  }
}

export interface CloudRunRow {
  id: string; mochi_id: string; repo: string; item_type: string; item_number: number | null; item_title: string | null;
  status: string; started_at: string; finished_at?: string | null; cost_usd: number | null; turns: number | null;
  active_seconds?: number | null; text: string | null;
  proposal: string | null; proposal_state: string | null; proposal_url: string | null; error: string | null;
  /** 1: an autonomous Mochi posted (or tried to) on its own */
  auto?: number | null;
  item_url?: string | null;
  /** github, schedule, manual, watch */
  trigger?: string | null;
}

/** Where a Cloud run's item lives on GitHub, when the Cloud didn't say. */
const itemUrl = (r: CloudRunRow) => `https://github.com/${r.repo}/${r.item_type === "issue" ? "issues" : r.item_type === "ci" ? "actions/runs" : "pull"}/${r.item_number}`;

export async function cloudRuns(config: BrainConfig, deps: ClientDeps = {}, since?: string): Promise<CloudRunRow[]> {
  return (await cloudCall(config, deps, "GET", `/v1/runs${since ? `?since=${encodeURIComponent(since)}` : ""}`)).runs as CloudRunRow[];
}

export async function cloudDecide(config: BrainConfig, runId: string, apply: boolean, deps: ClientDeps = {}): Promise<{ url?: string }> {
  return cloudCall(config, deps, "POST", `/v1/runs/${encodeURIComponent(runId)}/${apply ? "apply" : "discard"}`);
}

// ── The Cloud's runs, on the Mac ──────────────────────────────────────────────

interface Pulled { runs: Record<string, { mochi: string; t: string }> }

function pulledPath(config: BrainConfig): string {
  return path.join(expandHome(config.brainPath), ".state", "cloud", "pulled.json");
}
function readPulled(config: BrainConfig): Pulled {
  try { return JSON.parse(fs.readFileSync(pulledPath(config), "utf8")) as Pulled; } catch { return { runs: {} }; }
}

const stampOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}_` +
  `${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}${String(d.getSeconds()).padStart(2, "0")}`;

/**
 * Bring the Cloud's finished runs to the Mac, written like the Mac's own runs (runs.jsonl and a
 * Markdown result): the notch announces them, Results lists them, Read opens them, and the click
 * goes back through the Cloud. A click made elsewhere (`brain cloud post`) updates the state here.
 * Run by `brain mochi due` (launchd, every 15 minutes) once signed in.
 */
export async function pullCloudRuns(config: BrainConfig, deps: ClientDeps = {}): Promise<{ added: number; updated: number }> {
  const runs = await cloudRuns(config, deps);
  const pulled = readPulled(config);
  let added = 0, updated = 0;
  for (const r of [...runs].reverse()) {
    if (r.status !== "done" && r.status !== "failed") continue;
    const known = pulled.runs[r.id];
    if (known) {
      // the click may have been made elsewhere
      const remote = r.proposal_state;
      const local = readProposalStates(config, known.mochi)[known.t]?.state;
      if (remote && remote !== "waiting" && remote !== local) {
        setProposalState(config, known.mochi, known.t, { state: remote as ProposalState["state"], ...(r.proposal_url ? { url: r.proposal_url } : {}), ...(r.auto ? { auto: true } : {}) });
        updated++;
      }
      continue;
    }
    const finished = new Date(r.finished_at ?? r.started_at);
    const t = finished.toISOString();
    const dir = mochiStateDir(config, r.mochi_id);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${stampOf(finished)}_cloud.md`);
    if (r.text) fs.writeFileSync(file, r.text + "\n", "utf8");
    // what waits for the click, or what an autonomous Mochi did (or tried) on its own
    const proposal = r.proposal && (r.proposal_state === "waiting" || r.auto) ? JSON.parse(r.proposal) : undefined;
    const auto: MochiRun["auto"] = r.auto && (r.proposal_state === "applied" || r.proposal_state === "failed")
      ? { state: r.proposal_state, ...(r.proposal_url ? { url: r.proposal_url } : {}), ...(r.proposal_state === "failed" && r.error ? { error: r.error } : {}) }
      : undefined;
    const run: MochiRun = {
      t, trigger: (["schedule", "manual", "watch"].includes(r.trigger ?? "") ? r.trigger : "github") as MochiRun["trigger"],
      status: r.status === "done" ? "ok" : "error",
      ms: Math.round((r.active_seconds ?? 0) * 1000),
      ...(r.item_number ? { item: { type: r.item_type as "pr" | "issue" | "ci", number: r.item_number, title: r.item_title ?? "", url: r.item_url ?? itemUrl(r) } } : {}),
      ...(proposal ? { proposal } : {}),
      ...(r.text ? { file } : {}),
      ...(r.error ? { error: r.error } : {}),
      ...(r.cost_usd !== null ? { usage: { costUsd: r.cost_usd, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, turns: r.turns ?? 0 } } : {}),
      cloud: r.id,
      ...(auto ? { auto } : {}),
    };
    appendRun(config, r.mochi_id, run);
    if (r.proposal && r.proposal_state && r.proposal_state !== "waiting") {
      setProposalState(config, r.mochi_id, t, { state: r.proposal_state as ProposalState["state"], ...(r.proposal_url ? { url: r.proposal_url } : {}), ...(r.auto ? { auto: true } : {}) });
    }
    pulled.runs[r.id] = { mochi: r.mochi_id, t };
    added++;
  }
  fs.mkdirSync(path.dirname(pulledPath(config)), { recursive: true });
  fs.writeFileSync(pulledPath(config), JSON.stringify(pulled), "utf8");
  return { added, updated };
}

/** The click on a run that came from the Cloud: done by the Cloud, as the Coucou Cloud app. */
export async function decideCloudRun(config: BrainConfig, id: string, t: string, apply: boolean, deps: ClientDeps = {}): Promise<ProposalState | null> {
  const run = readRuns(config, id).find(r => r.t === t && r.cloud);
  if (!run?.cloud) return null;
  try {
    const r = await cloudDecide(config, run.cloud, apply, deps);
    const st: ProposalState = apply ? { state: "applied", ...(r.url ? { url: r.url } : {}) } : { state: "discarded" };
    setProposalState(config, id, t, st);
    return st;
  } catch (e) {
    const st: ProposalState = { state: "failed", error: (e as Error).message.slice(0, 300) };
    if (apply) setProposalState(config, id, t, st);
    return st;
  }
}

// ── What the app shows ────────────────────────────────────────────────────────

export interface CloudPlan {
  id: string; monthly: number; yearly?: number; credits: number | null; mochis: number; available: boolean; currency: string;
}
export interface CloudPlanState {
  /** free, byok, comp (offered), solo, pro, max */
  plan: string; status: string | null; renews_at: string | null; cancels: boolean;
  /** Its Mochis may run in the Cloud */
  entitled: boolean;
  /** Billing is set up on this Cloud */
  billing: boolean;
}

/** Stripe, through the Cloud: the Checkout page for an offer, or the customer portal. The app opens it in the browser. */
export async function cloudBilling(config: BrainConfig, what: "checkout" | "portal", plan = "byok", deps: ClientDeps = {}): Promise<string> {
  const r = await cloudCall(config, deps, "POST", `/v1/billing/${what}`, what === "checkout" ? { plan } : {});
  if (!r.url) throw new Error("Cloud : no page");
  return r.url as string;
}

export interface CloudStatus {
  signedIn: boolean;
  login: string | null;
  url: string | null;
  installUrl: string | null;
  /** The Cloud answered (false: offline, or the token was refused) */
  reachable: boolean;
  installations: string[];
  keyInCloud: boolean;
  error?: string;
  mochis: { id: string; name: string; color: string; outfit: string; repo: string | null; on: string; enabled: boolean; cloud: boolean; ready: boolean; level: string; reason?: string }[];
  month: { runs: number; costUsd: number; waiting: number };
  /** The user's offer, from the Cloud; null when signed out or unreachable */
  plan: CloudPlanState | null;
  /** The offers, from the Cloud (public): the app shows these, not prices of its own */
  plans: CloudPlan[];
  recent: { mochi: string; name: string; color: string; outfit: string; t: string; number: number | null; title: string; costUsd: number | null; status: string; state: string | null; file: string | null; auto: boolean; url: string | null }[];
}

/** Everything the Cloud page needs, in one call (`brain cloud status --json`). Never throws. */
export async function cloudStatus(config: BrainConfig, deps: ClientDeps = {}, now = new Date()): Promise<CloudStatus> {
  const c = readCloudConfig(config);
  const signedIn = !!c && !!(deps.store ?? keychainStore).read();
  const out: CloudStatus = {
    signedIn, login: c?.login ?? null, url: c?.url ?? config.cloudUrl ?? null, installUrl: config.cloudInstallUrl ?? null,
    reachable: false, installations: [], keyInCloud: false, mochis: [], month: { runs: 0, costUsd: 0, waiting: 0 }, plan: null, plans: [], recent: [],
  };
  // the offers are public: shown even before signing in
  if (out.url) {
    try {
      const r = await (deps.fetch ?? fetch)(`${out.url.replace(/\/+$/, "")}/v1/plans`, { method: "GET" });
      if (r.ok) out.plans = ((await r.json()) as { plans?: CloudPlan[] }).plans ?? [];
    } catch { /* offline: the page says so */ }
  }
  if (signedIn) {
    try {
      const me = await cloudCall(config, deps, "GET", "/v1/me");
      out.reachable = true;
      out.installations = me.installations ?? [];
      out.keyInCloud = !!me.has_key;
      out.login = me.login ?? out.login;
      if (me.plan) out.plan = { plan: me.plan, status: me.status ?? null, renews_at: me.renews_at ?? null, cancels: !!me.cancels, entitled: me.entitled !== false, billing: !!me.billing };
    } catch (e) { out.error = (e as Error).message; }
  }
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const all: CloudStatus["recent"] = [];
  for (const m of loadMochis(config)) {
    const why = cloudReady(m, (config.language ?? "fr").startsWith("fr"));
    out.mochis.push({
      id: m.id, name: m.name, color: m.color, outfit: m.outfit, repo: m.repo ? path.basename(m.repo) : null, on: m.on,
      enabled: m.enabled, cloud: m.cloud, ready: !why, level: m.level, ...(why ? { reason: why } : {}),
    });
    const states = readProposalStates(config, m.id);
    for (const r of readRuns(config, m.id).filter(r => r.cloud)) {
      const state = r.proposal ? (states[r.t]?.state ?? "waiting") : null;
      if (Date.parse(r.t) >= monthStart) {
        out.month.runs++;
        out.month.costUsd += r.usage?.costUsd ?? 0;
      }
      if (state === "waiting") out.month.waiting++;
      all.push({ mochi: m.id, name: m.name, color: m.color, outfit: m.outfit, t: r.t, number: r.item?.number ?? null, title: r.item?.title ?? "",
        costUsd: r.usage?.costUsd ?? null, status: r.status, state, file: r.file ?? null,
        auto: !!(r.auto || states[r.t]?.auto), url: states[r.t]?.url ?? r.auto?.url ?? null });
    }
  }
  out.month.costUsd = Math.round(out.month.costUsd * 100) / 100;
  out.recent = all.sort((a, b) => b.t.localeCompare(a.t)).slice(0, 10);
  return out;
}
