import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrainConfig } from "../src/config.js";
import {
  backgroundPlan, countDigest, dailyLimitOf, digestedToday, takeLock, dropLock, writeProgress, readProgress,
  clearProgress, FailureBreaker, DEFAULT_DAILY_LIMIT, LIVE_WINDOW_DAYS,
} from "../src/background.js";
import { LIMIT_RE } from "../src/digest.js";

let dir: string;
const config = (extra: Partial<BrainConfig> = {}): BrainConfig => ({
  brainPath: dir, claudeProjectsPath: path.join(dir, "none"), repoPaths: [],
  chunkModel: "sonnet", mergeModel: "opus", maxChunkTokens: 100000, language: "en", repoAliases: {}, ...extra,
});

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-background")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe("what a background run may do", () => {
  it("does nothing at the default depth, so no model is read until the user chooses", () => {
    expect(backgroundPlan(config())).toMatchObject({ run: false, reason: "depth" });
    expect(backgroundPlan(config({ depth: "search" }))).toMatchObject({ run: false, reason: "depth" });
  });

  it("starts small: 20 sessions a day unless the config says otherwise", () => {
    expect(DEFAULT_DAILY_LIMIT).toBe(20);
    expect(dailyLimitOf(config())).toBe(20);
    expect(backgroundPlan(config({ depth: "full" }))).toEqual({ run: true, max: 20 });
    expect(dailyLimitOf(config({ dailyLimit: 5 }))).toBe(5);
    expect(dailyLimitOf(config({ dailyLimit: -3 }))).toBe(20);
    expect(dailyLimitOf(config({ dailyLimit: 0 }))).toBe(0);
  });

  it("live depth only reads the last days; full depth reads everything", () => {
    const now = new Date("2026-12-10T12:00:00Z");
    const live = backgroundPlan(config({ depth: "live" }), now);
    expect(live.run).toBe(true);
    expect(live.since).toBe("2026-12-03");
    expect(LIVE_WINDOW_DAYS).toBe(7);
    expect(backgroundPlan(config({ depth: "full" }), now).since).toBeUndefined();
  });

  it("stops for the day once the limit is spent, and starts again tomorrow", () => {
    const c = config({ depth: "full", dailyLimit: 3 });
    const day = new Date("2026-12-10T08:00:00Z");
    for (let i = 0; i < 2; i++) countDigest(c, day);
    expect(digestedToday(c, day)).toBe(2);
    expect(backgroundPlan(c, day)).toEqual({ run: true, max: 1 });
    countDigest(c, day);
    expect(backgroundPlan(c, day)).toMatchObject({ run: false, reason: "budget" });
    expect(backgroundPlan(c, new Date("2026-12-11T08:00:00Z"))).toEqual({ run: true, max: 3 });
  });

  it("a daily limit of 0 switches digestion off", () => {
    expect(backgroundPlan(config({ depth: "full", dailyLimit: 0 }))).toMatchObject({ run: false, reason: "budget" });
  });
});

describe("one run at a time", () => {
  it("refuses a second run while the first is alive, and takes over a dead one", () => {
    const c = config();
    fs.mkdirSync(path.join(dir, ".state"), { recursive: true });
    const lock = path.join(dir, ".state", "ingest.lock");
    // Another live process (the parent of this test) holds it.
    fs.writeFileSync(lock, JSON.stringify({ pid: process.ppid, at: Date.now() }));
    expect(takeLock(c)).toBe(false);
    // A process that is gone does not hold anything.
    fs.writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() }));
    expect(takeLock(c)).toBe(true);
    expect(JSON.parse(fs.readFileSync(lock, "utf8")).pid).toBe(process.pid);
    dropLock(c);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it("a lock older than six hours is stale even if its pid is alive", () => {
    const c = config();
    fs.mkdirSync(path.join(dir, ".state"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".state", "ingest.lock"), JSON.stringify({ pid: process.ppid, at: Date.now() - 7 * 3600_000 }));
    expect(takeLock(c)).toBe(true);
  });

  it("a broken lock file does not block", () => {
    const c = config();
    fs.mkdirSync(path.join(dir, ".state"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".state", "ingest.lock"), "not json");
    expect(takeLock(c)).toBe(true);
  });
});

describe("progress, for the app", () => {
  it("shows how far the run is, with the process id to stop it", () => {
    const c = config();
    expect(readProgress(c)).toBeNull();
    writeProgress(c, 3, 20);
    expect(readProgress(c)).toEqual({ running: true, done: 3, total: 20, pid: process.pid });
    clearProgress(c);
    expect(readProgress(c)).toBeNull();
  });

  it("ignores a progress file left by a run that died", () => {
    const c = config();
    fs.mkdirSync(path.join(dir, ".state"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".state", "ingest-progress.json"), JSON.stringify({ running: true, done: 1, total: 9, pid: 2 ** 22 + 12345 }));
    expect(readProgress(c)).toBeNull();
  });
});

describe("failures in a row", () => {
  it("stops after three, and a success starts the count again", () => {
    const b = new FailureBreaker();
    expect(b.failed()).toBe(false);
    expect(b.failed()).toBe(false);
    b.ok();
    expect(b.failed()).toBe(false);
    expect(b.failed()).toBe(false);
    expect(b.failed()).toBe(true);
  });
});

describe("what Claude says when the limit is spent", () => {
  // A refusal like these must stop the run instead of being asked again for every session.
  it.each([
    "5-hour limit reached ∙ resets 3pm",
    "You've hit your limit · resets 9:30pm",
    "Claude usage limit reached",
    "You're out of extra usage",
    "Weekly limit reached",
    "Session limit reached",
    "API Error: Rate limit exceeded",
  ])("%s", (text) => {
    expect(LIMIT_RE.test(text)).toBe(true);
  });
  it("a plain failure is not a limit", () => {
    expect(LIMIT_RE.test("claude exited 1: segmentation fault")).toBe(false);
  });
});
