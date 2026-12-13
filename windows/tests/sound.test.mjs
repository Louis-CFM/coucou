// Sound off must not keep an audio stream open (src/core/sound.ts, #420).

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

class FakeContext {
  state = "running";
  destination = {};
  resume() { this.state = "running"; return Promise.resolve(); }
  suspend() { this.state = "suspended"; return Promise.resolve(); }
  createGain() { return { gain: { value: 0 }, connect() {} }; }
  decodeAudioData() { return Promise.resolve({}); }
}

let SoundEngine;
beforeEach(async () => {
  globalThis.window ??= globalThis;
  globalThis.window.AudioContext = FakeContext;
  globalThis.fetch = async () => ({ ok: false });
  ({ SoundEngine } = await import("../src/core/sound.ts"));
});

test("a muted engine leaves its context suspended after preload", async () => {
  const s = new SoundEngine();
  s.setEnabled(false);
  await s.preload();
  assert.equal(s.ctx.state, "suspended");
});

test("resume() does nothing while muted", async () => {
  const s = new SoundEngine();
  s.setEnabled(false);
  await s.preload();
  s.resume();
  assert.equal(s.ctx.state, "suspended");
});

test("muting suspends a running context; unmuting lets resume() reopen it", async () => {
  const s = new SoundEngine();
  await s.preload();
  assert.equal(s.ctx.state, "running");
  s.setEnabled(false);
  assert.equal(s.ctx.state, "suspended");
  s.setEnabled(true);
  s.resume();
  assert.equal(s.ctx.state, "running");
});
