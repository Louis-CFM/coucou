// ── IslandCN Nearby Transfer Activity Adapter ─────────────────────────────────
// Bridges Coucou's real-time bidirectional file transfer engine to IslandCN.
// Enforces single source of truth, monotonic progress updates, and zero-flickering UI.

import { Bridge, onEvent, type CoudropBatchSummary } from "../../core/bridge";
import { State } from "../../core/state";

export type NearbyDevice = "phone" | "tablet" | "laptop" | "desktop";
export type TransferDirection = "send" | "receive";
export type TransferStatus = "in_progress" | "paused" | "completed" | "failed" | "cancelled";

export const TRANSFER_STATE = {
  ACTIVE: "active",
  QUEUED: "queued",
  IN_PROGRESS: "in_progress",
  PAUSED: "paused",
  VERIFYING: "verifying",
  COMPLETED: "completed",
  PARTIAL_FAILURE: "partial_failure",
  FAILED: "failed",
  CANCELLED: "cancelled",
} as const;

export interface NearbyTransferWords {
  /** What a screen reader says. */
  label: string;
  /** The grey line: what happens to what, such as "Sending 3 photos" or "Sent 3 photos". */
  action: string;
  /** The white line: who, such as "To Maya's Laptop". */
  party: string;
}

export interface NearbyTransferWordsOptions {
  direction?: TransferDirection;
  deviceName: string;
  itemName: string;
  progress: number;
  status?: TransferStatus;
}

/**
 * Computes the human-readable action, party, and screen reader labels
 * matching the IslandCN Nearby Transfer Activity.
 */
export const nearbyTransferWords = ({
  direction = "send",
  deviceName,
  itemName,
  progress,
  status = "in_progress",
}: NearbyTransferWordsOptions): NearbyTransferWords => {
  const value = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  const done = status === "completed" || value >= 1;
  const isPaused = status === "paused";
  const isCancelled = status === "cancelled";
  const isFailed = status === "failed";
  const sending = direction === "send";

  let verb = sending ? (done ? "Sent" : "Sending") : done ? "Received" : "Receiving";
  if (isPaused) verb = "Paused";
  else if (isCancelled) verb = "Cancelled";
  else if (isFailed) verb = "Failed";

  return {
    label: `${verb} ${itemName} ${sending ? "to" : "from"} ${deviceName}${done || isPaused ? "" : `, ${Math.floor(value * 100)} percent`}`,
    action: `${verb} ${itemName}`,
    party: `${sending ? "To" : "From"} ${deviceName}`,
  };
};

export interface BatchTransferFileItem {
  transferId: string;
  name: string;
  path?: string;
  size: number;
  bytesTransferred: number;
  status: "queued" | "in_progress" | "paused" | "verifying" | "completed" | "failed" | "cancelled";
  error?: string;
}

export interface ActiveNearbyTransfer {
  id: string;
  direction: TransferDirection;
  deviceName: string;
  device: NearbyDevice;
  itemName: string;
  totalBytes: number;
  bytesTransferred: number;
  progress: number; // 0.0 to 0.99 in-flight, strictly 1.0 on verified completion
  status: TransferStatus;
  speedBytesPerSec?: number;
  timeRemainingSeconds?: number;
  isPaused?: boolean;
  cancelOrigin?: "phone" | "desktop" | "system";
  src?: string;
  accent?: string;
  startTime: number;
  lastProgressUpdate?: number;
  errorMessage?: string;
  batchId?: string;
  batchTotal?: number;
  batchCompleted?: number;
  batchFailed?: number;
  batchCancelled?: number;
  currentIndex?: number;
  files?: BatchTransferFileItem[];
  batchPartialFailure?: boolean;
  batchSummaryMessage?: string;
}

export type TransferListener = (transfer: ActiveNearbyTransfer | null) => void;

/** Structured debug logging helper */
function logDebug(tag: string, details: Record<string, unknown>): void {
  const payload = Object.entries(details)
    .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
    .join(" ");
  console.debug(`[${tag}] ${payload}`);
}

interface BatchRuntimeState {
  batchId: string;
  direction: TransferDirection;
  deviceName: string;
  files: Map<string, BatchTransferFileItem>;
  order: string[];
  activeFileId: string | null;
  expectedTotal?: number;
  startTime: number;
  lastProgressUpdate: number;
  speedBytesPerSec?: number;
  timeRemainingSeconds?: number;
  isPaused: boolean;
  status: "active" | "completed" | "partial_failure" | "failed" | "cancelled";
}

function mapBatchStatusToFileStatus(
  status: string,
): BatchTransferFileItem["status"] {
  switch (status) {
    case "queued":
      return "queued";
    case "paused":
      return "paused";
    case "verifying":
      return "verifying";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "in_progress";
  }
}

class NearbyTransferManager {
  private activeTransfer: ActiveNearbyTransfer | null = null;
  private activeBatch: BatchRuntimeState | null = null;
  private terminalIds = new Set<string>();
  private listeners = new Set<TransferListener>();
  private dismissTimer: number | null = null;
  private throttleTimer: number | null = null;
  private lastNotifyTime = 0;
  private initialized = false;

  private applyBatchSnapshot(batch: BatchRuntimeState): void {
    const items = batch.order
      .map((id) => batch.files.get(id))
      .filter((x): x is BatchTransferFileItem => Boolean(x));
    const knownTotal = items.length;
    const totalFiles = Math.max(knownTotal, batch.expectedTotal ?? 0);

    let completed = 0;
    let failed = 0;
    let cancelled = 0;
    let activeCount = 0;
    let queuedCount = 0;
    let totalBytes = 0;
    let transferredBytes = 0;

    for (const f of items) {
      totalBytes += f.size;
      if (f.status === "completed") {
        completed += 1;
        transferredBytes += f.size;
      } else if (f.status === "failed") {
        failed += 1;
        transferredBytes += Math.min(f.size, f.bytesTransferred);
      } else if (f.status === "cancelled") {
        cancelled += 1;
        transferredBytes += Math.min(f.size, f.bytesTransferred);
      } else if (f.status === "queued") {
        queuedCount += 1;
      } else {
        activeCount += 1;
        transferredBytes += Math.min(f.size, f.bytesTransferred);
      }
    }

    const currentItem =
      (batch.activeFileId ? batch.files.get(batch.activeFileId) : undefined) ||
      items.find((f) => f.status === "in_progress" || f.status === "paused" || f.status === "verifying") ||
      [...items].reverse().find((f) => f.status !== "queued") ||
      items[0];

    const currentIndex = currentItem ? batch.order.indexOf(currentItem.transferId) + 1 : 1;
    const settled = completed + failed + cancelled;
    const allSettled = totalFiles > 0 && knownTotal >= totalFiles && activeCount === 0 && queuedCount === 0 && settled >= totalFiles;

    let terminalState = batch.status;
    if (allSettled && batch.status === "active") {
      if (failed > 0 && completed > 0) terminalState = "partial_failure";
      else if (failed > 0) terminalState = "failed";
      else if (cancelled > 0 && completed === 0) terminalState = "cancelled";
      else if (cancelled > 0) terminalState = "partial_failure";
      else terminalState = "completed";
      batch.status = terminalState;
    }

    let overallStatus: TransferStatus = batch.isPaused ? "paused" : "in_progress";
    let progress = 0;
    if (terminalState === "completed") {
      overallStatus = "completed";
      progress = 1.0;
    } else if (terminalState === "cancelled") {
      overallStatus = "cancelled";
      progress = totalBytes > 0 ? Math.min(0.99, transferredBytes / totalBytes) : 0;
    } else if (terminalState === "failed" || terminalState === "partial_failure") {
      overallStatus = "failed";
      progress = totalBytes > 0 ? Math.min(0.99, transferredBytes / totalBytes) : completed / Math.max(1, totalFiles);
    } else {
      overallStatus = batch.isPaused ? "paused" : "in_progress";
      if (totalBytes > 0) {
        progress = Math.min(0.99, Math.max(0, transferredBytes / totalBytes));
      } else {
        progress = Math.min(0.99, completed / Math.max(1, totalFiles));
      }
    }

    let summaryMsg: string | undefined;
    if (totalFiles > 1) {
      if (terminalState === "completed") {
        summaryMsg = `${completed} of ${totalFiles} files transferred successfully.`;
      } else if (terminalState === "partial_failure") {
        summaryMsg =
          failed > 0
            ? `${completed} of ${totalFiles} files transferred successfully. ${failed} file(s) failed.`
            : `${completed} of ${totalFiles} files transferred. ${cancelled} cancelled.`;
      } else if (terminalState === "failed") {
        summaryMsg = `${failed} of ${totalFiles} files failed to transfer.`;
      } else if (terminalState === "cancelled") {
        summaryMsg = `Transfer batch cancelled (${completed} of ${totalFiles} completed).`;
      }
    }

    const displayId =
      totalFiles <= 1 && currentItem
        ? currentItem.transferId
        : (currentItem?.transferId || batch.batchId);

    this.activeTransfer = {
      id: displayId,
      direction: batch.direction,
      deviceName: batch.deviceName,
      device: "phone",
      itemName: currentItem?.name || (totalFiles > 1 ? `${totalFiles} files` : "File"),
      totalBytes,
      bytesTransferred: transferredBytes,
      progress,
      status: overallStatus,
      speedBytesPerSec: overallStatus === "in_progress" ? batch.speedBytesPerSec : 0,
      timeRemainingSeconds: overallStatus === "in_progress" ? batch.timeRemainingSeconds : undefined,
      isPaused: overallStatus === "paused",
      cancelOrigin: terminalState === "cancelled" ? "desktop" : undefined,
      startTime: batch.startTime,
      lastProgressUpdate: batch.lastProgressUpdate,
      errorMessage:
        terminalState === "partial_failure" || terminalState === "failed"
          ? summaryMsg || (currentItem?.error ? this.mapErrorReason(currentItem.error) : "Some files failed to transfer")
          : terminalState === "cancelled"
          ? "Cancelled from PC"
          : undefined,
      batchId: totalFiles > 1 ? batch.batchId : undefined,
      batchTotal: totalFiles > 1 ? totalFiles : undefined,
      batchCompleted: totalFiles > 1 ? completed : undefined,
      batchFailed: totalFiles > 1 ? failed : undefined,
      batchCancelled: totalFiles > 1 ? cancelled : undefined,
      currentIndex: totalFiles > 1 ? Math.min(currentIndex, totalFiles) : undefined,
      files: items.map((x) => ({ ...x })),
      batchPartialFailure: terminalState === "partial_failure",
      batchSummaryMessage: summaryMsg,
    };
  }

  private scheduleBatchDismiss(batchId: string, state: BatchRuntimeState["status"]): void {
    this.clearDismissTimer();
    const delayMs =
      state === "completed" ? 3500 : state === "cancelled" ? 3000 : 6500;
    this.dismissTimer = window.setTimeout(() => {
      if (this.activeBatch?.batchId === batchId) {
        logDebug("ACTIVITY_UNMOUNTED", { transferId: batchId, reason: `batch_${state}_dismiss` });
        this.activeBatch = null;
        this.activeTransfer = null;
        this.notifyImmediate();
      }
    }, delayMs);
  }

  private syncBatchFromSummary(summary: CoudropBatchSummary, terminalEvent = false): void {
    if (!summary || !summary.batchId) return;
    this.clearDismissTimer();
    let batch = this.activeBatch;
    if (!batch || batch.batchId !== summary.batchId) {
      batch = {
        batchId: summary.batchId,
        direction: (summary.direction as TransferDirection) || "send",
        deviceName: this.resolveDeviceName(),
        files: new Map(),
        order: [],
        activeFileId: null,
        expectedTotal: summary.totalFiles,
        startTime: Date.now(),
        lastProgressUpdate: Date.now(),
        isPaused: false,
        status: summary.status || "active",
      };
      this.activeBatch = batch;
    }

    batch.expectedTotal = summary.totalFiles;
    batch.direction = (summary.direction as TransferDirection) || batch.direction;
    batch.deviceName = this.resolveDeviceName();
    batch.lastProgressUpdate = Date.now();
    if (terminalEvent) {
      batch.status = summary.status;
    } else if (summary.status && summary.status !== "active") {
      batch.status = summary.status;
    }

    for (const entry of summary.files || []) {
      if (!batch.order.includes(entry.transferId)) {
        batch.order.push(entry.transferId);
      }
      const prev = batch.files.get(entry.transferId);
      const mappedStatus = mapBatchStatusToFileStatus(entry.status);
      const prevBytes = prev?.bytesTransferred ?? 0;
      const incomingBytes = typeof entry.bytesTransferred === "number" ? entry.bytesTransferred : 0;
      const bytesTransferred =
        mappedStatus === "completed"
          ? entry.size
          : Math.max(prevBytes, incomingBytes);

      batch.files.set(entry.transferId, {
        transferId: entry.transferId,
        name: entry.name,
        path: entry.path,
        size: entry.size,
        bytesTransferred,
        status: mappedStatus,
        error: entry.error ?? prev?.error,
      });

      if (mappedStatus === "in_progress" || mappedStatus === "paused") {
        batch.activeFileId = entry.transferId;
        batch.isPaused = mappedStatus === "paused";
      }
      if (this.isTerminalStatus(mappedStatus as TransferStatus) || terminalEvent) {
        this.markTerminal(entry.transferId);
      }
    }

    if (terminalEvent) {
      this.applyBatchSnapshot(batch);
      this.notifyImmediate();
      this.scheduleBatchDismiss(batch.batchId, batch.status);
    } else {
      this.applyBatchSnapshot(batch);
      this.notifyImmediate();
    }
  }

  private isTerminalStatus(status: TransferStatus): boolean {
    return status === "completed" || status === "cancelled" || status === "failed";
  }

  private markTerminal(id: string | undefined): void {
    if (!id || id === "nearby-transfer") return;
    if (this.terminalIds.has(id)) {
      this.terminalIds.delete(id);
    }
    this.terminalIds.add(id);
    if (this.terminalIds.size > 100) {
      const oldest = this.terminalIds.values().next().value;
      if (oldest !== undefined) {
        this.terminalIds.delete(oldest);
      }
    }
  }

  private shouldIgnoreEvent(incomingId: string | undefined, options: { allowStart?: boolean } = {}): boolean {
    const allowStart = options.allowStart === true;
    if (incomingId && this.terminalIds.has(incomingId)) {
      return true;
    }
    const current = this.activeTransfer;
    if (!current) {
      return false;
    }
    if (!allowStart && this.isTerminalStatus(current.status)) {
      return true;
    }
    if (incomingId && incomingId !== current.id && !this.isTerminalStatus(current.status) && !allowStart) {
      return true;
    }
    return false;
  }

  constructor() {
    this.init();
  }

  getActiveTransfer(): ActiveNearbyTransfer | null {
    return this.activeTransfer;
  }

  subscribe(listener: TransferListener): () => void {
    this.listeners.add(listener);
    listener(this.activeTransfer);
    return () => this.listeners.delete(listener);
  }

  /** Immediately flushes the latest state to all subscribers without throttling */
  private notifyImmediate(): void {
    if (this.throttleTimer !== null) {
      window.clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    this.lastNotifyTime = Date.now();
    this.dispatch();
  }

  /**
   * Throttles visual updates to ~20 fps (50ms interval) to prevent React DOM
   * re-render thrashing during rapid 32 KiB chunk arrivals while preserving
   * exact real-time byte counters.
   */
  private notifyThrottled(): void {
    if ((globalThis as any).__COUCOU_TEST__) {
      this.notifyImmediate();
      return;
    }
    const now = Date.now();
    const elapsed = now - this.lastNotifyTime;
    const THROTTLE_INTERVAL_MS = 50; // ~20 fps visual update target

    if (elapsed >= THROTTLE_INTERVAL_MS) {
      this.notifyImmediate();
    } else if (this.throttleTimer === null) {
      this.throttleTimer = window.setTimeout(() => {
        this.throttleTimer = null;
        this.notifyImmediate();
      }, THROTTLE_INTERVAL_MS - elapsed);
    }
  }

  private dispatch(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.activeTransfer);
      } catch (err) {
        console.error("[islandcn-transfer] Listener error:", err);
      }
    }
  }

  private resolveDeviceName(): string {
    return State.coudropConnectedDevice || "Phone";
  }

  private clearDismissTimer(): void {
    if (this.dismissTimer !== null) {
      window.clearTimeout(this.dismissTimer);
      this.dismissTimer = null;
    }
  }

  private mapErrorReason(rawReason: string): string {
    if (!rawReason) return "Connection interrupted";
    if (rawReason.includes("state: 2") || rawReason.includes("IllegalStateException") || rawReason.includes("STATE_OPEN_REQUEST_BODY")) {
      return "Transfer interrupted";
    } else if (rawReason.includes("FileNotFoundException") || rawReason.includes("/data/user/") || rawReason.includes("cache/coudrop_")) {
      return "Transfer storage error on phone";
    } else if (rawReason.includes("insufficient_storage")) {
      return "Not enough phone storage";
    } else if (rawReason.includes("checksum_mismatch")) {
      return "File verification failed";
    } else if (rawReason.includes("SocketTimeoutException") || rawReason.toLowerCase().includes("timeout")) {
      return "Transfer timed out (Wi-Fi stalled)";
    } else if (rawReason.includes("ConnectException")) {
      return "Connection refused by phone";
    } else if (rawReason.includes("Cleartext HTTP traffic") || rawReason.includes("not permitted")) {
      return "Cleartext HTTP traffic blocked";
    } else if (rawReason.includes("SocketException") || rawReason.toLowerCase().includes("reset") || rawReason.toLowerCase().includes("abort")) {
      return "Connection reset by network";
    } else if (rawReason.includes("io_error") || rawReason.includes("save_error")) {
      return "Could not save file to disk";
    } else if (rawReason.toLowerCase().includes("rejected")) {
      return "Declined by phone";
    } else if (rawReason.trim().length > 0) {
      return rawReason.replace(/^(download_error|upload_error|network_error):\s*/i, "").slice(0, 60);
    }
    return "Connection interrupted";
  }

  init(): void {
    if (this.initialized) return;
    this.initialized = true;

    // 0. Batch lifecycle events (multi-file send/receive orchestration)
    void onEvent<CoudropBatchSummary>("coudrop-batch-started", (summary) => {
      for (const f of summary?.files || []) {
        this.terminalIds.delete(f.transferId);
      }
      this.activeBatch = null;
      this.syncBatchFromSummary(summary, false);
    });

    void onEvent<CoudropBatchSummary>("coudrop-batch-updated", (summary) => {
      this.syncBatchFromSummary(summary, false);
    });

    void onEvent<CoudropBatchSummary>("coudrop-batch-completed", (summary) => {
      this.syncBatchFromSummary(summary, true);
    });

    // 1. Transfer started (either sending or receiving)
    void onEvent<{
      transferId?: string;
      id?: string;
      batchId?: string;
      batchIndex?: number;
      batchTotal?: number;
      name?: string;
      fileName?: string;
      totalBytes?: number;
      total?: number;
      direction?: TransferDirection;
    }>("coudrop-transfer-started", (payload) => {
      const id = payload.transferId || payload.id || "nearby-transfer";
      const name = payload.name || payload.fileName || "File";
      const total = typeof payload.totalBytes === "number" && Number.isFinite(payload.totalBytes)
        ? payload.totalBytes
        : typeof payload.total === "number" && Number.isFinite(payload.total)
        ? payload.total
        : 0;
      const direction = payload.direction || "send";

      // Check batch membership (either pre-registered by coudrop-batch-started OR implicit Android batchId)
      if (this.activeBatch && (this.activeBatch.files.has(id) || (payload.batchId && payload.batchId === this.activeBatch.batchId))) {
        this.clearDismissTimer();
        this.terminalIds.delete(id);
        if (!this.activeBatch.order.includes(id)) {
          this.activeBatch.order.push(id);
        }
        const prev = this.activeBatch.files.get(id);
        this.activeBatch.files.set(id, {
          transferId: id,
          name: name || prev?.name || "File",
          path: prev?.path,
          size: total > 0 ? total : (prev?.size ?? 0),
          bytesTransferred: prev?.bytesTransferred ?? 0,
          status: prev?.status === "paused" ? "paused" : "in_progress",
        });
        this.activeBatch.activeFileId = id;
        this.activeBatch.lastProgressUpdate = Date.now();
        this.applyBatchSnapshot(this.activeBatch);
        this.notifyImmediate();
        return;
      }

      if (payload.batchId && (payload.batchTotal ?? 0) > 1) {
        this.clearDismissTimer();
        this.terminalIds.delete(id);
        const files = new Map<string, BatchTransferFileItem>();
        files.set(id, {
          transferId: id,
          name,
          size: total,
          bytesTransferred: 0,
          status: "in_progress",
        });
        this.activeBatch = {
          batchId: payload.batchId,
          direction,
          deviceName: this.resolveDeviceName(),
          files,
          order: [id],
          activeFileId: id,
          expectedTotal: payload.batchTotal,
          startTime: Date.now(),
          lastProgressUpdate: Date.now(),
          isPaused: false,
          status: "active",
        };
        this.applyBatchSnapshot(this.activeBatch);
        this.notifyImmediate();
        return;
      }

      if (this.shouldIgnoreEvent(payload.transferId || payload.id, { allowStart: true })) {
        return;
      }
      // If another single-file transfer is genuinely in-flight on the UI without batching, do not overwrite
      if (
        this.activeTransfer &&
        this.activeTransfer.id !== id &&
        (this.activeTransfer.status === "in_progress" || this.activeTransfer.status === "paused")
      ) {
        logDebug("TRANSFER_START_IGNORED", { activeId: this.activeTransfer.id, incomingId: id });
        return;
      }

      this.activeBatch = null;
      this.clearDismissTimer();

      // If this transfer is ALREADY active with progress in flight, do NOT wipe progress!
      if (
        this.activeTransfer &&
        this.activeTransfer.id === id &&
        (this.activeTransfer.status === "in_progress" || this.activeTransfer.status === "paused")
      ) {
        logDebug("TRANSFER_INITIALIZED", {
          transferId: id,
          action: "preserve_active_progress",
          currentProgress: this.activeTransfer.progress,
          bytesTransferred: this.activeTransfer.bytesTransferred,
        });
        this.activeTransfer = {
          ...this.activeTransfer,
          itemName: name || this.activeTransfer.itemName,
          totalBytes: total > 0 ? total : this.activeTransfer.totalBytes,
          direction: direction || this.activeTransfer.direction,
        };
        this.notifyImmediate();
        return;
      }

      logDebug("TRANSFER_CREATED", {
        transferId: id,
        itemName: name,
        totalBytes: total,
        direction,
        timestamp: Date.now(),
      });

      this.activeTransfer = {
        id,
        direction,
        deviceName: this.resolveDeviceName(),
        device: "phone",
        itemName: name,
        totalBytes: total,
        bytesTransferred: 0,
        progress: 0,
        status: "in_progress",
        startTime: Date.now(),
        lastProgressUpdate: Date.now(),
      };
      this.notifyImmediate();
    });

    // 2. Real-time transfer progress from actual bytes
    void onEvent<{
      transferId?: string;
      id?: string;
      name?: string;
      fileName?: string;
      bytesRead?: number;
      bytesTransferred?: number;
      bytes?: number;
      bytesReceived?: number;
      totalBytes?: number;
      total?: number;
      progress?: number;
      speedBytesPerSec?: number;
      timeRemainingSeconds?: number;
      direction?: TransferDirection;
      isPaused?: boolean;
    }>("coudrop-progress", (prog) => {
      if (!prog) return;

      const incomingId = prog.transferId || prog.id;

      // Batch progress isolation & monotonic byte aggregation
      if (this.activeBatch && incomingId && this.activeBatch.files.has(incomingId)) {
        if (this.terminalIds.has(incomingId)) return;
        const entry = this.activeBatch.files.get(incomingId)!;
        if (entry.status === "completed" || entry.status === "failed" || entry.status === "cancelled") {
          return;
        }
        this.clearDismissTimer();
        const incomingBytes =
          typeof prog.bytesRead === "number" && Number.isFinite(prog.bytesRead)
            ? prog.bytesRead
            : typeof prog.bytesTransferred === "number" && Number.isFinite(prog.bytesTransferred)
            ? prog.bytesTransferred
            : typeof prog.bytes === "number" && Number.isFinite(prog.bytes)
            ? prog.bytes
            : typeof prog.bytesReceived === "number" && Number.isFinite(prog.bytesReceived)
            ? prog.bytesReceived
            : undefined;
        const incomingTotal =
          typeof prog.totalBytes === "number" && Number.isFinite(prog.totalBytes)
            ? prog.totalBytes
            : typeof prog.total === "number" && Number.isFinite(prog.total)
            ? prog.total
            : undefined;

        const prevBytes = entry.bytesTransferred;
        if (incomingTotal !== undefined && incomingTotal > 0 && entry.size === 0) {
          entry.size = incomingTotal;
        }
        if (incomingBytes !== undefined && incomingBytes >= prevBytes) {
          entry.bytesTransferred = incomingBytes;
        }
        const isPaused = prog.isPaused === true || entry.status === "paused";
        entry.status = isPaused ? "paused" : "in_progress";
        this.activeBatch.activeFileId = incomingId;
        this.activeBatch.isPaused = isPaused;
        this.activeBatch.lastProgressUpdate = Date.now();
        if (typeof prog.speedBytesPerSec === "number" && Number.isFinite(prog.speedBytesPerSec)) {
          this.activeBatch.speedBytesPerSec = prog.speedBytesPerSec;
        }
        if (typeof prog.timeRemainingSeconds === "number" && Number.isFinite(prog.timeRemainingSeconds)) {
          this.activeBatch.timeRemainingSeconds = prog.timeRemainingSeconds;
        }
        this.applyBatchSnapshot(this.activeBatch);
        if (prevBytes === 0) {
          this.notifyImmediate();
        } else {
          this.notifyThrottled();
        }
        return;
      }

      if (this.shouldIgnoreEvent(incomingId)) {
        if (this.activeTransfer && incomingId && incomingId !== this.activeTransfer.id) {
          logDebug("PROGRESS_STATE_REJECTED", {
            reason: "mismatched_transfer_id",
            activeId: this.activeTransfer.id,
            incomingId,
          });
        }
        return;
      }

      this.clearDismissTimer();

      const incomingName = prog.name || prog.fileName;

      // Extract bytes transferred from any supported property alias
      const incomingBytes =
        typeof prog.bytesRead === "number" && Number.isFinite(prog.bytesRead)
          ? prog.bytesRead
          : typeof prog.bytesTransferred === "number" && Number.isFinite(prog.bytesTransferred)
          ? prog.bytesTransferred
          : typeof prog.bytes === "number" && Number.isFinite(prog.bytes)
          ? prog.bytes
          : typeof prog.bytesReceived === "number" && Number.isFinite(prog.bytesReceived)
          ? prog.bytesReceived
          : undefined;

      // Extract total bytes from any supported property alias
      const incomingTotal =
        typeof prog.totalBytes === "number" && Number.isFinite(prog.totalBytes)
          ? prog.totalBytes
          : typeof prog.total === "number" && Number.isFinite(prog.total)
          ? prog.total
          : undefined;

      const currentTransfer = this.activeTransfer;

      // Association check: ignore progress events from stale transfers if an active one is running
      if (currentTransfer && incomingId && incomingId !== currentTransfer.id && currentTransfer.status === "in_progress") {
        logDebug("PROGRESS_STATE_REJECTED", {
          reason: "mismatched_transfer_id",
          activeId: currentTransfer.id,
          incomingId,
        });
        return;
      }

      logDebug("PROGRESS_EVENT_RECEIVED", {
        incomingId: incomingId || currentTransfer?.id,
        incomingBytes,
        incomingTotal,
        rawProgress: prog.progress,
      });

      const currentBytes = currentTransfer?.bytesTransferred ?? 0;
      const currentTotal = currentTransfer?.totalBytes ?? 0;
      const currentProgress = currentTransfer?.progress ?? 0;

      // Resolve totalBytes: use incomingTotal if positive, otherwise keep previous
      const totalBytes = incomingTotal !== undefined && incomingTotal > 0 ? incomingTotal : currentTotal;

      // Monotonic bytes protection: bytesTransferred must never drop backwards
      let bytesTransferred = currentBytes;
      if (incomingBytes !== undefined) {
        if (incomingBytes < currentBytes && currentTransfer?.status === "in_progress") {
          logDebug("PROGRESS_STATE_REJECTED", {
            reason: "regressive_bytes",
            currentBytes,
            incomingBytes,
          });
        } else {
          bytesTransferred = Math.max(currentBytes, incomingBytes);
        }
      }

      // Compute normalized progress [0.0, 0.99] during transfer.
      // Strict rule: 1.0 is exclusively reserved for verified completion events!
      let calcProgress = currentProgress;
      if (totalBytes > 0 && bytesTransferred > 0) {
        const ratio = Math.min(0.99, Math.max(0, bytesTransferred / totalBytes));
        calcProgress = Math.max(currentProgress, ratio);
      } else if (typeof prog.progress === "number" && Number.isFinite(prog.progress) && prog.progress > 0) {
        const ratio = Math.min(0.99, Math.max(0, prog.progress));
        calcProgress = Math.max(currentProgress, ratio);
      }

      // CRUCIAL ANTI-FLICKERING RULE:
      // Never allow progress to drop from a positive value back to 0 during an active transfer
      if (calcProgress === 0 && currentProgress > 0) {
        logDebug("PROGRESS_STATE_REJECTED", {
          reason: "zero_reset_blocked",
          currentProgress,
          attemptedProgress: 0,
        });
        calcProgress = currentProgress;
      }

      const name = incomingName || currentTransfer?.itemName || "File";
      const direction = prog.direction || currentTransfer?.direction || "send";
      const id = incomingId || currentTransfer?.id || "nearby-transfer";

      const speed = typeof prog.speedBytesPerSec === "number" && Number.isFinite(prog.speedBytesPerSec)
        ? prog.speedBytesPerSec
        : undefined;
      const eta = typeof prog.timeRemainingSeconds === "number" && Number.isFinite(prog.timeRemainingSeconds)
        ? prog.timeRemainingSeconds
        : undefined;
      const isPaused = prog.isPaused === true || currentTransfer?.status === "paused";

      // Client-side fallback moving-window speed calculation
      let calculatedSpeed = speed;
      let calculatedEta = eta;
      if (calculatedSpeed === undefined || calculatedSpeed === 0) {
        const now = Date.now();
        const lastTime = currentTransfer?.lastProgressUpdate || currentTransfer?.startTime || now;
        const timeDiff = (now - lastTime) / 1000;
        if (timeDiff >= 0.3) {
          const byteDiff = bytesTransferred - (currentTransfer?.bytesTransferred || 0);
          if (byteDiff > 0) {
            calculatedSpeed = Math.round(byteDiff / timeDiff);
            const remainingBytes = totalBytes - bytesTransferred;
            if (calculatedSpeed > 0 && remainingBytes > 0) {
              calculatedEta = Math.round(remainingBytes / calculatedSpeed);
            }
          }
        }
      }

      const status: TransferStatus = isPaused ? "paused" : "in_progress";

      logDebug("PROGRESS_STATE_UPDATED", {
        transferId: id,
        previousProgress: currentProgress,
        newProgress: calcProgress,
        bytesTransferred,
        totalBytes,
        speed: calculatedSpeed,
        eta: calculatedEta,
        isPaused,
      });

      this.activeTransfer = {
        id,
        direction,
        deviceName: this.resolveDeviceName(),
        device: "phone",
        itemName: name,
        totalBytes,
        bytesTransferred,
        progress: calcProgress,
        status,
        speedBytesPerSec: calculatedSpeed ?? currentTransfer?.speedBytesPerSec,
        timeRemainingSeconds: calculatedEta ?? currentTransfer?.timeRemainingSeconds,
        isPaused,
        startTime: currentTransfer?.startTime || Date.now(),
        lastProgressUpdate: Date.now(),
      };

      // Snappy first update: if previous progress was 0, notify immediately
      if (currentProgress === 0) {
        this.notifyImmediate();
      } else {
        this.notifyThrottled();
      }
    });

    // 2b. Transfer paused
    void onEvent<{ transferId?: string }>("coudrop-transfer-paused", (payload) => {
      const targetId = payload?.transferId;
      if (this.activeBatch && targetId && this.activeBatch.files.has(targetId)) {
        const entry = this.activeBatch.files.get(targetId)!;
        if (!this.isTerminalStatus(entry.status as TransferStatus)) {
          entry.status = "paused";
          this.activeBatch.isPaused = true;
          this.activeBatch.speedBytesPerSec = 0;
          this.applyBatchSnapshot(this.activeBatch);
          this.notifyImmediate();
        }
        return;
      }
      if (this.shouldIgnoreEvent(payload?.transferId) || !this.activeTransfer) return;
      this.clearDismissTimer();
      logDebug("TRANSFER_PAUSED", { transferId: payload?.transferId || this.activeTransfer.id });
      this.activeTransfer = {
        ...this.activeTransfer,
        status: "paused",
        isPaused: true,
        speedBytesPerSec: 0,
      };
      this.notifyImmediate();
    });

    // 2c. Transfer resumed
    void onEvent<{ transferId?: string }>("coudrop-transfer-resumed", (payload) => {
      const targetId = payload?.transferId;
      if (this.activeBatch && targetId && this.activeBatch.files.has(targetId)) {
        const entry = this.activeBatch.files.get(targetId)!;
        if (entry.status === "paused") {
          entry.status = "in_progress";
          this.activeBatch.isPaused = false;
          this.activeBatch.lastProgressUpdate = Date.now();
          this.applyBatchSnapshot(this.activeBatch);
          this.notifyImmediate();
        }
        return;
      }
      if (this.shouldIgnoreEvent(payload?.transferId) || !this.activeTransfer) return;
      this.clearDismissTimer();
      logDebug("TRANSFER_RESUMED", { transferId: payload?.transferId || this.activeTransfer.id });
      this.activeTransfer = {
        ...this.activeTransfer,
        status: "in_progress",
        isPaused: false,
        lastProgressUpdate: Date.now(),
      };
      this.notifyImmediate();
    });

    const handleVerifiedCompletion = (
      direction: TransferDirection,
      file: { transferId?: string; batchId?: string; name: string; path?: string; size: number },
    ) => {
      const targetId = file?.transferId || this.activeTransfer?.id || "nearby-transfer";
      if (this.activeBatch && file?.transferId && this.activeBatch.files.has(file.transferId)) {
        if (this.terminalIds.has(file.transferId)) return;
        this.clearDismissTimer();
        const entry = this.activeBatch.files.get(file.transferId)!;
        const size = typeof file.size === "number" && Number.isFinite(file.size) ? file.size : entry.size;
        entry.status = "completed";
        entry.size = size > 0 ? size : entry.size;
        entry.bytesTransferred = entry.size;
        if (file.path) entry.path = file.path;
        this.markTerminal(file.transferId);
        this.activeBatch.lastProgressUpdate = Date.now();
        this.applyBatchSnapshot(this.activeBatch);
        this.notifyImmediate();
        if (this.activeBatch.status !== "active") {
          this.scheduleBatchDismiss(this.activeBatch.batchId, this.activeBatch.status);
        }
        return;
      }

      if (this.shouldIgnoreEvent(file?.transferId)) return;
      this.clearDismissTimer();
      const size = typeof file.size === "number" && Number.isFinite(file.size) ? file.size : 0;
      const prevProgress = this.activeTransfer?.progress ?? 0;

      logDebug("TRANSFER_COMPLETED", {
        transferId: targetId,
        direction,
        name: file.name,
        size,
        previousProgress: prevProgress,
        finalProgress: 1.0,
      });

      this.markTerminal(targetId);
      this.activeTransfer = {
        id: targetId,
        direction,
        deviceName: this.resolveDeviceName(),
        device: "phone",
        itemName: file.name,
        totalBytes: size > 0 ? size : (this.activeTransfer?.totalBytes || 0),
        bytesTransferred: size > 0 ? size : (this.activeTransfer?.bytesTransferred || 0),
        progress: 1.0, // Signals 100% verified completion check
        status: "completed",
        isPaused: false,
        speedBytesPerSec: 0,
        startTime: this.activeTransfer?.startTime || Date.now(),
        lastProgressUpdate: Date.now(),
      };
      this.notifyImmediate();

      // Gracefully settle and dismiss after 3.5 seconds
      this.dismissTimer = window.setTimeout(() => {
        if (this.activeTransfer?.id === targetId && !this.activeBatch) {
          logDebug("ACTIVITY_UNMOUNTED", { transferId: targetId, reason: "completion_dismiss" });
          this.activeTransfer = null;
          this.notifyImmediate();
        }
      }, 3500);
    };

    // 3. Desktop -> Android: Verified completion
    void onEvent<{ transferId?: string; batchId?: string; name: string; path?: string; size: number }>("coudrop-file-sent", (file) => {
      handleVerifiedCompletion("send", file);
    });

    // 4. Android -> Desktop: Verified completion
    void onEvent<{ transferId?: string; batchId?: string; name: string; path?: string; size: number }>("coudrop-file-received", (file) => {
      handleVerifiedCompletion("receive", file);
    });

    // 5. Transfer cancelled
    void onEvent<{ transferId?: string; reason?: string; origin?: string }>("coudrop-cancel", (payload) => {
      const incomingId = payload?.transferId;
      if (this.activeBatch && incomingId && this.activeBatch.files.has(incomingId)) {
        if (this.terminalIds.has(incomingId)) return;
        this.markTerminal(incomingId);
        const entry = this.activeBatch.files.get(incomingId)!;
        entry.status = "cancelled";
        entry.error = payload?.reason || "cancelled_by_user";
        this.activeBatch.lastProgressUpdate = Date.now();
        this.applyBatchSnapshot(this.activeBatch);
        this.notifyImmediate();
        if (this.activeBatch.status !== "active") {
          this.scheduleBatchDismiss(this.activeBatch.batchId, this.activeBatch.status);
        }
        return;
      }

      const targetId = incomingId || this.activeTransfer?.id;
      if (this.shouldIgnoreEvent(payload?.transferId) || !this.activeTransfer) return;
      this.clearDismissTimer();
      this.markTerminal(targetId);

      const rawReason = payload?.reason || "";
      const rawOrigin = (payload?.origin || "").toLowerCase();
      const cancelOrigin: "phone" | "desktop" | "system" =
        rawOrigin === "desktop" || rawOrigin === "windows" || rawReason.includes("desktop")
          ? "desktop"
          : rawOrigin === "phone" || rawOrigin === "android" || rawReason.includes("phone")
          ? "phone"
          : "phone";

      const isExplicitUserCancel =
        rawReason === "user_cancelled" ||
        rawReason === "cancelled_by_user" ||
        rawReason === "cancelled_by_desktop" ||
        rawReason === "cancelled_by_phone" ||
        rawReason === "cancelled" ||
        payload?.origin !== undefined;

      const settledId = this.activeTransfer.id;
      if (isExplicitUserCancel) {
        const cancelMsg = cancelOrigin === "desktop" ? "Cancelled from PC" : "Cancelled from phone";
        logDebug("TRANSFER_CANCELLED", { transferId: settledId, rawReason, origin: cancelOrigin });
        this.activeTransfer = {
          ...this.activeTransfer,
          status: "cancelled",
          cancelOrigin,
          errorMessage: cancelMsg,
          isPaused: false,
          speedBytesPerSec: 0,
        };
        this.notifyImmediate();
        this.dismissTimer = window.setTimeout(() => {
          if (this.activeTransfer?.id === settledId) {
            logDebug("ACTIVITY_UNMOUNTED", { transferId: settledId, reason: "cancel_dismiss" });
            this.activeTransfer = null;
            this.notifyImmediate();
          }
        }, 3000);
      } else {
        // Failure or abort masquerading as cancel: map accurately to failed!
        const friendlyReason = this.mapErrorReason(rawReason);
        logDebug("TRANSFER_FAILED", { transferId: settledId, rawReason, friendlyReason });
        this.activeTransfer = {
          ...this.activeTransfer,
          status: "failed",
          errorMessage: friendlyReason,
          isPaused: false,
          speedBytesPerSec: 0,
        };
        this.notifyImmediate();
        this.dismissTimer = window.setTimeout(() => {
          if (this.activeTransfer?.id === settledId) {
            logDebug("ACTIVITY_UNMOUNTED", { transferId: settledId, reason: "failed_dismiss" });
            this.activeTransfer = null;
            this.notifyImmediate();
          }
        }, 6500);
      }
    });

    // 6. Transfer rejected / failed
    void onEvent<{ transferId?: string; reason?: string }>("coudrop-reject", (payload) => {
      const incomingId = payload?.transferId;
      if (this.activeBatch && incomingId && this.activeBatch.files.has(incomingId)) {
        if (this.terminalIds.has(incomingId)) return;
        this.markTerminal(incomingId);
        const entry = this.activeBatch.files.get(incomingId)!;
        entry.status = "failed";
        entry.error = this.mapErrorReason(payload?.reason || "");
        this.activeBatch.lastProgressUpdate = Date.now();
        this.applyBatchSnapshot(this.activeBatch);
        this.notifyImmediate();
        if (this.activeBatch.status !== "active") {
          this.scheduleBatchDismiss(this.activeBatch.batchId, this.activeBatch.status);
        }
        return;
      }

      const targetId = incomingId || this.activeTransfer?.id;
      if (this.shouldIgnoreEvent(payload?.transferId) || !this.activeTransfer) return;
      this.clearDismissTimer();
      this.markTerminal(targetId);
      const rawReason = payload?.reason || "";
      const friendlyReason = this.mapErrorReason(rawReason);
      const settledId = this.activeTransfer.id;

      logDebug("TRANSFER_FAILED", { transferId: settledId, rawReason, friendlyReason });
      this.activeTransfer = {
        ...this.activeTransfer,
        status: "failed",
        errorMessage: friendlyReason,
        isPaused: false,
        speedBytesPerSec: 0,
      };
      this.notifyImmediate();
      // Give the user ample time to read why the transfer failed (6.5s)
      this.dismissTimer = window.setTimeout(() => {
        if (this.activeTransfer?.id === settledId) {
          logDebug("ACTIVITY_UNMOUNTED", { transferId: settledId, reason: "failed_dismiss" });
          this.activeTransfer = null;
          this.notifyImmediate();
        }
      }, 6500);
    });

    // 7. Device connected / disconnected sync
    void onEvent<{ device?: string; name?: string }>("coudrop-phone-connected", (payload) => {
      if (this.activeTransfer) {
        this.activeTransfer.deviceName = payload.name || payload.device || "Phone";
        this.notifyImmediate();
      }
    });

    // 8. Hydrate active batch or transfer if app reloaded during ongoing transfer
    void Bridge.coudropGetActiveBatch()
      .then((batch) => {
        if (batch && batch.totalFiles > 0 && !this.activeTransfer) {
          this.syncBatchFromSummary(batch, batch.status !== "active");
          return true;
        }
        return false;
      })
      .then((hydratedBatch) => {
        if (hydratedBatch) return;
        return Bridge.coudropGetActiveTransfer().then((active) => {
          if (active && !this.activeTransfer) {
            logDebug("ACTIVE_TRANSFER_HYDRATED", { id: active.id, status: active.status });
            this.activeTransfer = {
              id: active.id,
              direction: active.direction as TransferDirection,
              deviceName: this.resolveDeviceName(),
              device: "phone",
              itemName: active.name,
              totalBytes: active.totalBytes,
              bytesTransferred: active.bytesTransferred,
              progress: active.progress,
              status: active.isPaused ? "paused" : "in_progress",
              speedBytesPerSec: active.speedBytesPerSec,
              timeRemainingSeconds: active.timeRemainingSeconds,
              isPaused: active.isPaused,
              startTime: Date.now(),
              lastProgressUpdate: Date.now(),
            };
            this.notifyImmediate();
          }
        });
      })
      .catch(() => {});
  }

  async pause(transferId?: string): Promise<void> {
    if (!this.activeTransfer || this.isTerminalStatus(this.activeTransfer.status)) return;
    if (this.activeBatch) {
      const targetId = transferId || this.activeBatch.activeFileId || this.activeTransfer.id;
      const entry = targetId ? this.activeBatch.files.get(targetId) : undefined;
      if (entry && !this.isTerminalStatus(entry.status as TransferStatus)) {
        entry.status = "paused";
      }
      this.activeBatch.isPaused = true;
      this.applyBatchSnapshot(this.activeBatch);
      this.notifyImmediate();
      await Bridge.coudropPauseTransfer(targetId);
      return;
    }
    if (transferId && transferId !== this.activeTransfer.id) return;
    this.activeTransfer = {
      ...this.activeTransfer,
      status: "paused",
      isPaused: true,
      speedBytesPerSec: 0,
    };
    this.notifyImmediate();
    await Bridge.coudropPauseTransfer(transferId ?? this.activeTransfer?.id);
  }

  async resume(transferId?: string): Promise<void> {
    if (!this.activeTransfer || this.isTerminalStatus(this.activeTransfer.status)) return;
    if (this.activeBatch) {
      const targetId = transferId || this.activeBatch.activeFileId || this.activeTransfer.id;
      const entry = targetId ? this.activeBatch.files.get(targetId) : undefined;
      if (entry && entry.status === "paused") {
        entry.status = "in_progress";
      }
      this.activeBatch.isPaused = false;
      this.activeBatch.lastProgressUpdate = Date.now();
      this.applyBatchSnapshot(this.activeBatch);
      this.notifyImmediate();
      await Bridge.coudropResumeTransfer(targetId);
      return;
    }
    if (transferId && transferId !== this.activeTransfer.id) return;
    this.activeTransfer = {
      ...this.activeTransfer,
      status: "in_progress",
      isPaused: false,
      lastProgressUpdate: Date.now(),
    };
    this.notifyImmediate();
    await Bridge.coudropResumeTransfer(transferId ?? this.activeTransfer?.id);
  }

  async cancel(transferId?: string): Promise<void> {
    if (this.activeBatch && this.activeBatch.order.length > 1) {
      const batch = this.activeBatch;
      this.clearDismissTimer();
      for (const f of batch.files.values()) {
        if (!this.isTerminalStatus(f.status as TransferStatus)) {
          f.status = "cancelled";
          f.error = "Cancelled from PC";
          this.markTerminal(f.transferId);
        }
      }
      batch.status = "cancelled";
      this.applyBatchSnapshot(batch);
      this.notifyImmediate();
      this.scheduleBatchDismiss(batch.batchId, "cancelled");
      await Bridge.coudropCancelBatch(batch.batchId);
      await Bridge.coudropCancelSend();
      return;
    }

    const current = this.activeTransfer;
    const id = transferId ?? current?.id;
    if (current && this.isTerminalStatus(current.status) && (!transferId || transferId === current.id)) {
      return;
    }
    if (id && this.terminalIds.has(id)) {
      return;
    }
    this.clearDismissTimer();
    this.markTerminal(id);
    if (this.activeTransfer && (!id || id === this.activeTransfer.id)) {
      const settledId = this.activeTransfer.id;
      logDebug("TRANSFER_CANCELLED", { transferId: settledId, source: "user_cancel" });
      this.activeTransfer = {
        ...this.activeTransfer,
        status: "cancelled",
        cancelOrigin: "desktop",
        errorMessage: "Cancelled from PC",
        isPaused: false,
        speedBytesPerSec: 0,
      };
      this.notifyImmediate();
      this.dismissTimer = window.setTimeout(() => {
        if (this.activeTransfer?.id === settledId) {
          this.activeTransfer = null;
          this.notifyImmediate();
        }
      }, 3000);
    }

    await Bridge.coudropCancelTransfer(id);
    if (current?.direction === "receive") {
      await Bridge.coudropCancel();
    } else {
      await Bridge.coudropCancelSend();
    }
  }

  /** Cancels a single queued or active file inside an ongoing batch without aborting remaining files. */
  async cancelItem(transferId: string): Promise<void> {
    if (!transferId) return;
    if (this.activeBatch && this.activeBatch.files.has(transferId)) {
      const entry = this.activeBatch.files.get(transferId)!;
      if (this.isTerminalStatus(entry.status as TransferStatus)) return;
      this.markTerminal(transferId);
      entry.status = "cancelled";
      entry.error = "Cancelled from PC";
      this.applyBatchSnapshot(this.activeBatch);
      this.notifyImmediate();
      if (this.activeBatch.status !== "active") {
        this.scheduleBatchDismiss(this.activeBatch.batchId, this.activeBatch.status);
      }
      await Bridge.coudropCancelTransfer(transferId);
      return;
    }
    await this.cancel(transferId);
  }

  /** Manual simulation helper for automated testing */
  simulateTransfer(mock: Partial<ActiveNearbyTransfer>): void {
    this.clearDismissTimer();
    this.activeBatch = null;
    const id = mock.id || "test-transfer";
    this.terminalIds.delete(id);
    this.activeTransfer = {
      id,
      direction: mock.direction || "send",
      deviceName: mock.deviceName || "RMX5003",
      device: mock.device || "phone",
      itemName: mock.itemName || "test.pdf",
      totalBytes: mock.totalBytes || 1024 * 1024,
      bytesTransferred: mock.bytesTransferred || 0,
      progress: mock.progress ?? 0,
      status: mock.status || "in_progress",
      startTime: Date.now(),
      lastProgressUpdate: Date.now(),
      batchId: mock.batchId,
      batchTotal: mock.batchTotal,
      batchCompleted: mock.batchCompleted,
      batchFailed: mock.batchFailed,
      batchCancelled: mock.batchCancelled,
      currentIndex: mock.currentIndex,
      files: mock.files,
      batchPartialFailure: mock.batchPartialFailure,
      batchSummaryMessage: mock.batchSummaryMessage,
    };
    this.notifyImmediate();
  }

  clear(): void {
    this.clearDismissTimer();
    if (this.throttleTimer !== null) {
      window.clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    this.terminalIds.clear();
    this.activeBatch = null;
    this.activeTransfer = null;
    this.notifyImmediate();
  }

  dismiss(): void {
    this.clear();
  }
}

export const nearbyTransferManager = new NearbyTransferManager();

export const getActiveTransfer = () => nearbyTransferManager.getActiveTransfer();
export const subscribeActiveTransfer = (listener: TransferListener) => nearbyTransferManager.subscribe(listener);
export const pauseTransfer = (id?: string) => nearbyTransferManager.pause(id);
export const resumeTransfer = (id?: string) => nearbyTransferManager.resume(id);
export const cancelTransfer = (id?: string) => nearbyTransferManager.cancel(id);
export const cancelTransferItem = (id: string) => nearbyTransferManager.cancelItem(id);
export const dismissTransfer = () => nearbyTransferManager.dismiss();
export const simulateTransfer = (mock: Partial<ActiveNearbyTransfer>) => nearbyTransferManager.simulateTransfer(mock);
