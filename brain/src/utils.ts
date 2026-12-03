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

/** Decode a Claude projects dir name back to its filesystem path.
 *  e.g. "-Users-alice-Developer-myproject" → "/Users/alice/Developer/myproject"
 *  e.g. "C--Users-alice-my-app" → "C:\Users\alice\my-app" (Windows)
 *  This is a heuristic: Claude encodes every character that is not a letter or a digit as "-", so
 *  "my-app" and "my/app" read the same. Folder names are rebuilt against the disk: the deepest
 *  existing folder wins, a name with dashes in it included, and "--" also tries a dot folder
 *  (".claude"). Returns the deepest existing prefix when the whole path is gone, null if none.
 */
export function decodeClaudeProjectPath(encoded: string, platform: NodeJS.Platform = process.platform): string | null {
  // On Windows the drive comes first: "C--Users-alice-app" is C:\Users\alice\app
  const drive = platform === "win32" ? /^([A-Za-z])--(.*)$/.exec(encoded) : null;
  const root = drive ? `${drive[1]!.toUpperCase()}:\\` : "/";
  const join = drive ? path.win32.join : path.posix.join;
  const tokens = (drive ? drive[2]! : encoded.replace(/^-/, "")).split("-");

  let best: string | null = null;
  let budget = 2000; // existence checks: a deep path full of dashes can't make this slow
  const walk = (base: string, i: number): string | null => {
    if (i >= tokens.length) return base;
    for (let k = tokens.length; k > i; k--) {
      const parts = tokens.slice(i, k);
      // an empty token is a "--": most often the dot of a folder like ".claude"
      const names = parts[0] === ""
        ? (parts.length > 1 ? [`.${parts.slice(1).join("-")}`] : [])
        : [parts.join("-")];
      for (const name of names) {
        if (--budget < 0) return null;
        const p = join(base, name);
        if (!fs.existsSync(p)) continue;
        if (!best || p.length > best.length) best = p;
        const found = walk(p, k);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(root, 0) ?? best;
}

/** The folder name Claude Code gives a project in ~/.claude/projects: every character that is not a
 *  letter or a digit becomes "-" ("C:\Users\alice\app" → "C--Users-alice-app", "/tmp/x" → "-tmp-x"). */
export function encodeClaudeProjectDir(absPath: string): string {
  return absPath.replace(/[^a-zA-Z0-9]/g, "-");
}

/** Sessions brain's own `claude -p` runs leave behind (digest, patterns): they ran in a temporary
 *  folder `brain-digest-…` that is gone by now, so they can't be told apart by decoding the path. */
export function isBrainScratchProjectDir(encoded: string, tmp = os.tmpdir()): boolean {
  const prefixes = [encodeClaudeProjectDir(path.join(tmp, "brain-digest-"))];
  // macOS: tmpdir is /var/folders/…, which Claude Code may record as /private/var/folders/…
  if (tmp.startsWith("/var/")) prefixes.push(encodeClaudeProjectDir(path.join("/private", tmp, "brain-digest-")));
  return prefixes.some((p) => encoded.startsWith(p));
}

/** Extract the last meaningful segment from a Claude projects dir name.
 *  "-Users-alice-Developer-myproject" → "myproject"
 *  "-Users-alice-Documents-Projects-myapp" → "myapp" (best-effort)
 */
export function projectNameFromClaudePath(encoded: string): string {
  // Try to decode and use actual folder name
  const decoded = decodeClaudeProjectPath(encoded);
  if (decoded) return path.basename(decoded);

  // Fallback: strip common prefixes and take last 1-2 segments
  const withoutUser = encoded.replace(/^-Users-[^-]+-/, "-").replace(/^[A-Za-z]--Users-[^-]+-/, "-");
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
