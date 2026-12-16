/** brain-hooks.json names the real hooks folder, and is written even without HOME (#1265). */
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeHooksConfig } from "../src/fts.js";
import type { BrainConfig } from "../src/config.js";

const saved = { ...process.env };
afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...saved };
});

const cfg = (dir: string) => ({ brainPath: dir } as unknown as BrainConfig);

describe("writeHooksConfig", () => {
  it("points hooksDir at the package's hooks folder", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hookscfg"));
    process.env.CLAUDE_CONFIG_DIR = tmp;
    writeHooksConfig(cfg(tmp));
    const written = JSON.parse(fs.readFileSync(path.join(tmp, "brain-hooks.json"), "utf8"));
    expect(fs.existsSync(path.join(written.hooksDir, "brain-prompt.js"))).toBe(true);
  });

  it("falls back to the home folder when CLAUDE_CONFIG_DIR is unset", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "hookshome"));
    fs.mkdirSync(path.join(home, ".claude"));
    delete process.env.CLAUDE_CONFIG_DIR;
    vi.spyOn(os, "homedir").mockReturnValue(home);
    writeHooksConfig(cfg(home));
    expect(fs.existsSync(path.join(home, ".claude", "brain-hooks.json"))).toBe(true);
  });
});
