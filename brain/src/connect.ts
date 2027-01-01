import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { claudeCommand } from "./claude-cli.js";

/**
 * Plugs the memory into the AIs on this computer: brain's MCP server (`brain mcp`) goes into each
 * tool's own configuration, and Claude Code also gets the hooks that bring the memory into its
 * sessions. Every file is read, changed in one place (the "coucou-brain" entry) and written back
 * only when asked (`--yes`), after a dated backup; `--dry-run` shows the file before and after.
 *
 * ChatGPT and DeepSeek have no place for a local MCP server: their chats come in through an
 * export instead (`brain import`).
 */

export const SERVER = "coucou-brain";

export type TargetKind = "claude-code" | "json" | "toml" | "opencode" | "vscode" | "export";

export interface Target {
  id: string;
  name: string;
  kind: TargetKind;
  /** The configuration file that gets the server (Claude Code: the hooks' settings.json). */
  file?: string;
  /** The tool seems installed: its folder is there. */
  installed: boolean;
  connected: boolean;
  /** Why it can't be connected, or what to do instead. */
  note?: string;
}

export interface Env {
  home: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** brain's own Node and cli.js: what the tools start. */
  node: string;
  cli: string;
}

export function defaultEnv(): Env {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return { home: os.homedir(), platform: process.platform, env: process.env, node: process.execPath, cli: path.join(here, "cli.js") };
}

/** Where apps keep their settings: %APPDATA%, ~/Library/Application Support, ~/.config. */
function appData(e: Env): string {
  if (e.platform === "win32") return e.env.APPDATA || path.join(e.home, "AppData", "Roaming");
  if (e.platform === "darwin") return path.join(e.home, "Library", "Application Support");
  return e.env.XDG_CONFIG_HOME || path.join(e.home, ".config");
}

/** A path as the tools on this system want it (forward slashes work everywhere on Windows, and in Git Bash). */
function slash(p: string, e: Env): string {
  return e.platform === "win32" ? p.replace(/\\/g, "/") : p;
}

interface Def {
  id: string;
  name: string;
  kind: TargetKind;
  file?: (e: Env) => string;
  /** The folder whose presence says the tool is installed. */
  dir: (e: Env) => string;
  note?: string;
}

const DEFS: Def[] = [
  { id: "claude-code", name: "Claude Code", kind: "claude-code", file: e => path.join(e.home, ".claude", "settings.json"), dir: e => path.join(e.home, ".claude") },
  { id: "claude-desktop", name: "Claude Desktop", kind: "json", file: e => path.join(appData(e), "Claude", "claude_desktop_config.json"), dir: e => path.join(appData(e), "Claude") },
  { id: "codex", name: "Codex", kind: "toml", file: e => path.join(e.env.CODEX_HOME || path.join(e.home, ".codex"), "config.toml"), dir: e => e.env.CODEX_HOME || path.join(e.home, ".codex") },
  { id: "cursor", name: "Cursor", kind: "json", file: e => path.join(e.home, ".cursor", "mcp.json"), dir: e => path.join(e.home, ".cursor") },
  { id: "gemini", name: "Gemini CLI", kind: "json", file: e => path.join(e.home, ".gemini", "settings.json"), dir: e => path.join(e.home, ".gemini") },
  { id: "antigravity", name: "Antigravity", kind: "json", file: e => path.join(e.home, ".gemini", "antigravity", "mcp_config.json"), dir: e => path.join(e.home, ".gemini", "antigravity") },
  { id: "qwen", name: "Qwen Code", kind: "json", file: e => path.join(e.home, ".qwen", "settings.json"), dir: e => path.join(e.home, ".qwen") },
  { id: "windsurf", name: "Windsurf", kind: "json", file: e => path.join(e.home, ".codeium", "windsurf", "mcp_config.json"), dir: e => path.join(e.home, ".codeium", "windsurf") },
  { id: "opencode", name: "OpenCode", kind: "opencode", file: e => path.join(e.home, ".config", "opencode", "opencode.json"), dir: e => path.join(e.home, ".config", "opencode") },
  { id: "vscode", name: "VS Code (Copilot)", kind: "vscode", file: e => path.join(appData(e), "Code", "User", "mcp.json"), dir: e => path.join(appData(e), "Code", "User") },
  { id: "chatgpt", name: "ChatGPT", kind: "export", dir: () => "", note: "export" },
  { id: "deepseek", name: "DeepSeek", kind: "export", dir: () => "", note: "export" },
];

// ── Reading and writing the files ────────────────────────────────────────────

/** JSON with comments can't be written back without losing them: such a file is left alone. */
function hasComments(text: string): boolean {
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) return true;
  }
  return false;
}

function readText(file: string): string | null {
  try { return fs.readFileSync(file, "utf8"); } catch { return null; }
}

function readJson(file: string): { json: Record<string, unknown>; text: string } {
  const text = readText(file) ?? "";
  if (!text.trim()) return { json: {}, text };
  if (hasComments(text)) throw new Error("comments");
  const json = JSON.parse(text) as unknown;
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("not an object");
  return { json: json as Record<string, unknown>, text };
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {};
}

function server(e: Env): { command: string; args: string[] } {
  return { command: slash(e.node, e), args: [slash(e.cli, e), "mcp"] };
}

/** The hooks that bring the memory into Claude Code's sessions (as the Mac app adds them). */
function hookCommand(e: Env, script: string): string {
  const hooks = path.join(path.dirname(e.cli), "..", "hooks", script);
  return `"${slash(e.node, e)}" "${slash(path.resolve(hooks), e)}"`;
}

function withHooks(json: Record<string, unknown>, e: Env, on: boolean): Record<string, unknown> {
  const hooks = obj(json.hooks);
  const clean = (key: string, term: string) => {
    const list = Array.isArray(hooks[key]) ? (hooks[key] as Record<string, unknown>[]) : [];
    return list.filter(group => !((group.hooks as Record<string, unknown>[] | undefined) ?? [])
      .some(h => typeof h.command === "string" && h.command.includes(term)));
  };
  const start = clean("SessionStart", "brain-session-start");
  const prompt = clean("UserPromptSubmit", "brain-prompt");
  if (on) {
    start.unshift({ hooks: [{ type: "command", command: hookCommand(e, "brain-session-start.js"), timeout: 8, statusMessage: "Loading brain context..." }] });
    prompt.unshift({ hooks: [{ type: "command", command: hookCommand(e, "brain-prompt.js"), timeout: 5 }] });
  }
  if (start.length) hooks.SessionStart = start; else delete hooks.SessionStart;
  if (prompt.length) hooks.UserPromptSubmit = prompt; else delete hooks.UserPromptSubmit;
  const out = { ...json };
  if (Object.keys(hooks).length) out.hooks = hooks; else delete out.hooks;
  return out;
}

function hooksOn(json: Record<string, unknown>): boolean {
  const list = obj(json.hooks).SessionStart;
  return Array.isArray(list) && JSON.stringify(list).includes("brain-session-start");
}

/** The file as it would be with the server added (on) or taken out (off). */
function changedJson(d: Def, json: Record<string, unknown>, e: Env, on: boolean): Record<string, unknown> {
  const out = { ...json };
  if (d.kind === "claude-code") return withHooks(json, e, on);
  if (d.kind === "opencode") {
    const mcp = obj(out.mcp);
    if (on) mcp[SERVER] = { type: "local", command: [server(e).command, ...server(e).args], enabled: true };
    else delete mcp[SERVER];
    if (Object.keys(mcp).length) out.mcp = mcp; else delete out.mcp;
    return out;
  }
  const key = d.kind === "vscode" ? "servers" : "mcpServers";
  const servers = obj(out[key]);
  if (on) servers[SERVER] = d.kind === "vscode" ? { type: "stdio", ...server(e) } : server(e);
  else delete servers[SERVER];
  if (Object.keys(servers).length) out[key] = servers; else delete out[key];
  return out;
}

function jsonConnected(d: Def, json: Record<string, unknown>): boolean {
  if (d.kind === "claude-code") return hooksOn(json);
  if (d.kind === "opencode") return SERVER in obj(json.mcp);
  return SERVER in obj(json[d.kind === "vscode" ? "servers" : "mcpServers"]);
}

/** TOML single-quoted (literal) string: no escapes, so Windows paths stay as they are. */
function tomlString(s: string): string {
  return s.includes("'") ? JSON.stringify(s) : `'${s}'`;
}

const TOML_HEADER = `[mcp_servers.${SERVER}]`;

function withoutTomlBlock(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const t = line.trim();
    if (t === TOML_HEADER || t.startsWith(`[mcp_servers.${SERVER}.`)) { skipping = true; continue; }
    if (skipping && /^\[/.test(t)) skipping = false;
    if (!skipping) out.push(line);
  }
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out.join("\n");
}

function changedToml(text: string, e: Env, on: boolean): string {
  const base = withoutTomlBlock(text);
  if (!on) return base ? base + "\n" : "";
  const s = server(e);
  const block = `${TOML_HEADER}\ncommand = ${tomlString(s.command)}\nargs = [${s.args.map(tomlString).join(", ")}]\n`;
  return (base ? base + "\n\n" : "") + block;
}

// ── Claude Code's own MCP list (`claude mcp`) ────────────────────────────────

/** Claude Code keeps its user-wide MCP servers in ~/.claude.json, written by `claude mcp add`. */
function claudeMcpConnected(e: Env): boolean {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(e.home, ".claude.json"), "utf8")) as Record<string, unknown>;
    return SERVER in obj(j.mcpServers);
  } catch { return false; }
}

function claudeMcp(e: Env, on: boolean): string | null {
  const claude = claudeCommand(e.env);
  const args = on
    ? ["mcp", "add-json", "--scope", "user", SERVER, JSON.stringify({ type: "stdio", ...server(e) })]
    : ["mcp", "remove", "--scope", "user", SERVER];
  if (on && claudeMcpConnected(e)) spawnSync(claude.cmd, [...claude.args, "mcp", "remove", "--scope", "user", SERVER], { encoding: "utf8", timeout: 20_000, env: e.env });
  const r = spawnSync(claude.cmd, [...claude.args, ...args], { encoding: "utf8", timeout: 20_000, env: e.env });
  if (r.error) return r.error.message;
  if (r.status !== 0 && !(!on && /not found|no .*server/i.test(`${r.stderr}${r.stdout}`))) return (r.stderr || r.stdout || "").trim().slice(0, 200) || `exit ${r.status}`;
  return null;
}

// ── What the app and the CLI call ────────────────────────────────────────────

export function listTargets(e: Env = defaultEnv()): Target[] {
  return DEFS.map(d => {
    const file = d.file?.(e);
    const installed = d.kind === "export" ? true : fs.existsSync(d.dir(e));
    let connected = false;
    let note = d.note;
    if (file && d.kind !== "export") {
      if (d.kind === "toml") connected = (readText(file) ?? "").split(/\r?\n/).some(l => l.trim() === TOML_HEADER);
      else {
        try { connected = jsonConnected(d, readJson(file).json); } catch (err) { note = (err as Error).message === "comments" ? "comments" : "unreadable"; }
      }
      if (d.kind === "claude-code") connected = connected && claudeMcpConnected(e);
    }
    return { id: d.id, name: d.name, kind: d.kind, file, installed, connected, note };
  });
}

export interface Plan {
  id: string;
  file: string;
  before: string;
  after: string;
  /** Nothing would change. */
  same: boolean;
}

/** The file before and after: what the app shows before it asks to write. */
export function plan(id: string, on: boolean, e: Env = defaultEnv()): Plan {
  const d = DEFS.find(x => x.id === id);
  if (!d) throw new Error(`unknown: ${id}`);
  if (d.kind === "export" || !d.file) throw new Error(`${d.name}: no local MCP; import an export instead (brain import)`);
  const file = d.file(e);
  if (d.kind === "toml") {
    const before = readText(file) ?? "";
    const after = changedToml(before, e, on);
    return { id, file, before, after, same: before.replace(/\s+$/, "") === after.replace(/\s+$/, "") };
  }
  let read: { json: Record<string, unknown>; text: string };
  try { read = readJson(file); } catch (err) {
    throw new Error((err as Error).message === "comments"
      ? `${file} has comments: add the "${SERVER}" server by hand`
      : `${file} isn't valid JSON: left as it is`);
  }
  const after = JSON.stringify(changedJson(d, read.json, e, on), null, 2) + "\n";
  const before = read.text;
  const same = before.trim() ? JSON.stringify(read.json) === JSON.stringify(JSON.parse(after)) : !on;
  return { id, file, before, after, same };
}

export interface Applied { id: string; file: string; backup: string | null; changed: boolean; error?: string }

function stamp(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

/** Writes the change: a dated backup of the file first (when there is one), then the file. */
export function apply(id: string, on: boolean, e: Env = defaultEnv(), now = new Date()): Applied {
  const p = plan(id, on, e);
  let backup: string | null = null;
  if (!p.same) {
    fs.mkdirSync(path.dirname(p.file), { recursive: true });
    if (fs.existsSync(p.file)) {
      backup = `${p.file}.coucou-backup-${stamp(now)}`;
      fs.copyFileSync(p.file, backup);
    }
    const tmp = `${p.file}.coucou-tmp`;
    fs.writeFileSync(tmp, p.after, "utf8");
    fs.renameSync(tmp, p.file);
  }
  // Claude Code: the server goes into its own list too (`claude mcp`), the hooks into settings.json.
  if (id === "claude-code") {
    const error = claudeMcp(e, on);
    if (error) return { id, file: p.file, backup, changed: !p.same, error };
  }
  return { id, file: p.file, backup, changed: !p.same };
}
