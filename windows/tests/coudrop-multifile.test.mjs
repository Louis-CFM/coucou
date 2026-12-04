import test from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { calls, emit, internals, sent } from "./tauri.mjs";

installFakeDom();

const {
  nearbyTransferManager,
  getActiveTransfer,
  subscribeActiveTransfer,
  cancelTransfer,
  cancelTransferItem,
  dismissTransfer,
} = await import("../src/components/islandcn/transfer-adapter.ts");
const { buildCoudrop } = await import("../src/views/coudrop.ts");
const { coudropSettingsSection } = await import("../src/settings/coudrop.ts");
const { Bridge } = await import("../src/core/bridge.ts");
const { State } = await import("../src/core/state.ts");

function makeFiveFileBatch(batchId, overrides = {}) {
  const names = ["document.pdf", "image.png", "video.mp4", "archive.zip", "notes.txt"];
  const sizes = [1000, 2000, 4000, 2000, 1000]; // total = 10000
  const files = names.map((name, i) => ({
    transferId: `${batchId}_tx_${i + 1}`,
    batchId,
    index: i + 1,
    total: 5,
    name,
    path: `C:\\test\\${name}`,
    size: sizes[i],
    mimeType: "application/octet-stream",
    status: "queued",
    bytesTransferred: 0,
    error: null,
    sha256: null,
    ...(overrides[i] || {}),
  }));
  return {
    batchId,
    direction: "send",
    totalFiles: files.length,
    queuedFiles: files.filter((f) => f.status === "queued").length,
    transferringFiles: files.filter((f) => f.status === "transferring").length,
    completedFiles: files.filter((f) => f.status === "completed").length,
    failedFiles: files.filter((f) => f.status === "failed").length,
    cancelledFiles: files.filter((f) => f.status === "cancelled").length,
    totalBytes: sizes.reduce((a, b) => a + b, 0),
    transferredBytes: 0,
    status: "active",
    files,
  };
}

test("Multi-file batch tracks all 5 files with byte-weighted monotonic progress and no overwrite", () => {
  nearbyTransferManager.clear();
  State.coudropConnected = true;
  State.coudropConnectedDevice = "Pixel 9";

  const snapshots = [];
  const unsub = subscribeActiveTransfer((s) => {
    if (s) snapshots.push(structuredClone(s));
  });

  const batchId = "batch_5files";
  const batch = makeFiveFileBatch(batchId);
  emit("coudrop-batch-started", batch);

  let cur = getActiveTransfer();
  assert.equal(cur.batchTotal, 5);
  assert.equal(cur.totalBytes, 10000);
  assert.equal(cur.files.length, 5);
  assert.equal(cur.progress, 0);

  const sizes = [1000, 2000, 4000, 2000, 1000];
  let expectedCumulative = 0;
  for (let i = 0; i < 5; i++) {
    const tid = `${batchId}_tx_${i + 1}`;
    const name = batch.files[i].name;
    emit("coudrop-transfer-started", {
      transferId: tid,
      batchId,
      batchIndex: i + 1,
      batchTotal: 5,
      name,
      totalBytes: sizes[i],
      direction: "send",
    });

    const half = sizes[i] / 2;
    emit("coudrop-progress", {
      transferId: tid,
      name,
      bytesRead: half,
      totalBytes: sizes[i],
      progress: 0.5,
      direction: "send",
    });
    cur = getActiveTransfer();
    assert.ok(
      cur.bytesTransferred >= expectedCumulative + half,
      `byte count includes previous files plus half of file ${i + 1}`,
    );

    expectedCumulative += sizes[i];
    emit("coudrop-file-sent", {
      transferId: tid,
      batchId,
      name,
      path: `C:\\test\\${name}`,
      size: sizes[i],
    });
    cur = getActiveTransfer();
    assert.equal(cur.batchCompleted, i + 1);
    if (i < 4) {
      assert.equal(cur.status, "in_progress", "batch must not complete before all files settle");
      assert.ok(cur.progress < 1.0, "progress stays < 1.0 until final file settles");
    }
  }

  emit("coudrop-batch-completed", {
    ...batch,
    queuedFiles: 0,
    completedFiles: 5,
    transferredBytes: 10000,
    status: "completed",
    files: batch.files.map((f) => ({ ...f, status: "completed", bytesTransferred: f.size })),
  });

  const finalState = getActiveTransfer();
  assert.equal(finalState.status, "completed");
  assert.equal(finalState.progress, 1.0);
  assert.equal(finalState.batchCompleted, 5);
  assert.equal(finalState.batchTotal, 5);
  assert.equal(finalState.files.length, 5);
  assert.ok(finalState.batchSummaryMessage.includes("5 of 5"));

  // Monotonic overall progress check
  for (let i = 1; i < snapshots.length; i++) {
    assert.ok(
      snapshots[i].progress >= snapshots[i - 1].progress,
      `overall batch progress must never decrease (${snapshots[i - 1].progress} -> ${snapshots[i].progress})`,
    );
  }

  unsub();
  dismissTransfer();
});

test("Overlapping multi-file receive events with shared batchId aggregate instead of ignoring", () => {
  nearbyTransferManager.clear();
  const batchId = "rx_batch_5";
  const names = ["a.pdf", "b.png", "c.mp4", "d.zip", "e.txt"];
  for (let i = 0; i < 5; i++) {
    emit("coudrop-transfer-started", {
      transferId: `rx_${i + 1}`,
      batchId,
      batchIndex: i + 1,
      batchTotal: 5,
      name: names[i],
      totalBytes: 1000,
      direction: "receive",
    });
  }
  const active = getActiveTransfer();
  assert.equal(active.batchTotal, 5);
  assert.equal(active.files.length, 5);
  assert.deepEqual(active.files.map((f) => f.name), names);

  for (let i = 0; i < 5; i++) {
    emit("coudrop-file-received", {
      transferId: `rx_${i + 1}`,
      batchId,
      name: names[i],
      size: 1000,
    });
  }
  const done = getActiveTransfer();
  assert.equal(done.status, "completed");
  assert.equal(done.batchCompleted, 5);
  assert.equal(done.progress, 1.0);
  dismissTransfer();
});

test("Partial failure reports accurate failed count and preserves retry paths", () => {
  nearbyTransferManager.clear();
  const batchId = "batch_partial";
  const batch = makeFiveFileBatch(batchId);
  emit("coudrop-batch-started", batch);

  for (let i = 0; i < 5; i++) {
    const tid = batch.files[i].transferId;
    if (i === 2) {
      emit("coudrop-reject", { transferId: tid, reason: "insufficient_storage" });
    } else {
      emit("coudrop-file-sent", { transferId: tid, batchId, name: batch.files[i].name, size: batch.files[i].size });
    }
  }
  emit("coudrop-batch-completed", {
    ...batch,
    queuedFiles: 0,
    completedFiles: 4,
    failedFiles: 1,
    status: "partial_failure",
    files: batch.files.map((f, i) => ({
      ...f,
      status: i === 2 ? "failed" : "completed",
      bytesTransferred: i === 2 ? 0 : f.size,
      error: i === 2 ? "insufficient_storage" : null,
    })),
  });

  const finalState = getActiveTransfer();
  assert.equal(finalState.status, "failed");
  assert.equal(finalState.batchPartialFailure, true);
  assert.equal(finalState.batchCompleted, 4);
  assert.equal(finalState.batchFailed, 1);
  assert.ok(finalState.progress < 1.0, "partial failure never reports 100% completion");
  assert.ok(finalState.batchSummaryMessage.includes("4 of 5"));
  assert.ok(finalState.batchSummaryMessage.includes("1 file(s) failed"));
  assert.equal(finalState.files[2].path, "C:\\test\\video.mp4");
  dismissTransfer();
});

test("Cancelling individual queued item preserves remaining batch files", async () => {
  nearbyTransferManager.clear();
  const batchId = "batch_cancel_one";
  const batch = makeFiveFileBatch(batchId);
  emit("coudrop-batch-started", batch);

  await cancelTransferItem(batch.files[1].transferId);
  const cur = getActiveTransfer();
  assert.equal(cur.batchCancelled, 1);
  assert.equal(cur.files[1].status, "cancelled");
  assert.equal(cur.status, "in_progress", "remaining 4 files stay active");

  // Full batch cancel cancels remaining
  await cancelTransfer(cur.id);
  const afterAll = getActiveTransfer();
  assert.equal(afterAll.status, "cancelled");
  assert.ok(sent("coudrop_cancel_batch").length > 0);
  dismissTransfer();
});

test("CouDrop view allows consecutive batches, hub queue rendering, and surfaces bridge errors", async () => {
  nearbyTransferManager.clear();
  State.coudropConnected = true;
  State.coudropConnectedDevice = "Pixel 9";
  State.coudropReceivedFiles = [];

  const view = buildCoudrop({ openSettings: () => {}, close: () => {}, switchView: () => {} });
  view.sync();

  const beforeAlert = globalThis.alert;
  const alerts = [];
  globalThis.alert = (m) => alerts.push(m);

  // Batch 1 drops 5 files
  const files1 = ["C:\\a\\document.pdf", "C:\\a\\image.png", "C:\\a\\video.mp4", "C:\\a\\archive.zip", "C:\\a\\notes.txt"];
  view.onFileDrop(files1);
  const batch1 = makeFiveFileBatch("ui_b1");
  emit("coudrop-batch-started", batch1);

  // Hub displays all 5 queue rows!
  const list = view.el.querySelector(".coudrop-history-list");
  assert.ok(list, "Hub renders queue list container");
  const rows = list.children.filter((c) => c.className?.includes("coudrop-queue-row"));
  assert.equal(rows.length, 5, "all 5 files rendered in CouDrop hub queue");

  // Dropping 2 additional distinct files while active queues seamlessly WITHOUT "already in progress" alert
  const sendBefore = sent("coudrop_send_files").length;
  view.onFileDrop(["C:\\b\\extra1.jpg", "C:\\b\\extra2.pdf"]);
  assert.equal(sent("coudrop_send_files").length, sendBefore + 1);
  assert.equal(alerts.length, 0, "adding more files must not show blocking alert");

  // Verify Bridge.coudropSendFiles surfaces backend Err rejections (callOrThrow)
  const origInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "coudrop_send_files") throw new Error("Simulated backend error");
    return origInvoke(cmd, args);
  };
  try {
    await assert.rejects(() => Bridge.coudropSendFiles(["C:\\a\\x.txt"]), /Simulated backend error/);
  } finally {
    internals.invoke = origInvoke;
  }

  globalThis.alert = beforeAlert;
  dismissTransfer();
});

test("Settings CouDrop Send button invokes native coudrop_pick_files in Tauri and forwards all paths", async () => {
  nearbyTransferManager.clear();
  State.coudropConnected = true;
  State.coudropConnectedDevice = "Pixel 9";

  const pickedPaths = [
    "C:\\Users\\Demo\\document.pdf",
    "C:\\Users\\Demo\\image.png",
    "C:\\Users\\Demo\\video.mp4",
    "C:\\Users\\Demo\\archive.zip",
    "C:\\Users\\Demo\\notes.txt",
  ];
  const origInvoke = internals.invoke;
  internals.invoke = async (cmd, args) => {
    if (cmd === "coudrop_pick_files") return pickedPaths;
    if (cmd === "coudrop_get_device") return { connected: true, name: "Pixel 9", canDrop: true };
    if (cmd === "coudrop_get_history") return [];
    if (cmd === "coudrop_get_download_dir") return "";
    return origInvoke(cmd, args);
  };

  try {
    const section = coudropSettingsSection(
      (on, cb) => ({ tagName: "input", type: "checkbox", checked: on, onchange: cb }),
      { showTabCoudrop: true, coudropAutoOpen: false, coudropSound: true, coudropDownloadDir: "" },
      async () => {},
    );

    const sendBtn = section.querySelector(".cd-btn.primary");
    assert.ok(sendBtn, "Settings send button rendered");
    const beforeCalls = sent("coudrop_send_files").length;
    sendBtn.fire("click");
    await new Promise((r) => setTimeout(r, 20));

    const sendCalls = sent("coudrop_send_files");
    assert.equal(sendCalls.length, beforeCalls + 1);
    assert.deepEqual(sendCalls.at(-1).paths, pickedPaths, "Settings forwarded all 5 native paths");

    const batch = makeFiveFileBatch("settings_b1");
    emit("coudrop-batch-completed", { ...batch, queuedFiles: 0, completedFiles: 5, status: "completed" });
    const hint = section.querySelector(".hint");
    assert.ok(hint.textContent.includes("5 of 5 files transferred successfully."));

    assert.ok(Array.isArray(calls));
  } finally {
    internals.invoke = origInvoke;
    dismissTransfer();
  }
});
