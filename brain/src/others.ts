import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import type { DesktopConversation } from "./collect.js";

/**
 * What the other AIs left on this computer, for the search (the raw index, no model):
 * Codex CLI, Gemini CLI and Qwen Code keep their sessions as files; ChatGPT and DeepSeek
 * give theirs as an export (`conversations.json`), imported like Claude's.
 *
 * Only reading: nothing is changed in their folders. A file that can't be read is skipped.
 */

export type OtherSource = "codex" | "gemini" | "qwen";

export interface OtherSession {
  /** Stable: the tool and the session's own id (or its file). */
  id: string;
  source: OtherSource;
  file: string;
  /** Changes when the file does: what the incremental update compares. */
  hash: string;
  date: string;
  project: string;
  title: string;
  messages: { role: "user" | "assistant"; text: string }[];
}

const MAX_FILES = 3000;
const MAX_TEXT = 4000;

function walk(dir: string, match: (name: string) => boolean, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || out.length >= MAX_FILES) return out;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, match, out, depth + 1);
    else if (e.isFile() && match(e.name)) out.push(p);
    if (out.length >= MAX_FILES) break;
  }
  return out;
}

function fileHash(file: string): string {
  try {
    const st = fs.statSync(file);
    return createHash("sha256").update(`${file}|${st.size}|${st.mtimeMs}`).digest("hex");
  } catch { return ""; }
}

function clip(text: string): string {
  const t = text.replace(/\s+\n/g, "\n").trim();
  return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) + "…" : t;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object") {
        const p = part as Record<string, unknown>;
        return typeof p.text === "string" ? p.text : typeof p.content === "string" ? p.content : "";
      }
      return "";
    }).filter(Boolean).join("\n");
  }
  if (content && typeof content === "object") {
    const c = content as Record<string, unknown>;
    if (typeof c.text === "string") return c.text;
    if (Array.isArray(c.parts)) return textOf(c.parts);
  }
  return "";
}

/** What the tools put in a turn that isn't what the person wrote (Codex's context blocks). */
function isPreamble(text: string): boolean {
  return /^\s*<(environment_context|user_instructions|permissions|system)/.test(text);
}

function folderName(cwd: string): string {
  return cwd.split(/[\\/]/).filter(Boolean).pop() ?? "";
}

/** One Codex CLI session: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl (old and new line shapes). */
export function readCodexSession(file: string): OtherSession | null {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch { return null; }
  let id = path.basename(file, ".jsonl"), cwd = "", date = "";
  const messages: OtherSession["messages"] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let o: Record<string, unknown>;
    try { o = JSON.parse(line); } catch { continue; }
    const payload = (o.payload && typeof o.payload === "object" ? o.payload : o) as Record<string, unknown>;
    if (o.type === "session_meta" || (payload.id && payload.cwd && !payload.role)) {
      if (typeof payload.id === "string") id = payload.id;
      if (typeof payload.cwd === "string") cwd = payload.cwd;
      if (typeof payload.timestamp === "string") date = payload.timestamp;
      continue;
    }
    if (payload.type !== "message") continue;
    const role = payload.role === "user" ? "user" : payload.role === "assistant" ? "assistant" : null;
    if (!role) continue;
    const text = textOf(payload.content);
    if (!text.trim() || (role === "user" && isPreamble(text))) continue;
    messages.push({ role, text: clip(text) });
    if (!date && typeof o.timestamp === "string") date = o.timestamp;
  }
  if (!messages.length) return null;
  if (!date) date = mtimeDate(file);
  const first = messages.find(m => m.role === "user")?.text ?? messages[0]!.text;
  return { id: `codex-${id}`, source: "codex", file, hash: fileHash(file), date: date.slice(0, 10),
           project: folderName(cwd), title: first.split("\n")[0]!.slice(0, 80), messages };
}

/** One Gemini CLI or Qwen Code chat: ~/.gemini/tmp/<project>/chats/session-*.json (or .jsonl). */
export function readGeminiSession(file: string, source: "gemini" | "qwen"): OtherSession | null {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch { return null; }
  let entries: Record<string, unknown>[] = [];
  let id = path.basename(file).replace(/\.jsonl?$/, ""), date = "";
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | Record<string, unknown>[];
    if (Array.isArray(parsed)) entries = parsed;
    else {
      entries = (parsed.messages as Record<string, unknown>[]) ?? [];
      if (typeof parsed.sessionId === "string") id = parsed.sessionId;
      if (typeof parsed.startTime === "string") date = parsed.startTime;
    }
  } catch {
    // JSON lines
    for (const line of raw.split("\n")) {
      try { entries.push(JSON.parse(line)); } catch { /* skip */ }
    }
  }
  const messages: OtherSession["messages"] = [];
  for (const e of entries) {
    if (!e || typeof e !== "object") continue;
    const type = String(e.type ?? e.role ?? "");
    const role = type === "user" ? "user" : ["gemini", "model", "assistant", "qwen"].includes(type) ? "assistant" : null;
    if (!role) continue;
    const text = textOf(e.content ?? e.message ?? e.parts);
    if (!text.trim()) continue;
    messages.push({ role, text: clip(text) });
    if (!date && typeof e.timestamp === "string") date = e.timestamp;
  }
  if (!messages.length) return null;
  if (!date) date = mtimeDate(file);
  // The project is a hash in the path; its folder name is not kept by these tools.
  const first = messages.find(m => m.role === "user")?.text ?? messages[0]!.text;
  return { id: `${source}-${id}`, source, file, hash: fileHash(file), date: date.slice(0, 10), project: "",
           title: first.split("\n")[0]!.slice(0, 80), messages };
}

function mtimeDate(file: string): string {
  try { return fs.statSync(file).mtime.toISOString(); } catch { return new Date(0).toISOString(); }
}

/** Every session the other agents left, newest first. `home` for tests. */
export function discoverOtherSessions(home = os.homedir()): OtherSession[] {
  const out: OtherSession[] = [];
  for (const file of walk(path.join(home, ".codex", "sessions"), n => n.endsWith(".jsonl"))) {
    const s = readCodexSession(file);
    if (s) out.push(s);
  }
  for (const [source, dir] of [["gemini", ".gemini"], ["qwen", ".qwen"]] as const) {
    const tmp = path.join(home, dir, "tmp");
    for (const file of walk(tmp, n => /^session-.*\.jsonl?$/.test(n))) {
      const s = readGeminiSession(file, source);
      if (s) out.push(s);
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

// ── Exports from chat apps ───────────────────────────────────────────────────

/** A conversation from an export, whichever app it came from. */
export type ExportedConversation = DesktopConversation & { source?: "chatgpt" | "deepseek"; link?: string };

interface MappingNode { id?: string; parent?: string | null; message?: Record<string, unknown> | null }

/** The messages of a mapping tree, in order: from the last node up to the root, reversed. */
function walkMapping(mapping: Record<string, MappingNode>, last?: string): Record<string, unknown>[] {
  const chain: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let id = last && mapping[last] ? last : undefined;
  if (!id) {
    // No current node: the deepest leaf.
    const leaves = Object.keys(mapping).filter(k => !Object.values(mapping).some(n => n.parent === k));
    id = leaves[leaves.length - 1];
  }
  while (id && mapping[id] && !seen.has(id)) {
    seen.add(id);
    const node: MappingNode = mapping[id]!;
    if (node.message) chain.push(node.message);
    id = node.parent ?? undefined;
  }
  return chain.reverse();
}

function isoFrom(value: unknown): string {
  if (typeof value === "number") return new Date(value * (value < 1e12 ? 1000 : 1)).toISOString();
  if (typeof value === "string" && value) return new Date(value).toISOString();
  return new Date(0).toISOString();
}

/** ChatGPT's conversations.json, in Claude's export shape. */
export function fromChatGPT(data: Record<string, unknown>[]): ExportedConversation[] {
  const out: ExportedConversation[] = [];
  for (const c of data) {
    const mapping = c.mapping as Record<string, MappingNode> | undefined;
    if (!mapping) continue;
    const id = String(c.conversation_id ?? c.id ?? "");
    if (!id) continue;
    const messages = walkMapping(mapping, c.current_node as string | undefined).flatMap(m => {
      const author = (m.author as Record<string, unknown> | undefined)?.role;
      if (author !== "user" && author !== "assistant") return [];
      const content = m.content as Record<string, unknown> | undefined;
      if (content && content.content_type && !["text", "multimodal_text"].includes(String(content.content_type))) return [];
      const text = textOf(content);
      return text.trim() ? [{ sender: author === "user" ? "human" : "assistant", text: clip(text) }] : [];
    });
    if (!messages.length) continue;
    out.push({ uuid: `chatgpt-${id}`, name: String(c.title ?? ""), created_at: isoFrom(c.create_time),
               updated_at: isoFrom(c.update_time ?? c.create_time), chat_messages: messages,
               source: "chatgpt", link: `https://chatgpt.com/c/${id}` } as ExportedConversation);
  }
  return out;
}

/** DeepSeek's export: the same tree, but each message is a list of fragments (REQUEST, RESPONSE, THINK…). */
export function fromDeepSeek(data: Record<string, unknown>[]): ExportedConversation[] {
  const out: ExportedConversation[] = [];
  for (const c of data) {
    const mapping = c.mapping as Record<string, MappingNode> | undefined;
    if (!mapping) continue;
    const id = String(c.id ?? "");
    if (!id) continue;
    const messages = walkMapping(mapping).flatMap(m => {
      const fragments = (m.fragments as Record<string, unknown>[] | undefined) ?? [];
      return fragments.flatMap(f => {
        const type = String(f.type ?? "").toUpperCase();
        const sender = type === "REQUEST" ? "human" : type === "RESPONSE" ? "assistant" : null;
        const text = typeof f.content === "string" ? f.content : "";
        return sender && text.trim() ? [{ sender, text: clip(text) }] : [];
      });
    });
    if (!messages.length) continue;
    out.push({ uuid: `deepseek-${id}`, name: String(c.title ?? ""), created_at: isoFrom(c.inserted_at),
               updated_at: isoFrom(c.updated_at ?? c.inserted_at), chat_messages: messages,
               source: "deepseek", link: `https://chat.deepseek.com/a/chat/s/${id}` } as ExportedConversation);
  }
  return out;
}

/** Which app an export comes from, by its shape. */
export function exportKind(data: unknown): "claude" | "chatgpt" | "deepseek" | "unknown" {
  const first = Array.isArray(data) ? data[0] : data;
  if (!first || typeof first !== "object") return "unknown";
  const c = first as Record<string, unknown>;
  if (Array.isArray(c.chat_messages)) return "claude";
  if (c.mapping && typeof c.mapping === "object") {
    const nodes = Object.values(c.mapping as Record<string, MappingNode>);
    return nodes.some(n => n.message && Array.isArray((n.message as Record<string, unknown>).fragments)) ? "deepseek" : "chatgpt";
  }
  return "unknown";
}
