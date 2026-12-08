import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { forgetInternalSessions, isBrainTempPath } from "../src/internal.js";
import { Manifest } from "../src/manifest.js";
import type { BrainConfig } from "../src/config.js";

describe("isBrainTempPath", () => {
  it("knows brain's temporary folders", () => {
    expect(isBrainTempPath("/Users/a/.claude/projects/-private-var-folders-tc-T-brain-digest-BIgmfw/2d38.jsonl")).toBe(true);
    expect(isBrainTempPath("-private-var-folders-tc-T-brain-mochi-h5BTsW")).toBe(true);
    expect(isBrainTempPath("-Users-a-Developer-coucou-brain")).toBe(false);
    expect(isBrainTempPath("-Users-a-Developer-brain-digest-notes")).toBe(false);
  });
});

describe("forgetInternalSessions", () => {
  it("drops what only brain's own sessions brought and keeps the rest", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "brain-test-home-"));
    const config = { brainPath: base } as unknown as BrainConfig;
    fs.mkdirSync(path.join(base, ".state", "proj"), { recursive: true });
    fs.mkdirSync(path.join(base, "records"), { recursive: true });
    fs.mkdirSync(path.join(base, "projects"), { recursive: true });
    const m = new Manifest(base);
    m.upsertSession({ id: "b5271cfb-aaaa-bbbb-cccc-000000000001", project_path: "-tmp-T-brain-digest-AbC123", jsonl_path: "/x/-tmp-T-brain-digest-AbC123/b5271cfb.jsonl", hash: "h1" });
    m.markSessionDone("b5271cfb-aaaa-bbbb-cccc-000000000001", "rec_20261128_portfo_b5271cfb", ["t"]);
    m.upsertSession({ id: "1234abcd-aaaa-bbbb-cccc-000000000002", project_path: "-Users-a-coucou", jsonl_path: "/x/-Users-a-coucou/real.jsonl", hash: "h2" });
    m.markSessionDone("1234abcd-aaaa-bbbb-cccc-000000000002", "rec_20261128_coucou_1234abcd", ["coucou"]);
    m.close();
    fs.writeFileSync(path.join(base, "records", "2026-11-28_t_b5271cfb.md"), "x");
    fs.writeFileSync(path.join(base, "records", "2026-11-28_coucou_1234abcd.md"), "x");
    const el = (id: string, sources: string[]) => ({ id, sources, text: id });
    fs.writeFileSync(path.join(base, ".state", "proj", "proj_t.json"), JSON.stringify({ id: "proj_t", elements: [el("a", ["rec_20261128_t_b5271cfb"])] }));
    fs.writeFileSync(path.join(base, "projects", "t.md"), "x");
    fs.writeFileSync(path.join(base, ".state", "proj", "proj_coucou.json"), JSON.stringify({ id: "proj_coucou", elements: [el("b", ["rec_20261128_t_b5271cfb"]), el("c", ["rec_20261128_coucou_1234abcd", "rec_20261128_portfo_b5271cfb"]), el("d", ["rec_20261128_coucou_1234abcd"])] }));

    expect(forgetInternalSessions(config)).toEqual({ sessions: 1, records: 1, memories: 2 });
    expect(fs.existsSync(path.join(base, "records", "2026-11-28_t_b5271cfb.md"))).toBe(false);
    expect(fs.existsSync(path.join(base, "records", "2026-11-28_coucou_1234abcd.md"))).toBe(true);
    expect(fs.existsSync(path.join(base, "projects", "t.md"))).toBe(false);
    expect(fs.existsSync(path.join(base, ".state", "proj", "proj_t.json"))).toBe(false);
    const coucou = JSON.parse(fs.readFileSync(path.join(base, ".state", "proj", "proj_coucou.json"), "utf8"));
    expect(coucou.elements.map((e: { id: string; sources: string[] }) => [e.id, e.sources])).toEqual([["c", ["rec_20261128_coucou_1234abcd"]], ["d", ["rec_20261128_coucou_1234abcd"]]]);
    const m2 = new Manifest(base); expect(m2.getSession("b5271cfb-aaaa-bbbb-cccc-000000000001")?.status).toBe("ignored"); expect(m2.getSession("1234abcd-aaaa-bbbb-cccc-000000000002")?.status).toBe("done"); m2.close();
    // louis.json-style states (not proj_) keep their file even when emptied; a second pass finds nothing left
    fs.writeFileSync(path.join(base, ".state", "proj", "louis.json"), JSON.stringify({ id: "louis", elements: [el("p", ["rec_20261128_t_b5271cfb"])] }));
    expect(forgetInternalSessions(config)).toEqual({ sessions: 0, records: 0, memories: 1 });
    expect(fs.existsSync(path.join(base, ".state", "proj", "louis.json"))).toBe(true);
    expect(forgetInternalSessions(config)).toEqual({ sessions: 0, records: 0, memories: 0 });
  });
});
