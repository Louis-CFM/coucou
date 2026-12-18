package com.coucou.android.drop

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import com.coucou.android.link.DesktopLink
import com.coucou.android.link.ServerMsg
import com.coucou.android.link.Wire
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection

/**
 * CouDrop High-Performance Transfer Engine (FileTransferReceiver).
 * Handles incoming file transfers from the desktop computer with:
 * - Strict transferId deduplication and per-transfer isolated temp files
 * - Resumable Range downloads across sleep / Wi-Fi reconnects
 * - Verified atomic MediaStore/disk commit before COMPLETED transition
 * - Fallback to V1 chunked TLS framing for legacy peers
 */
class FileTransferReceiver(
    private val context: Context,
    private val link: () -> DesktopLink?,
    private val notifications: TransferNotificationManager = TransferNotificationManager(context),
    private val historyStore: CoudropHistoryStore = CoudropHistoryStore(context),
    private val coordinator: TransferCoordinator = TransferCoordinator(),
    private val onTransferProgress: ((record: CoudropRecord, progress: Float) -> Unit)? = null,
    private val onTransferComplete: ((record: CoudropRecord) -> Unit)? = null,
    private val onTransferFailed: ((transferId: String, reason: String) -> Unit)? = null,
    private val reliableDone: ((transferId: String, sha256: String) -> Unit)? = null,
    private val reliableReject: ((transferId: String, reason: String) -> Unit)? = null,
    private val reliableCancel: ((transferId: String, reason: String) -> Unit)? = null,
    private val isLinkConnected: () -> Boolean = { link() != null },
) {
    private val executor = Executors.newFixedThreadPool(2)
    private val disconnectExecutor = Executors.newCachedThreadPool { r ->
        Thread(r, "coucou-drop-disconnect").apply { isDaemon = true }
    }
    private val linkLock = Object()
    private val cancelledTransfers = ConcurrentHashMap<String, Boolean>()
    private val pausedTransfers = ConcurrentHashMap<String, Boolean>()
    private val activeConnections = ConcurrentHashMap<String, HttpURLConnection>()

    fun notifyLinkConnected() {
        synchronized(linkLock) {
            linkLock.notifyAll()
        }
    }

    private class CancelledTransferException : Exception("cancelled")
    private class NonRetryableTransferException(message: String) : Exception(message)

    private class ActiveTransfer(
        val transferId: String,
        val name: String,
        val size: Long,
        val expectedSha256: String,
        val mimeType: String,
        val tempFile: File,
        val outputStream: FileOutputStream,
        val digest: MessageDigest,
        val record: CoudropRecord,
        var bytesReceived: Long = 0L,
        var nextChunkIndex: Int = 0,
    )

    private val activeTransfers = ConcurrentHashMap<String, ActiveTransfer>()

    private fun emitDone(transferId: String, sha256: String) {
        reliableDone?.invoke(transferId, sha256) ?: link()?.dropDone(transferId, sha256)
    }

    private fun emitReject(transferId: String, reason: String) {
        reliableReject?.invoke(transferId, reason) ?: link()?.dropReject(transferId, reason)
    }

    private fun emitCancel(transferId: String, reason: String) {
        reliableCancel?.invoke(transferId, reason) ?: link()?.dropCancel(transferId, reason)
    }

    fun onOffer(offer: ServerMsg.DropOffer) {
        val currentLink = link() ?: return
        if (!Wire.isValidTransferId(offer.transferId)) {
            emitReject(offer.transferId, "invalid_transfer_id")
            return
        }

        val record = CoudropRecord(
            id = offer.transferId,
            name = offer.name,
            size = offer.size,
            direction = TransferDirection.INCOMING,
            status = TransferStatus.IN_PROGRESS,
            timestampMs = System.currentTimeMillis(),
            mimeType = offer.mimeType,
            sha256 = offer.sha256,
        )

        // Idempotent duplicate offer check before touching storage or spawning a second worker
        val existing = coordinator.registerIfAbsent(
            TransferEntry(
                id = offer.transferId,
                direction = TransferDirection.INCOMING,
                owner = TransferOwner.RECEIVER,
                name = offer.name,
                size = offer.size,
                phase = TransferPhase.INITIALIZING,
                sha256 = offer.sha256,
            ),
        )
        if (existing != null) {
            when (existing.phase) {
                TransferPhase.COMPLETED -> emitDone(offer.transferId, existing.sha256)
                TransferPhase.CANCELLED -> emitCancel(offer.transferId, existing.reason.ifBlank { "user_cancelled" })
                TransferPhase.FAILED -> emitReject(offer.transferId, existing.reason.ifBlank { "failed" })
                else -> {
                    if (offer.protocolVersion >= 2 && offer.dataPort > 0) {
                        currentLink.dropAccept(offer.transferId, protocolVersion = 2)
                    } else {
                        currentLink.dropAccept(offer.transferId)
                    }
                }
            }
            return
        }

        // Reject negative sizes synchronously before queueing disk or network operations
        if (offer.size < 0L) {
            emitReject(offer.transferId, "invalid_offer_size")
            return
        }

        // Validate free storage only for genuinely new offers
        val freeBytes = context.cacheDir.usableSpace
        if (offer.size > 0 && freeBytes < offer.size + 10_000_000L) {
            coordinator.transition(offer.transferId, TransferPhase.FAILED, reason = "insufficient_storage")
            emitReject(offer.transferId, "insufficient_storage")
            return
        }

        cancelledTransfers.remove(offer.transferId)
        val tempFile = tempFileFor(context.cacheDir, offer.transferId)

        // Check if desktop offered Protocol V2 (Dedicated High-Speed Binary Stream)
        if (offer.protocolVersion >= 2 && offer.dataPort > 0) {
            try {
                if (tempFile.exists() && offer.size > 0 && tempFile.length() > offer.size) {
                    tempFile.delete()
                }
                val existingBytes = if (tempFile.exists() && offer.size > 0 && tempFile.length() <= offer.size) {
                    tempFile.length()
                } else {
                    0L
                }

                coordinator.transition(offer.transferId, TransferPhase.CONNECTING)
                currentLink.dropAccept(offer.transferId, protocolVersion = 2)
                val initialProgress = if (offer.size > 0) (existingBytes.toFloat() / offer.size).coerceIn(0f, 0.99f) else 0f
                notifications.showProgress(offer.transferId, offer.name, existingBytes, offer.size)
                onTransferProgress?.invoke(record, initialProgress)

                executor.execute {
                    downloadV2(offer, tempFile, record)
                }
            } catch (e: Exception) {
                Log.e("CoudropReceiver", "Failed to start V2 transfer for ${offer.transferId}", e)
                val reason = "init_error: ${e.message}"
                coordinator.transition(offer.transferId, TransferPhase.FAILED, reason = reason)
                onTransferFailed?.invoke(offer.transferId, reason)
                emitReject(offer.transferId, reason)
            }
            return
        }

        // ── FALLBACK: V1 CHUNKED BASE64 TLS FRAMING ────────────────────────
        try {
            if (tempFile.exists()) tempFile.delete()

            val fos = FileOutputStream(tempFile)
            val digest = MessageDigest.getInstance("SHA-256")

            val transfer = ActiveTransfer(
                transferId = offer.transferId,
                name = offer.name,
                size = offer.size,
                expectedSha256 = offer.sha256,
                mimeType = offer.mimeType,
                tempFile = tempFile,
                outputStream = fos,
                digest = digest,
                record = record,
            )
            activeTransfers[offer.transferId] = transfer
            coordinator.transition(offer.transferId, TransferPhase.TRANSFERRING)

            currentLink.dropAccept(offer.transferId)
            notifications.showProgress(offer.transferId, offer.name, 0, offer.size)
            onTransferProgress?.invoke(record, 0f)
        } catch (e: Exception) {
            val reason = "io_error: ${e.message}"
            coordinator.transition(offer.transferId, TransferPhase.FAILED, reason = reason)
            onTransferFailed?.invoke(offer.transferId, reason)
            emitReject(offer.transferId, reason)
        }
    }

    private fun awaitActiveLink(transferId: String, maxWaitMs: Long = 25_000L): DesktopLink? {
        val deadline = System.currentTimeMillis() + maxWaitMs
        while (System.currentTimeMillis() < deadline) {
            if (cancelledTransfers[transferId] == true || coordinator.isTerminal(transferId)) {
                throw CancelledTransferException()
            }
            if (isLinkConnected()) {
                link()?.let { return it }
            }
            synchronized(linkLock) {
                if (isLinkConnected() && link() != null) return@synchronized
                val remaining = (deadline - System.currentTimeMillis()).coerceIn(1L, 250L)
                runCatching { linkLock.wait(remaining) }.onFailure { return link().takeIf { isLinkConnected() } }
            }
        }
        return if (isLinkConnected()) link() else null
    }

    private fun waitWhilePaused(transferId: String) {
        while (pausedTransfers[transferId] == true) {
            if (cancelledTransfers[transferId] == true || coordinator.isTerminal(transferId)) {
                throw CancelledTransferException()
            }
            try {
                Thread.sleep(120)
            } catch (_: InterruptedException) {
                break
            }
        }
        if (cancelledTransfers[transferId] == true || coordinator.isTerminal(transferId)) {
            throw CancelledTransferException()
        }
    }

    private fun computeFileSha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered(512 * 1024).use { fis ->
            val buf = ByteArray(512 * 1024)
            var n: Int
            while (fis.read(buf).also { n = it } != -1) {
                digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun downloadV2(offer: ServerMsg.DropOffer, tempFile: File, record: CoudropRecord) {
        if (offer.size < 0L) {
            throw NonRetryableTransferException("invalid_offer_size")
        }
        var lastKnownTotal = 0L
        try {
            var downloadComplete = false
            var attemptIndex = 0
            var errorAttempts = 0
            while (true) {
                waitWhilePaused(offer.transferId)

                val existingBytes = when {
                    tempFile.exists() && offer.size > 0 && tempFile.length() == offer.size -> {
                        lastKnownTotal = tempFile.length()
                        downloadComplete = true
                        break
                    }
                    tempFile.exists() && offer.size > 0 && tempFile.length() > offer.size -> {
                        tempFile.delete()
                        0L
                    }
                    tempFile.exists() -> tempFile.length()
                    else -> 0L
                }

                val currentLink = awaitActiveLink(offer.transferId, if (attemptIndex == 0) 6_000L else 5_000L)
                    ?: throw IOException("connection_interrupted")
                val host = currentLink.desktopHost
                val certSha256 = currentLink.certSha256

                var conn: HttpsURLConnection? = null
                var inStream: BufferedInputStream? = null
                var outStream: BufferedOutputStream? = null

                try {
                    coordinator.transition(
                        offer.transferId,
                        if (attemptIndex == 0) TransferPhase.TRANSFERRING else TransferPhase.RESUMING,
                    )

                    conn = CoudropTls.openPinnedHttps(
                        host = host,
                        port = offer.dataPort,
                        certSha256 = certSha256,
                        path = "/coudrop/v2/download/${offer.transferId}",
                        token = offer.token,
                        connectTimeoutMs = 15000,
                        readTimeoutMs = 120000,
                        method = "GET",
                    ) {
                        if (existingBytes > 0L) {
                            setRequestProperty("Range", "bytes=$existingBytes-")
                        }
                    }
                    activeConnections[offer.transferId] = conn

                    val respCode = conn.responseCode
                    CoudropTls.rejectIfRedirect(respCode)
                    if (respCode == 403 || respCode == 404 || respCode == 409) {
                        throw NonRetryableTransferException("Computer rejected download (HTTP $respCode)")
                    }
                    if (respCode == 416 && offer.size > 0 && existingBytes >= offer.size) {
                        lastKnownTotal = existingBytes
                        downloadComplete = true
                        break
                    }
                    if (respCode !in 200..299) {
                        throw IOException("Computer returned HTTP $respCode for binary download")
                    }

                    val isResume = respCode == 206 && existingBytes > 0L
                    outStream = BufferedOutputStream(FileOutputStream(tempFile, isResume), 512 * 1024)
                    var totalReceived = if (isResume) existingBytes else 0L
                    inStream = BufferedInputStream(conn.inputStream, 512 * 1024)

                    val buffer = ByteArray(512 * 1024)
                    var bytesRead: Int
                    var lastNotifyTime = System.currentTimeMillis()
                    coordinator.transition(offer.transferId, TransferPhase.TRANSFERRING)

                    while (cancelledTransfers[offer.transferId] != true && !coordinator.isTerminal(offer.transferId)) {
                        waitWhilePaused(offer.transferId)

                        bytesRead = inStream.read(buffer)
                        if (bytesRead == -1) break
                        if (offer.size >= 0L && totalReceived + bytesRead > offer.size) {
                            throw NonRetryableTransferException("oversize_stream_exceeds_${offer.size}")
                        }
                        outStream.write(buffer, 0, bytesRead)
                        totalReceived += bytesRead
                        lastKnownTotal = totalReceived

                        val now = System.currentTimeMillis()
                        if (now - lastNotifyTime >= 250) {
                            val prog = if (offer.size > 0) (totalReceived.toFloat() / offer.size).coerceIn(0f, 0.99f) else 0f
                            coordinator.updateProgress(offer.transferId, totalReceived, prog)
                            notifications.showProgress(offer.transferId, offer.name, totalReceived, offer.size)
                            onTransferProgress?.invoke(record, prog)
                            lastNotifyTime = now
                        }
                    }

                    outStream.flush()
                    outStream.close()
                    outStream = null

                    if (cancelledTransfers[offer.transferId] == true || coordinator.isTerminal(offer.transferId)) {
                        throw CancelledTransferException()
                    }

                    if (offer.size > 0 && totalReceived < offer.size) {
                        throw IOException("incomplete_stream_${totalReceived}_of_${offer.size}")
                    }

                    lastKnownTotal = totalReceived
                    downloadComplete = true
                    break
                } catch (e: CancelledTransferException) {
                    throw e
                } catch (e: NonRetryableTransferException) {
                    throw e
                } catch (e: Exception) {
                    if (cancelledTransfers[offer.transferId] == true || coordinator.isTerminal(offer.transferId)) {
                        throw CancelledTransferException()
                    }
                    if (CoudropTls.isNonRetryableSecurityFailure(e)) {
                        throw NonRetryableTransferException(e.message ?: "tls_pin_verification_failed")
                    }
                    attemptIndex++
                    if (pausedTransfers[offer.transferId] == true) {
                        continue
                    }
                    errorAttempts++
                    if (errorAttempts >= MAX_RESUME_ATTEMPTS) {
                        throw e
                    }
                    val backoffMs = minOf(10_000L, 1_000L shl minOf(errorAttempts - 1, 3))
                    val steps = (backoffMs / 100L).toInt().coerceAtLeast(1)
                    repeat(steps) {
                        if (cancelledTransfers[offer.transferId] == true || coordinator.isTerminal(offer.transferId)) {
                            throw CancelledTransferException()
                        }
                        try {
                            Thread.sleep(100)
                        } catch (_: InterruptedException) {
                            throw CancelledTransferException()
                        }
                    }
                } finally {
                    runCatching { inStream?.close() }
                    runCatching { outStream?.close() }
                    runCatching { conn?.disconnect() }
                    activeConnections.remove(offer.transferId)
                }
            }

            if (!downloadComplete) {
                throw IOException("incomplete_stream_${lastKnownTotal}_of_${offer.size}")
            }

            if (!coordinator.transition(offer.transferId, TransferPhase.VERIFYING)) {
                if (cancelledTransfers[offer.transferId] == true) {
                    throw CancelledTransferException()
                }
                return
            }

            val computedSha256 = computeFileSha256(tempFile)

            // Verify checksum if expected hash was provided
            if (offer.sha256.isNotBlank() && !computedSha256.equals(offer.sha256, ignoreCase = true)) {
                throw NonRetryableTransferException("checksum_mismatch")
            }

            // Commit atomically to Downloads BEFORE marking COMPLETED or removing tempFile
            val savedUri = saveToDownloads(tempFile, offer.name, offer.mimeType)
            val finalSize = tempFile.length().takeIf { it > 0L } ?: lastKnownTotal
            val completedRecord = record.copy(
                status = TransferStatus.COMPLETED,
                size = finalSize,
                uriString = savedUri.toString(),
                sha256 = computedSha256,
            )

            if (!coordinator.transition(offer.transferId, TransferPhase.COMPLETED, sha256 = computedSha256)) {
                return
            }

            tempFile.delete()
            historyStore.addRecord(completedRecord)
            onTransferComplete?.invoke(completedRecord)
            notifications.showComplete(offer.transferId, offer.name, finalSize, savedUri, offer.mimeType)
            emitDone(offer.transferId, computedSha256)
        } catch (_: CancelledTransferException) {
            tempFile.delete()
            notifications.dismiss(offer.transferId)
        } catch (e: Exception) {
            if (cancelledTransfers[offer.transferId] == true || coordinator.isCompleted(offer.transferId)) {
                if (cancelledTransfers[offer.transferId] == true) {
                    tempFile.delete()
                    notifications.dismiss(offer.transferId)
                }
                return
            }
            Log.e("CoudropReceiver", "V2 download failed for ${offer.transferId}", e)
            tempFile.delete()
            notifications.dismiss(offer.transferId)
            val errReason = when {
                e is NonRetryableTransferException -> {
                    val raw = e.message.orEmpty()
                    if (raw in setOf("checksum_mismatch", "invalid_offer_size", "insufficient_storage", "permission_denied", "certificate_validation_failed")) {
                        raw
                    } else {
                        CoudropErrors.sanitizeProtocolReason(e)
                    }
                }
                else -> CoudropErrors.sanitizeProtocolReason(e)
            }
            if (coordinator.transition(offer.transferId, TransferPhase.FAILED, reason = errReason)) {
                onTransferFailed?.invoke(offer.transferId, errReason)
                emitReject(offer.transferId, errReason)
            }
        } finally {
            activeConnections.remove(offer.transferId)
            pausedTransfers.remove(offer.transferId)
            cancelledTransfers.remove(offer.transferId)
        }
    }

    fun onChunk(chunk: ServerMsg.DropChunk) {
        val transfer = activeTransfers[chunk.transferId] ?: return
        if (coordinator.isTerminal(chunk.transferId)) return

        try {
            if (chunk.index < transfer.nextChunkIndex) {
                // Ignore duplicate chunk cleanly without corrupting stream
                return
            }
            if (chunk.index > transfer.nextChunkIndex) {
                val reason = "out_of_order_chunks"
                coordinator.transition(chunk.transferId, TransferPhase.FAILED, reason = reason)
                cleanup(chunk.transferId, reason)
                emitReject(chunk.transferId, reason)
                return
            }

            val bytes = Base64.decode(chunk.data, Base64.DEFAULT)
            transfer.outputStream.write(bytes)
            transfer.digest.update(bytes)
            transfer.bytesReceived += bytes.size
            transfer.nextChunkIndex += 1

            val prog = if (transfer.size > 0) (transfer.bytesReceived.toFloat() / transfer.size).coerceIn(0f, 0.99f) else 0f
            coordinator.updateProgress(chunk.transferId, transfer.bytesReceived, prog)
            onTransferProgress?.invoke(transfer.record, prog)

            link()?.dropProgress(chunk.transferId, transfer.bytesReceived, transfer.size)
            notifications.showProgress(chunk.transferId, transfer.name, transfer.bytesReceived, transfer.size)

            if (chunk.index == chunk.total - 1 || (transfer.size > 0 && transfer.bytesReceived >= transfer.size)) {
                completeTransfer(transfer)
            }
        } catch (e: Exception) {
            val reason = "write_error: ${e.message}"
            coordinator.transition(chunk.transferId, TransferPhase.FAILED, reason = reason)
            cleanup(chunk.transferId, reason)
            emitReject(chunk.transferId, reason)
        }
    }

    fun pause(transferId: String) {
        pausedTransfers[transferId] = true
    }

    fun resume(transferId: String) {
        pausedTransfers.remove(transferId)
    }

    fun cancel(transferId: String) {
        val entry = coordinator.get(transferId)
        if (entry?.phase == TransferPhase.COMPLETED) return
        coordinator.transition(transferId, TransferPhase.CANCELLED, reason = "user_cancelled")
        cancelledTransfers[transferId] = true
        pausedTransfers.remove(transferId)
        disconnectAsync(activeConnections.remove(transferId))
        cleanup(transferId, "user_cancelled")
        emitCancel(transferId, "user_cancelled")
    }

    fun onRemoteCancel(transferId: String, reason: String) {
        if (coordinator.isCompleted(transferId)) return
        coordinator.transition(transferId, TransferPhase.CANCELLED, reason = reason)
        cancelledTransfers[transferId] = true
        pausedTransfers.remove(transferId)
        disconnectAsync(activeConnections.remove(transferId))
        cleanup(transferId, reason)
    }

    fun onCancel(cancel: ServerMsg.DropCancel) {
        onRemoteCancel(cancel.transferId, cancel.reason)
    }

    private fun disconnectAsync(conn: HttpURLConnection?) {
        if (conn == null) return
        disconnectExecutor.execute {
            runCatching { conn.disconnect() }
        }
    }

    private fun completeTransfer(transfer: ActiveTransfer) {
        if (coordinator.isTerminal(transfer.transferId)) return
        activeTransfers.remove(transfer.transferId)

        try {
            transfer.outputStream.flush()
            transfer.outputStream.close()

            if (!coordinator.transition(transfer.transferId, TransferPhase.VERIFYING)) return

            if (transfer.size > 0L && transfer.bytesReceived != transfer.size) {
                transfer.tempFile.delete()
                notifications.dismiss(transfer.transferId)
                coordinator.transition(transfer.transferId, TransferPhase.FAILED, reason = "incomplete_stream")
                onTransferFailed?.invoke(transfer.transferId, "incomplete_stream")
                emitReject(transfer.transferId, "incomplete_stream")
                return
            }

            val hashBytes = transfer.digest.digest()
            val computedSha256 = hashBytes.joinToString("") { "%02x".format(it) }

            if (transfer.expectedSha256.isNotBlank() && !computedSha256.equals(transfer.expectedSha256, ignoreCase = true)) {
                transfer.tempFile.delete()
                notifications.dismiss(transfer.transferId)
                coordinator.transition(transfer.transferId, TransferPhase.FAILED, reason = "checksum_mismatch")
                onTransferFailed?.invoke(transfer.transferId, "checksum_mismatch")
                emitReject(transfer.transferId, "checksum_mismatch")
                return
            }

            val savedUri = saveToDownloads(transfer.tempFile, transfer.name, transfer.mimeType)
            val completedRecord = transfer.record.copy(
                status = TransferStatus.COMPLETED,
                size = transfer.bytesReceived,
                uriString = savedUri.toString(),
                sha256 = computedSha256,
            )
            if (!coordinator.transition(transfer.transferId, TransferPhase.COMPLETED, sha256 = computedSha256)) {
                return
            }
            transfer.tempFile.delete()

            historyStore.addRecord(completedRecord)
            onTransferComplete?.invoke(completedRecord)
            notifications.showComplete(transfer.transferId, transfer.name, transfer.bytesReceived, savedUri, transfer.mimeType)
            emitDone(transfer.transferId, computedSha256)
        } catch (e: Exception) {
            transfer.tempFile.delete()
            notifications.dismiss(transfer.transferId)
            val reason = CoudropErrors.sanitizeProtocolReason(e)
            if (coordinator.transition(transfer.transferId, TransferPhase.FAILED, reason = reason)) {
                onTransferFailed?.invoke(transfer.transferId, reason)
                emitReject(transfer.transferId, reason)
            }
        }
    }

    private fun saveToDownloads(tempFile: File, fileName: String, mimeType: String): Uri {
        val safeFileName = Wire.fileNameOf(fileName) ?: "received_file"
        val resolver = context.contentResolver
        val expectedBytes = tempFile.length()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val contentValues = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, safeFileName)
                put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }

            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, contentValues)
                ?: throw IOException("save_error: MediaStore insert returned null")

            try {
                val outStream = resolver.openOutputStream(uri)
                    ?: throw IOException("save_error: failed to open MediaStore output stream")
                var copied = 0L
                outStream.use { out ->
                    tempFile.inputStream().buffered(512 * 1024).use { inp ->
                        copied = inp.copyTo(out, bufferSize = 512 * 1024)
                    }
                    out.flush()
                }
                if (expectedBytes > 0L && copied != expectedBytes) {
                    throw IOException("save_error: short write ($copied/$expectedBytes)")
                }
                val publishValues = ContentValues().apply {
                    put(MediaStore.MediaColumns.IS_PENDING, 0)
                }
                resolver.update(uri, publishValues, null, null)
                return uri
            } catch (e: Exception) {
                runCatching { resolver.delete(uri, null, null) }
                throw e
            }
        } else {
            @Suppress("DEPRECATION")
            val downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            if (!downloadsDir.exists()) downloadsDir.mkdirs()
            val destFile = resolveCollision(downloadsDir, safeFileName)
            var copied = 0L
            tempFile.inputStream().buffered(512 * 1024).use { inp ->
                destFile.outputStream().buffered(512 * 1024).use { out ->
                    copied = inp.copyTo(out, bufferSize = 512 * 1024)
                    out.flush()
                }
            }
            if (expectedBytes > 0L && copied != expectedBytes) {
                destFile.delete()
                throw IOException("save_error: short write ($copied/$expectedBytes)")
            }
            return Uri.fromFile(destFile)
        }
    }

    private fun resolveCollision(dir: File, baseName: String): File {
        val safeName = Wire.fileNameOf(baseName) ?: "received_file"
        val canonicalDir = dir.canonicalFile
        val file = File(canonicalDir, safeName)
        if (file.canonicalFile.parentFile != canonicalDir) {
            throw NonRetryableTransferException("invalid_file_name")
        }
        if (!file.exists()) return file

        val nameNoExt = file.nameWithoutExtension
        val ext = if (file.extension.isNotEmpty()) ".${file.extension}" else ""
        for (i in 1..9999) {
            val candidate = File(canonicalDir, "$nameNoExt ($i)$ext")
            if (candidate.canonicalFile.parentFile != canonicalDir) {
                throw NonRetryableTransferException("invalid_file_name")
            }
            if (!candidate.exists()) return candidate
        }
        return File(canonicalDir, "${nameNoExt}_${System.currentTimeMillis()}$ext")
    }

    private fun cleanup(transferId: String, reason: String = "cancelled") {
        val transfer = activeTransfers.remove(transferId)
        if (transfer != null) {
            runCatching { transfer.outputStream.close() }
            runCatching { transfer.tempFile.delete() }
        }
        val v2Temp = tempFileFor(context.cacheDir, transferId)
        if (v2Temp.exists()) {
            runCatching { v2Temp.delete() }
        }
        notifications.dismiss(transferId)
        onTransferFailed?.invoke(transferId, reason)
    }

    companion object {
        private const val MAX_RESUME_ATTEMPTS = 3

        internal fun sanitizedId(transferId: String): String =
            transferId.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "unknown" }

        internal fun tempFileFor(cacheDir: File, transferId: String): File =
            File(cacheDir, "coudrop_${sanitizedId(transferId)}.tmp")
    }
}
