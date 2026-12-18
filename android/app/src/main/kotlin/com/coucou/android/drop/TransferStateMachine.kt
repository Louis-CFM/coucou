package com.coucou.android.drop

import java.util.concurrent.ConcurrentHashMap

enum class TransferPhase {
    QUEUED,
    INITIALIZING,
    CONNECTING,
    TRANSFERRING,
    PAUSED,
    RESUMING,
    VERIFYING,
    COMPLETED,
    CANCELLED,
    FAILED,
    ;

    val isTerminal: Boolean
        get() = this == COMPLETED || this == CANCELLED || this == FAILED

    fun canTransitionTo(next: TransferPhase): Boolean {
        if (isTerminal) return false
        if (this == next) return true
        return when (this) {
            QUEUED -> next == INITIALIZING || next == CANCELLED || next == FAILED
            INITIALIZING -> next == CONNECTING || next == TRANSFERRING || next == PAUSED || next == VERIFYING || next == COMPLETED || next == CANCELLED || next == FAILED
            CONNECTING -> next == TRANSFERRING || next == PAUSED || next == VERIFYING || next == COMPLETED || next == CANCELLED || next == FAILED
            TRANSFERRING -> next == PAUSED || next == RESUMING || next == VERIFYING || next == COMPLETED || next == CANCELLED || next == FAILED
            PAUSED -> next == RESUMING || next == TRANSFERRING || next == VERIFYING || next == COMPLETED || next == CANCELLED || next == FAILED
            RESUMING -> next == TRANSFERRING || next == PAUSED || next == VERIFYING || next == COMPLETED || next == CANCELLED || next == FAILED
            VERIFYING -> next == COMPLETED || next == CANCELLED || next == FAILED
            COMPLETED, CANCELLED, FAILED -> false
        }
    }
}

enum class TransferOwner {
    SENDER,
    RECEIVER,
}

data class TransferEntry(
    val id: String,
    val direction: TransferDirection,
    val owner: TransferOwner,
    val name: String,
    val size: Long,
    val phase: TransferPhase,
    val bytesTransferred: Long = 0L,
    val progress: Float = 0f,
    val sha256: String = "",
    val reason: String = "",
    val sourceKey: String = "",
)

/**
 * Coordinates validated transfer state transitions, terminal immutability,
 * and protocol/service-level duplicate detection on Android.
 */
class TransferCoordinator {
    private val lock = Any()
    private val entries = ConcurrentHashMap<String, TransferEntry>()
    private val order = ArrayDeque<String>()
    private val recentSourceSubmissions = ConcurrentHashMap<String, Long>()

    /**
     * Registers [entry] if its [TransferEntry.id] is not yet present.
     * Returns null when newly registered, or the existing [TransferEntry] on duplicate offer/request.
     */
    fun registerIfAbsent(entry: TransferEntry): TransferEntry? {
        synchronized(lock) {
            val existing = entries[entry.id]
            if (existing != null) {
                return existing
            }
            entries[entry.id] = entry
            order.addLast(entry.id)
            if (entry.sourceKey.isNotBlank()) {
                recentSourceSubmissions[entry.sourceKey] = System.currentTimeMillis()
            }
            pruneLocked()
            return null
        }
    }

    /**
     * Checks whether [sourceKey] already has a non-terminal outgoing transfer or was submitted
     * within [windowMs] (defends against duplicate Share intents or double-tapped URI dispatches).
     */
    fun isDuplicateActiveSource(
        sourceKey: String,
        nowMs: Long = System.currentTimeMillis(),
        windowMs: Long = 1_500L,
    ): Boolean {
        if (sourceKey.isBlank()) return false
        synchronized(lock) {
            val activeSameSource = entries.values.any {
                it.owner == TransferOwner.SENDER &&
                    !it.phase.isTerminal &&
                    it.sourceKey == sourceKey
            }
            if (activeSameSource) return true
            val lastMs = recentSourceSubmissions[sourceKey] ?: return false
            return (nowMs - lastMs) in 0L..windowMs
        }
    }

    fun recordSourceSubmission(sourceKey: String, nowMs: Long = System.currentTimeMillis()) {
        if (sourceKey.isBlank()) return
        synchronized(lock) {
            recentSourceSubmissions[sourceKey] = nowMs
            if (recentSourceSubmissions.size > 128) {
                val cutoff = nowMs - 10_000L
                val it = recentSourceSubmissions.entries.iterator()
                while (it.hasNext()) {
                    if (it.next().value < cutoff) it.remove()
                }
            }
        }
    }

    /**
     * Transitions transfer [id] to [next] if allowed by the state machine.
     * Terminal states (COMPLETED, CANCELLED, FAILED) are strictly immutable.
     */
    fun transition(
        id: String,
        next: TransferPhase,
        reason: String = "",
        sha256: String = "",
    ): Boolean {
        synchronized(lock) {
            val current = entries[id] ?: return false
            if (!current.phase.canTransitionTo(next)) return false
            entries[id] = current.copy(
                phase = next,
                reason = if (reason.isNotBlank()) reason else current.reason,
                sha256 = if (sha256.isNotBlank()) sha256 else current.sha256,
                progress = if (next == TransferPhase.COMPLETED) 1f else current.progress,
                bytesTransferred = if (next == TransferPhase.COMPLETED && current.size > 0L) current.size else current.bytesTransferred,
            )
            return true
        }
    }

    /**
     * Updates byte counters and progress monotonically without regressing paused/terminal states.
     */
    fun updateProgress(id: String, bytesTransferred: Long, rawProgress: Float): TransferEntry? {
        synchronized(lock) {
            val current = entries[id] ?: return null
            if (current.phase.isTerminal) return null
            val nextBytes = maxOf(current.bytesTransferred, bytesTransferred.coerceAtLeast(0L))
            val nextProg = maxOf(current.progress, rawProgress.coerceIn(0f, 0.99f))
            val nextPhase = when (current.phase) {
                TransferPhase.QUEUED, TransferPhase.INITIALIZING, TransferPhase.CONNECTING, TransferPhase.RESUMING ->
                    TransferPhase.TRANSFERRING
                else -> current.phase
            }
            val updated = current.copy(
                phase = nextPhase,
                bytesTransferred = nextBytes,
                progress = nextProg,
            )
            entries[id] = updated
            return updated
        }
    }

    fun get(id: String): TransferEntry? = entries[id]

    fun isTerminal(id: String): Boolean = entries[id]?.phase?.isTerminal == true

    fun isCompleted(id: String): Boolean = entries[id]?.phase == TransferPhase.COMPLETED

    fun activeCount(): Int = entries.values.count { !it.phase.isTerminal }

    fun activeIds(): List<String> = entries.values.filter { !it.phase.isTerminal }.map { it.id }

    private fun pruneLocked() {
        var scans = order.size
        while (order.size > 200 && scans > 0) {
            scans--
            val oldest = order.removeFirst()
            val entry = entries[oldest]
            if (entry == null || entry.phase.isTerminal) {
                entries.remove(oldest)
            } else {
                order.addLast(oldest)
            }
        }
    }
}

/**
 * Reliable control/terminal message outbox (`dropDone`, `dropReject`, `dropCancel`).
 * Queues failed transmissions while the TLS link is sleeping or reconnecting and flushes
 * them automatically when the connection restores.
 */
class DropControlOutbox {
    private val pending = ConcurrentHashMap<String, (com.coucou.android.link.DesktopLink) -> Boolean>()

    fun sendOrQueue(
        key: String,
        currentLink: com.coucou.android.link.DesktopLink?,
        sendFn: (com.coucou.android.link.DesktopLink) -> Boolean,
    ): Boolean {
        val sent = currentLink != null && runCatching { sendFn(currentLink) }.getOrDefault(false)
        if (sent) {
            pending.remove(key)
            return true
        }
        pending[key] = sendFn
        return false
    }

    fun flush(currentLink: com.coucou.android.link.DesktopLink?): Int {
        if (currentLink == null || pending.isEmpty()) return 0
        var delivered = 0
        for ((key, sendFn) in pending.entries.toList()) {
            val ok = runCatching { sendFn(currentLink) }.getOrDefault(false)
            if (ok && pending.remove(key) != null) {
                delivered++
            }
        }
        return delivered
    }

    fun pendingCount(): Int = pending.size

    fun pendingKeys(): Set<String> = pending.keys.toSet()
}
