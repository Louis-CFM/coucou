/**
 * What keeps brain's digestion polite when an app starts it in the background (`brain ingest
 * --background`, what Coucou on Windows and Linux does every hour).
 *
 * Each digest is a `claude -p` call: it spends the user's own Claude limit. So a background run
 *   - does nothing at the default depth ("search" reads no model at all),
 *   - never digests more than `dailyLimit` sessions a day (20 unless set),
 *   - never runs twice at once (a lock with the process id),
 *   - tells the app how far it is (a progress file), so the app can show it and stop it.
 * A run typed by hand (`brain ingest`) is the user's own choice and keeps its old behaviour,
 * except for the lock and the progress file.
 */
import fs from "node:fs";
import path from "node:path";
import type { BrainConfig } from "./config.js";
import { expandHome } from "./utils.js";

/** Sessions a background run may digest per day when the config says nothing. */
export const DEFAULT_DAILY_LIMIT = 20;
/** Live depth only reads sessions that ended this recently; full depth reads the whole history. */
export const LIVE_WINDOW_DAYS = 7;
/** Failures in a row after which a run stops asking Claude (a refusal we do not know yet). */
export const MAX_FAILURES_IN_A_ROW = 3;
/** A lock older than this is a run that died without cleaning up. */
const LOCK_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export function stateDir(config: BrainConfig): string {
  return path.join(expandHome(config.brainPath), ".state");
}

// ── What a background run may do ──────────────────────────────────────────────

export interface BackgroundPlan {
  run: boolean;
  /** Why it does nothing (`depth`), or how much it may do. */
  reason?: "depth" | "budget";
  /** Sessions it may digest now. */
  max: number;
  /** Only sessions newer than this date (YYYY-MM-DD), for the live depth. */
  since?: string;
}

export function dailyLimitOf(config: BrainConfig): number {
  const n = Number(config.dailyLimit);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_DAILY_LIMIT;
}

export function backgroundPlan(config: BrainConfig, now = new Date()): BackgroundPlan {
  const depth = config.depth ?? "search";
  if (depth === "search") return { run: false, reason: "depth", max: 0 };
  const left = Math.max(0, dailyLimitOf(config) - digestedToday(config, now));
  if (left === 0) return { run: false, reason: "budget", max: 0 };
  if (depth === "live") {
    const since = new Date(now.getTime() - LIVE_WINDOW_DAYS * 86_400_000);
    return { run: true, max: left, since: since.toISOString().slice(0, 10) };
  }
  return { run: true, max: left };
}

// ── The day's count ───────────────────────────────────────────────────────────

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

function countFile(config: BrainConfig): string {
  return path.join(stateDir(config), "digest-today.json");
}

export function digestedToday(config: BrainConfig, now = new Date()): number {
  try {
    const j = JSON.parse(fs.readFileSync(countFile(config), "utf8")) as { day?: string; count?: number };
    return j.day === dayOf(now) && Number.isFinite(j.count) ? Number(j.count) : 0;
  } catch {
    return 0;
  }
}

/** One more session digested today (every run counts, hand-started or not). */
export function countDigest(config: BrainConfig, now = new Date()): void {
  try {
    fs.mkdirSync(stateDir(config), { recursive: true });
    fs.writeFileSync(countFile(config), JSON.stringify({ day: dayOf(now), count: digestedToday(config, now) + 1 }));
  } catch { /* the count is a safety net, never a reason to fail */ }
}

// ── One run at a time ─────────────────────────────────────────────────────────

function lockFile(config: BrainConfig): string {
  return path.join(stateDir(config), "ingest.lock");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** True when this process now holds the lock; false when another live run holds it. */
export function takeLock(config: BrainConfig, now = Date.now()): boolean {
  const file = lockFile(config);
  try {
    const held = JSON.parse(fs.readFileSync(file, "utf8")) as { pid?: number; at?: number };
    if (held.pid && held.pid !== process.pid && alive(held.pid) && now - Number(held.at ?? 0) < LOCK_MAX_AGE_MS) {
      return false;
    }
  } catch { /* no lock, or a broken one: ours */ }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: now }));
  } catch { /* cannot lock: run anyway rather than never */ }
  return true;
}

export function dropLock(config: BrainConfig): void {
  try {
    const held = JSON.parse(fs.readFileSync(lockFile(config), "utf8")) as { pid?: number };
    if (held.pid === process.pid) fs.unlinkSync(lockFile(config));
  } catch { /* already gone */ }
}

// ── Progress, for the app ─────────────────────────────────────────────────────

export interface DigestProgress {
  running: boolean;
  done: number;
  total: number;
  /** Process id of the run, so the app can stop it. */
  pid: number;
}

function progressFile(config: BrainConfig): string {
  return path.join(stateDir(config), "ingest-progress.json");
}

export function writeProgress(config: BrainConfig, done: number, total: number): void {
  try {
    fs.mkdirSync(stateDir(config), { recursive: true });
    fs.writeFileSync(progressFile(config), JSON.stringify({ running: true, done, total, pid: process.pid }));
  } catch { /* progress is only a display */ }
}

export function clearProgress(config: BrainConfig): void {
  try { fs.unlinkSync(progressFile(config)); } catch { /* none */ }
}

/** The run in progress, or null (also when the file is left over from a run that died). */
export function readProgress(config: BrainConfig): DigestProgress | null {
  try {
    const p = JSON.parse(fs.readFileSync(progressFile(config), "utf8")) as DigestProgress;
    return p.running && p.pid && alive(p.pid) ? p : null;
  } catch {
    return null;
  }
}

// ── Failures in a row ─────────────────────────────────────────────────────────

/** Stops a run that keeps failing: Claude is refusing for a reason we do not recognise. */
export class FailureBreaker {
  private row = 0;
  constructor(private readonly max = MAX_FAILURES_IN_A_ROW) {}
  ok(): void { this.row = 0; }
  /** Returns true when the run should stop. */
  failed(): boolean { return ++this.row >= this.max; }
}
