import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { expandHome } from "./utils.js";

export interface BrainConfig {
  brainPath: string;
  claudeProjectsPath: string;
  repoPaths: string[];
  additionalRepoPaths?: string[];
  excludeProjectDirs?: string[];
  repoScanMaxDepth?: number;
  chunkModel: string;
  mergeModel: string;
  /** Model that reads each session to write its record (`brain ingest`). Defaults to Sonnet. */
  digestModel?: string;
  /** Coucou Cloud: its address, the GitHub App's client id (device flow), and where to install the app. Not secrets. */
  cloudUrl?: string;
  cloudClientId?: string;
  cloudInstallUrl?: string;
  maxChunkTokens: number;
  language: string;
  repoAliases: Record<string, string>;
  /** Sessions modified less than this many minutes ago are skipped (active session guard) */
  activeSessionMinutes?: number;

  // ── Depth tiers ────────────────────────────────────────────────────────────
  /**
   * "search" (default) — Level 1: raw text FTS only, no LLM.
   * "live"             — Level 2: digest new sessions on the fly after they end.
   * "full"             — Level 3: backfill all past sessions in background.
   */
  depth?: "search" | "live" | "full";
  /** Path to Claude.ai export zip or folder (used by `brain index`). */
  claudeExportPath?: string;
  /** Level 3: max sessions to digest per day (backfill rate limit). */
  dailyLimit?: number;
  /** Level 3: parallel `claude -p` calls for backfill (default 3). */
  concurrency?: number;
}

/**
 * The user's own settings: ~/CoucouBrain/.state/config.json. It lives with the memory, not in the
 * package, so an `npm update -g coucou-brain` keeps it (`brain config set` writes there).
 */
export function userConfigPath(brainPath = "~/CoucouBrain"): string {
  return path.join(expandHome(brainPath), ".state", "config.json");
}

/** The Mac's language ("fr", "en"…), for the prompts and what brain writes, when none is set. */
export function systemLanguage(): string {
  const fromEnv = (process.env.LC_ALL || process.env.LANG || "").slice(0, 2).toLowerCase();
  if (process.platform === "darwin") {
    try {
      const r = spawnSync("defaults", ["read", "-g", "AppleLocale"], { encoding: "utf8", timeout: 2000 });
      const locale = (r.stdout ?? "").trim();
      if (/^[a-z]{2}/i.test(locale)) return locale.slice(0, 2).toLowerCase();
    } catch { /* below */ }
  }
  if (/^[a-z]{2}$/.test(fromEnv) && fromEnv !== "c") return fromEnv;
  try { return Intl.DateTimeFormat().resolvedOptions().locale.slice(0, 2).toLowerCase() || "en"; } catch { return "en"; }
}

function readJson(file: string): Partial<BrainConfig> {
  if (!fs.existsSync(file)) return {};
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; }
}

/**
 * Load config: the package's brain.config.json, then brain.config.local.json next to it (a dev
 * checkout), then the user's ~/CoucouBrain/.state/config.json. No language set → the Mac's.
 */
export function loadConfig(): BrainConfig {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const basePath = path.join(dir, "..", "brain.config.json");
  const localPath = path.join(dir, "..", "brain.config.local.json");

  if (!fs.existsSync(basePath)) {
    throw new Error(`Config not found: ${basePath}`);
  }

  const base: BrainConfig = JSON.parse(fs.readFileSync(basePath, "utf8"));
  const merged: BrainConfig = { ...base, ...readJson(localPath) };
  const config: BrainConfig = { ...merged, ...readJson(userConfigPath(merged.brainPath)) };
  if (!config.language) config.language = systemLanguage();
  return config;
}

/** Resolve the brain's state/digestion directory (excluded from ingestion) */
export function digestionDir(config: BrainConfig): string {
  return path.join(expandHome(config.brainPath), ".state", "digestion");
}
