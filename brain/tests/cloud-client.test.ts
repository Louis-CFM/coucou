import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrainConfig } from "../src/config.js";
import { addPreset, loadMochi, runDue, setEnabled } from "../src/mochis.js";
import type { Sh } from "../src/agents.js";
import { cloudDecide, cloudKey, cloudLogin, cloudMove, cloudRuns, readCloudConfig, type TokenStore } from "../src/cloud-client.js";

let dir: string;
let repo: string;
let config: BrainConfig;
let token: string | null;
let calls: { url: string; method: string; body?: any; headers: Record<string, string> }[];
let answers: [RegExp, (body: any) => { status?: number; json: unknown }][];

const store: TokenStore = { read: () => token, write: (t) => { token = t; } };
const sh: Sh = (cmd, args) => cmd === "git" && args[0] === "remote"
  ? { status: 0, stdout: "origin\tgit@github.com:Louis-CFM/coucou.git (fetch)\n", stderr: "" }
  : { status: 0, stdout: "", stderr: "" };
const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  const raw = init?.body ? String(init.body) : undefined;
  const body = raw ? (() => { try { return JSON.parse(raw); } catch { return Object.fromEntries(new URLSearchParams(raw)); } })() : undefined;
  calls.push({ url, method, body, headers: (init?.headers ?? {}) as Record<string, string> });
  const hit = answers.find(([re]) => re.test(`${method} ${url}`));
  const a = hit ? hit[1](body) : { status: 404, json: { error: "no route" } };
  return new Response(JSON.stringify(a.json), { status: a.status ?? 200 });
}) as typeof fetch;
const deps = () => ({ fetch: fakeFetch, store, sh, sleep: async () => {}, say: () => {} });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-client"));
  repo = path.join(dir, "repo");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  config = {
    brainPath: path.join(dir, "brain"), claudeProjectsPath: path.join(dir, "none"), repoPaths: [],
    chunkModel: "sonnet", mergeModel: "opus", maxChunkTokens: 100000, language: "fr", repoAliases: {},
  };
  token = null;
  calls = [];
  let polls = 0;
  answers = [
    [/POST https:\/\/github\.com\/login\/device\/code/, () => ({ json: { device_code: "dc", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", interval: 5, expires_in: 900 } })],
    [/POST https:\/\/github\.com\/login\/oauth\/access_token/, () => (++polls < 2 ? { json: { error: "authorization_pending" } } : { json: { access_token: "ghu_x" } })],
    [/POST https:\/\/cloud\.test\/v1\/login/, () => ({ json: { token: "f".repeat(64), login: "Louis-CFM", installations: ["Louis-CFM"] } })],
    [/PUT https:\/\/cloud\.test\/v1\/anthropic-key/, () => ({ json: { ok: true } })],
    [/PUT https:\/\/cloud\.test\/v1\/mochis/, (b) => ({ json: { ok: true, mochis: b.mochis.length } })],
    [/GET https:\/\/cloud\.test\/v1\/runs/, () => ({ json: { runs: [{ id: "r1", mochi_id: "pr-reviewer", repo: "Louis-CFM/coucou", item_number: 1148, status: "done", cost_usd: 0.17, proposal_state: "waiting" }] } })],
    [/POST https:\/\/cloud\.test\/v1\/runs\/r1\/apply/, () => ({ json: { url: "https://github.com/x#review" } })],
  ];
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("brain cloud", () => {
  it("signs in with GitHub's device flow, keeps the Cloud token in the store and only the address on disk", async () => {
    const r = await cloudLogin(config, { url: "https://cloud.test/", clientId: "Iv1.abc" }, deps());
    expect(r).toEqual({ login: "Louis-CFM", installations: ["Louis-CFM"] });
    expect(token).toBe("f".repeat(64));
    expect(readCloudConfig(config)).toEqual({ url: "https://cloud.test", clientId: "Iv1.abc", login: "Louis-CFM" });
    expect(fs.readFileSync(path.join(config.brainPath, ".state", "cloud", "config.json"), "utf8")).not.toContain("ffff");
    expect(calls.find(c => c.url.endsWith("/v1/login"))!.body).toEqual({ github_token: "ghu_x" });
    expect(calls.filter(c => c.url.includes("access_token"))).toHaveLength(2);
  });

  it("refuses to talk to the Cloud before signing in", async () => {
    await expect(cloudRuns(config, deps())).rejects.toThrow(/brain cloud login/);
  });

  it("sends the key with the brain's language, with the Cloud token", async () => {
    await cloudLogin(config, { url: "https://cloud.test", clientId: "Iv1.abc" }, deps());
    await cloudKey(config, deps(), "sk-ant-test");
    const put = calls.find(c => c.url.endsWith("/v1/anthropic-key"))!;
    expect(put.body).toEqual({ key: "sk-ant-test", language: "fr" });
    expect(put.headers.authorization).toBe(`Bearer ${"f".repeat(64)}`);
    await expect(cloudKey(config, deps(), null)).rejects.toThrow(/brain mochi key/);
  });

  it("moves a PR Mochi to the Cloud: the file says so, the Cloud gets the list, the Mac stops watching", async () => {
    await cloudLogin(config, { url: "https://cloud.test", clientId: "Iv1.abc" }, deps());
    const m = addPreset(config, "pr-reviewer", { repo });
    setEnabled(config, m.id, true);
    expect(await cloudMove(config, m.id, true, deps())).toBe(1);
    expect(loadMochi(config, m.id)!.cloud).toBe(true);
    const sent = calls.filter(c => c.url.endsWith("/v1/mochis")).at(-1)!.body.mochis;
    expect(sent).toEqual([expect.objectContaining({ id: m.id, repo: "Louis-CFM/coucou", trigger: "pr-opened", enabled: true, budget_cents: 100 })]);

    // the Mac no longer polls GitHub for it
    let ran = false;
    runDue(config, { sh, repoRun: () => { ran = true; return { summary: "", proposal: null }; }, onNote: () => { ran = true; } });
    expect(ran).toBe(false);

    // back on the Mac
    expect(await cloudMove(config, m.id, false, deps())).toBe(0);
    expect(loadMochi(config, m.id)!.cloud).toBe(false);
    expect(fs.readFileSync(loadMochi(config, m.id)!.file, "utf8")).not.toMatch(/^cloud:/m);
  });

  it("only takes Mochis the Cloud can run, and keeps the Mac watching when the Cloud says no", async () => {
    await cloudLogin(config, { url: "https://cloud.test", clientId: "Iv1.abc" }, deps());
    const night = addPreset(config, "night-shift", { repo });
    await expect(cloudMove(config, night.id, true, deps())).rejects.toThrow(/nouvelles PR/);
    const pr = addPreset(config, "pr-reviewer", { repo });
    answers.unshift([/PUT https:\/\/cloud\.test\/v1\/mochis/, () => ({ status: 401, json: { error: "sign in from Coucou first" } })]);
    await expect(cloudMove(config, pr.id, true, deps())).rejects.toThrow(/sign in/);
    expect(loadMochi(config, pr.id)!.cloud).toBe(false);
  });

  it("lists the runs and posts one on the click", async () => {
    await cloudLogin(config, { url: "https://cloud.test", clientId: "Iv1.abc" }, deps());
    expect((await cloudRuns(config, deps()))[0]).toMatchObject({ id: "r1", proposal_state: "waiting" });
    expect(await cloudDecide(config, "r1", true, deps())).toEqual({ url: "https://github.com/x#review" });
  });
});
