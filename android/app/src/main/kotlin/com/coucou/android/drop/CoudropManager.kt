package com.coucou.android.drop

import android.content.Context
import android.net.Uri
import com.coucou.android.link.DesktopLink
import com.coucou.android.link.ServerMsg
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

data class ActiveTransferUiState(
    val record: CoudropRecord,
    val progress: Float = 0f,
    val speedMBps: Double = 0.0,
    val isPaused: Boolean = false,
    val error: String? = null,
)

/**
 * Top-level coordinator for Coudrop on Android: links Sender, Receiver, TransferCoordinator,
 * CoudropTransferService, reliable terminal message outbox, and HistoryStore with UI.
 */
class CoudropManager(
    private val context: Context,
    private val linkProvider: () -> DesktopLink?,
    private val isLinkConnected: () -> Boolean = { linkProvider() != null },
    val historyStore: CoudropHistoryStore = CoudropHistoryStore(context),
    val notifications: TransferNotificationManager = TransferNotificationManager(context),
    val coordinator: TransferCoordinator = TransferCoordinator(),
) {
    private val _activeTransfers = MutableStateFlow<Map<String, ActiveTransferUiState>>(emptyMap())
    val activeTransfers: StateFlow<Map<String, ActiveTransferUiState>> = _activeTransfers.asStateFlow()

    private val _history = MutableStateFlow<List<CoudropRecord>>(emptyList())
    val history: StateFlow<List<CoudropRecord>> = _history.asStateFlow()

    private val _errorMessage = MutableStateFlow<String?>(null)
    val errorMessage: StateFlow<String?> = _errorMessage.asStateFlow()

    fun dismissError() {
        _errorMessage.value = null
    }

    private fun reportUserError(transferId: String, fileName: String, rawReason: String) {
        val cat = CoudropErrors.classifyReason(rawReason)
        val userMsg = CoudropErrors.userMessage(rawReason, context)
        _errorMessage.value = userMsg
        if (transferId.isNotBlank() || fileName.isNotBlank()) {
            notifications.showError(
                transferId = transferId,
                fileName = fileName,
                message = userMsg,
                isUnconfirmed = cat == CoudropFailureCategory.UNCONFIRMED,
                isInterrupted = cat == CoudropFailureCategory.INTERRUPTED || cat == CoudropFailureCategory.TIMEOUT,
            )
        }
    }

    private val activeMap = ConcurrentHashMap<String, ActiveTransferUiState>()
    private val outboxExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "coucou-coudrop-outbox").apply { isDaemon = true }
    }
    internal val outbox = DropControlOutbox()

    private fun activeLinkOrNull(): DesktopLink? = if (isLinkConnected()) linkProvider() else null

    private fun sendOrQueueControl(key: String, sendFn: (DesktopLink) -> Boolean) {
        outbox.sendOrQueue(key, activeLinkOrNull(), sendFn)
    }

    /**
     * Wakes any pending transfers awaiting reconnect and flushes pending terminal/control
     * acknowledgements (`dropDone`, `dropReject`, `dropCancel`) queued during sleep.
     */
    fun onLinkConnected() {
        _errorMessage.value = null
        sender.notifyLinkConnected()
        receiver.notifyLinkConnected()
        if (outbox.pendingCount() == 0) return
        outboxExecutor.execute {
            outbox.flush(activeLinkOrNull())
        }
    }

    private fun syncForegroundService() {
        val snapshot = activeMap.values.toList()
        val activeCount = snapshot.size
        val transferringCount = snapshot.count { !it.isPaused }
        val summary = when {
            activeCount == 0 -> ""
            activeCount == 1 -> snapshot.first().record.name
            else -> "$activeCount files in progress"
        }
        CoudropTransferService.syncState(
            context = context,
            activeCount = activeCount,
            transferringCount = transferringCount,
            summary = summary,
        )
    }

    val receiver = FileTransferReceiver(
        context = context,
        link = linkProvider,
        notifications = notifications,
        historyStore = historyStore,
        coordinator = coordinator,
        onTransferProgress = { record, progress ->
            val coordEntry = coordinator.get(record.id)
            if (coordEntry?.phase?.isTerminal == true) return@FileTransferReceiver
            val existing = activeMap[record.id]
            val paused = existing?.isPaused == true || coordEntry?.phase == TransferPhase.PAUSED
            val effectiveRecord = if (paused) record.copy(status = TransferStatus.PAUSED) else record
            val state = ActiveTransferUiState(
                record = effectiveRecord,
                progress = if (existing != null) maxOf(existing.progress, progress) else progress,
                speedMBps = if (paused) 0.0 else (existing?.speedMBps ?: 0.0),
                isPaused = paused,
            )
            activeMap[record.id] = state
            _activeTransfers.value = HashMap(activeMap)
            syncForegroundService()
        },
        onTransferComplete = { record ->
            _errorMessage.value = null
            activeMap.remove(record.id)
            _activeTransfers.value = HashMap(activeMap)
            reloadHistory()
            syncForegroundService()
        },
        onTransferFailed = { id, reason ->
            val removed = activeMap.remove(id)
            _activeTransfers.value = HashMap(activeMap)
            if (removed != null && !coordinator.isCompleted(id)) {
                val coordPhase = coordinator.get(id)?.phase
                val status = if (coordPhase == TransferPhase.CANCELLED) {
                    TransferStatus.CANCELLED
                } else {
                    CoudropErrors.toHistoryStatus(reason)
                }
                val errCode = CoudropErrors.classifyReason(reason).name.lowercase()
                if (historyStore.getRecord(id) == null) {
                    historyStore.addRecord(removed.record.copy(status = status, errorCode = errCode))
                } else {
                    historyStore.updateStatus(id, status, errorCode = errCode)
                }
                if (coordPhase != TransferPhase.CANCELLED) {
                    reportUserError(id, removed.record.name, reason)
                }
            }
            reloadHistory()
            syncForegroundService()
        },
        reliableDone = { transferId, sha256 ->
            sendOrQueueControl("done:$transferId") { it.dropDone(transferId, sha256) }
        },
        reliableReject = { transferId, reason ->
            val sanitized = CoudropErrors.redactSensitiveText(reason)
            val cat = CoudropErrors.classifyReason(sanitized)
            if (cat != CoudropFailureCategory.INTERRUPTED && cat != CoudropFailureCategory.TIMEOUT && cat != CoudropFailureCategory.OFFLINE) {
                sendOrQueueControl("reject:$transferId") { it.dropReject(transferId, sanitized) }
            } else {
                activeLinkOrNull()?.dropReject(transferId, sanitized)
            }
        },
        reliableCancel = { transferId, reason ->
            sendOrQueueControl("cancel:$transferId") { it.dropCancel(transferId, reason) }
        },
        isLinkConnected = isLinkConnected,
    )

    val sender = FileTransferSender(
        context = context,
        link = linkProvider,
        notifications = notifications,
        coordinator = coordinator,
        reliableDone = { transferId, sha256 ->
            sendOrQueueControl("done:$transferId") { it.dropDone(transferId, sha256) }
        },
        reliableReject = { transferId, reason ->
            val sanitized = CoudropErrors.redactSensitiveText(reason)
            val cat = CoudropErrors.classifyReason(sanitized)
            if (cat != CoudropFailureCategory.INTERRUPTED && cat != CoudropFailureCategory.TIMEOUT && cat != CoudropFailureCategory.OFFLINE) {
                sendOrQueueControl("reject:$transferId") { it.dropReject(transferId, sanitized) }
            } else {
                activeLinkOrNull()?.dropReject(transferId, sanitized)
            }
        },
        reliableCancel = { transferId, reason ->
            sendOrQueueControl("cancel:$transferId") { it.dropCancel(transferId, reason) }
        },
        isLinkConnected = isLinkConnected,
    )

    init {
        reloadHistory()
    }

    fun reloadHistory() {
        _history.value = historyStore.getHistory()
    }

    fun sendUris(uris: List<Uri>) {
        if (uris.isEmpty()) return
        sender.sendUris(
            uris = uris,
            onQueued = { record ->
                val state = ActiveTransferUiState(
                    record = record,
                    progress = 0f,
                    speedMBps = 0.0,
                    isPaused = false,
                )
                activeMap[record.id] = state
                _activeTransfers.value = HashMap(activeMap)
                syncForegroundService()
            },
            onProgress = { record, progress, speed ->
                val coordEntry = coordinator.get(record.id)
                if (coordEntry?.phase?.isTerminal == true) return@sendUris
                val existing = activeMap[record.id]
                val paused = existing?.isPaused == true || coordEntry?.phase == TransferPhase.PAUSED
                val verifying = coordEntry?.phase == TransferPhase.VERIFYING || record.status == TransferStatus.AWAITING_CONFIRMATION
                val effectiveRecord = when {
                    paused -> record.copy(status = TransferStatus.PAUSED)
                    verifying -> record.copy(status = TransferStatus.AWAITING_CONFIRMATION)
                    else -> record
                }
                val state = ActiveTransferUiState(
                    record = effectiveRecord,
                    progress = if (existing != null) maxOf(existing.progress, progress) else progress,
                    speedMBps = if (paused || verifying) 0.0 else speed,
                    isPaused = paused,
                )
                activeMap[record.id] = state
                _activeTransfers.value = HashMap(activeMap)
                syncForegroundService()
            },
            onComplete = { record ->
                _errorMessage.value = null
                activeMap.remove(record.id)
                _activeTransfers.value = HashMap(activeMap)
                historyStore.addRecord(record)
                reloadHistory()
                syncForegroundService()
            },
            onError = { id, err ->
                val existing = if (id.isNotBlank()) activeMap.remove(id) else null
                _activeTransfers.value = HashMap(activeMap)
                if (existing != null && !coordinator.isCompleted(id)) {
                    val coordPhase = coordinator.get(id)?.phase
                    val status = if (coordPhase == TransferPhase.CANCELLED) {
                        TransferStatus.CANCELLED
                    } else {
                        CoudropErrors.toHistoryStatus(err)
                    }
                    val errCode = CoudropErrors.classifyReason(err).name.lowercase()
                    val finalRecord = existing.record.copy(status = status, errorCode = errCode)
                    if (historyStore.getRecord(id) == null) {
                        historyStore.addRecord(finalRecord)
                    } else {
                        historyStore.updateStatus(id, status, errorCode = errCode)
                    }
                    if (coordPhase != TransferPhase.CANCELLED) {
                        reportUserError(id, existing.record.name, err)
                    }
                    reloadHistory()
                } else if (id.isBlank()) {
                    reportUserError("", "", err)
                }
                syncForegroundService()
            },
        )
    }

    fun onAccept(accept: ServerMsg.DropAccept) {
        sender.onAccept(accept)
    }

    fun onAccept(transferId: String) {
        sender.onAccept(ServerMsg.DropAccept(transferId))
    }

    fun onReject(transferId: String, reason: String) {
        if (coordinator.isCompleted(transferId)) return
        if (!coordinator.transition(transferId, TransferPhase.FAILED, reason = reason)) {
            if (coordinator.isTerminal(transferId)) return
        }
        val entry = coordinator.get(transferId)
        if (entry == null || entry.owner == TransferOwner.SENDER) {
            sender.onReject(transferId, reason)
        }
        if (entry == null || entry.owner == TransferOwner.RECEIVER) {
            receiver.onRemoteCancel(transferId, reason)
        }
        val removed = activeMap.remove(transferId)
        _activeTransfers.value = HashMap(activeMap)
        val status = CoudropErrors.toHistoryStatus(reason)
        val errCode = CoudropErrors.classifyReason(reason).name.lowercase()
        if (historyStore.getRecord(transferId) != null) {
            historyStore.updateStatus(transferId, status, errorCode = errCode)
        } else if (removed != null) {
            historyStore.addRecord(removed.record.copy(status = status, errorCode = errCode))
        }
        reportUserError(transferId, removed?.record?.name.orEmpty(), reason)
        reloadHistory()
        syncForegroundService()
    }

    fun onDone(transferId: String, sha256: String) {
        sender.onDone(transferId, sha256)
        reloadHistory()
    }

    fun pause(transferId: String) {
        val entry = coordinator.get(transferId)
        if (entry?.phase?.isTerminal == true) return
        coordinator.transition(transferId, TransferPhase.PAUSED)
        if (entry == null || entry.owner == TransferOwner.SENDER) sender.pause(transferId)
        if (entry == null || entry.owner == TransferOwner.RECEIVER) receiver.pause(transferId)
        activeLinkOrNull()?.dropPause(transferId)
        activeMap[transferId]?.let { state ->
            val pausedRecord = state.record.copy(status = TransferStatus.PAUSED)
            activeMap[transferId] = state.copy(record = pausedRecord, isPaused = true, speedMBps = 0.0)
            _activeTransfers.value = HashMap(activeMap)
        }
        syncForegroundService()
    }

    fun pauseAllActive() {
        for (id in activeMap.keys.toList()) {
            pause(id)
        }
    }

    fun cancelAllActive() {
        for (id in activeMap.keys.toList()) {
            cancel(id)
        }
    }

    fun resume(transferId: String) {
        val entry = coordinator.get(transferId)
        if (entry?.phase?.isTerminal == true) return
        coordinator.transition(transferId, TransferPhase.TRANSFERRING)
        if (entry == null || entry.owner == TransferOwner.SENDER) sender.resume(transferId)
        if (entry == null || entry.owner == TransferOwner.RECEIVER) receiver.resume(transferId)
        val resumeOffset = entry?.bytesTransferred ?: 0L
        activeLinkOrNull()?.dropResume(transferId, resumeOffset)
        activeMap[transferId]?.let { state ->
            val resumedRecord = state.record.copy(status = TransferStatus.IN_PROGRESS)
            activeMap[transferId] = state.copy(record = resumedRecord, isPaused = false)
            _activeTransfers.value = HashMap(activeMap)
        }
        syncForegroundService()
    }

    fun onRemotePause(transferId: String, origin: String = "windows") {
        val entry = coordinator.get(transferId)
        if (entry?.phase?.isTerminal == true) return
        coordinator.transition(transferId, TransferPhase.PAUSED)
        if (entry == null || entry.owner == TransferOwner.SENDER) sender.pause(transferId)
        if (entry == null || entry.owner == TransferOwner.RECEIVER) receiver.pause(transferId)
        activeMap[transferId]?.let { state ->
            val pausedRecord = state.record.copy(status = TransferStatus.PAUSED)
            activeMap[transferId] = state.copy(record = pausedRecord, isPaused = true, speedMBps = 0.0)
            _activeTransfers.value = HashMap(activeMap)
        }
        syncForegroundService()
    }

    fun onRemoteResume(transferId: String, origin: String = "windows", offset: Long = 0L) {
        val entry = coordinator.get(transferId)
        if (entry?.phase?.isTerminal == true) return
        coordinator.transition(transferId, TransferPhase.TRANSFERRING)
        if (entry == null || entry.owner == TransferOwner.SENDER) sender.onRemoteResume(transferId, offset)
        if (entry == null || entry.owner == TransferOwner.RECEIVER) receiver.resume(transferId)
        if (offset > 0L && entry != null && entry.size > 0L) {
            val prog = (offset.toFloat() / entry.size).coerceIn(0f, 0.99f)
            coordinator.updateProgress(transferId, offset, prog)
        }
        activeMap[transferId]?.let { state ->
            val updatedProgress = if (offset > 0L && state.record.size > 0L) {
                maxOf(state.progress, (offset.toFloat() / state.record.size).coerceIn(0f, 0.99f))
            } else {
                state.progress
            }
            val resumedRecord = state.record.copy(status = TransferStatus.IN_PROGRESS)
            activeMap[transferId] = state.copy(record = resumedRecord, progress = updatedProgress, isPaused = false)
            _activeTransfers.value = HashMap(activeMap)
        }
        syncForegroundService()
    }

    fun onRemoteCancel(transferId: String, reason: String = "cancelled", origin: String = "windows") {
        if (coordinator.isCompleted(transferId)) return
        if (!coordinator.transition(transferId, TransferPhase.CANCELLED, reason = reason)) {
            if (coordinator.isTerminal(transferId)) return
        }
        val entry = coordinator.get(transferId)
        if (entry == null || entry.owner == TransferOwner.SENDER) sender.onRemoteCancel(transferId, reason)
        if (entry == null || entry.owner == TransferOwner.RECEIVER) receiver.onRemoteCancel(transferId, reason)
        val removed = activeMap.remove(transferId)
        _activeTransfers.value = HashMap(activeMap)
        if (historyStore.getRecord(transferId) != null) {
            historyStore.updateStatus(transferId, TransferStatus.CANCELLED)
        } else if (removed != null) {
            historyStore.addRecord(removed.record.copy(status = TransferStatus.CANCELLED))
        }
        reloadHistory()
        syncForegroundService()
    }

    fun cancel(transferId: String) {
        val entry = coordinator.get(transferId)
        if (entry?.phase?.isTerminal == true) return
        if (entry != null && !coordinator.transition(transferId, TransferPhase.CANCELLED, reason = "user_cancelled")) {
            return
        }
        when (entry?.owner) {
            TransferOwner.SENDER -> sender.cancel(transferId)
            TransferOwner.RECEIVER -> receiver.cancel(transferId)
            null -> {
                sender.cancel(transferId)
                receiver.cancel(transferId)
            }
        }
        val removed = activeMap.remove(transferId)
        _activeTransfers.value = HashMap(activeMap)
        if (historyStore.getRecord(transferId) != null) {
            historyStore.updateStatus(transferId, TransferStatus.CANCELLED)
        } else if (removed != null) {
            historyStore.addRecord(removed.record.copy(status = TransferStatus.CANCELLED))
        }
        reloadHistory()
        syncForegroundService()
    }

    fun clearHistory() {
        historyStore.clear()
        reloadHistory()
    }

    fun removeHistoryItem(id: String) {
        historyStore.remove(id)
        reloadHistory()
    }
}
