import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeClaudeProjectPath, projectNameFromClaudePath } from "../src/utils.js";

/** How Claude Code names a ~/.claude/projects entry: every character that is not a letter or digit becomes "-". */
const encode = (p: string) => p.replace(/[^a-zA-Z0-9]/g, "-");

let root: string;
const mk = (...parts: string[]) => {
  const p = path.join(root, ...parts);
  fs.mkdirSync(p, { recursive: true });
  return p;
};

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "brain-name-")));
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("project names from ~/.claude/projects entries", () => {
  it("keeps a dash in the folder name (my-app, not its parent)", () => {
    const dir = mk("Projets", "my-app");
    expect(decodeClaudeProjectPath(encode(dir))).toBe(dir);
    expect(projectNameFromClaudePath(encode(dir))).toBe("my-app");
  });

  it("handles the other characters Claude Code writes as a dash: space, underscore, dot", () => {
    const dir = mk("Library", "Application Support", "my_app.v2");
    expect(decodeClaudeProjectPath(encode(dir))).toBe(dir);
    expect(projectNameFromClaudePath(encode(dir))).toBe("my_app.v2");
    const hidden = mk(".config", "x");
    expect(decodeClaudeProjectPath(encode(hidden))).toBe(hidden);
  });

  it("backs up when the longest folder name leads nowhere", () => {
    mk("a-b"); // "a-b" matches first, but "c" is not inside it
    const dir = mk("a", "b", "c");
    expect(decodeClaudeProjectPath(encode(dir))).toBe(dir);
    expect(projectNameFromClaudePath(encode(dir))).toBe("c");
  });

  it("does not name a deleted project after its parent folder", () => {
    const parent = mk("Projets");
    const gone = path.join(parent, "gone-app"); // never created
    expect(projectNameFromClaudePath(encode(gone)).endsWith("gone-app")).toBe(true);
  });

  it("still returns the deepest folder that exists (used to skip the brain's own folder)", () => {
    const state = mk("Brain", ".state");
    expect(decodeClaudeProjectPath(encode(path.join(state, "digestion", "gone")))).toBe(state);
  });

  it("returns null when nothing on the path exists", () => {
    expect(decodeClaudeProjectPath("-nonexistent-zzz-folder")).toBeNull();
  });
});
