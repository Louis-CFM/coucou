/**
 * What Coucou Cloud needs to run a repo Mochi on Claude Managed Agents, with nothing tied to the Mac:
 * no Node API, only fetch and strings. Used by `brain cloud try` (the Mac) and by the Cloud Worker.
 */

export const BETA = "managed-agents-2026-04-01";
export const MOUNT = "/workspace/repo";
export const FILES_BETA = "files-api-2025-04-14";
const DIFF_MAX = 60_000;

/** Files left out of a PR's diff in the prompt: big, generated, read only when needed. */
export const DIFF_SKIP = [
  "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "Cargo.lock", "Gemfile.lock", "poetry.lock",
  "Package.resolved", "*.xcstrings", "*.pbxproj", "*.snap", "*.min.js", "*.map", "*.svg",
];

/** The Mochi's model names, as Managed Agents knows them. */
export const CLOUD_MODELS: Record<string, string> = {
  haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5", opus: "claude-opus-5-5",
};

export type Api = (method: "GET" | "POST" | "DELETE", route: string, body?: unknown) => Promise<any>;

/** A tiny client for the Managed Agents endpoints: no SDK, just fetch. */
export function managedAgentsApi(key: string, base = "https://api.anthropic.com", f: typeof fetch = fetch): Api {
  return async (method, route, body) => {
    const res = await f(`${base}${route}`, {
      method,
      headers: {
        "x-api-key": key, "anthropic-version": "2023-06-01",
        // the session's files (its outputs, the pack script) also need the Files API beta
        "anthropic-beta": route.startsWith("/v1/files") ? `${BETA},${FILES_BETA}` : BETA,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new ManagedAgentsError(res.status, `Managed Agents ${method} ${route} : ${res.status} ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : null;
  };
}

export class ManagedAgentsError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

// ── The diff ──────────────────────────────────────────────────────────────────

function baseName(file: string): string {
  const i = file.lastIndexOf("/");
  return i >= 0 ? file.slice(i + 1) : file;
}

export function skippedFile(file: string): boolean {
  const name = baseName(file);
  return DIFF_SKIP.some(p => (p.startsWith("*.") ? name.endsWith(p.slice(1)) : name === p));
}

/** A unified diff without the files the Mochi doesn't need to read (lockfiles, generated files…). */
export function filterDiff(diff: string): string {
  return diff.split(/(?=^diff --git )/m).filter(b => {
    const m = /^diff --git a\/(\S+) b\/(\S+)/.exec(b);
    return !m || !skippedFile(m[2]!);
  }).join("");
}

/** The diff section of the prompt, from GitHub's patch (no local copy needed). */
export function diffSection(files: string[], diff: string, base: string): string {
  const kept = filterDiff(diff);
  const cut = kept.length > DIFF_MAX ? `${kept.slice(0, DIFF_MAX)}\n… (diff coupé : lis la suite avec git diff dans le dépôt)` : kept;
  return [
    `Calculé contre ${base}. Pars de lui : ne le recalcule pas, et n'ouvre un fichier que pour le contexte qu'il te faut, sans parcourir tout le dépôt. Les fichiers générés (lockfiles, traductions, projet Xcode) ne sont pas dans le diff : la liste dit s'ils ont changé.`,
    "Fichiers modifiés :\n" + files.map(f => `- ${f}`).join("\n"),
    "```diff\n" + cut.replace(/```/g, "ˋˋˋ") + "\n```",
  ].join("\n\n");
}

/** Where the Mochi stands in the sandbox, told at the end of its prompt. */
export function whereSection(sha?: string, pr?: number): string {
  return [
    "# Où tu es",
    `- Le dépôt est dans ${MOUNT}.` + (sha && pr
      ? ` Il devrait être sur le commit ${sha.slice(0, 12)} de la PR. Vérifie avec git rev-parse HEAD ; sinon : git fetch origin pull/${pr}/head && git checkout FETCH_HEAD.`
      : sha ? ` Il est sur le commit ${sha.slice(0, 12)}.` : ""),
    "- Tu tournes dans un environnement neuf : les outils ne sont pas tous installés. Ce qui manque pour lancer les tests, dis-le en une ligne plutôt que de l'installer longuement.",
  ].join("\n");
}

// ── What is created ───────────────────────────────────────────────────────────

/** A Mochi as an agent: tools always allowed (it works alone), no web search or fetch. */
export function agentParams(name: string, model: string, system: string) {
  return {
    name, model: CLOUD_MODELS[model] ?? model, system,
    tools: [{
      type: "agent_toolset_20260401",
      default_config: { permission_policy: { type: "always_allow" } },
      configs: [{ name: "web_search", enabled: false }, { name: "web_fetch", enabled: false }],
    }],
    metadata: { app: "coucou" },
  };
}

/** The sandbox: package registries and GitHub, nothing else. */
export function environmentParams() {
  return {
    name: "coucou-mochis",
    config: { type: "cloud", networking: { type: "limited", allow_package_managers: true, allowed_hosts: ["github.com", "codeload.github.com"] } },
    metadata: { app: "coucou" },
  };
}

export function sessionParams(input: {
  agentId: string; environmentId: string; title: string; repo: string; sha?: string; token?: string;
  prompt: string; budgetCents: number; metadata?: Record<string, string>;
  /** Files uploaded once to the user's organization, mounted under /mnt/session/uploads */
  files?: { fileId: string; mountPath: string }[];
}) {
  return {
    agent: input.agentId,
    environment_id: input.environmentId,
    title: input.title,
    budget: { type: "limit", max_list_cost: { amount: String(input.budgetCents), currency: "USD" } },
    resources: [{
      type: "github_repository", url: `https://github.com/${input.repo}`, mount_path: MOUNT,
      ...(input.sha ? { checkout: { type: "commit", sha: input.sha } } : {}),
      ...(input.token ? { authorization_token: input.token } : {}),
    }, ...(input.files ?? []).map(f => ({ type: "file", file_id: f.fileId, mount_path: f.mountPath }))],
    initial_events: [{ type: "user.message", content: [{ type: "text", text: input.prompt }] }],
    metadata: { app: "coucou", ...(input.metadata ?? {}) },
  };
}

// ── What comes back ───────────────────────────────────────────────────────────

export interface SessionResult {
  status: string;
  stopReason: string | null;
  text: string;
  costUsd: number | null;
  activeSeconds: number | null;
  durationSeconds: number | null;
  turns: number;
  tools: string[];
}

/** A session is done when it no longer runs: idle (finished, budget reached…) or terminated. */
export function isDone(status: string): boolean {
  return status === "idle" || status === "terminated";
}

/** Every event of a session, oldest first. */
export async function allEvents(api: Api, sessionId: string): Promise<any[]> {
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
export function summarize(session: any, events: any[]): SessionResult {
  const last = events.filter(e => e.type === "agent.message").at(-1);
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

/** A report a Mochi can propose: its sections (## …), or at least a real text, not a line about a command. */
export function looksLikeReport(text: string): boolean {
  return /^#{1,3}\s+\S/m.test(text) || text.trim().length >= 400;
}

/** Everything but the notes for the user ("## Notes pour moi" / "## Notes for me" to the next section): what may be posted. */
export function withoutNotes(text: string): string {
  return text
    // the notes run to the next title, the "Closes #…" line, the footer, or the end
    .replace(/^#{1,3}\s*Notes (pour moi|for me)\s*$[\s\S]*?(?=^#{1,3}\s|^Closes #\d|^---\s*\nPrepared by|(?![\s\S]))/gim, "")
    // a rule left with nothing after it before "Closes", or at the end
    .replace(/\n\s*---\s*\n\s*(?=Closes #\d)/g, "\n\n")
    .replace(/(\n\s*---\s*)+$/, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}


/** Issue Triage writes "## Reply to post" then its notes: only the reply is posted. */
export function replyPart(summary: string): string {
  const m = /^##\s*(Réponse à poster|Reply to post)\s*\n([\s\S]*?)(?=^##\s|$(?![\s\S]))/im.exec(summary);
  return (m ? m[2]! : summary).trim();
}

// ── A Mochi that changes files: what it changed, brought out of the sandbox ─────────────────────

/** Where the pack script is mounted in the sandbox (a file uploaded once to the user's organization). */
export const PACK_MOUNT = "/coucou-pack.py";
export const PACK_PATH = "/mnt/session/uploads/coucou-pack.py";
export const PACK_VERSION = "pack:v1";

/**
 * Run after the Mochi's report: every file that differs from the commit it started on, whole
 * (base64, so binaries too), or null when it was deleted. Written to the session's outputs, where
 * the Cloud downloads it. Nothing is committed or pushed from the sandbox.
 */
export const PACK_SCRIPT = `import base64, json, os, stat, subprocess, sys
base = sys.argv[1]
os.chdir("${MOUNT}")
git = ["git", "-c", "safe.directory=*"]
subprocess.run(git + ["add", "-A"], check=True)
out = subprocess.run(git + ["diff", "--cached", "--name-only", "-z", "--no-renames", base], check=True, capture_output=True).stdout
files = {}
for raw in out.split(b"\\0"):
    if not raw:
        continue
    p = raw.decode()
    if os.path.islink(p):
        files[p] = {"mode": "120000", "b64": base64.b64encode(os.readlink(p).encode()).decode()}
    elif os.path.isfile(p):
        mode = "100755" if os.stat(p).st_mode & stat.S_IXUSR else "100644"
        with open(p, "rb") as f:
            files[p] = {"mode": mode, "b64": base64.b64encode(f.read()).decode()}
    else:
        files[p] = None
os.makedirs("/mnt/session/outputs", exist_ok=True)
with open("/mnt/session/outputs/changes.json", "w") as f:
    json.dump({"base": base, "files": files}, f)
print(len(files), "file(s)")
`;

/** What the Cloud asks once the report is written: run the pack script, nothing else. */
export function packMessage(baseSha: string): string {
  return `Ton compte rendu est enregistré. Dernière étape, sans rien changer d'autre : lance exactement cette commande, puis réponds seulement « ok ».\n\npython3 ${PACK_PATH} ${baseSha}`;
}

export interface Changes { base: string; files: Record<string, { mode: string; b64: string } | null> }

/** changes.json, checked: only relative paths inside the repository, a known mode. */
export function readChanges(raw: unknown): Changes | null {
  const c = raw as Changes;
  if (!c || typeof c !== "object" || typeof c.base !== "string" || !c.files || typeof c.files !== "object") return null;
  const files: Changes["files"] = {};
  for (const [p, f] of Object.entries(c.files)) {
    if (!p || p.startsWith("/") || p.split("/").some(x => x === ".." || x === ".git" || x === "")) return null;
    if (f !== null && (typeof f?.b64 !== "string" || !["100644", "100755", "120000"].includes(f.mode))) return null;
    files[p] = f;
  }
  return { base: c.base, files };
}

// ── Schedules, in the user's time zone ──────────────────────────────────────────────────────────

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** "daily 08:30", "weekdays 08:30", "weekly mon 03:00" (the Mac's own format); anything else: none. */
export function parseCloudSchedule(s: string): { days: "daily" | "weekdays" | "weekly"; dow?: number; h: number; min: number } | null {
  const m = /^\s*(daily|weekdays|weekly\s+(sun|mon|tue|wed|thu|fri|sat))\s+(\d{1,2}):(\d{2})\s*$/i.exec(s ?? "");
  if (!m) return null;
  const h = Number(m[3]), min = Number(m[4]);
  if (h > 23 || min > 59) return null;
  if (m[2]) return { days: "weekly", dow: DAYS.indexOf(m[2].toLowerCase()), h, min };
  return { days: m[1]!.toLowerCase() as "daily" | "weekdays", h, min };
}

/** The date, weekday, hour and minute where the user lives. */
export function localParts(at: Date, tz: string): { date: string; dow: number; h: number; min: number } {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  } catch {
    return localParts(at, "UTC");
  }
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, dow: DAYS.indexOf(get("weekday").toLowerCase().slice(0, 3)), h: Number(get("hour")), min: Number(get("minute")) };
}

/** Today's slot if it has come (the user's local date, to run it once), else null. */
export function dueSlot(schedule: string, tz: string, at: Date): string | null {
  const s = parseCloudSchedule(schedule);
  if (!s) return null;
  const l = localParts(at, tz);
  const day = s.days === "daily" || (s.days === "weekly" ? l.dow === s.dow : l.dow !== 0 && l.dow !== 6);
  return day && l.h * 60 + l.min >= s.h * 60 + s.min ? l.date : null;
}

// ── Prod Watch ──────────────────────────────────────────────────────────────────────────────────

export interface UrlCheck { url: string; ok: boolean; status?: number; ms: number; error?: string }

/** What went down, what came back since the last look; null when nothing changed. */
export function watchChanges(prev: Record<string, boolean>, checks: UrlCheck[], fr: boolean): { report: string | null; state: Record<string, boolean> } {
  const down = checks.filter(c => !c.ok && prev[c.url] !== false);
  const back = checks.filter(c => c.ok && prev[c.url] === false);
  const state = Object.fromEntries(checks.map(c => [c.url, c.ok]));
  if (!down.length && !back.length) return { report: null, state };
  const why = (c: UrlCheck) => c.status ? `HTTP ${c.status}` : c.error ?? "?";
  const lines: string[] = [];
  if (down.length) lines.push(fr ? "## En panne" : "## Down", ...down.map(c => `- ${c.url} — ${why(c)}`));
  if (back.length) lines.push(fr ? "## Revenu" : "## Back up", ...back.map(c => `- ${c.url} — HTTP ${c.status} ${fr ? "en" : "in"} ${c.ms} ms`));
  return { report: lines.join("\n"), state };
}
