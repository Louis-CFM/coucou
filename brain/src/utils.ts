import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import fs from "node:fs";

export function expandHome(p: string): string {
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  if (p === "~") return os.homedir();
  return p;
}

export function sha256File(filePath: string): string {
  const data = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function toSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** How Claude Code names a ~/.claude/projects entry: every character that is not a letter or
 *  a digit (/, -, space, _, .) becomes "-". */
const encodeFolderName = (name: string) => name.replace(/[^a-zA-Z0-9]/g, "-");

/** Match a projects entry against the real folders, one level at a time, so a dash inside a
 *  folder name ("my-app") is not taken for a path separator. `dir` is the deepest folder
 *  reached; `exact` is true when the whole name was matched. */
function resolveClaudeProjectPath(encoded: string): { dir: string | null; exact: boolean } {
  const best = { dir: null as string | null, pos: 0 };
  const walk = (dir: string, pos: number): boolean => {
    if (pos >= encoded.length) return true;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    const next = entries
      .map((e) => ({ e, enc: encodeFolderName(e.name) }))
      .filter(({ enc }) => {
        const end = pos + 1 + enc.length;
        return encoded.startsWith(enc, pos + 1) && (end === encoded.length || encoded[end] === "-");
      })
      .sort((a, b) => b.enc.length - a.enc.length); // "my-app" before "my"
    for (const { e, enc } of next) {
      const child = path.join(dir, e.name);
      const isDir = e.isDirectory() || (e.isSymbolicLink() && fs.statSync(child, { throwIfNoEntry: false })?.isDirectory());
      if (!isDir) continue;
      const end = pos + 1 + enc.length;
      if (end > best.pos) { best.dir = child; best.pos = end; }
      if (walk(child, end)) return true;
    }
    return false;
  };
  if (!encoded.startsWith("-")) return { dir: null, exact: false };
  const exact = walk(path.sep, 0);
  return { dir: best.dir, exact };
}

/** Decode a Claude projects dir name back to its filesystem path.
 *  e.g. "-Users-alice-Developer-myproject" → "/Users/alice/Developer/myproject"
 *  Claude writes every separator, dash, space, underscore and dot as "-", so the name is
 *  matched against the real folders. When the project folder no longer exists, this returns
 *  the deepest folder that does, or null.
 */
export function decodeClaudeProjectPath(encoded: string): string | null {
  return resolveClaudeProjectPath(encoded).dir;
}

/** Extract the last meaningful segment from a Claude projects dir name.
 *  "-Users-alice-Developer-myproject" → "myproject"
 *  "-Users-alice-Documents-Projects-myapp" → "myapp" (best-effort)
 */
export function projectNameFromClaudePath(encoded: string): string {
  // The real folder name, when the project folder still exists
  const { dir, exact } = resolveClaudeProjectPath(encoded);
  if (dir && exact) return path.basename(dir);

  // Fallback: strip common prefixes and take last 1-2 segments
  const withoutUser = encoded.replace(/^-Users-[^-]+-/, "-");
  const parts = withoutUser.replace(/^-/, "").split("-").filter(Boolean);
  if (parts.length === 0) return "unknown";

  // Try to find where home dirs end (Developer, Documents, Desktop, etc.)
  const homeSegments = new Set(["Developer", "Documents", "Desktop", "Downloads", "Library"]);
  let start = 0;
  for (let i = 0; i < parts.length; i++) {
    if (homeSegments.has(parts[i]!)) {
      start = i + 1;
      break;
    }
  }

  // Skip "Projets" if present
  if (parts[start] === "Projets") start++;

  return parts.slice(start).join("-") || parts[parts.length - 1] || "unknown";
}

/** Estimate token count from text (1 token ≈ 4 chars) */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Format a date as YYYY-MM-DD */
export function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Today as YYYY-MM-DD */
export function today(): string {
  return formatDate(new Date());
}

/** Slugify a session ID: take first 8 chars of UUID */
export function shortId(uuid: string): string {
  return uuid.replace(/-/g, "").slice(0, 8);
}
