// The chat view (src/views/chat.ts) on a fake DOM, through the real bridge:
// the 3-tier model selector opens in place for an empty chat, asks for a
// provider's models only once picked and authorized, removes redundant toolbar
// pills above the composer, relocates Mail into the composer tools menu, and
// preserves conversation history when switching models mid-chat.

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

installFakeDom();
// Simulate Windows WebView2 so Mail integration in the tools menu is exercised.
Object.defineProperty(globalThis, "navigator", {
  value: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
  configurable: true,
});

const { buildPrompt } = await import("../src/views/chat.ts");
const { DEFAULT_SETTINGS, State } = await import("../src/core/state.ts");
const { MailChat } = await import("../src/core/mail.ts");
const { chatPromptHeight, islandSize } = await import("../src/core/layout.ts");

/** What the mocked Rust side answers, by command. */
let answers;
const plainInvoke = internals.invoke;
internals.invoke = async (cmd, args) => {
  const result = await plainInvoke(cmd, args);
  if (cmd in answers) return typeof answers[cmd] === "function" ? answers[cmd](args) : answers[cmd];
  return result;
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let view;
let heightChanges;
beforeEach(() => {
  calls.length = 0;
  answers = {};
  heightChanges = 0;
  MailChat.on = false;
  document.body.replaceChildren();
  State.mode = "expanded";
  State.chatPicking = false;
  State.settings = { ...DEFAULT_SETTINGS, chatModels: {} };
  State.chatHistory = [];
  State.stateOverride = null;
  State.view = "prompt";
  State.droppedFile = null;
  view = buildPrompt(() => { heightChanges++; });
});

const $ = (cls) => view.el.querySelector(cls);
const chips = () => view.el.find(".picker-chip").map((c) => c.textContent);
const models = () => view.el.find(".picker-model").map((m) => m.textContent);
const menuItems = () => document.body.find(".dd-item");

test("redundant Mail and current-model pills are removed from above the composer", () => {
  view.sync();
  assert.equal($(".model-row"), null);
  assert.equal($(".model-btn"), null);
  assert.equal($(".mail-toggle"), null);
  assert.ok($(".chat-tools-btn"));
  assert.equal($(".chat-model-notice").classList.contains("on"), false);
});

test("model selector expands chat height cleanly when picking", () => {
  assert.equal(chatPromptHeight(0, false), 240);
  assert.equal(chatPromptHeight(0, true), 300);
  assert.equal(islandSize("expanded", "prompt", 0, true).h, 300);
});

test("a provider without a key is never asked for its models", async () => {
  answers.secret_present = false;
  answers.claude_ready = false;
  view.sync();
  await flush();
  assert.ok($(".chat-body").classList.contains("picking"));
  assert.equal(State.chatPicking, true);
  assert.deepEqual(chips(), ["Anthropic", "Google", "OpenAI", "OpenRouter"]);
  assert.equal(sent("claude_ready").length, 1);
  assert.deepEqual(sent("chat_models"), []);
  assert.match($(".picker-status").textContent, /No API key/);
});

test("without a key, Claude Code standing in still lists Claude's models", async () => {
  answers.secret_present = false;
  answers.claude_ready = true;
  answers.chat_models = [{ id: "claude-opus-5", label: "Claude Opus 5" }];
  view.sync();
  await flush();
  assert.deepEqual(sent("secret_present"), []);
  assert.deepEqual(sent("chat_models"), [{ provider: "anthropic" }]);
  assert.deepEqual(models(), ["Claude Opus 5"]);
});

test("with a key, models are listed and picking one in empty state updates selection without closing", async () => {
  answers.secret_present = true;
  answers.claude_ready = true;
  answers.chat_models = [
    { id: "claude-opus-5", label: "Claude Opus 5" },
    { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
  ];
  view.sync();
  await flush();
  assert.deepEqual(sent("chat_models"), [{ provider: "anthropic" }]);
  assert.deepEqual(models(), ["Claude Opus 5", "Claude Sonnet 5"]);

  const rows = view.el.find(".picker-model");
  assert.ok(rows[0].classList.contains("on"));
  assert.ok(!rows[1].classList.contains("on"));

  rows[1].fire("click");
  assert.equal(State.settings.model, "claude-sonnet-5");
  assert.equal(sent("save_settings").at(-1).settings.model, "claude-sonnet-5");
  assert.ok($(".chat-body").classList.contains("picking"), "empty chat retains 3-tier selector layout");
  assert.ok(!rows[0].classList.contains("on"));
  assert.ok(rows[1].classList.contains("on"));
  assert.equal($(".chat-model-notice").classList.contains("on"), false, "no duplicate indicator while list is open");
});

test("switching provider updates tabs in place and asks the new provider only", async () => {
  answers.secret_present = (args) => args.key === "google-api-key";
  answers.chat_models = (args) => (args.provider === "google" ? [{ id: "gemini-2.5-flash", label: "gemini-2.5-flash" }] : []);
  view.sync();
  await flush();
  assert.deepEqual(sent("chat_models"), []);

  const chipElsBefore = view.el.find(".picker-chip");
  chipElsBefore[1].fire("click");
  await flush();
  const chipElsAfter = view.el.find(".picker-chip");
  assert.equal(chipElsBefore[1], chipElsAfter[1], "provider tab DOM nodes are reused without remounting");
  assert.ok(chipElsAfter[1].classList.contains("on"));
  assert.equal(State.settings.chatProvider, "google");
  assert.deepEqual(sent("chat_models"), [{ provider: "google" }]);
  // The saved model was not offered: the flash one is kept instead, and saved.
  assert.equal(State.settings.chatModels.google, "gemini-2.5-flash");
  assert.equal(sent("save_settings").at(-1).settings.chatModels.google, "gemini-2.5-flash");
  assert.deepEqual(models(), ["gemini-2.5-flash"]);
});

test("empty model list and API errors render actionable states", async () => {
  answers.secret_present = true;
  answers.claude_ready = true;
  answers.chat_models = [];
  view.sync();
  await flush();
  assert.match($(".picker-status").textContent, /No models available/);
  assert.ok(view.el.find(".picker-link").some((b) => b.textContent === "Retry"));

  answers.chat_models = () => Promise.reject(new Error("Network error: timeout"));
  view.el.find(".picker-link").find((b) => b.textContent === "Retry").fire("click");
  await flush();
  assert.match($(".picker-status").textContent, /Network error: timeout/);
});

test("Mail is relocated to the composer tools menu and drives chat_send", async () => {
  answers.secret_present = false;
  answers.claude_ready = false;
  answers.chat_send = { text: "Checked mail." };
  State.chatHistory = [{ id: 99, role: "user", content: "earlier" }];
  view.sync();

  assert.equal($(".chat-body").classList.contains("picking"), false);
  $(".chat-tools-btn").fire("click");
  const mailItem = menuItems().find((el) => el.textContent.includes("Mail"));
  assert.ok(mailItem, "Mail option exists in tools menu on Windows");
  mailItem.fire("click");
  assert.equal(MailChat.on, true);
  assert.ok($(".chat-tools-btn").classList.contains("mail-on"));

  $(".chat-input").value = "summarize inbox";
  $(".send-btn").fire("click");
  await flush();
  assert.equal(sent("chat_send").at(-1).mail, true);
});

test("switching models mid-conversation preserves history and shows subtle confirmation", async () => {
  answers.secret_present = true;
  answers.claude_ready = true;
  answers.chat_models = [
    { id: "claude-opus-5", label: "Claude Opus 5" },
    { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
  ];
  State.chatHistory = [
    { id: 1, role: "user", content: "hi" },
    { id: 2, role: "assistant", content: "hello" },
  ];
  view.sync();
  assert.equal($(".chat-body").classList.contains("picking"), false);

  $(".chat-tools-btn").fire("click");
  const switchItem = menuItems().find((el) => el.textContent.includes("Switch provider or model"));
  assert.ok(switchItem);
  switchItem.fire("click");
  await flush();
  assert.ok($(".chat-body").classList.contains("picking"));

  view.el.find(".picker-model")[1].fire("click");
  assert.equal($(".chat-body").classList.contains("picking"), false);
  assert.equal(State.settings.model, "claude-sonnet-5");
  assert.equal(State.chatHistory.length, 2, "conversation is preserved");
  assert.ok($(".chat-model-notice").classList.contains("on"));
  assert.equal($(".chat-model-notice-text").textContent, "claude-sonnet-5");
});

test("a local answer streams into one reply, then the finished text replaces it", async () => {
  let finish;
  answers.chat_send = () => new Promise((resolve) => (finish = resolve));
  State.chatHistory = [{ id: 1, role: "user", content: "prior" }];
  view.sync();

  const input = $(".chat-input");
  input.value = "hello";
  $(".send-btn").fire("click");
  await flush();
  view.sync(); // what State.notify() does in the island
  assert.ok($(".chat-tools-btn").disabled, "no switching mid-answer");
  assert.ok($(".typing"), "dots until the first visible text");

  emit("chat-delta", ""); // still thinking
  assert.ok($(".typing"));
  emit("chat-delta", "Hel");
  emit("chat-delta", "Hello **there**");
  view.sync(); // another view update mid-stream must not wipe the live answer
  assert.equal($(".typing"), null);
  const replies = view.el.find(".reply");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].find("STRONG")[0].textContent, "there");

  finish({ text: "Hello **there**!" });
  await flush();
  view.sync();
  assert.equal(view.el.find(".reply").length, 1);
  assert.equal(view.el.find(".reply")[0].textContent, "Hello there!");
  assert.deepEqual(State.chatHistory.map((m) => m.role), ["user", "user", "assistant"]);
  assert.ok(!$(".chat-tools-btn").disabled);
});

test("once the answer is in, the field takes the focus back, enabled", async () => {
  let finish;
  answers.chat_send = () => new Promise((resolve) => (finish = resolve));
  view.sync();

  const input = $(".chat-input");
  const focused = [];
  input.focus = () => focused.push(input.disabled ? "disabled" : "enabled");
  input.value = "hello";
  $(".send-btn").fire("click");
  await flush();
  view.sync(); // mid-answer: the field is disabled
  assert.ok(input.disabled);

  finish({ text: "Hi!" });
  await flush(); // no sync yet: in the island it runs on the next frame
  assert.equal(input.disabled, false);
  assert.deepEqual(focused, ["enabled"]);
});

test("a failed answer leaves the chat for the note without taking the focus", async () => {
  answers.chat_send = () => Promise.reject(new Error("no key"));
  view.sync();

  const input = $(".chat-input");
  const focused = [];
  input.focus = () => focused.push(true);
  input.value = "hello";
  $(".send-btn").fire("click");
  await flush();
  await flush();
  assert.equal(State.view, "note");
  assert.deepEqual(focused, []);
});
