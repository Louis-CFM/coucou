package com.coucou.android.drop

import com.coucou.android.link.ApprovalBook
import com.coucou.android.link.ClientMsg
import com.coucou.android.link.DesktopLink
import com.coucou.android.link.ServerMsg
import com.coucou.android.link.Wire
import com.coucou.android.ui.coudrop.HistoryMetaState
import com.coucou.android.ui.coudrop.historyMetaState
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileNotFoundException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import javax.net.ssl.SSLPeerUnverifiedException
import kotlin.io.path.createTempDirectory

class CoudropReliabilityTest {
    private fun entry(
        id: String,
        owner: TransferOwner = TransferOwner.RECEIVER,
        direction: TransferDirection = TransferDirection.INCOMING,
        phase: TransferPhase = TransferPhase.INITIALIZING,
        sourceKey: String = "",
    ) = TransferEntry(
        id = id,
        direction = direction,
        owner = owner,
        name = "1795597665002730.mp4",
        size = 102_400_000L,
        phase = phase,
        sourceKey = sourceKey,
    )

    @Test
    fun stateMachineEnforcesValidLifecycleAndTerminalImmutability() {
        val coord = TransferCoordinator()
        assertNull(coord.registerIfAbsent(entry("tx_1", phase = TransferPhase.QUEUED)))

        assertTrue(coord.transition("tx_1", TransferPhase.INITIALIZING))
        assertTrue(coord.transition("tx_1", TransferPhase.CONNECTING))
        assertTrue(coord.transition("tx_1", TransferPhase.TRANSFERRING))
        assertTrue(coord.transition("tx_1", TransferPhase.PAUSED))
        assertTrue(coord.transition("tx_1", TransferPhase.RESUMING))
        assertTrue(coord.transition("tx_1", TransferPhase.TRANSFERRING))
        assertTrue(coord.transition("tx_1", TransferPhase.VERIFYING))
        assertTrue(coord.transition("tx_1", TransferPhase.COMPLETED, sha256 = "deadbeef"))

        // Completed is immutable against late cancel, reject, or rewind
        assertFalse(coord.transition("tx_1", TransferPhase.CANCELLED, reason = "sleep_disconnect"))
        assertFalse(coord.transition("tx_1", TransferPhase.FAILED, reason = "socket_timeout"))
        assertFalse(coord.transition("tx_1", TransferPhase.TRANSFERRING))
        assertEquals(TransferPhase.COMPLETED, coord.get("tx_1")?.phase)
        assertEquals("deadbeef", coord.get("tx_1")?.sha256)

        // Cancelled is immutable against late completion
        assertNull(coord.registerIfAbsent(entry("tx_2", phase = TransferPhase.TRANSFERRING)))
        assertTrue(coord.transition("tx_2", TransferPhase.CANCELLED, reason = "user_cancelled"))
        assertFalse(coord.transition("tx_2", TransferPhase.COMPLETED, sha256 = "cafe"))
        assertEquals(TransferPhase.CANCELLED, coord.get("tx_2")?.phase)

        // Failed is immutable against late completion
        assertNull(coord.registerIfAbsent(entry("tx_3", phase = TransferPhase.TRANSFERRING)))
        assertTrue(coord.transition("tx_3", TransferPhase.FAILED, reason = "io_error"))
        assertFalse(coord.transition("tx_3", TransferPhase.COMPLETED))
        assertEquals(TransferPhase.FAILED, coord.get("tx_3")?.phase)
    }

    @Test
    fun duplicateOfferAndSourceUriAreRejectedIdempotently() {
        val coord = TransferCoordinator()
        assertNull(coord.registerIfAbsent(entry("offer_1", phase = TransferPhase.TRANSFERRING)))
        val duplicate = coord.registerIfAbsent(entry("offer_1", phase = TransferPhase.INITIALIZING))
        assertNotNull(duplicate)
        assertEquals(TransferPhase.TRANSFERRING, duplicate?.phase)
        assertEquals(1, coord.activeCount())

        // Duplicate source URI within active transfer or short debounce window is blocked
        val uriKey = "content://media/external/video/media/991"
        assertNull(
            coord.registerIfAbsent(
                entry(
                    id = "send_1",
                    owner = TransferOwner.SENDER,
                    direction = TransferDirection.OUTGOING,
                    phase = TransferPhase.TRANSFERRING,
                    sourceKey = uriKey,
                ),
            ),
        )
        assertTrue(coord.isDuplicateActiveSource(uriKey, nowMs = System.currentTimeMillis()))

        // Once terminal AND outside 1.5s double-tap window, intentional resend succeeds
        assertTrue(coord.transition("send_1", TransferPhase.COMPLETED, sha256 = "1234"))
        assertFalse(coord.isDuplicateActiveSource(uriKey, nowMs = System.currentTimeMillis() + 5_000L))
    }

    @Test
    fun monotonicProgressNeverUnpausesOrOverflowsBeforeCompletion() {
        val coord = TransferCoordinator()
        coord.registerIfAbsent(entry("prog_1", phase = TransferPhase.TRANSFERRING))
        val p1 = coord.updateProgress("prog_1", 50_000_000L, 0.5f)
        assertEquals(0.5f, p1!!.progress, 0.0001f)

        // Even if full bytes arrive before verification, progress caps at 0.99f until COMPLETED
        val pMax = coord.updateProgress("prog_1", 102_400_000L, 1.0f)
        assertEquals(0.99f, pMax!!.progress, 0.0001f)

        // Regressive byte tick cannot pull progress backwards
        val pRegress = coord.updateProgress("prog_1", 10_000L, 0.05f)
        assertEquals(0.99f, pRegress!!.progress, 0.0001f)
        assertEquals(102_400_000L, pRegress.bytesTransferred)

        // Pause must not be overwritten by buffered progress updates
        assertTrue(coord.transition("prog_1", TransferPhase.PAUSED))
        val whilePaused = coord.updateProgress("prog_1", 102_400_000L, 0.99f)
        assertEquals(TransferPhase.PAUSED, whilePaused?.phase)
    }

    @Test
    fun receiverTempFilesAreIsolatedPerTransferId() {
        val cacheDir = File("build/tmp/coudrop_test_cache")
        val f1 = FileTransferReceiver.tempFileFor(cacheDir, "drop_aaa111")
        val f2 = FileTransferReceiver.tempFileFor(cacheDir, "drop_bbb222")
        assertNotEquals(f1.name, f2.name)
        assertTrue(f1.name.contains("drop_aaa111"))
        assertTrue(f2.name.contains("drop_bbb222"))
    }

    @Test
    fun senderResumeHashingComputesExactFullFileSha256() {
        val payload = ByteArray(700 * 1024) { idx -> ((idx * 31 + 7) and 0xFF).toByte() }
        val expectedSha = MessageDigest.getInstance("SHA-256")
            .digest(payload)
            .joinToString("") { "%02x".format(it) }

        val resumeOffset = 311_296L
        val resumedDigest = MessageDigest.getInstance("SHA-256")
        val stream = ByteArrayInputStream(payload)
        FileTransferSender.advanceStreamWithDigest(stream, resumeOffset, resumedDigest)

        val tailBuf = ByteArray(64 * 1024)
        var n: Int
        while (stream.read(tailBuf).also { n = it } != -1) {
            resumedDigest.update(tailBuf, 0, n)
        }
        val resumedSha = resumedDigest.digest().joinToString("") { "%02x".format(it) }

        assertEquals(expectedSha, resumedSha)
    }

    @Test
    fun parseServerStatusJsonRecognizesCompletedFailedAndOffsets() {
        val inProg = FileTransferSender.parseServerStatusJson(
            """{"status":"in_progress","offset":4096,"totalBytes":10000,"completed":false,"sha256":null,"error":null}""",
        )
        assertNotNull(inProg)
        assertEquals("in_progress", inProg?.status)
        assertEquals(4096L, inProg?.offset)
        assertFalse(inProg!!.completed)
        assertNull(inProg.sha256)

        val done = FileTransferSender.parseServerStatusJson(
            """{"status":"completed","offset":10000,"totalBytes":10000,"completed":true,"sha256":"abc123","error":null}""",
        )
        assertTrue(done!!.completed)
        assertEquals("abc123", done.sha256)

        assertNull(FileTransferSender.parseServerStatusJson("not-json"))
    }

    @Test
    fun outboxQueuesTerminalAcksDuringSleepDisconnectAndFlushesOnReconnect() {
        val sentMessages = CopyOnWriteArrayList<String>()
        var online = false
        val fakeLink = object : DesktopLink {
            override val approvals = ApprovalBook(clockMs = { 0L })
            override fun start() {}
            override fun checkNow() {}
            override fun retryNow() {}
            override fun decide(fingerprint: String, allow: Boolean) = false
            override fun answer(fingerprint: String, picks: List<List<String>>) = false
            override fun getDiff(pillId: String, fileId: Long) = false
            override fun chatModels() {}
            override fun chatSend(id: String, model: String, text: String) = false
            override fun chatCancel(id: String) {}
            override fun chatReset() {}
            override val desktopHost = "127.0.0.1"
            override val certSha256 = ""
            override fun dropAccept(transferId: String) = false
            override fun dropAccept(transferId: String, protocolVersion: Int, dataPort: Int, token: String, offset: Long) = false
            override fun dropReject(transferId: String, reason: String) =
                online && sentMessages.add("reject:$transferId:$reason")
            override fun dropProgress(transferId: String, bytes: Long, total: Long) = false
            override fun dropDone(transferId: String, sha256: String) =
                online && sentMessages.add("done:$transferId:$sha256")
            override fun dropCancel(transferId: String, reason: String) =
                online && sentMessages.add("cancel:$transferId:$reason")
            override fun dropPause(transferId: String) = false
            override fun dropResume(transferId: String, offset: Long) = false
            override fun dropOffer(transferId: String, name: String, size: Long, sha256: String, mimeType: String) = false
            override fun dropOffer(transferId: String, name: String, size: Long, sha256: String, mimeType: String, protocolVersion: Int, dataPort: Int, token: String) = false
            override fun dropChunk(transferId: String, index: Int, total: Int, data: String) = false
            override fun stop() {}
        }

        val outbox = DropControlOutbox()
        // Link is down / sleeping: queueing must store messages instead of dropping them
        assertFalse(outbox.sendOrQueue("done:tx_sleep", fakeLink) { it.dropDone("tx_sleep", "hash_ok") })
        assertFalse(outbox.sendOrQueue("reject:tx_err", null) { it.dropReject("tx_err", "timeout") })
        assertEquals(2, outbox.pendingCount())
        assertTrue(sentMessages.isEmpty())

        // Phone wakes and LinkClient reconnects: flush delivers all pending terminal acks
        online = true
        val flushed = outbox.flush(fakeLink)
        assertEquals(2, flushed)
        assertEquals(0, outbox.pendingCount())
        assertTrue(sentMessages.contains("done:tx_sleep:hash_ok"))
        assertTrue(sentMessages.contains("reject:tx_err:timeout"))
    }

    @Test
    fun historyStorePreservesCompletedStatusAgainstLateCancelOrFailure() {
        val dir = createTempDirectory("coudrop_hist_test").toFile()
        try {
            val store = CoudropHistoryStore(dir)
            val rec = CoudropRecord(
                id = "tx_hist_1",
                name = "archive.zip",
                size = 500_000L,
                direction = TransferDirection.INCOMING,
                status = TransferStatus.COMPLETED,
                timestampMs = 1_700_000_000_000L,
                sha256 = "sha_verified",
            )
            store.addRecord(rec)

            // Late sleep disconnect or stale cancel must never downgrade COMPLETED record
            store.updateStatus("tx_hist_1", TransferStatus.CANCELLED)
            store.updateStatus("tx_hist_1", TransferStatus.FAILED)

            val saved = store.getRecord("tx_hist_1")
            assertNotNull(saved)
            assertEquals(TransferStatus.COMPLETED, saved?.status)
            assertEquals("sha_verified", saved?.sha256)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun ipv6AndHostnameUrlFormattingIsSafeForDataServerUrls() {
        assertEquals("192.168.1.42", FileTransferSender.formatUrlHost("192.168.1.42"))
        assertEquals("desktop.local", FileTransferSender.formatUrlHost("desktop.local"))
        assertEquals("[::1]", FileTransferSender.formatUrlHost("::1"))
        assertEquals("[fe80::1]", FileTransferSender.formatUrlHost("fe80::1"))
        assertEquals("[::1]", FileTransferSender.formatUrlHost("[::1]"))
    }

    @Test
    fun dropProtocolV2WireMessagesRoundTripExactlyForDesktopInterop() {
        val encodedOffer = JSONObject(
            Wire.encode(
                ClientMsg.DropOffer(
                    transferId = "tx_wire_1",
                    name = "clip.mp4",
                    size = 42_000_000L,
                    sha256 = "",
                    mimeType = "video/mp4",
                    protocolVersion = 2,
                    dataPort = 47822,
                    token = "tok_abc",
                ),
            ),
        )
        assertEquals("dropOffer", encodedOffer.getString("type"))
        assertEquals("tx_wire_1", encodedOffer.getString("transferId"))
        assertEquals(2, encodedOffer.getInt("protocolVersion"))
        assertEquals(47822, encodedOffer.getInt("dataPort"))
        assertEquals("tok_abc", encodedOffer.getString("token"))

        val encodedResume = JSONObject(
            Wire.encode(ClientMsg.DropResume(transferId = "tx_wire_1", origin = "android", offset = 1_048_576L)),
        )
        assertEquals("dropResume", encodedResume.getString("type"))
        assertEquals("android", encodedResume.getString("origin"))
        assertEquals(1_048_576L, encodedResume.getLong("offset"))

        val decodedAccept = Wire.decodeServer(
            """{"type":"dropAccept","transferId":"tx_wire_1","protocolVersion":2,"dataPort":47822,"token":"tok_srv","offset":2048}""",
        ) as? ServerMsg.DropAccept
        assertNotNull(decodedAccept)
        assertEquals("tx_wire_1", decodedAccept?.transferId)
        assertEquals(2, decodedAccept?.protocolVersion)
        assertEquals(47822, decodedAccept?.dataPort)
        assertEquals("tok_srv", decodedAccept?.token)
        assertEquals(2048L, decodedAccept?.offset)

        val decodedResume = Wire.decodeServer(
            """{"type":"dropResume","transferId":"tx_wire_1","origin":"windows","offset":65536}""",
        ) as? ServerMsg.DropResume
        assertNotNull(decodedResume)
        assertEquals("windows", decodedResume?.origin)
        assertEquals(65536L, decodedResume?.offset)
    }

    @Test
    fun outboxDoesNotFlushUsingNonNullDisconnectedLinkUntilConnected() {
        var linkConnected = false
        val delivered = CopyOnWriteArrayList<String>()
        val nonNullReconnectingLink = object : DesktopLink {
            override val approvals = ApprovalBook(clockMs = { 0L })
            override fun start() {}
            override fun checkNow() {}
            override fun retryNow() {}
            override fun decide(fingerprint: String, allow: Boolean) = false
            override fun answer(fingerprint: String, picks: List<List<String>>) = false
            override fun getDiff(pillId: String, fileId: Long) = false
            override fun chatModels() {}
            override fun chatSend(id: String, model: String, text: String) = false
            override fun chatCancel(id: String) {}
            override fun chatReset() {}
            override fun dropDone(transferId: String, sha256: String): Boolean {
                // Even if a link implementation accepted writes early, gating by isConnected prevents premature flush
                return delivered.add("done:$transferId:$sha256")
            }
            override fun stop() {}
        }

        val outbox = DropControlOutbox()
        val gatedLink: () -> DesktopLink? = { if (linkConnected) nonNullReconnectingLink else null }

        assertFalse(outbox.sendOrQueue("done:tx_gate", gatedLink()) { it.dropDone("tx_gate", "sha1") })
        assertEquals(1, outbox.pendingCount())
        assertEquals(0, outbox.flush(gatedLink()))
        assertTrue(delivered.isEmpty())

        linkConnected = true
        assertEquals(1, outbox.flush(gatedLink()))
        assertEquals(0, outbox.pendingCount())
        assertEquals(listOf("done:tx_gate:sha1"), delivered.toList())
    }

    @Test
    fun multiFileWireOffersPreserveDistinctIdsAndBatchMetadata() {
        val names = listOf("document.pdf", "image.png", "video.mp4", "archive.zip", "notes.txt")
        val sizes = listOf(1024L, 0L, 4_194_304L, 256_000L, 42L)
        val batchId = "batch_android_5"

        val encodedOffers = names.mapIndexed { idx, name ->
            JSONObject(
                Wire.encode(
                    ClientMsg.DropOffer(
                        transferId = "drop_tx_${idx + 1}",
                        name = name,
                        size = sizes[idx],
                        sha256 = "",
                        mimeType = "application/octet-stream",
                        protocolVersion = 2,
                        dataPort = 47822,
                        token = "tok_$idx",
                        batchId = batchId,
                        batchIndex = idx + 1,
                        batchTotal = names.size,
                    ),
                ),
            )
        }

        assertEquals(5, encodedOffers.size)
        val seenIds = encodedOffers.map { it.getString("transferId") }.toSet()
        assertEquals(5, seenIds.size)
        encodedOffers.forEachIndexed { idx, obj ->
            assertEquals(names[idx], obj.getString("name"))
            assertEquals(sizes[idx], obj.getLong("size"))
            assertEquals(batchId, obj.getString("batchId"))
            assertEquals(idx + 1, obj.getInt("batchIndex"))
            assertEquals(5, obj.getInt("batchTotal"))

            val serverDecoded = Wire.decodeServer(obj.toString()) as? ServerMsg.DropOffer
            assertNotNull(serverDecoded)
            assertEquals("drop_tx_${idx + 1}", serverDecoded?.transferId)
            assertEquals(batchId, serverDecoded?.batchId)
            assertEquals(idx + 1, serverDecoded?.batchIndex)
            assertEquals(5, serverDecoded?.batchTotal)
        }
    }

    @Test
    fun coordinatorPreRegistersQueuedBatchAndIsolatesSingleCancelOrFailure() {
        val coord = TransferCoordinator()
        val ids = (1..25).map { "batch_tx_$it" }

        // Pre-register all 25 items as QUEUED upfront
        ids.forEachIndexed { idx, id ->
            val prev = coord.registerIfAbsent(
                TransferEntry(
                    id = id,
                    direction = TransferDirection.OUTGOING,
                    owner = TransferOwner.SENDER,
                    name = if (idx == 0) "photo.jpg" else if (idx == 1) "photo.jpg" else "item_$idx.dat",
                    size = if (idx == 4) 0L else (idx + 1) * 1024L,
                    phase = TransferPhase.QUEUED,
                    sourceKey = "content://media/external/file/$idx",
                ),
            )
            assertNull("Each queued batch file must register cleanly ($id)", prev)
        }

        // Duplicate submission of one active URI blocked, while different URIs stay unblocked
        assertTrue(coord.isDuplicateActiveSource("content://media/external/file/0"))
        assertFalse(coord.isDuplicateActiveSource("content://media/external/file/999"))

        // Cancel item 2 while queued, fail item 3, complete all remaining items
        assertTrue(coord.transition(ids[1], TransferPhase.CANCELLED, reason = "user_cancelled"))
        assertTrue(coord.transition(ids[2], TransferPhase.INITIALIZING))
        assertTrue(coord.transition(ids[2], TransferPhase.FAILED, reason = "insufficient_storage"))

        ids.forEachIndexed { idx, id ->
            if (idx == 1 || idx == 2) return@forEachIndexed
            assertTrue(coord.transition(id, TransferPhase.INITIALIZING))
            assertTrue(coord.transition(id, TransferPhase.CONNECTING))
            assertTrue(coord.transition(id, TransferPhase.TRANSFERRING))
            assertTrue(coord.transition(id, TransferPhase.VERIFYING))
            assertTrue(coord.transition(id, TransferPhase.COMPLETED, sha256 = "sha_$idx"))
        }

        assertEquals(TransferPhase.CANCELLED, coord.get(ids[1])?.phase)
        assertEquals(TransferPhase.FAILED, coord.get(ids[2])?.phase)
        for (idx in ids.indices) {
            if (idx != 1 && idx != 2) {
                assertEquals(TransferPhase.COMPLETED, coord.get(ids[idx])?.phase)
                assertTrue(coord.isCompleted(ids[idx]))
            }
        }
        // After terminal completion, the exact same URI can be resent in a consecutive batch
        Thread.sleep(5)
        assertFalse(coord.isDuplicateActiveSource("content://media/external/file/0", nowMs = System.currentTimeMillis() + 5_000L))
    }

    @Test
    fun dropOutboxAndHistoryPreserveAllFilesAcrossFiveAndTwentyFiveItemBatches() {
        val dir = createTempDirectory("coudrop_mf_hist").toFile()
        try {
            val store = CoudropHistoryStore(dir)
            val names = List(25) { i ->
                when (i % 5) {
                    0 -> "document.pdf"
                    1 -> "image.png"
                    2 -> "video.mp4"
                    3 -> "archive.zip"
                    else -> "notes.txt"
                }
            }
            names.forEachIndexed { idx, fname ->
                store.addRecord(
                    CoudropRecord(
                        id = "mf_hist_$idx",
                        name = fname,
                        size = if (idx == 4) 0L else (idx + 1) * 512L,
                        direction = TransferDirection.OUTGOING,
                        status = TransferStatus.COMPLETED,
                        timestampMs = 1_700_000_000_000L + idx,
                        sha256 = "sha256_$idx",
                    ),
                )
            }

            val saved = store.getHistory()
            assertEquals(25, saved.size)
            val uniqueSavedIds = saved.map { it.id }.toSet()
            assertEquals(25, uniqueSavedIds.size)

            // Outbox delivers all 5 control acknowledgements in submission order
            val delivered = CopyOnWriteArrayList<String>()
            val mockLink = object : DesktopLink {
                override val approvals = ApprovalBook(clockMs = { 0L })
                override fun start() {}
                override fun checkNow() {}
                override fun retryNow() {}
                override fun decide(fingerprint: String, allow: Boolean) = false
                override fun answer(fingerprint: String, picks: List<List<String>>) = false
                override fun getDiff(pillId: String, fileId: Long) = false
                override fun chatModels() {}
                override fun chatSend(id: String, model: String, text: String) = false
                override fun chatCancel(id: String) {}
                override fun chatReset() {}
                override fun dropDone(transferId: String, sha256: String): Boolean =
                    delivered.add("$transferId:$sha256")
                override fun stop() {}
            }

            val outbox = DropControlOutbox()
            for (i in 1..5) {
                assertFalse(outbox.sendOrQueue("done:tx_$i", null) { it.dropDone("tx_$i", "h_$i") })
            }
            assertEquals(5, outbox.pendingCount())
            assertEquals(5, outbox.flush(mockLink))
            assertEquals(0, outbox.pendingCount())
            assertEquals(listOf("tx_1:h_1", "tx_2:h_2", "tx_3:h_3", "tx_4:h_4", "tx_5:h_5"), delivered.toList())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun historyRowDistinguishesCancelledFromFailedAcrossBothDirections() {
        assertEquals(HistoryMetaState.CANCELLED, historyMetaState(TransferStatus.CANCELLED, TransferDirection.OUTGOING))
        assertEquals(HistoryMetaState.CANCELLED, historyMetaState(TransferStatus.CANCELLED, TransferDirection.INCOMING))
        assertEquals(HistoryMetaState.FAILED, historyMetaState(TransferStatus.FAILED, TransferDirection.OUTGOING))
        assertEquals(HistoryMetaState.FAILED, historyMetaState(TransferStatus.FAILED, TransferDirection.INCOMING))
        assertEquals(HistoryMetaState.SENT, historyMetaState(TransferStatus.COMPLETED, TransferDirection.OUTGOING))
        assertEquals(HistoryMetaState.RECEIVED, historyMetaState(TransferStatus.COMPLETED, TransferDirection.INCOMING))

        val dir = createTempDirectory("coudrop_hist_cancel_state").toFile()
        try {
            val store = CoudropHistoryStore(dir)
            store.addRecord(
                CoudropRecord(
                    id = "tx_cancel",
                    name = "cancelled.bin",
                    size = 1024L,
                    direction = TransferDirection.OUTGOING,
                    status = TransferStatus.CANCELLED,
                    timestampMs = 1_700_000_000_001L,
                ),
            )
            store.addRecord(
                CoudropRecord(
                    id = "tx_fail",
                    name = "failed.bin",
                    size = 1024L,
                    direction = TransferDirection.OUTGOING,
                    status = TransferStatus.FAILED,
                    timestampMs = 1_700_000_000_002L,
                ),
            )
            val saved = store.getHistory().associateBy { it.id }
            assertEquals(TransferStatus.CANCELLED, saved["tx_cancel"]?.status)
            assertEquals(TransferStatus.FAILED, saved["tx_fail"]?.status)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun errorClassifierSanitizesIpsPathsAndExceptionsAndMapsTerminalStates() {
        val rawConnect = ConnectException("Failed to connect to /192.0.2.10:47822")
        val protoConnect = CoudropErrors.sanitizeProtocolReason(rawConnect)
        assertEquals("connection_interrupted", protoConnect)
        assertFalse(protoConnect.contains("192.0.2"))
        assertFalse(protoConnect.contains("47822"))

        val userMsg = CoudropErrors.userMessage("network_error: Failed to connect to /192.0.2.10:47822")
        assertFalse(userMsg.contains("192.0.2"))
        assertFalse(userMsg.contains("47822"))
        assertFalse(userMsg.contains("network_error"))
        assertEquals(TransferStatus.INTERRUPTED, CoudropErrors.toHistoryStatus(protoConnect))

        assertEquals("connection_timeout", CoudropErrors.sanitizeProtocolReason(SocketTimeoutException("read timed out")))
        assertEquals("certificate_validation_failed", CoudropErrors.sanitizeProtocolReason(SSLPeerUnverifiedException("pin mismatch")))
        assertEquals("permission_denied", CoudropErrors.sanitizeProtocolReason(SecurityException("EACCES denied")))
        assertEquals("invalid_file", CoudropErrors.sanitizeProtocolReason(FileNotFoundException("/data/user/0/app/cache/tmp")))

        val ackLostMsg = CoudropErrors.userMessage("unconfirmed_delivery")
        assertTrue(ackLostMsg.contains("unconfirmed", ignoreCase = true))
        assertEquals(TransferStatus.AWAITING_CONFIRMATION, CoudropErrors.toHistoryStatus("unconfirmed_delivery"))

        assertEquals(HistoryMetaState.INTERRUPTED, historyMetaState(TransferStatus.INTERRUPTED, TransferDirection.OUTGOING))
        assertEquals(HistoryMetaState.AWAITING_CONFIRMATION, historyMetaState(TransferStatus.AWAITING_CONFIRMATION, TransferDirection.OUTGOING))
        assertEquals(HistoryMetaState.CANCELLED, historyMetaState(TransferStatus.CANCELLED, TransferDirection.INCOMING))
    }

    @Test
    fun historyStorePersistsInterruptedAndUnconfirmedAndPreservesCompleted() {
        val dir = createTempDirectory("coudrop_hist_resilience").toFile()
        try {
            val store = CoudropHistoryStore(dir)
            store.addRecord(
                CoudropRecord(
                    id = "tx_int",
                    name = "big.bin",
                    size = 47_185_920L,
                    direction = TransferDirection.INCOMING,
                    status = TransferStatus.INTERRUPTED,
                    timestampMs = 1_700_000_000_010L,
                    errorCode = "interrupted",
                ),
            )
            store.addRecord(
                CoudropRecord(
                    id = "tx_unconf",
                    name = "doc.pdf",
                    size = 2048L,
                    direction = TransferDirection.OUTGOING,
                    status = TransferStatus.AWAITING_CONFIRMATION,
                    timestampMs = 1_700_000_000_020L,
                    errorCode = "unconfirmed",
                ),
            )
            store.addRecord(
                CoudropRecord(
                    id = "tx_ok",
                    name = "done.txt",
                    size = 75L,
                    direction = TransferDirection.INCOMING,
                    status = TransferStatus.COMPLETED,
                    timestampMs = 1_700_000_000_030L,
                    sha256 = "abcd",
                ),
            )
            // Late failure/interruption cannot revert an already completed record
            store.updateStatus("tx_ok", TransferStatus.INTERRUPTED, errorCode = "interrupted")
            val saved = store.getHistory().associateBy { it.id }
            assertEquals(TransferStatus.INTERRUPTED, saved["tx_int"]?.status)
            assertEquals("interrupted", saved["tx_int"]?.errorCode)
            assertEquals(TransferStatus.AWAITING_CONFIRMATION, saved["tx_unconf"]?.status)
            assertEquals("unconfirmed", saved["tx_unconf"]?.errorCode)
            assertEquals(TransferStatus.COMPLETED, saved["tx_ok"]?.status)
        } finally {
            dir.deleteRecursively()
        }
    }
}
