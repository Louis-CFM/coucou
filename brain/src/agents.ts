/**
 * Mochis that act: the repo Mochis (Night Shift, CI Fixer, PR Reviewer…) and Prod Watch.
 *
 * A repo Mochi works in its own copy of the repository (a git worktree under .state/mochis/<id>/wt),
 * on a branch named mochi/<id>/<stamp>. It may read, edit and run the project's commands there, but
 * it has no network tools, no `gh`, no `git push`: nothing leaves the Mac while it works. What it
 * made becomes a proposal (open a draft PR, post a review, post a reply on an issue) that waits for
 * a click in Coucou; only `brain mochi apply` then pushes or posts, with the user's own `gh` login.
 *
 * GitHub is read through the `gh` CLI the user is already signed in to. A Mochi that watches new
 * issues, PRs or failed CI runs remembers what it has seen in .state/mochis/<id>/seen.json; the
 * first look only records what is already there, so turning a Mochi on doesn't triage the backlog.
 */
import { claudeCommand, claudeError, envelopeFailed } from "./claude-cli.js";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { BrainConfig } from "./config.js";
import { expandHome } from "./utils.js";
import { maskSecrets } from "./mask.js";
import { searchFts } from "./fts.js";
import { buildRepoPrompt, languageRule as languageRuleFor } from "./prompt-core.js";
import { DIFF_SKIP, looksLikeReport, replyPart, withoutNotes } from "./cloud-core.js";
export { DIFF_SKIP, looksLikeReport, replyPart, withoutNotes };

// ── Shell (injected in tests) ─────────────────────────────────────────────────

export interface ShResult { status: number | null; stdout: string; stderr: string }
export type Sh = (cmd: string, args: string[], opts?: { cwd?: string; input?: string; timeout?: number; env?: NodeJS.ProcessEnv }) => ShResult;

export const realSh: Sh = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd, input: opts.input, timeout: opts.timeout ?? 120_000, encoding: "utf8",
    maxBuffer: 40 * 1024 * 1024, env: opts.env ?? process.env,
  });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? "", stderr: r.error ? r.error.message : r.stderr ?? "" };
};

const ok = (r: ShResult) => r.status === 0;

// ── Work items ────────────────────────────────────────────────────────────────

export interface WorkItem {
  /** issue, pr, ci, none (a scheduled or manual run with no outside input) */
  type: "issue" | "pr" | "ci" | "none";
  key: string;            // what `seen` remembers
  number?: number;
  title: string;
  url?: string;
  body?: string;          // issue / PR text, CI log
  headRef?: string;       // PR: the commit to check out
}

export type Proposal =
  | { type: "pr"; branch: string; base: string; title: string; body: string }
  | { type: "review"; pr: number; body: string }
  | { type: "issue-comment"; issue: number; body: string }
  /** PR Triage: close these pull requests, each with its own comment (duplicates, out of scope) */
  | { type: "close"; prs: { number: number; title: string; comment: string }[]; body: string };

export interface ProposalState {
  state: "waiting" | "applied" | "discarded" | "failed"; url?: string; error?: string; at?: string;
  /** Done by an autonomous Mochi on its own, not by a click */
  auto?: boolean;
}

function stateDir(config: BrainConfig, id: string): string {
  return path.join(expandHome(config.brainPath), ".state", "mochis", id);
}

interface Seen { primed: boolean; keys: string[] }

export function readSeen(config: BrainConfig, id: string): Seen {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(stateDir(config, id), "seen.json"), "utf8")) as Seen;
    return { primed: !!s.primed, keys: Array.isArray(s.keys) ? s.keys : [] };
  } catch {
    return { primed: false, keys: [] };
  }
}

export function writeSeen(config: BrainConfig, id: string, seen: Seen): void {
  const dir = stateDir(config, id);
  fs.mkdirSync(dir, { recursive: true });
  // keep the last 500 keys: plenty for the open issues and PRs of one repo
  fs.writeFileSync(path.join(dir, "seen.json"), JSON.stringify({ primed: seen.primed, keys: seen.keys.slice(-500) }), "utf8");
}

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + "\n…" : s);
const tail = (s: string, n: number) => (s.length > n ? "…\n" + s.slice(-n) : s);

/** GitHub could not be asked (gh missing, signed out, the repository not found…): the run says so. */
export class GitHubError extends Error {}

/**
 * The GitHub repository of a local clone, "owner/name", from its origin remote (else the first remote on github.com).
 * Every gh call names it with -R: gh refuses to guess between several remotes when it isn't run from a terminal.
 */
export function githubRepo(sh: Sh, repo: string): string | null {
  const r = sh("git", ["remote", "-v"], { cwd: repo, timeout: 15_000 });
  if (!ok(r)) return null;
  const lines = r.stdout.split("\n").map(l => l.trim().split(/\s+/)).filter(l => l.length >= 2);
  const slug = (url: string) => /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url);
  const pick = lines.find(l => l[0] === "origin" && slug(l[1]!)) ?? lines.find(l => slug(l[1]!));
  if (!pick) return null;
  const m = slug(pick[1]!)!;
  return `${m[1]}/${m[2]}`;
}

/** What `brain mochi add` checks before a Mochi gets a repository: an error message, or null when it is fine. */
export function checkRepo(repo: string, fr: boolean, sh: Sh = realSh): string | null {
  if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) return fr ? `dossier introuvable : ${repo}` : `no such folder: ${repo}`;
  const top = sh("git", ["rev-parse", "--show-toplevel"], { cwd: repo, timeout: 15_000 });
  if (!ok(top)) return fr ? `ce n'est pas un dépôt git : ${repo}` : `not a git repository: ${repo}`;
  if (!githubRepo(sh, repo)) return fr ? `ce dépôt n'a pas de remote GitHub : ${repo}` : `this repository has no GitHub remote: ${repo}`;
  return null;
}

/** gh on the repository of [repo], or a GitHubError with what gh said. */
export function gh(sh: Sh, repo: string, args: string[], opts: { input?: string; timeout?: number } = {}): ShResult {
  const slug = githubRepo(sh, repo);
  return sh("gh", slug ? [...args, "-R", slug] : args, { cwd: repo, input: opts.input, timeout: opts.timeout ?? 60_000 });
}

export function ghJson<T>(sh: Sh, repo: string, args: string[], opts: { timeout?: number } = {}): T {
  let r = gh(sh, repo, args, opts);
  // gh still waiting when the time ran out (a slow GitHub, a hiccup on the network): once more.
  if (r.status === null && /ETIMEDOUT/.test(r.stderr)) r = gh(sh, repo, args, opts);
  if (!ok(r)) throw new GitHubError(`GitHub : ${(r.stderr || r.stdout).trim().split("\n")[0]!.slice(0, 240) || "gh a échoué"}`);
  try { return JSON.parse(r.stdout) as T; } catch { throw new GitHubError("GitHub : réponse illisible de gh"); }
}

export function defaultBranch(sh: Sh, repo: string): string {
  const r = sh("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { cwd: repo });
  const b = r.stdout.trim().replace(/^origin\//, "");
  return ok(r) && b ? b : "main";
}

/**
 * The next thing a GitHub-triggered Mochi should work on, or null. `on` is its trigger.
 * The first call for a Mochi that watches new things only records what exists.
 */
export function nextItem(config: BrainConfig, id: string, on: string, repo: string, label: string, sh: Sh = realSh, prime = true): WorkItem | null {
  const seen = readSeen(config, id);
  const has = (k: string) => seen.keys.includes(k);
  let items: WorkItem[] = [];

  if (on === "issue-label") {
    const list = ghJson<{ number: number; title: string; body: string; url: string }[]>(sh, repo,
      ["issue", "list", "--state", "open", "--label", label, "--json", "number,title,body,url", "--limit", "20"]);
    items = list.sort((a, b) => a.number - b.number)
      .map(i => ({ type: "issue" as const, key: `issue#${i.number}`, number: i.number, title: i.title, url: i.url, body: i.body }));
  } else if (on === "issue-opened") {
    const list = ghJson<{ number: number; title: string; body: string; url: string }[]>(sh, repo,
      ["issue", "list", "--state", "open", "--json", "number,title,body,url", "--limit", "30"]);
    items = list.sort((a, b) => a.number - b.number)
      .map(i => ({ type: "issue" as const, key: `issue#${i.number}`, number: i.number, title: i.title, url: i.url, body: i.body }));
  } else if (on === "pr-opened") {
    const list = ghJson<{ number: number; title: string; body: string; url: string; headRefOid: string; headRefName: string; isDraft: boolean }[]>(sh, repo,
      ["pr", "list", "--state", "open", "--json", "number,title,body,url,headRefOid,headRefName,isDraft", "--limit", "30"]);
    // drafts aren't ready, and a Mochi doesn't review the PRs the Mochis opened
    items = list.filter(p => !p.isDraft && !(p.headRefName ?? "").startsWith("mochi/")).sort((a, b) => a.number - b.number)
      .map(p => ({ type: "pr" as const, key: `pr#${p.number}@${p.headRefOid}`, number: p.number, title: p.title, url: p.url, body: p.body, headRef: `refs/pull/${p.number}/head` }));
  } else if (on === "ci-failed") {
    const branch = defaultBranch(sh, repo);
    const list = ghJson<{ databaseId: number; workflowName: string; headSha: string; url: string; displayTitle: string }[]>(sh, repo,
      ["run", "list", "--branch", branch, "--status", "failure", "--json", "databaseId,workflowName,headSha,url,displayTitle", "--limit", "5"]);
    items = list.slice(0, 1).map(r => ({ type: "ci" as const, key: `ci#${r.databaseId}`, number: r.databaseId, title: `${r.workflowName}: ${r.displayTitle}`, url: r.url, headRef: r.headSha }));
  } else {
    return null;
  }

  // a Mochi that waits for NEW things first takes note of what is already there
  if (prime && !seen.primed && on !== "issue-label") {
    writeSeen(config, id, { primed: true, keys: [...seen.keys, ...items.map(i => i.key)] });
    return null;
  }
  if (!seen.primed) writeSeen(config, id, { ...seen, primed: true });
  const next = items.find(i => !has(i.key)) ?? null;
  if (next?.type === "ci") {
    const log = gh(sh, repo, ["run", "view", String(next.number), "--log-failed"], { timeout: 90_000 });
    next.body = tail(log.stdout, 14_000) || "(journal indisponible)";
  }
  return next;
}

export function markSeen(config: BrainConfig, id: string, key: string): void {
  const s = readSeen(config, id);
  if (!s.keys.includes(key)) writeSeen(config, id, { primed: true, keys: [...s.keys, key] });
}

// ── The run in a copy of the repository ───────────────────────────────────────

export interface RepoRunInput {
  config: BrainConfig;
  id: string;
  name: string;
  repo: string;
  instructions: string;
  tools: "write" | "read";
  model: string;
  item: WorkItem;
  stamp: string;
  system: string;
  env: NodeJS.ProcessEnv;
  sh?: Sh;
}

export interface RepoRunOutput { summary: string; proposal: Proposal | null; changed: boolean; usage?: RunUsage }

/**
 * What a run cost, from Claude Code's JSON answer: tokens by kind and its price in USD at API rates
 * (on a Claude subscription nothing is billed, but the number says what the run weighs). Summed when
 * a run asks Claude Code more than once.
 */
export interface RunUsage { costUsd: number; input: number; cacheWrite: number; cacheRead: number; output: number; turns: number }

export function usageOf(json: unknown): RunUsage | undefined {
  if (!json || typeof json !== "object") return undefined;
  const j = json as { total_cost_usd?: unknown; num_turns?: unknown; usage?: Record<string, unknown> };
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  if (j.total_cost_usd === undefined && !j.usage) return undefined;
  const u = j.usage ?? {};
  return {
    costUsd: n(j.total_cost_usd), input: n(u.input_tokens), cacheWrite: n(u.cache_creation_input_tokens),
    cacheRead: n(u.cache_read_input_tokens), output: n(u.output_tokens), turns: n(j.num_turns),
  };
}

export function addUsage(a: RunUsage | undefined, b: RunUsage | undefined): RunUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    costUsd: a.costUsd + b.costUsd, input: a.input + b.input, cacheWrite: a.cacheWrite + b.cacheWrite,
    cacheRead: a.cacheRead + b.cacheRead, output: a.output + b.output, turns: a.turns + b.turns,
  };
}

/**
 * How far a run may go. A review only reads and runs tests: 25 turns and 20 minutes are plenty, and
 * past that it was going in circles (the same test suite twice, a toolchain that isn't there). A Mochi
 * that writes code gets more room. Out of turns, it is asked for its report with what it has.
 */
export function turnLimit(tools: "write" | "read"): number { return tools === "write" ? 80 : 25; }
export function timeLimitMs(tools: "write" | "read"): number { return (tools === "write" ? 60 : 20) * 60_000; }

/** What the repo Mochi may use: no network, no gh, no push. */
export function toolFlags(tools: "write" | "read"): string[] {
  const allowed = tools === "write" ? "Read,Edit,Write,Glob,Grep,Bash" : "Read,Glob,Grep,Bash";
  const denied = [
    "WebFetch", "WebSearch", "Bash(git push:*)", "Bash(gh:*)", "Bash(curl:*)", "Bash(wget:*)",
    "Bash(ssh:*)", "Bash(scp:*)", "Bash(npm publish:*)", "Bash(git remote:*)",
  ];
  return [
    "--permission-mode", tools === "write" ? "acceptEdits" : "default",
    "--allowedTools", allowed,
    "--disallowedTools", denied.join(","),
    "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
  ];
}

function relatedMemory(config: BrainConfig, item: WorkItem): string {
  try {
    const hits = searchFts(config, `${item.title} ${(item.body ?? "").slice(0, 400)}`, { limit: 10, threshold: -0.1, excludeMesures: true });
    if (!hits.length) return "- rien";
    return hits.map(r => `- [${r.sourceProject.replace(/^proj_/, "")}] [${r.kind}] ${r.texte.replace(/\s+/g, " ").slice(0, 240)}`).join("\n");
  } catch {
    return "- rien";
  }
}

/** Files left out of a PR's diff in the prompt: big, generated, read only when needed. */
const DIFF_MAX = 60_000;

/**
 * A PR's diff against its base, for the prompt: the list of the files it touches, then the diff
 * without the generated files, cut at about 15k tokens. Given at the start, it spares the Mochi the
 * turns it spent fetching the diff and the files piece by piece. Empty when git can't tell.
 */
export function prDiff(sh: Sh, wt: string, base: string): string {
  const mb = sh("git", ["merge-base", `origin/${base}`, "HEAD"], { cwd: wt }).stdout.trim();
  if (!/^[0-9a-f]{7,64}$/.test(mb)) return "";
  const stat = sh("git", ["diff", "--stat=120", mb, "HEAD"], { cwd: wt }).stdout.replace(/\s+$/, "");
  const diff = sh("git", ["diff", "--no-color", "-U3", mb, "HEAD", "--", ".", ...DIFF_SKIP.map(f => `:(exclude,glob)**/${f}`)], { cwd: wt }).stdout;
  if (!stat && !diff.trim()) return "";
  const cutDiff = diff.length > DIFF_MAX
    ? `${diff.slice(0, DIFF_MAX)}\n… (diff coupé : lis la suite avec git diff ${mb.slice(0, 10)} HEAD -- <fichier>)`
    : diff;
  return [
    `Calculé contre ${base} (merge-base ${mb.slice(0, 10)}). Pars de lui : ne le recalcule pas avec git, et n'ouvre un fichier que pour le contexte qu'il te faut, sans parcourir tout le dépôt. Les fichiers générés (lockfiles, traductions, projet Xcode) ne sont pas dans le diff : la liste dit s'ils ont changé.`,
    "```\n" + stat + "\n```",
    "```diff\n" + cutDiff.replace(/```/g, "ˋˋˋ") + "\n```",
  ].join("\n\n");
}

export function repoPrompt(config: BrainConfig, input: Pick<RepoRunInput, "instructions" | "item"> & { diff?: string }): string {
  return buildRepoPrompt({ ...input, memory: relatedMemory(config, input.item), language: config.language });
}

export function languageRule(config: BrainConfig): string {
  return languageRuleFor(config.language);
}

/** A run that failed after Claude Code worked: the error, and what it cost. */
export class UsageError extends Error {
  constructor(readonly usage: RunUsage | undefined, message: string) { super(message); }
}


const REPORT_AGAIN = [
  "Ton dernier message n'est pas le compte rendu demandé, et c'est lui qui serait publié.",
  "Écris maintenant le compte rendu complet, avec ses sections, exactement comme les instructions le demandent :",
  "tout le texte, rien d'autre, sans renvoyer à « plus haut ». Ne lance plus rien.",
].join(" ");

/** Make the copy, let Claude Code work in it, commit what changed, and turn it into a proposal. */
export function runInRepo(input: RepoRunInput): RepoRunOutput {
  const sh = input.sh ?? realSh;
  const { repo, item, stamp } = input;
  if (!fs.existsSync(path.join(repo, ".git")) && !ok(sh("git", ["rev-parse", "--git-dir"], { cwd: repo }))) {
    throw new Error(`pas un dépôt git : ${repo}`);
  }
  const base = defaultBranch(sh, repo);
  sh("git", ["fetch", "origin", "--quiet"], { cwd: repo, timeout: 120_000 });
  let start = `origin/${base}`;
  if (item.type === "pr" && item.number) {
    const f = sh("git", ["fetch", "origin", `pull/${item.number}/head`, "--quiet"], { cwd: repo, timeout: 120_000 });
    if (ok(f)) start = "FETCH_HEAD";
  } else if (item.type === "ci" && item.headRef) {
    start = item.headRef;
  }
  const branch = `mochi/${input.id}/${stamp}`;
  const wt = path.join(stateDir(input.config, input.id), "wt", stamp);
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  const add = sh("git", ["worktree", "add", "-b", branch, wt, start], { cwd: repo });
  if (!ok(add)) throw new Error(`git worktree : ${add.stderr.trim().slice(0, 300)}`);
  let keepBranch = false;

  let usage: RunUsage | undefined;
  try {
    const ask = (prompt: string, resume?: string, maxTurns = turnLimit(input.tools)) => {
      const claude = claudeCommand(input.env ?? process.env);
      const r = sh(claude.cmd, [...claude.args,
        "--print", "--output-format", "json", "--model", input.model,
        ...(resume ? ["--resume", resume] : []),
        "--max-turns", String(maxTurns),
        "--append-system-prompt", input.system,
        ...toolFlags(input.tools),
      ], { cwd: wt, input: prompt, timeout: timeLimitMs(input.tools), env: input.env });
      let j: { result?: unknown; session_id?: unknown; subtype?: unknown } | null = null;
      try { j = JSON.parse(r.stdout); } catch { /* below */ }
      // Out of turns is not a failure: the session is kept, and the report is asked for once more.
      const outOfTurns = j?.subtype === "error_max_turns";
      if ((r.status !== 0 || envelopeFailed(j)) && !outOfTurns) throw claudeError(r.status, r.stdout, r.stderr, (input.config.language ?? "fr").toLowerCase().startsWith("fr"));
      if (!j) return { text: r.stdout.trim(), session: undefined };
      usage = addUsage(usage, usageOf(j));
      return { text: outOfTurns ? "" : String(j.result ?? "").trim(), session: typeof j.session_id === "string" ? j.session_id : undefined };
    };
    const diff = item.type === "pr" ? prDiff(sh, wt, base) : "";
    let { text: summary, session } = ask(repoPrompt(input.config, { ...input, diff }));
    // Its last message is what gets posted. When that isn't the report (a line about a command that
    // finished in the background, say), it is asked for the whole report once more; then it gives up.
    if (!looksLikeReport(summary) && session) summary = ask(REPORT_AGAIN, session, 3).text;
    if (!looksLikeReport(summary)) {
      throw new UsageError(usage, `pas de compte rendu complet, rien n'est proposé : « ${summary.replace(/\s+/g, " ").slice(0, 120)} »`);
    }

    let changed = false;
    if (input.tools === "write") {
      sh("git", ["add", "-A"], { cwd: wt });
      changed = !ok(sh("git", ["diff", "--cached", "--quiet"], { cwd: wt }));
      if (changed) {
        const title = item.type === "issue" ? `${item.title} (#${item.number})` : item.type === "ci" ? `Fix CI: ${item.title}` : `${input.name}`;
        const c = sh("git", ["commit", "-m", `${title}\n\nPrepared by the ${input.name} Mochi (Coucou).`], { cwd: wt });
        if (!ok(c)) throw new Error(`git commit : ${c.stderr.trim().slice(0, 300)}`);
      }
    }

    let proposal: Proposal | null = null;
    if (item.type === "pr" && item.number) proposal = { type: "review", pr: item.number, body: withoutNotes(summary) };
    else if (input.tools === "read" && item.type === "issue" && item.number) {
      proposal = { type: "issue-comment", issue: item.number, body: replyPart(summary) };
    } else if (changed) {
      const title = item.type === "issue" ? item.title : item.type === "ci" ? `Fix CI: ${item.title}` : `${input.name}: ${new Date().toISOString().slice(0, 10)}`;
      const closes = item.type === "issue" && item.number ? `\n\nCloses #${item.number}` : "";
      proposal = { type: "pr", branch, base, title, body: `${withoutNotes(summary)}${closes}\n\n---\nPrepared by the ${input.name} Mochi in Coucou, reviewed before opening.` };
    }
    keepBranch = proposal?.type === "pr";
    return { summary, proposal, changed, usage };
  } catch (e) {
    // what a failed run cost still counts
    if (e instanceof UsageError || !usage) throw e;
    throw new UsageError(usage, (e as Error).message);
  } finally {
    // the copy goes; the branch stays only when it carries a PR to open (a review or a failed run leaves none)
    sh("git", ["worktree", "remove", "--force", wt], { cwd: repo });
    fs.rmSync(wt, { recursive: true, force: true });
    if (!keepBranch) sh("git", ["branch", "-D", branch], { cwd: repo });
  }
}


// ── Proposals: what waits for the click ───────────────────────────────────────

function proposalsFile(config: BrainConfig, id: string) { return path.join(stateDir(config, id), "proposals.json"); }

export function readProposalStates(config: BrainConfig, id: string): Record<string, ProposalState> {
  try { return JSON.parse(fs.readFileSync(proposalsFile(config, id), "utf8")) as Record<string, ProposalState>; } catch { return {}; }
}

export function setProposalState(config: BrainConfig, id: string, runT: string, st: ProposalState): void {
  const all = readProposalStates(config, id);
  all[runT] = { ...st, at: new Date().toISOString() };
  fs.mkdirSync(stateDir(config, id), { recursive: true });
  fs.writeFileSync(proposalsFile(config, id), JSON.stringify(all, null, 1), "utf8");
}

/** The click: push and open the draft PR, or post the review or the reply. */
export function applyProposal(repo: string, p: Proposal, sh: Sh = realSh): { url?: string } {
  p = { ...p, body: withoutNotes(p.body) } as Proposal;
  if (p.type === "review" && !looksLikeReport(p.body)) {
    throw new Error("cette review n'est pas un compte rendu complet : abandonne-la");
  }
  if (p.type === "pr") {
    const push = sh("git", ["push", "-u", "origin", p.branch], { cwd: repo, timeout: 180_000 });
    if (!ok(push)) throw new Error(`git push : ${push.stderr.trim().slice(0, 300)}`);
    const pr = gh(sh, repo, ["pr", "create", "--draft", "--base", p.base, "--head", p.branch, "--title", p.title, "--body-file", "-"], { input: p.body, timeout: 120_000 });
    if (!ok(pr)) throw new Error(`gh pr create : ${pr.stderr.trim().slice(0, 300)}`);
    return { url: pr.stdout.trim().split("\n").pop() };
  }
  if (p.type === "review") {
    const r = gh(sh, repo, ["pr", "review", String(p.pr), "--comment", "--body-file", "-"], { input: p.body, timeout: 120_000 });
    if (!ok(r)) throw new Error(`gh pr review : ${r.stderr.trim().slice(0, 300)}`);
    return {};
  }
  if (p.type === "close") {
    // one click closes the list it showed, each with its comment; one that fails doesn't stop the others
    const failed: string[] = [];
    for (const pr of p.prs) {
      const r = gh(sh, repo, ["pr", "close", String(pr.number), "--comment", pr.comment], { timeout: 60_000 });
      if (!ok(r)) failed.push(`#${pr.number}`);
    }
    if (failed.length === p.prs.length) throw new Error(`gh pr close : ${failed.join(", ")}`);
    return {};
  }
  const r = gh(sh, repo, ["issue", "comment", String(p.issue), "--body-file", "-"], { input: p.body, timeout: 120_000 });
  if (!ok(r)) throw new Error(`gh issue comment : ${r.stderr.trim().slice(0, 300)}`);
  return { url: r.stdout.trim().split("\n").pop() };
}

/** Not wanted: the branch goes away, nothing was ever pushed. */
export function discardProposal(repo: string, p: Proposal, sh: Sh = realSh): void {
  if (p.type === "pr") sh("git", ["branch", "-D", p.branch], { cwd: repo });
}

// ── Prod Watch ────────────────────────────────────────────────────────────────

export interface WatchCheck { url: string; ok: boolean; status?: number; ms: number; error?: string }
export type Fetcher = (url: string, timeoutMs: number) => Promise<{ status: number }>;

export const realFetch: Fetcher = async (url, timeoutMs) => {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: "GET", redirect: "follow", signal: ctl.signal, headers: { "user-agent": "Coucou Prod Watch" } });
    return { status: r.status };
  } finally {
    clearTimeout(t);
  }
};

export async function checkUrls(urls: string[], fetcher: Fetcher = realFetch): Promise<WatchCheck[]> {
  return Promise.all(urls.map(async url => {
    const t0 = Date.now();
    try {
      const r = await fetcher(url, 15_000);
      return { url, ok: r.status >= 200 && r.status < 400, status: r.status, ms: Date.now() - t0 };
    } catch (e) {
      return { url, ok: false, ms: Date.now() - t0, error: (e as Error).name === "AbortError" ? "timeout" : (e as Error).message.slice(0, 120) };
    }
  }));
}

/** Compare with the last look: what went down, what came back. Null when nothing changed. */
export function watchReport(config: BrainConfig, id: string, checks: WatchCheck[], fr: boolean): string | null {
  const file = path.join(stateDir(config, id), "watch.json");
  let prev: Record<string, boolean> = {};
  try { prev = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, boolean>; } catch { /* first look */ }
  const down = checks.filter(c => !c.ok && prev[c.url] !== false);
  const back = checks.filter(c => c.ok && prev[c.url] === false);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(checks.map(c => [c.url, c.ok]))), "utf8");
  if (!down.length && !back.length) return null;
  const why = (c: WatchCheck) => c.status ? `HTTP ${c.status}` : c.error ?? "?";
  const lines: string[] = [];
  if (down.length) lines.push(fr ? "## En panne" : "## Down", ...down.map(c => `- ${c.url} — ${why(c)}`));
  if (back.length) lines.push(fr ? "## Revenu" : "## Back up", ...back.map(c => `- ${c.url} — HTTP ${c.status} en ${c.ms} ms`));
  return lines.join("\n");
}

// ── Ship Log: the week's commits ──────────────────────────────────────────────

export function commitsSince(repo: string, since: Date, sh: Sh = realSh): string {
  // The local clone is often behind GitHub: what was merged there this week counts too, so read
  // the remote's default branch when there is one (a failed fetch keeps what is already known).
  sh("git", ["fetch", "--quiet", "origin"], { cwd: repo, timeout: 30_000 });
  const up = sh("git", ["rev-parse", "--verify", "--quiet", "origin/HEAD"], { cwd: repo });
  const ref = ok(up) && up.stdout.trim() ? "origin/HEAD" : "HEAD";
  const r = sh("git", ["log", ref, `--since=${since.toISOString()}`, "--no-merges", "--pretty=format:- %s (%h, %ad)", "--date=short", "-n", "150"], { cwd: repo });
  return ok(r) && r.stdout.trim() ? r.stdout.trim() : "- aucun";
}
