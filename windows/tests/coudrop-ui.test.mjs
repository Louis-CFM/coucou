import test from "node:test";
import assert from "node:assert/strict";
import { installFakeDom } from "./fakedom.mjs";
import { sent } from "./tauri.mjs";

installFakeDom();

// Import after DOM is ready
const { buildCoudrop } = await import("../src/views/coudrop.ts");
const { State } = await import("../src/core/state.ts");

test("Coucou File Drop - Minimal Apple Design contains only upload icon, primary instruction, and browse action", () => {
  State.coudropConnected = true;
  State.coudropConnectedDevice = "Pixel 9";
  State.coudropProgress = null;

  const mockActions = {
    openSettings: () => {},
    close: () => {},
    switchView: () => {},
  };

  const view = buildCoudrop(mockActions);
  view.sync();

  const el = view.el;
  assert.ok(el, "Coudrop root element exists");

  // Transmitter / Drop Zone
  const transmitter = el.querySelector(".coudrop-transmitter");
  assert.ok(transmitter, "Drop zone (.coudrop-transmitter) exists");

  // 1. Upload Icon with border2
  const uploadIcon = transmitter.querySelector(".coudrop-upload-icon");
  assert.ok(uploadIcon, "Minimal upload icon (.coudrop-upload-icon) exists inside drop zone");
  assert.ok(uploadIcon.classList.contains("border-2") || uploadIcon.classList.contains("border2"), "Upload icon carries border2 class");

  // 2. Primary text: "Drop files to send"
  const title = transmitter.querySelector(".coudrop-title");
  assert.ok(title, "Primary text (.coudrop-title) exists inside drop zone");
  assert.equal(title.textContent, "Drop files to send");

  // 3. Secondary clickable text: "or browse files"
  const browseAction = transmitter.querySelector(".coudrop-browse-action");
  assert.ok(browseAction, "Secondary action (.coudrop-browse-action) exists inside drop zone");
  assert.equal(browseAction.textContent, "or browse files");

  // 4. Strict check: No unnecessary format badges, chips, or duplicate rings
  const chips = transmitter.querySelector(".coudrop-chips");
  assert.equal(chips, null, "Format badges/chips must NOT exist inside drop zone");

  const progressRing = transmitter.querySelector(".coudrop-progress-ring");
  assert.equal(progressRing, null, "Duplicate progress ring must NOT exist inside drop zone");

  const cancelBtn = transmitter.querySelector(".coudrop-cancel-btn");
  assert.equal(cancelBtn, null, "Duplicate cancel button must NOT exist inside drop zone");

  const radarPulse = transmitter.querySelector(".coudrop-radar-pulse");
  assert.equal(radarPulse, null, "Decorative radar pulse must NOT exist inside drop zone");

  // 5. Test drag-and-drop state transitions & "Release to send files" visual cue
  assert.equal(transmitter.classList.contains("drag-over"), false);
  assert.equal(title.textContent, "Drop files to send");

  transmitter.fire("dragenter");
  assert.equal(transmitter.classList.contains("drag-over"), true, "dragenter adds .drag-over");
  assert.equal(title.textContent, "Release to send files", "dragenter updates text to 'Release to send files'");

  transmitter.fire("dragleave");
  assert.equal(transmitter.classList.contains("drag-over"), false, "dragleave removes .drag-over");
  assert.equal(title.textContent, "Drop files to send", "dragleave restores text to 'Drop files to send'");

  // 6. Test view-level onDragOver and onFileDrop orchestration
  view.onDragOver(true);
  assert.equal(transmitter.classList.contains("drag-over"), true, "view.onDragOver(true) adds .drag-over");
  assert.equal(title.textContent, "Release to send files", "view.onDragOver(true) sets release prompt");

  view.onDragOver(false);
  assert.equal(transmitter.classList.contains("drag-over"), false, "view.onDragOver(false) removes .drag-over");
  assert.equal(title.textContent, "Drop files to send", "view.onDragOver(false) restores drop prompt");

  // 7. Test dropping single and multiple files including spaces and Unicode
  const droppedPaths = [
    "C:\\Users\\User\\Documents\\Quarterly Report 2026.pdf",
    "D:\\Photos\\東京旅行_2026.png",
  ];
  view.onFileDrop(droppedPaths);
  const sendCalls = sent("coudrop_send_files");
  assert.ok(sendCalls.length > 0, "view.onFileDrop dispatches coudrop_send_files");
  const lastSendCall = sendCalls[sendCalls.length - 1];
  assert.deepEqual(lastSendCall.paths, droppedPaths, "coudrop_send_files receives exact Windows paths with spaces & Unicode");
  assert.equal(transmitter.classList.contains("drag-over"), false, "Drop clears .drag-over class");

  // 8. Test click-to-browse trigger
  browseAction.fire("click");
  assert.ok(sent("coudrop_pick_files").length > 0, "Clicking 'or browse files' invokes coudrop_pick_files bridge command");

  // 7. Test Clear option in Recent Transfers section
  // Empty state: no clear button
  assert.equal(el.querySelector(".coudrop-clear-btn"), null, "Empty history has no Clear button");

  // Populate history
  State.coudropReceivedFiles = [
    { name: "test-photo.jpg", path: "/path/to/test-photo.jpg", size: 1024 * 500 },
    { name: "document.pdf", path: "/path/to/document.pdf", size: 1024 * 1024 },
  ];
  view.sync();

  const clearBtn = el.querySelector(".coudrop-clear-btn");
  assert.ok(clearBtn, "Clear button exists when recent transfers are present");
  assert.equal(clearBtn.textContent, "Clear");

  // Click Clear
  clearBtn.fire("click");
  assert.equal(State.coudropReceivedFiles.length, 0, "Clicking Clear empties coudropReceivedFiles");
  assert.equal(State.coudropHistoryCleared, true, "Clicking Clear marks history as cleared");
  assert.equal(el.querySelector(".coudrop-clear-btn"), null, "Clear button disappears after clearing");
  assert.ok(el.querySelector(".coudrop-history-empty"), "Empty state is displayed after clearing");
});

test("Coucou File Drop - Offline device blocks drop transfer with non-blocking unified notification", async () => {
  const { nearbyTransferManager, getActiveTransfer } = await import("../src/components/islandcn/transfer-adapter.ts");
  nearbyTransferManager.clear();
  State.coudropConnected = false;
  State.coudropConnectedDevice = null;
  State.coudropProgress = null;

  const mockActions = {
    openSettings: () => {},
    close: () => {},
    switchView: () => {},
  };

  const view = buildCoudrop(mockActions);
  view.sync();

  let alertShown = false;
  const originalAlert = globalThis.alert;
  globalThis.alert = (_msg) => {
    alertShown = true;
  };

  try {
    const beforeCalls = sent("coudrop_send_files").length;
    view.onFileDrop(["C:\\Users\\User\\Documents\\test.txt"]);

    assert.equal(alertShown, false, "Blocking alert() must NEVER be called when phone is offline");
    assert.equal(sent("coudrop_send_files").length, beforeCalls, "coudrop_send_files is not dispatched when phone is offline");

    const toast = view.el.querySelector(".coudrop-feedback-toast");
    assert.ok(toast, "Non-blocking inline status toast exists");
    assert.ok(toast.textContent.toLowerCase().includes("offline"), `Expected offline message, got: ${toast.textContent}`);

    const notch = getActiveTransfer();
    assert.ok(notch, "Unified Dynamic Notch error card is emitted");
    assert.equal(notch.status, "failed");
    assert.equal(notch.failureCategory, "offline");
  } finally {
    globalThis.alert = originalAlert;
    nearbyTransferManager.clear();
  }
});

test("Coucou File Drop - Duplicate rapid drops deduplicate into a single transfer initiation", () => {
  State.coudropConnected = true;
  State.coudropConnectedDevice = "Pixel 9";
  State.coudropProgress = null;

  const mockActions = {
    openSettings: () => {},
    close: () => {},
    switchView: () => {},
  };

  const view = buildCoudrop(mockActions);
  view.sync();

  const beforeCalls = sent("coudrop_send_files").length;
  const dupPaths = ["C:\\Users\\User\\Videos\\large_recording.mp4"];

  // Simulate duplicate drop events arriving back-to-back before IPC event updates active transfer
  view.onFileDrop(dupPaths);
  view.onFileDrop(dupPaths);

  const delta = sent("coudrop_send_files").length - beforeCalls;
  assert.equal(delta, 1, "Back-to-back duplicate drop events must dispatch only one coudrop_send_files call");
});

test("Coucou File Drop - Reconciles stale IPC responses and device payload in Notch & Settings", async () => {
  const tauri = await import("./tauri.mjs");
  const { coudropSettingsSection } = await import("../src/settings/coudrop.ts");
  const { DEFAULT_SETTINGS } = await import("../src/core/state.ts");

  const origInvoke = tauri.internals.invoke;
  let resolveSlowDevice = null;
  let mockDeviceResponse = { connected: false, name: "", canDrop: false };

  tauri.internals.invoke = async (cmd, args) => {
    if (cmd === "coudrop_get_device") {
      if (resolveSlowDevice === "defer") {
        return await new Promise((resolve) => {
          resolveSlowDevice = resolve;
        });
      }
      return mockDeviceResponse;
    }
    if (cmd === "coudrop_get_history") return [];
    if (cmd === "coudrop_get_download_dir") return "";
    return origInvoke(cmd, args);
  };

  try {
    State.coudropConnected = false;
    State.coudropConnectedDevice = null;
    State.coudropReceivedFiles = [];

    resolveSlowDevice = "defer";
    const view = buildCoudrop({ openSettings: () => {}, close: () => {}, switchView: () => {} });
    view.sync();
    // Wait a tick for async onEvent registrations to attach
    await new Promise((r) => setTimeout(r, 10));

    // A live connected event arrives with `{ device: "Pixel 9" }` while initial get_device is still in flight
    tauri.emit("coudrop-phone-connected", { device: "Pixel 9" });
    assert.equal(State.coudropConnected, true);
    assert.equal(State.coudropConnectedDevice, "Pixel 9");
    assert.equal(view.el.querySelector(".coudrop-device-name")?.textContent, "Pixel 9");

    // Stale IPC resolves offline afterwards; connectionEpoch prevents reverting to offline
    resolveSlowDevice({ connected: false, name: "", canDrop: false });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(State.coudropConnected, true);
    assert.equal(view.el.querySelector(".coudrop-device-name")?.textContent, "Pixel 9");

    // If a spurious disconnect arrives while backend reports active phone, UI reconciles back to online
    mockDeviceResponse = { connected: true, name: "Pixel 9", canDrop: true };
    tauri.emit("coudrop-phone-disconnected", {});
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(State.coudropConnected, true);
    assert.equal(view.el.querySelector(".coudrop-device-name")?.textContent, "Pixel 9");

    // Verify Settings -> Coudrop handles `{ device }` payload and keeps State in sync
    State.coudropConnected = false;
    State.coudropConnectedDevice = null;
    mockDeviceResponse = { connected: false, name: "", canDrop: false };
    const settingsPage = coudropSettingsSection(
      () => globalThis.document.createElement("button"),
      { ...DEFAULT_SETTINGS },
      async () => {},
    );
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(settingsPage.querySelector(".cd-conn-name")?.textContent, "Phone offline");

    tauri.emit("coudrop-phone-connected", { device: "Pixel 9" });
    assert.equal(State.coudropConnected, true);
    assert.equal(State.coudropConnectedDevice, "Pixel 9");
    assert.equal(settingsPage.querySelector(".cd-conn-name")?.textContent, "Pixel 9");
    assert.equal(settingsPage.querySelector(".cd-pill-text")?.textContent, "Connected");
  } finally {
    tauri.internals.invoke = origInvoke;
    State.coudropConnected = false;
    State.coudropConnectedDevice = null;
  }
});
