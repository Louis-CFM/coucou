import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverOtherSessions, exportKind, fromChatGPT, fromDeepSeek, readCodexSession, readGeminiSession } from "../src/others.js";

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "brain-others-test-"));
}

function write(file: string, text: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

describe("Codex CLI sessions", () => {
  it("reads the current line shape, skipping its context blocks", () => {
    const file = write(path.join(tmp(), "rollout.jsonl"), [
      { timestamp: "2026-12-01T10:00:00Z", type: "session_meta", payload: { id: "abc", cwd: "C:\\code\\shop", timestamp: "2026-12-01T10:00:00Z" } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>cwd</environment_context>" }] } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Fix the cart total" }] } },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done: rounding in cart.ts" }] } },
      { type: "response_item", payload: { type: "function_call", name: "shell" } },
    ].map(o => JSON.stringify(o)).join("\n"));
    const s = readCodexSession(file)!;
    expect(s).toMatchObject({ id: "codex-abc", source: "codex", date: "2026-12-01", project: "shop", title: "Fix the cart total" });
    expect(s.messages).toEqual([{ role: "user", text: "Fix the cart total" }, { role: "assistant", text: "Done: rounding in cart.ts" }]);
  });

  it("reads the older line shape", () => {
    const file = write(path.join(tmp(), "old.jsonl"), [
      { id: "old1", timestamp: "2025-05-02T08:00:00Z", cwd: "/home/a/api" },
      { type: "message", role: "user", content: [{ type: "input_text", text: "Add a /health route" }] },
    ].map(o => JSON.stringify(o)).join("\n"));
    expect(readCodexSession(file)).toMatchObject({ id: "codex-old1", project: "api", messages: [{ role: "user", text: "Add a /health route" }] });
  });

  it("gives nothing for a file with no message", () => {
    expect(readCodexSession(write(path.join(tmp(), "empty.jsonl"), "{}\nnot json\n"))).toBeNull();
  });
});

describe("Gemini CLI and Qwen Code chats", () => {
  it("reads a saved chat", () => {
    const file = write(path.join(tmp(), "session-1.json"), JSON.stringify({
      sessionId: "g1", startTime: "2026-11-30T09:00:00Z",
      messages: [{ type: "user", content: "Explain the build" }, { type: "gemini", content: "It runs tsc then vite." }, { type: "info", content: "x" }],
    }));
    expect(readGeminiSession(file, "gemini")).toMatchObject({
      id: "gemini-g1", source: "gemini", date: "2026-11-30",
      messages: [{ role: "user", text: "Explain the build" }, { role: "assistant", text: "It runs tsc then vite." }],
    });
  });

  it("finds every agent's sessions under a home folder", () => {
    const home = tmp();
    write(path.join(home, ".codex", "sessions", "2026", "12", "01", "rollout-a.jsonl"),
      JSON.stringify({ type: "message", role: "user", content: [{ type: "input_text", text: "codex question" }] }));
    write(path.join(home, ".gemini", "tmp", "abc", "chats", "session-x.json"),
      JSON.stringify({ messages: [{ type: "user", content: "gemini question" }] }));
    write(path.join(home, ".qwen", "tmp", "def", "chats", "session-y.json"),
      JSON.stringify({ messages: [{ type: "user", content: "qwen question" }] }));
    write(path.join(home, ".gemini", "tmp", "abc", "logs.json"), "[]");
    expect(discoverOtherSessions(home).map(s => s.source).sort()).toEqual(["codex", "gemini", "qwen"]);
  });
});

describe("chat app exports", () => {
  const chatgpt = [{
    title: "Trip to Lyon", create_time: 1764500000, update_time: 1764500100, conversation_id: "c1", current_node: "n3",
    mapping: {
      n0: { id: "n0", parent: null, message: null },
      n1: { id: "n1", parent: "n0", message: { author: { role: "system" }, content: { content_type: "text", parts: [""] } } },
      n2: { id: "n2", parent: "n1", message: { author: { role: "user" }, content: { content_type: "text", parts: ["Trains to Lyon?"] } } },
      n3: { id: "n3", parent: "n2", message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["TGV from Bordeaux, 2 h."] } } },
      n9: { id: "n9", parent: "n2", message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["(a regenerated answer)"] } } },
    },
  }];

  it("tells the exports apart", () => {
    expect(exportKind(chatgpt)).toBe("chatgpt");
    expect(exportKind([{ uuid: "u", chat_messages: [] }])).toBe("claude");
    expect(exportKind({})).toBe("unknown");
  });

  it("reads ChatGPT's branch that was kept, in order", () => {
    const [c] = fromChatGPT(chatgpt);
    expect(c).toMatchObject({ uuid: "chatgpt-c1", name: "Trip to Lyon", source: "chatgpt", link: "https://chatgpt.com/c/c1" });
    expect(c!.chat_messages.map(m => [m.sender, m.text])).toEqual([["human", "Trains to Lyon?"], ["assistant", "TGV from Bordeaux, 2 h."]]);
  });

  it("reads DeepSeek's fragments, without the thinking", () => {
    const data = [{
      id: "d1", title: "Regex", inserted_at: "2026-10-01T10:00:00Z",
      mapping: {
        root: { id: "root", parent: null, message: null },
        "1": { id: "1", parent: "root", message: { fragments: [{ type: "REQUEST", content: "Match an email" }] } },
        "2": { id: "2", parent: "1", message: { fragments: [{ type: "THINK", content: "hmm" }, { type: "RESPONSE", content: "^\\S+@\\S+$" }] } },
      },
    }];
    expect(exportKind(data)).toBe("deepseek");
    const [c] = fromDeepSeek(data);
    expect(c).toMatchObject({ uuid: "deepseek-d1", source: "deepseek" });
    expect(c!.chat_messages.map(m => m.text)).toEqual(["Match an email", "^\\S+@\\S+$"]);
  });
});
