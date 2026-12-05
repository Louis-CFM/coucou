import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeClaudeProjectPath, encodeClaudeProjectDir, isBrainScratchProjectDir, projectNameFromClaudePath } from "../src/utils.js";

// How Claude Code names its project folders, and how brain finds the project back from that name.

describe("encodeClaudeProjectDir", () => {
  it("turns every character but letters and digits into a dash, as Claude Code does", () => {
    expect(encodeClaudeProjectDir("/Users/alice/my-app")).toBe("-Users-alice-my-app");
    expect(encodeClaudeProjectDir("C:\\Users\\alice\\coucou\\.claude\\worktrees\\x")).toBe("C--Users-alice-coucou--claude-worktrees-x");
  });
});

describe("decodeClaudeProjectPath", () => {
  let root: string;
  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "brain-paths")));
    fs.mkdirSync(path.join(root, "Dev", "roblox-game"), { recursive: true });
    fs.mkdirSync(path.join(root, "Dev", "coucou", ".claude", "worktrees", "memory-94e670"), { recursive: true });
    fs.mkdirSync(path.join(root, "Dev", "site", "patterns"), { recursive: true });
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const enc = (...p: string[]) => encodeClaudeProjectDir(path.join(root, ...p));

  it("finds a folder whose name has a dash in it", () => {
    expect(decodeClaudeProjectPath(enc("Dev", "roblox-game"))).toBe(path.join(root, "Dev", "roblox-game"));
  });

  it("reads a double dash as a dot folder (.claude)", () => {
    const p = path.join(root, "Dev", "coucou", ".claude", "worktrees", "memory-94e670");
    expect(decodeClaudeProjectPath(enc("Dev", "coucou", ".claude", "worktrees", "memory-94e670"))).toBe(p);
  });

  it("prefers real folders over a name with dashes when both could match", () => {
    expect(decodeClaudeProjectPath(enc("Dev", "site", "patterns"))).toBe(path.join(root, "Dev", "site", "patterns"));
  });

  it("falls back to the deepest folder that still exists", () => {
    expect(decodeClaudeProjectPath(enc("Dev", "gone-project"))).toBe(path.join(root, "Dev"));
  });

  it("names the project after the folder, dashes kept", () => {
    expect(projectNameFromClaudePath(enc("Dev", "roblox-game"))).toBe("roblox-game");
  });

  it("reads the Windows drive form only on Windows", () => {
    expect(decodeClaudeProjectPath("Q--no-such-folder-anywhere", "darwin")).toBeNull();
    expect(decodeClaudeProjectPath("Q--no-such-folder-anywhere", "win32")).toBeNull();
  });
});

describe("isBrainScratchProjectDir", () => {
  it("spots the sessions of brain's own claude -p runs", () => {
    const winTmp = "C:\\Users\\a\\AppData\\Local\\Temp";
    expect(isBrainScratchProjectDir(encodeClaudeProjectDir(`${winTmp}\\brain-digest-3XbUgX`), winTmp)).toBe(true);
    expect(isBrainScratchProjectDir("-private-var-folders-ab-T-brain-digest-x1", "/var/folders/ab/T")).toBe(true);
    expect(isBrainScratchProjectDir("C--Users-a-Desktop-Dev-coucou", winTmp)).toBe(false);
  });
});
