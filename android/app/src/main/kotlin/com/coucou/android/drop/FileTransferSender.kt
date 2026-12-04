package com.coucou.android.drop

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Log
import com.coucou.android.link.DesktopLink
import com.coucou.android.link.PinnedTrustManager
import com.coucou.android.link.ServerMsg
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext

/**
 * CouDrop High-Performance Transfer Engine (FileTransferSender).
 * Supports CouDrop Protocol V2 (raw binary streaming over dedicated local HTTP channel)
 * with resumable offset uploads, accurate SHA-256 verification across resumes,
 * duplicate submission protection, and reliable terminal state confirmation.
 */
class FileTransferSender(
    private val context: Context,
    private val link: () -> DesktopLink?,
    private val notifications: TransferNotificationManager = TransferNotificationManager(context),
    private val coordinator: TransferCoordinator = TransferCoordinator(),
    private val reliableDone: ((transferId: String, sha256: String) -> Unit)? = null,
    private val reliableReject: ((transferId: String, reason: String) -> Unit)? = null,
    private val reliableCancel: ((transferId: String, reason: String) -> Unit)? = null,
    private val isLinkConnected: () -> Boolean = { link() != null },
) {
    private val executor = Executors.newSingleThreadExecutor()
    private val disconnectExecutor = Executors.newCachedThreadPool { r ->
        Thread(r, "coucou-send-disconnect").apply { isDaemon = true }
    }
    private val linkLock = Object()
    private val activeTransfers = ConcurrentHashMap<String, Boolean>()
    private val pausedTransfers = ConcurrentHashMap<String, Boolean>()
    private val cancelledTransfers = ConcurrentHashMap<String, Boolean>()
    private val remoteResumeOffsets = ConcurrentHashMap<String, Long>()
    private val activeConnections = ConcurrentHashMap<String, HttpURLConnection>()
    private val pendingAccepts = ConcurrentHashMap<String, (Boolean, String, ServerMsg.DropAccept?) -> Unit>()
    private val pendingDone = ConcurrentHashMap<String, (Boolean, String) -> Unit>()

    fun notifyLinkConnected() {
        synchronized(linkLock) {
            linkLock.notifyAll()
        }
    }

    private class CancelledTransferException : Exception("cancelled")
    private class NonRetryableTransferException(val fromPeer: Boolean, message: String) : Exception(message)

    data class SendMetadata(
        val name: String,
        val size: Long,
        val mimeType: String,
    )

    internal data class ServerStatusSnapshot(
        val status: String,
        val offset: Long,
        val totalBytes: Long,
        val completed: Boolean,
        val sha256: String?,
        val error: String?,
    )

    private fun emitDone(transferId: String, sha256: String) {
        reliableDone?.invoke(transferId, sha256) ?: link()?.dropDone(transferId, sha256)
    }

    private fun emitReject(transferId: String, reason: String) {
        reliableReject?.invoke(transferId, reason) ?: link()?.dropReject(transferId, reason)
    }

    private fun emitCancel(transferId: String, reason: String) {
        reliableCancel?.invoke(transferId, reason) ?: link()?.dropCancel(transferId, reason)
    }

    fun resolveMetadata(uri: Uri): SendMetadata {
        var name = "file"
        var size = 0L
        val mimeType = context.contentResolver.getType(uri) ?: "application/octet-stream"

        runCatching {
            context.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (cursor.moveToFirst()) {
                    if (nameIdx >= 0) name = cursor.getString(nameIdx) ?: "file"
                    if (sizeIdx >= 0) size = cursor.getLong(sizeIdx)
                }
            }
        }

        if (size <= 0L) {
            runCatching {
                context.contentResolver.openFileDescriptor(uri, "r")?.use { pfd ->
                    size = pfd.statSize
                }
            }
        }

        if (size < 0L) {
            size = runCatching {
                context.contentResolver.openInputStream(uri)?.use { inp ->
                    val buf = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        val n = inp.read(buf)
                        if (n <= 0) break
                        total += n
                    }
                    total
                } ?: 0L
            }.getOrDefault(0L)
        }

        return SendMetadata(name = name, size = size.coerceAtLeast(0L), mimeType = mimeType)
    }

    private fun peekMetadata(uri: Uri): SendMetadata {
        var name = "file"
        var size = -1L
        val mimeType = context.contentResolver.getType(uri) ?: "application/octet-stream"
        runCatching {
            context.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (cursor.moveToFirst()) {
                    if (nameIdx >= 0) name = cursor.getString(nameIdx) ?: "file"
                    if (sizeIdx >= 0) size = cursor.getLong(sizeIdx)
                }
            }
        }
        if (size < 0L) {
            runCatching {
                context.contentResolver.openFileDescriptor(uri, "r")?.use { pfd ->
                    size = pfd.statSize
                }
            }
        }
        return SendMetadata(name = name, size = size.coerceAtLeast(0L), mimeType = mimeType)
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

    /**
     * Opens [uri] and advances cleanly to [offset] while feeding [0 until offset] into [digest],
     * guaranteeing resumed V2 uploads compute the exact full-file SHA-256.
     */
    private fun openStreamAtOffsetWithDigest(
        uri: Uri,
        offset: Long,
        digest: MessageDigest,
    ): InputStream {
        val stream = context.contentResolver.openInputStream(uri)
            ?: throw NonRetryableTransferException(false, "Cannot open input stream for $uri")
        if (offset > 0L) {
            try {
                advanceStreamWithDigest(stream, offset, digest)
            } catch (e: Exception) {
                runCatching { stream.close() }
                throw e
            }
        }
        return stream
    }

    private fun computeUriSha256(uri: Uri): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val stream = context.contentResolver.openInputStream(uri)
            ?: throw NonRetryableTransferException(false, "Cannot open input stream for $uri")
        stream.buffered(256 * 1024).use { inp ->
            val buf = ByteArray(256 * 1024)
            var n: Int
            while (inp.read(buf).also { n = it } != -1) {
                digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun queryServerStatus(
        host: String,
        port: Int,
        certSha256: String,
        transferId: String,
        token: String,
    ): ServerStatusSnapshot? {
        val useTls = certSha256.isNotBlank()
        val scheme = if (useTls) "https" else "http"
        val safeHost = formatUrlHost(host)
        val url = URL("$scheme://$safeHost:$port/coudrop/v2/status/$transferId")
        var conn: HttpURLConnection? = null
        return try {
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8000
                readTimeout = 8000
                setRequestProperty("X-Coudrop-Token", token)
                setRequestProperty("Connection", "close")
            }
            if (conn is HttpsURLConnection && useTls) {
                val sslCtx = SSLContext.getInstance("TLS").apply {
                    init(null, arrayOf(PinnedTrustManager(certSha256)), SecureRandom())
                }
                conn.sslSocketFactory = sslCtx.socketFactory
                conn.hostnameVerifier = HostnameVerifier { hostname, _ ->
                    hostname == host || hostname == "127.0.0.1" || hostname == "localhost"
                }
            }
            if (conn.responseCode !in 200..299) {
                return null
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            parseServerStatusJson(body)
        } catch (_: Exception) {
            null
        } finally {
            runCatching { conn?.disconnect() }
        }
    }

    private data class QueuedSendItem(
        val uri: Uri,
        val transferId: String,
        val batchId: String,
        val initialMeta: SendMetadata,
        val record: CoudropRecord,
    )

    fun sendUris(
        uris: List<Uri>,
        onProgress: ((record: CoudropRecord, progress: Float, speedMBps: Double) -> Unit)? = null,
        onComplete: ((record: CoudropRecord) -> Unit)? = null,
        onError: ((transferId: String, error: String) -> Unit)? = null,
        onQueued: ((record: CoudropRecord) -> Unit)? = null,
    ) {
        if (uris.isEmpty()) return
        if (link() == null && !isLinkConnected()) {
            onError?.invoke("", "No active connection to computer")
            return
        }

        // Deduplicate rapid double-triggers of the same source URI synchronously on submission
        val uniqueUris = mutableListOf<Uri>()
        for (uri in uris) {
            val key = uri.toString()
            if (coordinator.isDuplicateActiveSource(key)) {
                continue
            }
            coordinator.recordSourceSubmission(key)
            uniqueUris.add(uri)
        }
        if (uniqueUris.isEmpty()) return

        val batchId = "batch_${UUID.randomUUID().toString().replace("-", "").take(12)}"
        val queuedItems = mutableListOf<QueuedSendItem>()
        for (uri in uniqueUris) {
            val meta = peekMetadata(uri)
            val transferId = "drop_${UUID.randomUUID().toString().replace("-", "").take(12)}"
            val record = CoudropRecord(
                id = transferId,
                name = meta.name,
                size = meta.size,
                direction = TransferDirection.OUTGOING,
                status = TransferStatus.PENDING,
                timestampMs = System.currentTimeMillis(),
                uriString = uri.toString(),
                mimeType = meta.mimeType,
            )
            val existing = coordinator.registerIfAbsent(
                TransferEntry(
                    id = transferId,
                    direction = TransferDirection.OUTGOING,
                    owner = TransferOwner.SENDER,
                    name = meta.name,
                    size = meta.size,
                    phase = TransferPhase.QUEUED,
                    sourceKey = uri.toString(),
                ),
            )
            if (existing == null) {
                queuedItems.add(QueuedSendItem(uri, transferId, batchId, meta, record))
                onQueued?.invoke(record)
            }
        }
        if (queuedItems.isEmpty()) return

        executor.execute {
            val batchTotal = queuedItems.size
            queuedItems.forEachIndexed { idx, item ->
                val uri = item.uri
                val transferId = item.transferId
                if (cancelledTransfers[transferId] == true || coordinator.isTerminal(transferId)) {
                    cancelledTransfers.remove(transferId)
                    return@forEachIndexed
                }

                val meta = if (item.initialMeta.size > 0L) item.initialMeta else resolveMetadata(uri)
                val record = item.record.copy(
                    name = meta.name,
                    size = meta.size,
                    status = TransferStatus.IN_PROGRESS,
                    mimeType = meta.mimeType,
                )

                if (!coordinator.transition(transferId, TransferPhase.INITIALIZING)) {
                    return@forEachIndexed
                }

                activeTransfers[transferId] = true
                cancelledTransfers.remove(transferId)
                notifications.showProgress(transferId, meta.name, 0L, meta.size, isSending = true)
                onProgress?.invoke(record, 0f, 0.0)

                try {
                    val actualSize = meta.size

                    // Coordinate dropOffer / dropAccept
                    val acceptLatch = CountDownLatch(1)
                    var isAccepted = true
                    var rejectReason = ""
                    var acceptMsg: ServerMsg.DropAccept? = null

                    pendingAccepts[transferId] = { accepted, reason, msg ->
                        isAccepted = accepted
                        rejectReason = reason
                        acceptMsg = msg
                        acceptLatch.countDown()
                    }

                    coordinator.transition(transferId, TransferPhase.CONNECTING)
                    var offerDelivered = false
                    for (offerTry in 0 until 3) {
                        val waitMs = if (offerTry == 0) 25_000L else 10_000L
                        val offerLink = awaitActiveLink(transferId, waitMs)
                            ?: throw IOException("No active connection to computer")
                        val sent = offerLink.dropOffer(
                            transferId = transferId,
                            name = meta.name,
                            size = actualSize,
                            sha256 = "",
                            mimeType = meta.mimeType,
                            protocolVersion = 2,
                            dataPort = 0,
                            token = "",
                            batchId = item.batchId,
                            batchIndex = idx + 1,
                            batchTotal = batchTotal,
                        )
                        if (sent) {
                            offerDelivered = true
                            break
                        }
                        Thread.sleep(250)
                    }
                    if (!offerDelivered) {
                        pendingAccepts.remove(transferId)
                        throw IOException("Failed to deliver transfer offer over link")
                    }

                    val responded = acceptLatch.await(12_000, TimeUnit.MILLISECONDS)
                    pendingAccepts.remove(transferId)

                    if (cancelledTransfers[transferId] == true || coordinator.isTerminal(transferId)) {
                        throw CancelledTransferException()
                    }

                    if (responded && !isAccepted) {
                        throw NonRetryableTransferException(true, "Computer rejected transfer: $rejectReason")
                    }

                    val useV2 = acceptMsg != null && acceptMsg!!.protocolVersion >= 2 && acceptMsg!!.dataPort > 0
                    val negotiatedAccept = acceptMsg

                    val finalSha256: String = if (useV2 && negotiatedAccept != null) {
                        uploadV2WithResume(
                            uri = uri,
                            transferId = transferId,
                            acceptMsg = negotiatedAccept,
                            meta = meta,
                            record = record,
                            onProgress = onProgress,
                        )
                    } else {
                        uploadV1(
                            uri = uri,
                            transferId = transferId,
                            meta = meta,
                            record = record,
                            onProgress = onProgress,
                        )
                    }

                    if (cancelledTransfers[transferId] == true || coordinator.isTerminal(transferId)) {
                        throw CancelledTransferException()
                    }

                    coordinator.transition(transferId, TransferPhase.VERIFYING)

                    // Wait for desktop dropDone acknowledgement; if link slept mid-ack, verify via DataServer /status
                    val doneLatch = CountDownLatch(1)
                    var isDoneConfirmed = true
                    var doneError = ""

                    pendingDone[transferId] = { confirmed, error ->
                        isDoneConfirmed = confirmed
                        doneError = error
                        doneLatch.countDown()
                    }

                    emitDone(transferId, finalSha256)

                    var doneResponded = doneLatch.await(30_000, TimeUnit.MILLISECONDS)
                    pendingDone.remove(transferId)

                    if (cancelledTransfers[transferId] == true || coordinator.isTerminal(transferId)) {
                        throw CancelledTransferException()
                    }

                    if (doneResponded && !isDoneConfirmed) {
                        throw NonRetryableTransferException(true, "Computer reported transfer failure: $doneError")
                    }

                    if (!doneResponded && useV2 && negotiatedAccept != null) {
                        // Phone may have slept right as computer finished disk commit: confirm directly via DataServer status
                        val activeLink = link()
                        if (activeLink != null) {
                            repeat(3) { pollIdx ->
                                val snap = queryServerStatus(
                                    host = activeLink.desktopHost.ifBlank { "127.0.0.1" },
                                    port = negotiatedAccept.dataPort,
                                    certSha256 = activeLink.certSha256,
                                    transferId = transferId,
                                    token = negotiatedAccept.token,
                                )
                                if (snap != null) {
                                    when {
                                        snap.completed -> {
                                            doneResponded = true
                                            isDoneConfirmed = true
                                            return@repeat
                                        }
                                        snap.status == "cancelled" -> throw CancelledTransferException()
                                        snap.status == "failed" -> {
                                            throw NonRetryableTransferException(
                                                true,
                                                snap.error ?: "Computer reported transfer failure",
                                            )
                                        }
                                    }
                                }
                                if (!doneResponded && pollIdx < 2) {
                                    Thread.sleep(1500)
                                }
                            }
                        }
                    }

                    if (!doneResponded) {
                        throw IOException("timeout waiting for computer completion confirmation")
                    }

                    val completedRecord = record.copy(status = TransferStatus.COMPLETED, sha256 = finalSha256)
                    if (!coordinator.transition(transferId, TransferPhase.COMPLETED, sha256 = finalSha256)) {
                        return@forEachIndexed
                    }

                    notifications.showComplete(transferId, meta.name, actualSize, uri, meta.mimeType, isSending = true)
                    onComplete?.invoke(completedRecord)
                } catch (_: CancelledTransferException) {
                    notifications.dismiss(transferId)
                } catch (e: Exception) {
                    if (cancelledTransfers[transferId] == true || coordinator.isCompleted(transferId)) {
                        if (cancelledTransfers[transferId] == true) notifications.dismiss(transferId)
                        return@forEachIndexed
                    }
                    Log.e("CoudropSender", "Transfer failed for $uri", e)
                    pendingAccepts.remove(transferId)
                    pendingDone.remove(transferId)
                    notifications.dismiss(transferId)
                    val errReason = when {
                        e is NonRetryableTransferException -> e.message ?: "upload_error"
                        e is java.net.SocketTimeoutException -> "timeout: Wi-Fi connection timed out"
                        e is IOException -> "network_error: ${e.message ?: "connection interrupted"}"
                        else -> "upload_error: ${e.message ?: "unknown"}"
                    }
                    coordinator.transition(transferId, TransferPhase.FAILED, reason = errReason)
                    onError?.invoke(transferId, errReason)
                    val fromPeer = (e as? NonRetryableTransferException)?.fromPeer == true
                    if (!fromPeer) {
                        emitReject(transferId, errReason)
                    }
                } finally {
                    activeConnections.remove(transferId)
                    activeTransfers.remove(transferId)
                    pausedTransfers.remove(transferId)
                    cancelledTransfers.remove(transferId)
                    remoteResumeOffsets.remove(transferId)
                }
            }
        }
    }

    private fun uploadV2WithResume(
        uri: Uri,
        transferId: String,
        acceptMsg: ServerMsg.DropAccept,
        meta: SendMetadata,
        record: CoudropRecord,
        onProgress: ((record: CoudropRecord, progress: Float, speedMBps: Double) -> Unit)?,
    ): String {
        val port = acceptMsg.dataPort
        val token = acceptMsg.token
        val actualSize = meta.size
        var nextOffset = acceptMsg.offset.coerceAtLeast(0L)
        var attemptIndex = 0
        var errorAttempts = 0

        while (true) {
            waitWhilePaused(transferId)
            remoteResumeOffsets.remove(transferId)?.let { hintedOffset ->
                val boundedHint = if (actualSize > 0L) hintedOffset.coerceIn(0L, actualSize) else hintedOffset.coerceAtLeast(0L)
                if (boundedHint > nextOffset) {
                    nextOffset = boundedHint
                }
            }

            val activeLink = awaitActiveLink(transferId)
                ?: throw IOException("connection interrupted while device slept")
            val host = activeLink.desktopHost.ifBlank { "127.0.0.1" }
            val safeHost = formatUrlHost(host)
            val certSha256 = activeLink.certSha256
            val useTls = certSha256.isNotBlank()
            val scheme = if (useTls) "https" else "http"

            if (attemptIndex > 0) {
                val snap = queryServerStatus(host, port, certSha256, transferId, token)
                if (snap != null) {
                    if (snap.status == "cancelled") throw CancelledTransferException()
                    if (snap.status == "failed") {
                        throw NonRetryableTransferException(true, snap.error ?: "Computer reported upload failure")
                    }
                    if (snap.completed) {
                        val localHash = computeUriSha256(uri)
                        if (snap.sha256 != null && !snap.sha256.equals(localHash, ignoreCase = true)) {
                            throw NonRetryableTransferException(false, "checksum_mismatch")
                        }
                        return localHash
                    }
                    nextOffset = if (actualSize > 0L) snap.offset.coerceIn(0L, actualSize) else snap.offset
                }
            }

            if (actualSize > 0L && nextOffset >= actualSize) {
                return computeUriSha256(uri)
            }

            coordinator.transition(
                transferId,
                if (attemptIndex == 0) TransferPhase.TRANSFERRING else TransferPhase.RESUMING,
            )

            val url = URL("$scheme://$safeHost:$port/coudrop/v2/upload/$transferId")
            var conn: HttpURLConnection? = null
            var inStream: InputStream? = null
            var outStream: BufferedOutputStream? = null

            try {
                val digest = MessageDigest.getInstance("SHA-256")
                inStream = openStreamAtOffsetWithDigest(uri, nextOffset, digest)

                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doOutput = true
                    connectTimeout = 15000
                    readTimeout = 120000
                    setRequestProperty("X-Coudrop-Token", token)
                    if (nextOffset > 0L) {
                        setRequestProperty("X-Coudrop-Offset", nextOffset.toString())
                    }
                    setRequestProperty("Connection", "close")
                    val bytesToSend = if (actualSize > nextOffset) actualSize - nextOffset else 0L
                    if (bytesToSend > 0) {
                        setFixedLengthStreamingMode(bytesToSend)
                    } else if (actualSize == 0L) {
                        setFixedLengthStreamingMode(0L)
                    } else {
                        setChunkedStreamingMode(512 * 1024)
                    }
                }
                activeConnections[transferId] = conn

                if (conn is HttpsURLConnection && useTls) {
                    val sslCtx = SSLContext.getInstance("TLS").apply {
                        init(null, arrayOf(PinnedTrustManager(certSha256)), SecureRandom())
                    }
                    conn.sslSocketFactory = sslCtx.socketFactory
                    conn.hostnameVerifier = HostnameVerifier { hostname, _ ->
                        hostname == host || hostname == "127.0.0.1" || hostname == "localhost"
                    }
                }

                val buffer = ByteArray(512 * 1024)
                var bytesTransferred = nextOffset
                var lastNotifyTime = System.currentTimeMillis()
                var lastNotifyBytes = bytesTransferred

                coordinator.transition(transferId, TransferPhase.TRANSFERRING)
                outStream = BufferedOutputStream(conn.outputStream, 512 * 1024)

                while (activeTransfers[transferId] == true && cancelledTransfers[transferId] != true && !coordinator.isTerminal(transferId)) {
                    waitWhilePaused(transferId)

                    val read = inStream.read(buffer)
                    if (read == -1) break
                    outStream.write(buffer, 0, read)
                    digest.update(buffer, 0, read)
                    bytesTransferred += read

                    val now = System.currentTimeMillis()
                    val elapsed = now - lastNotifyTime
                    if (elapsed >= 250) {
                        val isP = pausedTransfers[transferId] == true
                        val speedMBps = if (elapsed > 0 && !isP) {
                            ((bytesTransferred - lastNotifyBytes) / (1024.0 * 1024.0)) / (elapsed / 1000.0)
                        } else {
                            0.0
                        }
                        val prog = if (actualSize > 0) (bytesTransferred.toFloat() / actualSize).coerceIn(0f, 0.99f) else 0f
                        coordinator.updateProgress(transferId, bytesTransferred, prog)
                        notifications.showProgress(transferId, meta.name, bytesTransferred, actualSize, isSending = true)
                        onProgress?.invoke(record, prog, speedMBps)
                        lastNotifyTime = now
                        lastNotifyBytes = bytesTransferred
                    }
                }

                if (cancelledTransfers[transferId] == true || coordinator.isTerminal(transferId)) {
                    throw CancelledTransferException()
                }

                outStream.flush()
                outStream.close()
                outStream = null

                val respCode = conn.responseCode
                if (respCode == 403 || respCode == 404) {
                    throw NonRetryableTransferException(true, "Computer returned HTTP $respCode for binary upload")
                }
                if (respCode == 409) {
                    val errHdr = conn.getHeaderField("X-Coudrop-Error").orEmpty()
                    if (errHdr == "transfer_cancelled") {
                        throw CancelledTransferException()
                    }
                    throw IOException("upload_conflict_retry:$errHdr")
                }
                if (respCode == 416) {
                    val committedHdr = conn.getHeaderField("X-Coudrop-Committed-Offset")?.toLongOrNull()
                    if (committedHdr != null) nextOffset = committedHdr
                    throw IOException("offset_mismatch_retry")
                }
                if (respCode !in 200..299) {
                    throw IOException("Computer returned HTTP $respCode for binary upload")
                }

                val localSha256 = digest.digest().joinToString("") { "%02x".format(it) }
                val serverSha256 = conn.getHeaderField("X-Coudrop-Sha256").orEmpty()
                if (serverSha256.isNotBlank() && !serverSha256.equals(localSha256, ignoreCase = true)) {
                    throw NonRetryableTransferException(false, "checksum_mismatch")
                }
                return localSha256
            } catch (e: CancelledTransferException) {
                throw e
            } catch (e: NonRetryableTransferException) {
                throw e
            } catch (e: Exception) {
                if (cancelledTransfers[transferId] == true || coordinator.isTerminal(transferId)) {
                    throw CancelledTransferException()
                }
                attemptIndex++
                if (pausedTransfers[transferId] == true) {
                    // Socket closed cleanly while transfer was paused by user/OS: wait for resume without consuming retry budget
                    continue
                }
                errorAttempts++
                if (errorAttempts >= MAX_RESUME_ATTEMPTS) {
                    throw e
                }
                val backoffMs = minOf(10_000L, 1_000L shl minOf(errorAttempts - 1, 3))
                val steps = (backoffMs / 100L).toInt().coerceAtLeast(1)
                repeat(steps) {
                    if (cancelledTransfers[transferId] == true || coordinator.isTerminal(transferId)) {
                        throw CancelledTransferException()
                    }
                    try {
                        Thread.sleep(100)
                    } catch (_: InterruptedException) {
                        throw CancelledTransferException()
                    }
                }
            } finally {
                runCatching { outStream?.close() }
                runCatching { inStream?.close() }
                runCatching { conn?.disconnect() }
                activeConnections.remove(transferId)
            }
        }
    }

    private fun uploadV1(
        uri: Uri,
        transferId: String,
        meta: SendMetadata,
        record: CoudropRecord,
        onProgress: ((record: CoudropRecord, progress: Float, speedMBps: Double) -> Unit)?,
    ): String {
        val stream = context.contentResolver.openInputStream(uri)
            ?: throw NonRetryableTransferException(false, "Cannot open input stream for $uri")
        return stream.use { inp ->
            val currentLink = awaitActiveLink(transferId)
                ?: throw IOException("No active connection to computer")
            coordinator.transition(transferId, TransferPhase.TRANSFERRING)
            val actualSize = meta.size
            val digest = MessageDigest.getInstance("SHA-256")
            val buffer = ByteArray(32 * 1024)
            var bytesRead = 0
            var bytesTransferred = 0L
            var chunkIndex = 0
            val totalChunks = if (actualSize > 0) Math.ceil(actualSize.toDouble() / buffer.size).toInt().coerceAtLeast(1) else 1
            val startTime = System.currentTimeMillis()

            while (activeTransfers[transferId] == true && cancelledTransfers[transferId] != true && inp.read(buffer).also { bytesRead = it } != -1) {
                waitWhilePaused(transferId)
                digest.update(buffer, 0, bytesRead)
                val base64Data = Base64.encodeToString(buffer, 0, bytesRead, Base64.NO_WRAP)
                if (!currentLink.dropChunk(
                        transferId = transferId,
                        index = chunkIndex,
                        total = totalChunks,
                        data = base64Data,
                    )
                ) {
                    throw IOException("Chunk queue failed")
                }

                bytesTransferred += bytesRead
                chunkIndex++

                val elapsedSec = (System.currentTimeMillis() - startTime) / 1000.0
                val speedMBps = if (elapsedSec > 0.05 && pausedTransfers[transferId] != true) (bytesTransferred / (1024.0 * 1024.0)) / elapsedSec else 0.0
                val prog = if (actualSize > 0) (bytesTransferred.toFloat() / actualSize).coerceIn(0f, 0.99f) else 0f

                coordinator.updateProgress(transferId, bytesTransferred, prog)
                notifications.showProgress(transferId, meta.name, bytesTransferred, actualSize, isSending = true)
                onProgress?.invoke(record, prog, speedMBps)
            }
            if (cancelledTransfers[transferId] == true || coordinator.isTerminal(transferId)) {
                throw CancelledTransferException()
            }
            digest.digest().joinToString("") { "%02x".format(it) }
        }
    }

    fun onAccept(accept: ServerMsg.DropAccept) {
        pendingAccepts[accept.transferId]?.invoke(true, "", accept)
    }

    fun onAccept(transferId: String) {
        pendingAccepts[transferId]?.invoke(true, "", null)
    }

    fun onReject(transferId: String, reason: String) {
        if (coordinator.isCompleted(transferId)) return
        pendingAccepts[transferId]?.invoke(false, reason, null)
        pendingDone[transferId]?.invoke(false, reason)
        activeTransfers.remove(transferId)
    }

    fun onDone(transferId: String, sha256: String) {
        pendingDone[transferId]?.invoke(true, sha256)
    }

    fun pause(transferId: String) {
        pausedTransfers[transferId] = true
    }

    fun resume(transferId: String) {
        pausedTransfers.remove(transferId)
    }

    fun onRemoteResume(transferId: String, offset: Long) {
        if (offset > 0L) {
            remoteResumeOffsets[transferId] = offset
        }
        pausedTransfers.remove(transferId)
    }

    fun cancel(transferId: String) {
        val entry = coordinator.get(transferId)
        if (entry?.phase == TransferPhase.COMPLETED) return
        coordinator.transition(transferId, TransferPhase.CANCELLED, reason = "user_cancelled")
        cancelledTransfers[transferId] = true
        activeTransfers.remove(transferId)
        pausedTransfers.remove(transferId)
        remoteResumeOffsets.remove(transferId)
        pendingAccepts.remove(transferId)
        pendingDone.remove(transferId)
        disconnectAsync(activeConnections.remove(transferId))
        notifications.dismiss(transferId)
        emitCancel(transferId, "user_cancelled")
    }

    fun onRemoteCancel(transferId: String, reason: String) {
        if (coordinator.isCompleted(transferId)) return
        coordinator.transition(transferId, TransferPhase.CANCELLED, reason = reason)
        cancelledTransfers[transferId] = true
        activeTransfers.remove(transferId)
        pausedTransfers.remove(transferId)
        remoteResumeOffsets.remove(transferId)
        pendingAccepts.remove(transferId)
        pendingDone.remove(transferId)
        disconnectAsync(activeConnections.remove(transferId))
        notifications.dismiss(transferId)
    }

    private fun disconnectAsync(conn: HttpURLConnection?) {
        if (conn == null) return
        disconnectExecutor.execute {
            runCatching { conn.disconnect() }
        }
    }

    companion object {
        private const val MAX_RESUME_ATTEMPTS = 8

        internal fun formatUrlHost(host: String): String =
            if (host.contains(":") && !host.startsWith("[")) "[$host]" else host

        internal fun advanceStreamWithDigest(
            stream: InputStream,
            offset: Long,
            digest: MessageDigest,
        ) {
            val preBuf = ByteArray(256 * 1024)
            var readSoFar = 0L
            while (readSoFar < offset) {
                val want = minOf(preBuf.size.toLong(), offset - readSoFar).toInt()
                val n = stream.read(preBuf, 0, want)
                if (n <= 0) {
                    throw IOException("Unexpected EOF while seeking to resume offset $offset (got $readSoFar)")
                }
                digest.update(preBuf, 0, n)
                readSoFar += n
            }
        }

        internal fun parseServerStatusJson(body: String): ServerStatusSnapshot? {
            return runCatching {
                val json = JSONObject(body)
                ServerStatusSnapshot(
                    status = json.optString("status", ""),
                    offset = json.optLong("offset", 0L).coerceAtLeast(0L),
                    totalBytes = json.optLong("totalBytes", 0L).coerceAtLeast(0L),
                    completed = json.optBoolean("completed", false),
                    sha256 = json.optString("sha256").takeIf { it.isNotBlank() },
                    error = json.optString("error").takeIf { it.isNotBlank() },
                )
            }.getOrNull()
        }
    }
}
