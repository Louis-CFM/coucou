import test from "node:test";
import assert from "node:assert/strict";
import {
  nearbyTransferWords,
  nearbyTransferManager,
  getActiveTransfer,
  subscribeActiveTransfer,
  cancelTransfer,
  pauseTransfer,
  resumeTransfer,
  simulateTransfer,
  formatTransferError,
  classifyTransferFailure,
} from "../src/components/islandcn/transfer-adapter";
import { emit, sent } from "./tauri.mjs";
import { State } from "../src/core/state";

test("nearbyTransferWords produces precise accessible copy for send and receive", () => {
  // 1. Sending in progress
  const sendWords = nearbyTransferWords({
    direction: "send",
    deviceName: "Pixel 9",
    itemName: "photo.jpg",
    progress: 0.456,
  });
  assert.equal(sendWords.action, "Sending photo.jpg");
  assert.equal(sendWords.party, "To Pixel 9");
  assert.equal(sendWords.label, "Sending photo.jpg to Pixel 9, 45 percent");

  // 2. Sending complete (progress = 1.0)
  const sentWords = nearbyTransferWords({
    direction: "send",
    deviceName: "Pixel 9",
    itemName: "photo.jpg",
    progress: 1.0,
  });
  assert.equal(sentWords.action, "Sent photo.jpg");
  assert.equal(sentWords.party, "To Pixel 9");
  assert.equal(sentWords.label, "Sent photo.jpg to Pixel 9");

  // 3. Receiving in progress
  const receiveWords = nearbyTransferWords({
    direction: "receive",
    deviceName: "Galaxy S24",
    itemName: "report.pdf",
    progress: 0.8,
  });
  assert.equal(receiveWords.action, "Receiving report.pdf");
  assert.equal(receiveWords.party, "From Galaxy S24");
  assert.equal(receiveWords.label, "Receiving report.pdf from Galaxy S24, 80 percent");

  // 4. Receiving complete (progress = 1.0)
  const receivedWords = nearbyTransferWords({
    direction: "receive",
    deviceName: "Galaxy S24",
    itemName: "report.pdf",
    progress: 1.0,
  });
  assert.equal(receivedWords.action, "Received report.pdf");
  assert.equal(receivedWords.party, "From Galaxy S24");
  assert.equal(receivedWords.label, "Received report.pdf from Galaxy S24");
});

test("NearbyTransferManager tracks transfer lifecycle and clamps progress accurately", async () => {
  nearbyTransferManager.clear();
  assert.equal(getActiveTransfer(), null);

  let notifiedTransfer = null;
  const unsubscribe = subscribeActiveTransfer((transfer) => {
    notifiedTransfer = transfer;
  });

  // 1. Simulate starting a send transfer
  simulateTransfer({
    id: "tx-1",
    direction: "send",
    deviceName: "Pixel 9",
    itemName: "notes.txt",
    totalBytes: 1000,
    bytesTransferred: 250,
    progress: 0.25,
    status: "in_progress",
  });

  assert.ok(notifiedTransfer);
  assert.equal(notifiedTransfer.id, "tx-1");
  assert.equal(notifiedTransfer.direction, "send");
  assert.equal(notifiedTransfer.itemName, "notes.txt");
  assert.equal(notifiedTransfer.progress, 0.25);
  assert.equal(notifiedTransfer.status, "in_progress");

  // 2. Progress update via Tauri event
  emit("coudrop-progress", {
    transferId: "tx-1",
    name: "notes.txt",
    bytesRead: 500,
    totalBytes: 1000,
  });

  assert.equal(notifiedTransfer.bytesTransferred, 500);
  assert.equal(notifiedTransfer.progress, 0.5);

  // 3. Ensure progress during active transfer is clamped below 1.0
  emit("coudrop-progress", {
    transferId: "tx-1",
    name: "notes.txt",
    bytesRead: 1000,
    totalBytes: 1000,
  });
  // During transfer, progress must never be 1.0 until completion event
  assert.equal(notifiedTransfer.progress, 0.99);
  assert.equal(notifiedTransfer.status, "in_progress");

  // 4. Verified completion via coudrop-file-sent sets progress strictly to 1.0
  emit("coudrop-file-sent", {
    name: "notes.txt",
    size: 1000,
  });

  assert.equal(notifiedTransfer.progress, 1.0);
  assert.equal(notifiedTransfer.status, "completed");

  // 5. Test reverse transfer (Android -> Desktop receive)
  emit("coudrop-transfer-started", {
    transferId: "tx-recv-1",
    name: "screenshot.png",
    totalBytes: 2000,
    direction: "receive",
  });

  assert.equal(notifiedTransfer.id, "tx-recv-1");
  assert.equal(notifiedTransfer.direction, "receive");
  assert.equal(notifiedTransfer.itemName, "screenshot.png");
  assert.equal(notifiedTransfer.totalBytes, 2000);
  assert.equal(notifiedTransfer.progress, 0);

  // In-flight progress
  emit("coudrop-progress", {
    transferId: "tx-recv-1",
    name: "screenshot.png",
    bytesRead: 1500,
    totalBytes: 2000,
    direction: "receive",
  });
  assert.equal(notifiedTransfer.bytesTransferred, 1500);
  assert.equal(notifiedTransfer.progress, 0.75);

  // Verified receive completion
  emit("coudrop-file-received", {
    name: "screenshot.png",
    size: 2000,
  });
  assert.equal(notifiedTransfer.progress, 1.0);
  assert.equal(notifiedTransfer.status, "completed");

  // 6. Test cancellation commands
  // Sending cancellation
  simulateTransfer({
    id: "tx-send-cancel",
    direction: "send",
    itemName: "bigfile.zip",
    totalBytes: 50000,
  });
  assert.ok(getActiveTransfer());
  await cancelTransfer("tx-send-cancel");
  assert.equal(getActiveTransfer().status, "cancelled");
  assert.ok(sent("coudrop_cancel_send").length > 0);

  // Receiving cancellation
  simulateTransfer({
    id: "tx-recv-cancel",
    direction: "receive",
    itemName: "incoming.mp4",
    totalBytes: 90000,
  });
  assert.ok(getActiveTransfer());
  await cancelTransfer("tx-recv-cancel");
  assert.equal(getActiveTransfer().status, "cancelled");
  assert.ok(sent("coudrop_cancel").length > 0);

  // 7. Reject / cancel events clear transfer
  simulateTransfer({ id: "tx-reject", itemName: "reject.txt" });
  assert.ok(getActiveTransfer());
  emit("coudrop-reject", {});
  assert.equal(getActiveTransfer().status, "failed");

  unsubscribe();
});

test("Progress calculation is resilient against zero-byte files and undefined totalBytes", () => {
  nearbyTransferManager.clear();
  let latest = null;
  const unsubscribe = subscribeActiveTransfer((transfer) => {
    latest = transfer;
  });

  // 1. Zero-byte start
  emit("coudrop-transfer-started", {
    transferId: "zero-byte-tx",
    name: "empty.txt",
    totalBytes: 0,
    direction: "send",
  });
  assert.equal(latest.totalBytes, 0);
  assert.equal(latest.progress, 0);
  assert.equal(Number.isFinite(latest.progress), true);

  // 2. Zero-byte progress
  emit("coudrop-progress", {
    transferId: "zero-byte-tx",
    name: "empty.txt",
    bytesRead: 0,
    totalBytes: 0,
  });
  assert.equal(latest.progress, 0);
  assert.equal(Number.isFinite(latest.progress), true);
  assert.notEqual(Number.isNaN(latest.progress), true);

  // 3. Undefined / null bytes
  emit("coudrop-progress", {
    transferId: "zero-byte-tx",
    name: "empty.txt",
    bytesRead: undefined,
    totalBytes: undefined,
  });
  assert.equal(latest.progress, 0);
  assert.equal(Number.isFinite(latest.progress), true);
  assert.notEqual(Number.isNaN(latest.progress), true);

  unsubscribe();
});

test("Anti-flickering guarantee: progress is strictly monotonic and never flashes to zero", async () => {
  nearbyTransferManager.clear();
  let latest = null;
  const unsubscribe = subscribeActiveTransfer((transfer) => {
    latest = transfer;
  });

  // 1. Start transfer
  emit("coudrop-transfer-started", {
    transferId: "tx-flicker-test",
    name: "video.mp4",
    totalBytes: 10000,
    direction: "send",
  });
  assert.equal(latest.progress, 0);

  // 2. Advance to 50%
  emit("coudrop-progress", {
    transferId: "tx-flicker-test",
    name: "video.mp4",
    bytesRead: 5000,
    totalBytes: 10000,
  });

  // Wait for throttle flush if needed
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(latest.progress, 0.5);
  assert.equal(latest.bytesTransferred, 5000);

  // 3. Simulated malformed or Android ack payload (missing bytesRead / totalBytes)
  // MUST NOT reset progress to 0!
  emit("coudrop-progress", {
    transferId: "tx-flicker-test",
    bytes: undefined,
    bytesRead: undefined,
  });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(latest.progress, 0.5, "Progress must never reset to 0 from missing bytesRead");

  // 4. Stale/regressive packet (bytesRead: 2000 < 5000)
  // MUST NOT decrease progress!
  emit("coudrop-progress", {
    transferId: "tx-flicker-test",
    bytesRead: 2000,
    totalBytes: 10000,
  });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(latest.progress, 0.5, "Progress must never regress from stale/lower packets");

  // 5. Zero-reset packet (bytesRead: 0)
  emit("coudrop-progress", {
    transferId: "tx-flicker-test",
    bytesRead: 0,
    totalBytes: 10000,
  });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(latest.progress, 0.5, "Progress must never reset to 0 from 0-byte packet during active transfer");

  // 6. Repeated metadata refresh / transfer-started for active transfer
  emit("coudrop-transfer-started", {
    transferId: "tx-flicker-test",
    name: "video.mp4",
    totalBytes: 10000,
  });
  assert.equal(latest.progress, 0.5, "Metadata refresh must preserve active progress");

  // 7. Legitimate progress advance (7500 bytes -> 75%)
  emit("coudrop-progress", {
    transferId: "tx-flicker-test",
    bytesRead: 7500,
    totalBytes: 10000,
  });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(latest.progress, 0.75);

  // 8. Verified completion reached strictly on completion event
  emit("coudrop-file-sent", {
    name: "video.mp4",
    size: 10000,
  });
  assert.equal(latest.progress, 1.0);
  assert.equal(latest.status, "completed");

  unsubscribe();
});

test("Pause and resume transfer controls and event synchronization", async () => {
  nearbyTransferManager.clear();
  assert.equal(getActiveTransfer(), null);

  let currentTransfer = null;
  const unsubscribe = subscribeActiveTransfer((transfer) => {
    currentTransfer = transfer;
  });

  // 1. Start transfer
  simulateTransfer({
    id: "tx-pause-test",
    direction: "send",
    deviceName: "Pixel 9 Pro",
    itemName: "archive.tar",
    totalBytes: 20000000,
    bytesTransferred: 5000000,
    progress: 0.25,
    status: "in_progress",
    speedBytesPerSec: 1500000,
    timeRemainingSeconds: 10,
  });

  assert.ok(currentTransfer);
  assert.equal(currentTransfer.status, "in_progress");
  assert.equal(currentTransfer.isPaused, undefined);

  // 2. Pause transfer via action
  await pauseTransfer("tx-pause-test");
  assert.equal(currentTransfer.status, "paused");
  assert.equal(currentTransfer.isPaused, true);
  assert.equal(currentTransfer.speedBytesPerSec, 0);
  assert.ok(sent("coudrop_pause_transfer").length > 0);

  // 3. Verify copy when paused
  const pausedWords = nearbyTransferWords({
    direction: "send",
    deviceName: "Pixel 9 Pro",
    itemName: "archive.tar",
    progress: 0.25,
    status: "paused",
  });
  assert.equal(pausedWords.action, "Paused archive.tar");
  assert.equal(pausedWords.party, "To Pixel 9 Pro");

  // 4. Resume transfer via action
  await resumeTransfer("tx-pause-test");
  assert.equal(currentTransfer.status, "in_progress");
  assert.equal(currentTransfer.isPaused, false);
  assert.ok(sent("coudrop_resume_transfer").length > 0);

  // 5. Test incoming pause and resume events from peer phone
  emit("coudrop-transfer-paused", { transferId: "tx-pause-test" });
  assert.equal(currentTransfer.status, "paused");
  assert.equal(currentTransfer.isPaused, true);

  emit("coudrop-transfer-resumed", { transferId: "tx-pause-test" });
  assert.equal(currentTransfer.status, "in_progress");
  assert.equal(currentTransfer.isPaused, false);

  // 6. Complete transfer
  emit("coudrop-file-sent", {
    name: "archive.tar",
    size: 20000000,
  });
  assert.equal(currentTransfer.status, "completed");
  assert.equal(currentTransfer.progress, 1.0);

  unsubscribe();
});

test("Apple Dynamic Island UI refinement: completed and active transfer state contracts", () => {
  // 1. Completed receive transfer
  const completedRecvWords = nearbyTransferWords({
    direction: "receive",
    deviceName: "Pixel 9",
    itemName: "wallpaper.png",
    progress: 1.0,
    status: "completed",
  });
  assert.equal(completedRecvWords.action, "Received wallpaper.png");
  assert.equal(completedRecvWords.party, "From Pixel 9");

  // 2. Active receiving transfer
  const activeRecvWords = nearbyTransferWords({
    direction: "receive",
    deviceName: "Pixel 9",
    itemName: "biscuit-in-the-sun.jpg",
    progress: 0.34,
    status: "in_progress",
  });
  assert.equal(activeRecvWords.action, "Receiving biscuit-in-the-sun.jpg");
  assert.equal(activeRecvWords.party, "From Pixel 9");

  // 3. Active sending transfer
  const activeSendWords = nearbyTransferWords({
    direction: "send",
    deviceName: "Maya's MacBook",
    itemName: "project_specs.pdf",
    progress: 0.72,
    status: "in_progress",
  });
  assert.equal(activeSendWords.action, "Sending project_specs.pdf");
  assert.equal(activeSendWords.party, "To Maya's MacBook");
});

test("Bidirectional cancellation and error sanitization guarantees", async () => {
  nearbyTransferManager.clear();
  let latest = null;
  const unsubscribe = subscribeActiveTransfer((transfer) => {
    latest = transfer;
  });

  // 1. Mobile-initiated cancellation (Issue A fix verification)
  simulateTransfer({
    id: "tx-mobile-cancel",
    direction: "receive",
    itemName: "movie.mkv",
    totalBytes: 9000000000,
    bytesTransferred: 100000000,
    progress: 0.01,
    status: "in_progress",
  });
  assert.equal(latest.status, "in_progress");

  // Phone cancels transfer
  emit("coudrop-cancel", {
    transferId: "tx-mobile-cancel",
    origin: "phone",
    reason: "cancelled_by_user",
  });

  assert.equal(latest.status, "cancelled");
  assert.equal(latest.cancelOrigin, "phone");
  assert.equal(latest.errorMessage, "Cancelled from phone");

  // 2. Late progress arriving after cancellation must be rejected
  emit("coudrop-progress", {
    transferId: "tx-mobile-cancel",
    bytesRead: 200000000,
    totalBytes: 9000000000,
    progress: 0.02,
  });
  assert.equal(latest.status, "cancelled", "Late progress must not revive a cancelled transfer");
  assert.equal(latest.errorMessage, "Cancelled from phone");

  // 3. Desktop-initiated cancellation (Issue B fix verification)
  simulateTransfer({
    id: "tx-desktop-cancel",
    direction: "send",
    itemName: "backup.iso",
    totalBytes: 4000000000,
    bytesTransferred: 500000000,
    progress: 0.12,
    status: "in_progress",
  });
  assert.equal(latest.status, "in_progress");

  await cancelTransfer("tx-desktop-cancel");
  assert.equal(latest.status, "cancelled");
  assert.equal(latest.cancelOrigin, "desktop");
  assert.equal(latest.errorMessage, "Cancelled from PC");

  // 4. Sanitization of raw OkHttp state errors (Never display internal state: 2)
  simulateTransfer({
    id: "tx-state2-test",
    direction: "receive",
    itemName: "large_file.dat",
    totalBytes: 50000000,
  });

  emit("coudrop-reject", {
    transferId: "tx-state2-test",
    reason: "upload_error: state: 2",
  });
  assert.equal(latest.status, "failed");
  assert.notEqual(latest.errorMessage, "state: 2", "Must never expose internal state: 2");
  assert.equal(latest.errorMessage, "Transfer interrupted");

  // Another variant: java.lang.IllegalStateException: state: 2
  simulateTransfer({
    id: "tx-state2-variant",
    direction: "receive",
    itemName: "large_file2.dat",
    totalBytes: 50000000,
  });

  emit("coudrop-reject", {
    transferId: "tx-state2-variant",
    reason: "java.lang.IllegalStateException: state: 2",
  });
  assert.equal(latest.status, "failed");
  assert.equal(latest.errorMessage, "Transfer interrupted");

  unsubscribe();
});

test("Terminal state immutability, transferId isolation, and cache-path sanitization", async () => {
  nearbyTransferManager.clear();
  let latest = null;
  const unsubscribe = subscribeActiveTransfer((transfer) => {
    latest = transfer;
  });

  // 1. Start and finish a transfer cleanly
  emit("coudrop-transfer-started", {
    transferId: "tx-immutable-done",
    name: "clip.mp4",
    totalBytes: 100_000,
    direction: "send",
  });
  emit("coudrop-progress", {
    transferId: "tx-immutable-done",
    bytesRead: 90_000,
    totalBytes: 100_000,
  });
  emit("coudrop-file-sent", {
    transferId: "tx-immutable-done",
    name: "clip.mp4",
    size: 100_000,
  });
  assert.equal(latest.status, "completed");
  assert.equal(latest.progress, 1.0);

  // Delayed/stale cancel, reject, pause, progress, and duplicate start for same ID MUST NOT alter completed state
  emit("coudrop-cancel", {
    transferId: "tx-immutable-done",
    origin: "phone",
    reason: "cancelled_by_user",
  });
  emit("coudrop-reject", {
    transferId: "tx-immutable-done",
    reason: "network_error: socket closed",
  });
  emit("coudrop-transfer-paused", { transferId: "tx-immutable-done" });
  emit("coudrop-progress", {
    transferId: "tx-immutable-done",
    bytesRead: 50_000,
    totalBytes: 100_000,
  });
  emit("coudrop-transfer-started", {
    transferId: "tx-immutable-done",
    name: "clip.mp4",
    totalBytes: 100_000,
    direction: "send",
  });
  assert.equal(latest.status, "completed", "Completed transfer must stay immutable");
  assert.equal(latest.progress, 1.0);

  // Calling cancelTransfer on already-completed transfer must be a no-op
  const cancelsBefore = sent("coudrop_cancel_transfer").length;
  await cancelTransfer("tx-immutable-done");
  assert.equal(sent("coudrop_cancel_transfer").length, cancelsBefore, "Must not send cancel IPC for completed transfer");
  assert.equal(latest.status, "completed");

  // 2. Mismatched transferId events must not affect active transfer
  simulateTransfer({
    id: "tx-active-real",
    direction: "receive",
    itemName: "real.bin",
    totalBytes: 20_000,
    bytesTransferred: 10_000,
    progress: 0.5,
    status: "in_progress",
  });
  emit("coudrop-cancel", {
    transferId: "tx-stale-other",
    origin: "phone",
    reason: "cancelled_by_user",
  });
  emit("coudrop-file-received", {
    transferId: "tx-stale-other",
    name: "wrong.bin",
    size: 500,
  });
  emit("coudrop-reject", {
    transferId: "tx-stale-other",
    reason: "io_error",
  });
  assert.equal(latest.id, "tx-active-real");
  assert.equal(latest.status, "in_progress");
  assert.equal(latest.progress, 0.5);

  // 3. Android cache FileNotFoundException must sanitize cleanly without showing raw filesystem path
  emit("coudrop-reject", {
    transferId: "tx-active-real",
    reason: "download_error: java.io.FileNotFoundException: /data/user/0/com.coucou.android/cache/coudrop_123.tmp",
  });
  assert.equal(latest.status, "failed");
  assert.equal(latest.errorMessage, "Transfer storage error on phone");

  // 4. Bare empty cancel without origin maps to failed, never falsely 'Cancelled from phone'
  simulateTransfer({ id: "tx-empty-cancel", itemName: "x.bin", totalBytes: 1000 });
  emit("coudrop-cancel", {});
  assert.equal(latest.status, "failed");

  unsubscribe();
});

test("Error sanitization blocks raw IPs/paths, distinguishes 99% ack loss, and rejects stale post-failure progress", () => {
  nearbyTransferManager.clear();

  // 1. Raw LAN IP/port/internal prefix must NEVER leak
  const sanitized = formatTransferError("Phone rejected w2a-cancel-45mb.bin: network_error: Failed to connect to /192.0.2.10:47822");
  assert.equal(sanitized.includes("192.0.2"), false);
  assert.equal(sanitized.includes("47822"), false);
  assert.equal(sanitized.includes("network_error"), false);

  const offlineInfo = classifyTransferFailure("peer_offline");
  assert.equal(offlineInfo.category, "offline");

  const unconfirmedInfo = classifyTransferFailure("unconfirmed_delivery");
  assert.equal(unconfirmedInfo.category, "unconfirmed");
  assert.equal(unconfirmedInfo.title, "Delivery unconfirmed");

  const certInfo = classifyTransferFailure("certificate_validation_failed");
  assert.equal(certInfo.category, "certificate");

  const permInfo = classifyTransferFailure("permission_denied");
  assert.equal(permInfo.category, "permission");

  // 2. Verifying stage at 99% transitions to Delivery unconfirmed if ack fails, and rejects subsequent stale progress
  emit("coudrop-transfer-started", {
    transferId: "tx-ack-loss",
    name: "big.bin",
    totalBytes: 10_000,
    direction: "send",
  });
  emit("coudrop-progress", {
    transferId: "tx-ack-loss",
    bytesRead: 10_000,
    totalBytes: 10_000,
  });
  emit("coudrop-transfer-verifying", { transferId: "tx-ack-loss", direction: "send" });
  assert.equal(getActiveTransfer().isVerifying, true);
  assert.equal(getActiveTransfer().progress, 0.99);

  emit("coudrop-reject", {
    transferId: "tx-ack-loss",
    reason: "unconfirmed_delivery",
  });
  let afterFail = getActiveTransfer();
  assert.equal(afterFail.status, "failed");
  assert.equal(afterFail.failureCategory, "unconfirmed");
  assert.equal(afterFail.errorTitle, "Delivery unconfirmed");

  // Stale progress or late completion for same ID cannot mutate terminal unconfirmed failure
  emit("coudrop-progress", { transferId: "tx-ack-loss", bytesRead: 5000, totalBytes: 10_000 });
  emit("coudrop-file-sent", { transferId: "tx-ack-loss", name: "big.bin", size: 10_000 });
  afterFail = getActiveTransfer();
  assert.equal(afterFail.status, "failed");
  assert.equal(afterFail.failureCategory, "unconfirmed");

  // 3. Offline error clears cleanly when phone reconnects
  nearbyTransferManager.clear();
  nearbyTransferManager.notifyError({
    direction: "send",
    itemName: "doc.txt",
    rawReason: "peer_offline",
  });
  assert.equal(getActiveTransfer().failureCategory, "offline");
  emit("coudrop-phone-connected", { device: "Pixel 9" });
  assert.equal(getActiveTransfer(), null);
});

test("Single-file W2A batch interruption renders amber Transfer interrupted and global disconnect clears frozen speed", () => {
  nearbyTransferManager.clear();
  State.coudropConnected = false;
  State.coudropConnectedDevice = null;

  // 1. Global connect/disconnect updates State immediately even if CouDrop tab is closed
  emit("coudrop-phone-connected", { device: "Pixel 9" });
  assert.equal(State.coudropConnected, true);
  assert.equal(State.coudropConnectedDevice, "Pixel 9");

  const batchId = "single_w2a_interrupt";
  const tid = `${batchId}_1`;
  emit("coudrop-batch-started", {
    batchId,
    direction: "send",
    totalFiles: 1,
    queuedFiles: 0,
    transferringFiles: 1,
    completedFiles: 0,
    failedFiles: 0,
    cancelledFiles: 0,
    totalBytes: 47_185_920,
    transferredBytes: 0,
    status: "active",
    files: [
      {
        transferId: tid,
        batchId,
        index: 1,
        total: 1,
        name: "w2a-cancel-45mb.bin",
        path: "C:\\verify\\w2a-cancel-45mb.bin",
        size: 47_185_920,
        mimeType: "application/octet-stream",
        status: "transferring",
        bytesTransferred: 0,
        error: null,
        sha256: null,
      },
    ],
  });

  emit("coudrop-progress", {
    transferId: tid,
    bytesRead: 28_311_552,
    totalBytes: 47_185_920,
    speedBytesPerSec: 7_340_032,
    timeRemainingSeconds: 2,
    direction: "send",
  });
  let cur = getActiveTransfer();
  assert.equal(cur.speedBytesPerSec, 7_340_032);
  assert.equal(cur.timeRemainingSeconds, 2);

  // 2. Phone disconnect clears frozen speed/ETA and updates State immediately
  emit("coudrop-phone-disconnected", {});
  assert.equal(State.coudropConnected, false);
  assert.equal(State.coudropConnectedDevice, null);
  cur = getActiveTransfer();
  assert.equal(cur.status, "in_progress");
  assert.equal(cur.speedBytesPerSec, 0);
  assert.equal(cur.timeRemainingSeconds, undefined);

  // 3. Backend rejects as connection_interrupted -> classified as amber interrupted, never generic failed
  emit("coudrop-reject", {
    transferId: tid,
    reason: "connection_interrupted",
  });
  emit("coudrop-batch-completed", {
    batchId,
    direction: "send",
    totalFiles: 1,
    queuedFiles: 0,
    transferringFiles: 0,
    completedFiles: 0,
    failedFiles: 1,
    cancelledFiles: 0,
    totalBytes: 47_185_920,
    transferredBytes: 28_311_552,
    status: "failed",
    files: [
      {
        transferId: tid,
        batchId,
        index: 1,
        total: 1,
        name: "w2a-cancel-45mb.bin",
        path: "C:\\verify\\w2a-cancel-45mb.bin",
        size: 47_185_920,
        mimeType: "application/octet-stream",
        status: "failed",
        bytesTransferred: 28_311_552,
        error: "connection_interrupted",
        sha256: null,
      },
    ],
  });

  cur = getActiveTransfer();
  assert.equal(cur.status, "failed");
  assert.equal(cur.failureCategory, "interrupted");
  assert.equal(cur.errorTitle, "Transfer interrupted");
  assert.equal(cur.errorMessage, "Connection interrupted — check Wi-Fi and try again");

  // 4. Stale progress arriving afterwards must not resurrect progress or overwrite terminal state
  emit("coudrop-progress", {
    transferId: tid,
    bytesRead: 35_000_000,
    totalBytes: 47_185_920,
    speedBytesPerSec: 8_000_000,
  });
  cur = getActiveTransfer();
  assert.equal(cur.status, "failed");
  assert.equal(cur.errorTitle, "Transfer interrupted");
});
