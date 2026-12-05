import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrainConfig } from "../src/config.js";
import type { SessionCondensed } from "../src/collect.js";
import { ClaudeLimitError, digestModelOf, digestSessionWithRetry } from "../src/digest.js";

// A fake `claude` on PATH that answers with what the test asks, and counts its calls.
let dir: string;
let oldPath: string | undefined;

function fakeClaude(script: string) {
  const bin = path.join(dir, "claude");
  fs.writeFileSync(bin, `#!/bin/sh\ncat > /dev/null\necho x >> "${dir}/calls"\nprintf '%s' "$*" > "${dir}/args"\n${script}\n`);
  fs.chmodSync(bin, 0o755);
}
const calls = () => (fs.existsSync(path.join(dir, "calls")) ? fs.readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n").length : 0);

const config = (extra: Partial<BrainConfig> = {}): BrainConfig => ({
  brainPath: dir, claudeProjectsPath: path.join(dir, "none"), repoPaths: [],
  chunkModel: "sonnet", mergeModel: "opus", maxChunkTokens: 100000, language: "fr", repoAliases: {}, ...extra,
});

function session(text: string): SessionCondensed {
  return {
    id: "s1", projectPath: "/p", projectNameHint: "p", jsonlPath: "/p/s1.jsonl", hash: "h", date: "2026-11-30",
    messages: text.split("\n---\n").map((t) => ({ role: "human" as const, text: t })), filesModified: [], estimatedTokens: 10, masked: [],
  };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "digest-limits"));
  oldPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${oldPath}`;
});
afterEach(() => {
  process.env.PATH = oldPath;
  fs.rmSync(dir, { recursive: true, force: true });
});

// The fake `claude` is a shell script: Windows can't run it, and spawnSync("claude") would find the
// real claude.exe instead (real calls, real sessions). These run on macOS and Linux only.
const posixOnly = process.platform === "win32" ? describe.skip : describe;

posixOnly("digest model", () => {
  it("reads sessions with Sonnet unless digestModel says otherwise", () => {
    expect(digestModelOf(config())).toBe("sonnet");
    expect(digestModelOf(config({ digestModel: "haiku" }))).toBe("haiku");
  });

  it("passes that model to claude, not mergeModel", async () => {
    fakeClaude(`echo '{"result":"pas du json"}'`);
    await expect(digestSessionWithRetry(session("bonjour"), config())).rejects.toThrow();
    expect(fs.readFileSync(path.join(dir, "args"), "utf8")).toContain("--model sonnet");
  });
});

posixOnly("limits are not retried", () => {
  it("stops after one call when Claude says the usage limit is reached", async () => {
    fakeClaude(`echo "Claude AI usage limit reached|1764500000"; exit 1`);
    await expect(digestSessionWithRetry(session("bonjour"), config())).rejects.toBeInstanceOf(ClaudeLimitError);
    expect(calls()).toBe(1);
  });

  it("stops after one call on an is_error envelope about a limit", async () => {
    fakeClaude(`echo '{"is_error":true,"result":"API Error: Rate limit reached"}'`);
    await expect(digestSessionWithRetry(session("bonjour"), config())).rejects.toBeInstanceOf(ClaudeLimitError);
    expect(calls()).toBe(1);
  });

  it("still retries once when the reply is not valid JSON", async () => {
    fakeClaude(`echo '{"result":"pas du json"}'`);
    await expect(digestSessionWithRetry(session("bonjour"), config())).rejects.not.toBeInstanceOf(ClaudeLimitError);
    expect(calls()).toBe(2);
  });

  it("does not read a long session a second time when all its parts failed", async () => {
    fakeClaude(`echo '{"result":"pas du json"}'`);
    const long = session(`${"mot ".repeat(700)}\n---\n${"mot ".repeat(700)}`);
    await expect(digestSessionWithRetry(long, config({ maxChunkTokens: 1000 }))).rejects.toThrow(/morceaux/);
    expect(calls()).toBe(4); // 2 parts × (one try + one retry), and no second pass
  }, 120_000);
});
