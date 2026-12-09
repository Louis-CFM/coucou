// Vayli Drop / Coudrop view (windows/src/views/coudrop.ts)
// Zero-QR Device-Aware File Transfer reusing Coucou Desktop <-> Android TLS Connection.
// macOS Dynamic Island Dual-Studio Architecture.

import { h, svg, clear } from "./dom";
import { ICONS } from "./icons";
import { State } from "../core/state";
import { Bridge, IS_TAURI, onEvent, type CoudropBatchSummary, type CoudropReceivedFile } from "../core/bridge";
import type { ViewActions, ViewHost } from "./views";
import { Sound } from "../core/sound";
import { t, tl, type Msg } from "../i18n/i18n";
import {
  TRANSFER_STATE,
  cancelTransfer,
  cancelTransferItem,
  classifyTransferFailure,
  getActiveTransfer,
  nearbyTransferManager,
  subscribeActiveTransfer,
} from "../components/islandcn/transfer-adapter";

/** Format byte size to human readable */
function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Animated dashed rounded rect SVG frame matching Coucou's signature macOS theme */
function dashedFrame(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const el = document.createElementNS(ns, "svg");
  el.setAttribute("class", "coudrop-transmitter-frame");
  el.setAttribute("preserveAspectRatio", "none");
  const rect = document.createElementNS(ns, "rect");
  rect.setAttribute("x", "1");
  rect.setAttribute("y", "1");
  rect.setAttribute("width", "calc(100% - 2px)");
  rect.setAttribute("height", "calc(100% - 2px)");
  rect.setAttribute("rx", "16");
  rect.setAttribute("fill", "none");
  rect.setAttribute("stroke-width", "1.5");
  rect.setAttribute("stroke-dasharray", "6 5");
  el.append(rect);
  return el;
}

export function buildCoudrop(_actions: ViewActions): ViewHost {
  const root = h("div", { class: "view coudrop-root" });
  let listenersBound = false;
  let isSending = false;
  let activeSendCount = 0;
  let pickInFlight = false;
  let isCardDragOver = false;
  let cardDragDepth = 0;
  let lastDropSignature = "";
  let lastDropTimestamp = 0;
  let connectionEpoch = 0;
  let deviceRefreshPromise: Promise<void> | null = null;
  let lastDeviceSyncAt = 0;
  let feedbackTimer: number | null = null;
  let feedbackText = "";
  let feedbackKind: "err" | "warn" | "ok" = "err";
  const feedbackToastEl = h("div", {
    class: "coudrop-feedback-toast",
    role: "status",
    style: "display:none",
  });

  function showStatusToast(message: string, kind: "err" | "warn" | "ok" = "err", durationMs = 4800) {
    if (feedbackTimer != null) {
      window.clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
    feedbackText = message;
    feedbackKind = kind;
    feedbackToastEl.textContent = message;
    feedbackToastEl.className = `coudrop-feedback-toast is-${kind}`;
    feedbackToastEl.style.display = "flex";
    feedbackTimer = window.setTimeout(() => {
      feedbackTimer = null;
      feedbackText = "";
      feedbackToastEl.style.display = "none";
    }, durationMs);
  }

  function clearStatusToast() {
    if (feedbackTimer != null) {
      window.clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
    feedbackText = "";
    feedbackToastEl.style.display = "none";
  }

  function setCardDragOver(isOver: boolean) {
    isCardDragOver = isOver;
    const transmitter = root.querySelector(".coudrop-transmitter") as HTMLElement | null;
    if (!transmitter) return;

    if (isOver) {
      transmitter.classList.add("drag-over");
    } else {
      transmitter.classList.remove("drag-over");
    }

    const active = getActiveTransfer();
    const isTransferActive = isSending || (active !== null && (active.status === "in_progress" || active.status === "paused"));
    const isPaused = active?.status === "paused";

    const titleEl = transmitter.querySelector(".coudrop-title");
    if (titleEl) {
      if (isOver) {
        titleEl.textContent = t("Release to send files");
      } else if (isTransferActive) {
        if (active?.batchTotal && active.batchTotal > 1) {
          titleEl.textContent = isPaused
            ? `${active.currentIndex ?? 1}/${active.batchTotal} paused`
            : `Sending ${active.currentIndex ?? 1} of ${active.batchTotal} files`;
        } else {
          titleEl.textContent = isPaused ? t("Transfer paused") : t("Transfer in progress");
        }
      } else {
        titleEl.textContent = t("Drop files to send");
      }
    }
  }

  // Hidden native file picker for selecting files
  const fileInput = h("input", {
    type: "file",
    multiple: "true",
    style: "display:none",
  }) as HTMLInputElement;

  fileInput.addEventListener("change", () => {
    if (fileInput.files && fileInput.files.length > 0) {
      const files = Array.from(fileInput.files);
      const paths = files
        .map((f) => (f as unknown as { path?: string }).path || f.name)
        .filter(Boolean);
      fileInput.value = "";
      if (paths.length > 0) {
        void sendFiles(paths);
      }
    }
  });

  function refreshDeviceStatus(force = false): Promise<void> {
    if (!IS_TAURI) return Promise.resolve();
    if (deviceRefreshPromise) return deviceRefreshPromise;
    if (!force && Date.now() - lastDeviceSyncAt < 1500) return Promise.resolve();
    const epoch = connectionEpoch;
    deviceRefreshPromise = (async () => {
      try {
        const dev = await Bridge.coudropGetDevice();
        if (!dev || epoch !== connectionEpoch) return;
        lastDeviceSyncAt = Date.now();
        const nextConnected = Boolean(dev.connected);
        const nextDevice = nextConnected ? (dev.name || t("Phone")) : null;
        if (State.coudropConnected !== nextConnected || State.coudropConnectedDevice !== nextDevice) {
          State.coudropConnected = nextConnected;
          State.coudropConnectedDevice = nextDevice;
          renderView();
        }
      } finally {
        deviceRefreshPromise = null;
      }
    })();
    return deviceRefreshPromise;
  }

  function bindEventsOnce() {
    if (listenersBound) return;
    listenersBound = true;

    // Detect initial device status and history
    if (IS_TAURI) {
      void refreshDeviceStatus(true);

      void Bridge.coudropGetHistory().then((history) => {
        if (!State.coudropHistoryCleared && history && history.length > 0) {
          State.coudropReceivedFiles = history;
          renderView();
        }
      });
    }

    State.subscribe?.(() => {
      if (State.view === "coudrop") {
        renderView();
      }
    });

    void onEvent<{ device?: string; name?: string }>("coudrop-phone-connected", (payload) => {
      connectionEpoch++;
      lastDeviceSyncAt = Date.now();
      const wasDisconnectedError = !State.coudropConnected && feedbackText.length > 0 && feedbackKind !== "ok";
      State.coudropConnected = true;
      State.coudropConnectedDevice = payload?.device || payload?.name || t("Phone");
      Sound.play("pop");
      if (wasDisconnectedError) {
        showStatusToast(`${tl("Connected")} · ${State.coudropConnectedDevice}`, "ok", 2500);
      }
      renderView();
    });

    void onEvent<{ device?: string; name?: string }>("coudrop-phone-disconnected", () => {
      connectionEpoch++;
      State.coudropConnected = false;
      State.coudropConnectedDevice = null;
      renderView();
      void refreshDeviceStatus(true);
    });

    subscribeActiveTransfer((active) => {
      const activeInFlight = active !== null && (active.status === "in_progress" || active.status === "paused");
      isSending = activeSendCount > 0 || activeInFlight;
      sync();
    });

    const recordCompletedFile = (file: CoudropReceivedFile) => {
      if (file && file.name && typeof file.size === "number" && Number.isFinite(file.size)) {
        State.coudropHistoryCleared = false;
        const alreadyHead = State.coudropReceivedFiles.find(
          (entry) => entry.name === file.name && entry.path === file.path && entry.size === file.size,
        );
        if (!alreadyHead) {
          State.coudropReceivedFiles.unshift(file);
        }
        State.coudropLastReceivedFile = file;
      }
      const active = getActiveTransfer();
      const batchStillActive = active !== null && (active.status === "in_progress" || active.status === "paused");
      if (!batchStillActive && activeSendCount === 0) {
        isSending = false;
        State.coudropProgress = null;
      }
      Sound.play("done");
      sync();
    };

    void onEvent<CoudropReceivedFile>("coudrop-file-received", (file) => {
      clearStatusToast();
      recordCompletedFile(file);
    });

    void onEvent<CoudropReceivedFile>("coudrop-file-sent", (file) => {
      clearStatusToast();
      recordCompletedFile(file);
    });

    void onEvent<CoudropBatchSummary>("coudrop-batch-completed", () => {
      if (activeSendCount === 0) {
        isSending = false;
        State.coudropProgress = null;
      }
      sync();
    });

    void onEvent("coudrop-cancel", () => {
      const active = getActiveTransfer();
      if (!active || (active.status !== "in_progress" && active.status !== "paused")) {
        if (activeSendCount === 0) {
          isSending = false;
          State.coudropProgress = null;
        }
      }
      sync();
    });

    void onEvent<{ transferId?: string; reason?: string }>("coudrop-reject", (payload) => {
      const active = getActiveTransfer();
      if (!active || (active.status !== "in_progress" && active.status !== "paused")) {
        if (activeSendCount === 0) {
          isSending = false;
          State.coudropProgress = null;
        }
      }
      const info = classifyTransferFailure(payload?.reason);
      showStatusToast(
        info.message,
        info.category === "interrupted" || info.category === "unconfirmed" || info.category === "offline" || info.category === "timeout"
          ? "warn"
          : "err",
      );
      sync();
    });
  }

  async function sendFiles(paths: string[]) {
    if (!paths || paths.length === 0) return;

    // Filter valid path strings
    const validPaths = paths
      .map((p) => (typeof p === "string" ? p.trim() : ""))
      .filter((p) => p.length > 0);
    if (validPaths.length === 0) {
      Sound.play("deny");
      const msg = nearbyTransferManager.notifyError({
        direction: "send",
        itemName: "File selection",
        rawReason: "invalid_file",
      });
      showStatusToast(msg, "warn");
      return;
    }

    // Deduplicate identical back-to-back drop events arriving simultaneously from multiple DOM/native bridges
    const signature = validPaths.join("\0");
    const now = Date.now();
    if (signature === lastDropSignature && now - lastDropTimestamp < 450) {
      return;
    }
    lastDropSignature = signature;
    lastDropTimestamp = now;

    if (!State.coudropConnected) {
      Sound.play("deny");
      const firstName = validPaths[0]?.split(/[/\\]/).pop() || t("Phone");
      const msg = nearbyTransferManager.notifyError({
        direction: "send",
        itemName: validPaths.length > 1 ? `${validPaths.length} files` : firstName,
        rawReason: "peer_offline",
        retryPaths: validPaths,
      });
      showStatusToast(msg, "warn");
      void refreshDeviceStatus(true);
      return;
    }

    activeSendCount++;
    isSending = true;
    Sound.play("blip");
    sync();

    if (!IS_TAURI) {
      // Browser preview simulated multi-file sequential transfer
      for (const itemPath of validPaths) {
        const itemName = itemPath.split(/[/\\]/).pop() || "sample_file.png";
        await new Promise<void>((resolve) => {
          let pct = 0;
          const fakeTimer = setInterval(() => {
            pct += 25;
            if (pct >= 100) {
              clearInterval(fakeTimer);
              State.coudropReceivedFiles.unshift({
                name: itemName,
                path: itemPath,
                size: 1542890,
              });
              resolve();
            } else {
              State.coudropProgress = {
                name: itemName,
                bytesRead: Math.floor((1542890 * pct) / 100),
                totalBytes: 1542890,
                progress: pct / 100,
              };
              sync();
            }
          }, 60);
        });
      }
      activeSendCount = Math.max(0, activeSendCount - 1);
      if (activeSendCount === 0) {
        isSending = false;
        State.coudropProgress = null;
      }
      Sound.play("done");
      sync();
      return;
    }

    try {
      await Bridge.coudropSendFiles(validPaths);
    } catch (err) {
      console.error("[coudrop] Transfer failed:", err);
      Sound.play("deny");
      const firstName = validPaths[0]?.split(/[/\\]/).pop() || t("File");
      const info = classifyTransferFailure(err);
      nearbyTransferManager.notifyError({
        direction: "send",
        itemName: validPaths.length > 1 ? `${validPaths.length} files` : firstName,
        rawReason: err,
        retryPaths: validPaths,
      });
      showStatusToast(
        info.message || t("File transfer could not be completed."),
        info.category === "interrupted" || info.category === "unconfirmed" || info.category === "offline" || info.category === "timeout"
          ? "warn"
          : "err",
      );
    } finally {
      activeSendCount = Math.max(0, activeSendCount - 1);
      if (activeSendCount === 0) {
        isSending = false;
        State.coudropProgress = null;
      }
      sync();
    }
  }

  async function chooseAndSendFiles() {
    if (pickInFlight) return;
    if (IS_TAURI) {
      pickInFlight = true;
      try {
        const paths = await Bridge.coudropPickFiles();
        if (paths && paths.length > 0) {
          void sendFiles(paths);
        }
      } catch (err) {
        console.error("[coudrop] Failed to pick files:", err);
      } finally {
        pickInFlight = false;
      }
    } else {
      fileInput.click();
    }
  }

  // ── 1. Left Studio: AirDrop Transmitter ────────────────────────────────────
  function renderTransmitter(): HTMLElement {
    // 1. Minimal blue upload icon (SVG arrow up with base tray)
    const iconSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    iconSvg.setAttribute("width", "20");
    iconSvg.setAttribute("height", "20");
    iconSvg.setAttribute("viewBox", "0 0 24 24");
    iconSvg.setAttribute("fill", "none");
    iconSvg.setAttribute("stroke", "currentColor");
    iconSvg.setAttribute("stroke-width", "2");
    iconSvg.setAttribute("stroke-linecap", "round");
    iconSvg.setAttribute("stroke-linejoin", "round");

    const arrowLine = document.createElementNS("http://www.w3.org/2000/svg", "path");
    arrowLine.setAttribute("d", "M12 16V4");
    const arrowHead = document.createElementNS("http://www.w3.org/2000/svg", "path");
    arrowHead.setAttribute("d", "M6 10l6-6 6 6");
    const baseTray = document.createElementNS("http://www.w3.org/2000/svg", "path");
    baseTray.setAttribute("d", "M4 20h16");

    iconSvg.append(arrowLine, arrowHead, baseTray);

    const active = getActiveTransfer();
    const isTransferActive = isSending || (active !== null && (active.status === "in_progress" || active.status === "paused"));
    const isPaused = active?.status === "paused";

    const iconBadge = h("div", { class: `coudrop-upload-icon border-2 border2 ${isTransferActive ? "sending" : ""}` }, iconSvg);

    // 2. Primary text: "Drop files to send" or "Release to send files"
    let titleText: Msg | string;
    if (isCardDragOver) {
      titleText = tl("Release to send files");
    } else if (isTransferActive) {
      if (active?.batchTotal && active.batchTotal > 1) {
        titleText = isPaused
          ? `${active.currentIndex ?? 1}/${active.batchTotal} paused`
          : `Sending ${active.currentIndex ?? 1} of ${active.batchTotal} files`;
      } else {
        titleText = isPaused ? tl("Transfer paused") : tl("Transfer in progress");
      }
    } else {
      titleText = tl("Drop files to send");
    }
    const title = h("div", { class: "coudrop-title", text: titleText });

    // 3. Secondary clickable text: "or browse files" (still supports adding more files mid-batch)
    const browseAction = h("span", {
      class: "coudrop-browse-action",
      text: tl("or browse files"),
      onclick: (e: Event) => {
        e.stopPropagation();
        void chooseAndSendFiles();
      },
    });

    const content = h(
      "div",
      { class: "coudrop-transmitter-content" },
      iconBadge,
      title,
      browseAction,
    );

    const card = h(
      "div",
      {
        class: `coudrop-transmitter ${isCardDragOver ? "drag-over" : ""} ${isTransferActive ? "in-progress" : ""}`,
        onclick: () => {
          void chooseAndSendFiles();
        },
      },
      dashedFrame(),
      content,
    );

    // HTML5 drag and drop listeners on transmitter
    card.addEventListener("dragenter", (e: DragEvent) => {
      if (e.dataTransfer && !e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      cardDragDepth++;
      setCardDragOver(true);
      // DO NOT call e.stopPropagation() - allows window capture listener to track drag state
    });

    card.addEventListener("dragover", (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      if (!isCardDragOver) {
        setCardDragOver(true);
      }
      // DO NOT call e.stopPropagation()
    });

    card.addEventListener("dragleave", (e: DragEvent) => {
      e.preventDefault();
      cardDragDepth = Math.max(0, cardDragDepth - 1);
      if (cardDragDepth === 0 || (e.relatedTarget && !card.contains(e.relatedTarget as Node))) {
        cardDragDepth = 0;
        setCardDragOver(false);
      }
      // DO NOT call e.stopPropagation()
    });

    card.addEventListener("drop", (e: DragEvent) => {
      e.preventDefault();
      cardDragDepth = 0;
      setCardDragOver(false);

      // In non-Tauri / test environments, window onDragDrop is disabled so card handles the mock files directly:
      if (!IS_TAURI && e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        const files = Array.from(e.dataTransfer.files);
        const paths = files
          .map((f) => (f as unknown as { path?: string }).path || f.name)
          .filter(Boolean);
        if (paths.length > 0) {
          void sendFiles(paths);
        }
      }
      // In Tauri (Windows / WebView2), e.stopPropagation() is NOT called, so the drop event
      // bubbles up to the window capture listener in bridge.ts, which forwards native ICoreWebView2File
      // objects to Rust via chrome.webview.postMessageWithAdditionalObjects!
    });

    return card;
  }

  // ── 2. Right Studio: Device Hub & Transfer History ─────────────────────────
  function renderHub(): HTMLElement {
    const isOnline = State.coudropConnected;
    const devName = State.coudropConnectedDevice || t("Phone");
    const history = State.coudropReceivedFiles;

    // Device Header Card
    const dot = h("div", { class: `coudrop-device-dot ${isOnline ? "" : "offline"}` });
    const nameEl = h("span", { class: "coudrop-device-name", text: isOnline ? devName : tl("Phone offline") });
    const statusText = h("span", {
      class: "coudrop-device-status",
      text: isOnline ? tl("Paired Phone") : tl("Phone offline"),
    });

    const infoWrap = h("div", { class: "coudrop-device-info" }, nameEl, statusText);
    const leftHeader = h("div", { class: "coudrop-device-pill" }, dot, infoWrap);

    const folderBtn = h(
      "button",
      {
        class: "coudrop-folder-btn",
        type: "button",
        title: tl("Open folder in Explorer"),
        onclick: (e: Event) => {
          e.stopPropagation();
          void Bridge.coudropOpenFolder();
        },
      },
      svg(ICONS.folder, 13),
      h("span", { text: tl("Downloads") }),
    );

    const header = h("div", { class: "coudrop-hub-header" }, leftHeader, folderBtn);
    const divider = h("div", { class: "coudrop-hub-divider" });

    const active = getActiveTransfer();
    const batchFiles = active?.files && active.files.length > 1 ? active.files : null;

    if (batchFiles) {
      const doneCount = batchFiles.filter((f) => f.status === TRANSFER_STATE.COMPLETED).length;
      const failedPaths = batchFiles
        .filter((f) => f.status === TRANSFER_STATE.FAILED && typeof f.path === "string" && f.path.length > 0)
        .map((f) => f.path as string);
      const batchRunning = active?.status === TRANSFER_STATE.IN_PROGRESS || active?.status === TRANSFER_STATE.PAUSED;

      const batchTitle = h("div", {
        class: "coudrop-hub-section-title",
        text: `Queue · ${doneCount}/${batchFiles.length}`,
      });

      const batchActionBtn = batchRunning
        ? h(
            "button",
            {
              class: "coudrop-clear-btn",
              type: "button",
              title: tl("Cancel"),
              onclick: (e: Event) => {
                e.stopPropagation();
                void cancelTransfer(active?.id);
              },
            },
            h("span", { text: tl("Cancel") }),
          )
        : active?.direction === "send" && failedPaths.length > 0
        ? h(
            "button",
            {
              class: "coudrop-clear-btn",
              type: "button",
              title: tl("Retry"),
              onclick: (e: Event) => {
                e.stopPropagation();
                void sendFiles(failedPaths);
              },
            },
            h("span", { text: tl("Retry") }),
          )
        : null;

      const batchHeader = h("div", { class: "coudrop-history-header" }, batchTitle, batchActionBtn);
      const list = h("div", { class: "coudrop-history-list" });
      for (const item of batchFiles) {
        const pct = item.size > 0
          ? Math.min(item.status === TRANSFER_STATE.COMPLETED ? 100 : 99, Math.round((item.bytesTransferred / item.size) * 100))
          : item.status === TRANSFER_STATE.COMPLETED ? 100 : 0;
        const statusLabel =
          item.status === TRANSFER_STATE.COMPLETED
            ? formatBytes(item.size)
            : item.status === TRANSFER_STATE.FAILED
            ? t("Failed")
            : item.status === TRANSFER_STATE.CANCELLED
            ? t("Cancelled")
            : item.status === TRANSFER_STATE.QUEUED
            ? "Queued"
            : `${pct}%`;

        const canCancelItem =
          item.status === TRANSFER_STATE.QUEUED ||
          item.status === TRANSFER_STATE.IN_PROGRESS ||
          item.status === TRANSFER_STATE.PAUSED;
        const rowAction = canCancelItem
          ? h(
              "button",
              {
                class: "coudrop-clear-btn coudrop-item-cancel-btn",
                type: "button",
                title: tl("Cancel"),
                onclick: (e: Event) => {
                  e.stopPropagation();
                  void cancelTransferItem(item.transferId);
                },
              },
              h("span", { text: "✕" }),
            )
          : h("div", { class: "coudrop-file-action" }, item.status === TRANSFER_STATE.COMPLETED ? svg(ICONS.check, 11) : h("span", { text: "!" }));

        const row = h(
          "div",
          {
            class: `coudrop-file-row coudrop-queue-row status-${item.status}`,
            title: item.error || item.path || item.name,
          },
          h("div", { class: `coudrop-file-icon-badge ${item.status}` },
            item.status === TRANSFER_STATE.COMPLETED
              ? svg(ICONS.check, 11)
              : h("span", { text: item.status === TRANSFER_STATE.QUEUED ? "•" : item.status === TRANSFER_STATE.FAILED ? "!" : item.status === TRANSFER_STATE.CANCELLED ? "✕" : "↑" }),
          ),
          h("span", { class: "coudrop-file-name", text: item.name }),
          h("span", { class: "coudrop-file-size", text: statusLabel }),
          rowAction,
        );
        list.append(row);
      }

      return h("div", { class: "coudrop-hub" }, header, divider, batchHeader, list);
    }

    // History section with title and Clear action
    const historyTitle = h("div", { class: "coudrop-hub-section-title", text: tl("Recent transfers") });

    const clearBtn = history.length > 0
      ? h(
          "button",
          {
            class: "coudrop-clear-btn",
            type: "button",
            title: tl("Clear"),
            onclick: (e: Event) => {
              e.stopPropagation();
              State.coudropReceivedFiles = [];
              State.coudropHistoryCleared = true;
              sync();
            },
          },
          h("span", { text: tl("Clear") }),
        )
      : null;

    const historyHeader = h("div", { class: "coudrop-history-header" }, historyTitle, clearBtn);

    let historyContent: HTMLElement;
    if (history.length === 0) {
      historyContent = h(
        "div",
        { class: "coudrop-history-empty" },
        h("span", { text: tl("Recent transfers") }),
      );
    } else {
      const list = h("div", { class: "coudrop-history-list" });
      for (const f of history.slice(0, 100)) {
        const row = h(
          "div",
          {
            class: "coudrop-file-row",
            title: f.path || f.name,
            onclick: (e: Event) => {
              e.stopPropagation();
              if (f.path) void Bridge.coudropOpenFile(f.path);
            },
          },
          h("div", { class: "coudrop-file-icon-badge" }, svg(ICONS.check, 11)),
          h("span", { class: "coudrop-file-name", text: f.name }),
          h("span", { class: "coudrop-file-size", text: formatBytes(f.size) }),
          h("div", { class: "coudrop-file-action", title: tl("Open") }, svg(ICONS.arrowUpRight, 11)),
        );
        list.append(row);
      }
      historyContent = list;
    }

    return h("div", { class: "coudrop-hub" }, header, divider, historyHeader, historyContent);
  }

  function renderView() {
    clear(root);

    root.append(fileInput);

    const dualContainer = h(
      "div",
      { class: "card coudrop-card" },
      renderTransmitter(),
      renderHub(),
    );

    root.append(dualContainer);
    if (feedbackText) {
      feedbackToastEl.textContent = feedbackText;
      feedbackToastEl.className = `coudrop-feedback-toast is-${feedbackKind}`;
      feedbackToastEl.style.display = "flex";
    } else {
      feedbackToastEl.style.display = "none";
    }
    root.append(feedbackToastEl);
  }

  function sync() {
    bindEventsOnce();
    renderView();
    if (IS_TAURI) {
      void refreshDeviceStatus(false);
    }
  }

  if (IS_TAURI) {
    bindEventsOnce();
  }

  return {
    el: root,
    sync,
    onDragOver(isOver: boolean) {
      setCardDragOver(isOver);
    },
    onFileDrop(paths: string[]) {
      setCardDragOver(false);
      if (paths && paths.length > 0) {
        void sendFiles(paths);
      }
    },
  };
}
