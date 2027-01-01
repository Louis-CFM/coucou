import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Where brain finds the `claude` command, and what it says when a run goes wrong.
 *
 * A launch agent (the hourly ingest, the Mochis) starts with a short PATH, and Claude Code's
 * own installer puts `claude` in ~/.local/bin, which such a PATH often leaves out: every
 * digest then failed with `spawnSync claude ENOENT`. So brain looks in the usual places too.
 */
const found = new Map<string, string>();

export function claudeBin(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME || os.homedir(), key = `${home}\0${env.PATH ?? ""}`;
  const known = found.get(key);
  if (known && fs.existsSync(known)) return known;
  const dirs = [
    ...(env.PATH ?? "").split(path.delimiter).filter(Boolean),
    path.join(home, ".local", "bin"), path.join(home, ".claude", "local"),
    "/opt/homebrew/bin", "/usr/local/bin",
  ];
  // On Windows a real claude.exe anywhere wins over npm's claude.cmd, and a claude.cmd only counts
  // when the program it points to is there: an npm copy left half installed (its bin\claude.exe gone)
  // used to hide the claude.exe of Claude Code's own installer in ~/.local/bin, and every start
  // failed with `spawnSync …\claude.cmd EINVAL`.
  const win = process.platform === "win32";
  const names = win ? ["claude.exe", "claude.cmd"] : ["claude"];
  let fallback: string | null = null;
  for (const name of names) for (const dir of dirs) {
    const p = path.join(dir, name);
    try {
      if (!fs.statSync(p).isFile()) continue;
      fs.accessSync(p, fs.constants.X_OK);
      if (win && /\.cmd$/i.test(p) && !cmdShimTarget(p)) { fallback ??= p; continue; }
      found.set(key, p);
      return p;
    } catch { /* next */ }
  }
  return fallback ?? "claude";
}

/**
 * How to start Claude Code: its program and the arguments that come first. On Windows, npm installs
 * `claude.cmd`, a shim that Node refuses to start without a shell (and a shell would mangle the
 * prompts in the arguments): brain runs the script the shim points to with its own Node instead.
 */
export function claudeCommand(env: NodeJS.ProcessEnv = process.env): { cmd: string; args: string[] } {
  const bin = claudeBin(env);
  if (!/\.(cmd|bat)$/i.test(bin)) return { cmd: bin, args: [] };
  const target = cmdShimTarget(bin);
  if (!target) return { cmd: bin, args: [] };
  // Claude Code 2.1 ships a native claude.exe behind the shim; older ones a cli.js for Node.
  return /\.exe$/i.test(target) ? { cmd: target, args: [] } : { cmd: process.execPath, args: [target] };
}

/**
 * What an npm `.cmd` shim runs ("%dp0%\node_modules\…\cli.js" or "…\bin\claude.exe"), or null.
 * When the shim says nothing readable, the package's own `bin` (node_modules/@anthropic-ai/claude-code).
 */
export function cmdShimTarget(shim: string): string | null {
  let text: string;
  try { text = fs.readFileSync(shim, "utf8"); } catch { return null; }
  const dir = path.dirname(shim);
  const m = text.match(/"%(?:~)?dp0%?\\?([^"]+?\.(?:c|m)?js|[^"]+?\.exe)"/i);
  if (m) {
    const target = path.join(dir, m[1]!.replace(/\\/g, path.sep));
    if (fs.existsSync(target)) return target;
  }
  try {
    const pkgDir = path.join(dir, "node_modules", "@anthropic-ai", "claude-code");
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")) as { bin?: string | Record<string, string> };
    const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.claude;
    if (rel) {
      const target = path.join(pkgDir, rel);
      if (fs.existsSync(target)) return target;
    }
  } catch { /* no package */ }
  return null;
}

/** For tests: forget the path found. */
export function resetClaudeBin(): void { found.clear(); }

/**
 * What a failed `claude --print --output-format json` said. Claude Code writes its error in
 * the JSON on stdout (`is_error`, `result`) and often nothing on stderr, so reading stderr
 * alone gave an empty message ("claude a échoué (1) :").
 */
export function claudeSaid(stdout: string | null | undefined, stderr: string | null | undefined): string {
  let said = "";
  try {
    const j = JSON.parse(stdout ?? "") as { is_error?: unknown; result?: unknown; subtype?: unknown };
    if (j && typeof j === "object") said = String(j.result ?? "").trim() || (j.subtype && j.subtype !== "success" ? String(j.subtype) : "");
  } catch { /* not JSON */ }
  return (said || (stderr ?? "").trim() || (stdout ?? "").trim()).replace(/\s+/g, " ").slice(0, 300);
}

/** The Claude login (subscription) has expired or is missing: only the user can fix it. */
export const LOGIN_RE = /authentication_error|access token has expired|re-?authenticate|not logged in|please run \/login|invalid api key|invalid x-api-key/i;

export class ClaudeLoginError extends Error {}

/** The error to show for a failed claude run, in the user's language. */
export function claudeError(status: number | null, stdout: string | null | undefined, stderr: string | null | undefined, fr: boolean): Error {
  const said = claudeSaid(stdout, stderr);
  if (LOGIN_RE.test(said)) {
    return new ClaudeLoginError(fr
      ? "Ta connexion Claude a expiré : lance `claude` dans le Terminal, puis `/login`."
      : "Your Claude login has expired: run `claude` in the Terminal, then `/login`.");
  }
  return new Error(fr
    ? `claude a échoué (${status ?? "?"}) : ${said || "aucun message"}`
    : `claude failed (${status ?? "?"}): ${said || "no message"}`);
}

/** True when the JSON envelope of a run that exited 0 still says it failed. */
export function envelopeFailed(j: unknown): boolean {
  return !!j && typeof j === "object" && (j as { is_error?: unknown }).is_error === true;
}
