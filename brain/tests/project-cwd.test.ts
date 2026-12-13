/** A project is named after the folder Claude Code ran in, not a guess from the encoded folder name (#1266). */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readSession } from "../src/collect.js";
import { projectNameFromCwd } from "../src/utils.js";

const BS = String.fromCharCode(92);
const WIN = ["C:", "Users", "me", "Projets", "my-app"].join(BS);

function session(cwd: string | null): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cwdtest"));
  const proj = path.join(dir, "-x-Projets-my-app");
  fs.mkdirSync(proj);
  const file = path.join(proj, "s1.jsonl");
  const line = (o: object) => JSON.stringify(o);
  fs.writeFileSync(
    file,
    [
      line({ type: "user", ...(cwd ? { cwd } : {}), message: { role: "user", content: "hello there" } }),
      line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } }),
    ].join("\n"),
  );
  return file;
}

describe("projectNameFromCwd", () => {
  it("keeps a dash in the folder name, on POSIX and Windows paths", () => {
    expect(projectNameFromCwd("/x/Projets/my-app")).toBe("my-app");
    expect(projectNameFromCwd(WIN)).toBe("my-app");
    expect(projectNameFromCwd("/x/Projets/my-app/")).toBe("my-app");
  });
});

describe("readSession name hint", () => {
  it("uses the cwd Claude Code recorded", () => {
    expect(readSession(session("/x/Projets/my-app")).projectNameHint).toBe("my-app");
    expect(readSession(session(WIN)).projectNameHint).toBe("my-app");
  });
  it("falls back to the encoded folder name without a cwd", () => {
    expect(readSession(session(null)).projectNameHint).toBeTruthy();
  });
});
