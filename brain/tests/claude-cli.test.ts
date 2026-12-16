import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeBin, claudeError, claudeSaid, ClaudeLoginError, envelopeFailed, resetClaudeBin } from "../src/claude-cli.js";
import { commitsSince } from "../src/agents.js";

describe("claudeSaid", () => {
  it("reads the error from the JSON on stdout when stderr is empty", () => {
    const out = JSON.stringify({ type: "result", is_error: true, result: "Prompt is too long" });
    expect(claudeSaid(out, "")).toBe("Prompt is too long");
  });
  it("falls back to stderr, then to raw stdout", () => {
    expect(claudeSaid("", "boom")).toBe("boom");
    expect(claudeSaid("not json", "")).toBe("not json");
  });
});

describe("claudeError", () => {
  const expired = JSON.stringify({ is_error: true, result: 'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth access token has expired. Re-authenticate to continue."}}' });
  it("says the login expired, in the user's language", () => {
    const fr = claudeError(1, expired, "", true), en = claudeError(1, expired, "", false);
    expect(fr).toBeInstanceOf(ClaudeLoginError);
    expect(fr.message).toContain("/login");
    expect(en.message).toBe("Your Claude login has expired: run `claude` in the Terminal, then `/login`.");
  });
  it("never ends on an empty message", () => {
    expect(claudeError(1, "", "", true).message).toBe("claude a échoué (1) : aucun message");
    expect(claudeError(1, "", "", false).message).toBe("claude failed (1): no message");
  });
  it("tells a failed envelope apart", () => {
    expect(envelopeFailed({ is_error: true })).toBe(true);
    expect(envelopeFailed({ is_error: false, result: "ok" })).toBe(false);
  });
});

describe("claudeBin", () => {
  it("finds claude in ~/.local/bin when PATH leaves it out", () => {
    if (process.platform === "win32") return;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "brain-home-"));
    const bin = path.join(home, ".local", "bin"); fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\n"); fs.chmodSync(path.join(bin, "claude"), 0o755);
    resetClaudeBin();
    expect(claudeBin({ HOME: home, PATH: "/nonexistent" })).toBe(path.join(bin, "claude"));
    resetClaudeBin();
  });

  it("on Windows, skips an npm claude.cmd whose claude.exe is gone for the installer's claude.exe", () => {
    const real = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "brain-home-"));
      const npm = path.join(home, "npm"), bin = path.join(home, ".local", "bin");
      fs.mkdirSync(npm, { recursive: true }); fs.mkdirSync(bin, { recursive: true });
      const shim = path.join(npm, "claude.cmd"), exe = path.join(bin, "claude.exe");
      fs.writeFileSync(shim, '@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
      fs.chmodSync(shim, 0o755);
      resetClaudeBin();
      // only the broken shim: still named, so the error says which file
      expect(claudeBin({ HOME: home, PATH: npm })).toBe(shim);
      fs.writeFileSync(exe, ""); fs.chmodSync(exe, 0o755);
      resetClaudeBin();
      expect(claudeBin({ HOME: home, PATH: npm })).toBe(exe);
    } finally {
      Object.defineProperty(process, "platform", { value: real });
      resetClaudeBin();
    }
  });
});

describe("commitsSince", () => {
  it("reads the remote's default branch after fetching", () => {
    const calls: string[][] = [];
    const sh = (cmd: string, args: string[]) => { calls.push([cmd, ...args]);
      if (args[0] === "rev-parse") return { status: 0, stdout: "abc\n", stderr: "" };
      if (args[0] === "log") return { status: 0, stdout: "- Merge the Yandex pill (1a2b3c, 2026-12-04)", stderr: "" };
      return { status: 0, stdout: "", stderr: "" }; };
    expect(commitsSince("/repo", new Date("2026-12-01T00:00:00Z"), sh)).toContain("Yandex");
    expect(calls[0]).toEqual(["git", "fetch", "--quiet", "origin"]);
    expect(calls.find(c => c[1] === "log")?.[2]).toBe("origin/HEAD");
  });
  it("stays on HEAD when there is no remote", () => {
    const sh = (_c: string, args: string[]) => args[0] === "log" ? { status: 0, stdout: "", stderr: "" } : { status: 1, stdout: "", stderr: "no remote" };
    expect(commitsSince("/repo", new Date(), sh)).toBe("- aucun");
  });
});
