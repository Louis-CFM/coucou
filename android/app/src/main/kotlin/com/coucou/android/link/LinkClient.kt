package com.coucou.android.link

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.security.SecureRandom
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import javax.net.ssl.SSLContext

enum class LinkState { DISCONNECTED, CONNECTING, CONNECTED }

/** Why a link that had been working ended, as far as the phone can tell. */
enum class LostReason {
    /** Nothing came back: the read timed out or a liveness check got no answer (typical after the phone slept). */
    SILENT,
    /** The computer closed the connection (it restarted, or dropped a connection that had been silent for too long). */
    CLOSED,
    /** The network under it failed (reset, unreachable, Wi-Fi changed). */
    NETWORK,
}

interface LinkListener {
    fun onState(state: LinkState) {}
    fun onWelcome(desktopName: String, os: String) {}
    /** The optional features this computer offers right now (after the welcome). */
    fun onCaps(caps: Set<String>) {}
    fun onSessions(sessions: List<SessionInfo>) {}
    fun onApproval(request: ApprovalRequest) {}
    fun onApprovalResolved(fingerprint: String) {}
    /** A question to answer (only with the `answers` capability). It is removed by [onApprovalResolved] with the same fingerprint. */
    fun onQuestion(request: QuestionRequest) {}
    /** What Mochi wears on the computer: "auto" or an outfit (only with the `prefs` capability). */
    fun onPrefs(outfit: String) {}
    /** Aggregate room snapshot pushed by computer (only with the `room` capability). */
    fun onRoom(snapshot: RoomSnapshotMsg?) {}
    /** A part of a file's diff the phone asked for (only with the `diffs` capability). */
    fun onDiff(part: ServerMsg.Diff) {}
    /** The plan usage (only with the `usage` capability); both plans null: nothing to show any more. */
    fun onUsage(usage: UsageSnapshot) {}

    /** Last week's recap (only with the `recap` capability); null: the computer has nothing to show any more. */
    fun onRecap(recap: Recap?) {}
    /** The service cards (only with the `services` capability); an empty list: none to show any more. */
    fun onServices(cards: List<ServiceCard>) {}
    /** The relay's access key was replaced on the computer (only with the `relay` capability). */
    fun onRelayAccess(access: String) {}
    fun onError(code: String, message: String) {}
    /** A connection attempt failed before the computer answered; [consecutive] counts the failures in a row (1 for the first). */
    fun onConnectFailed(consecutive: Int) {}
    /** A link that had been working ended without the user asking for it (not for a wrong token or version: see [onError]). */
    fun onLinkLost(reason: LostReason) {}
    /** The projects a new Claude Code session can start in (only with the `launch` capability); may be empty. */
    fun onProjects(projects: List<LaunchProject>) {}
    /** The computer's answer to a `launch` this phone sent: started ([ok]) or refused with a [reason] word. */
    fun onLaunchResult(id: String, ok: Boolean, reason: String) {}
    fun onChatModels(models: List<ChatModel>) {}
    fun onChatDelta(id: String, text: String) {}
    fun onChatDone(id: String, text: String?) {}
    fun onChatError(id: String, reason: String, message: String) {}
    /** Desktop AI provider availability and selection updated. */
    fun onVoiceProviders(active: String, providers: List<com.coucou.android.core.VoiceProviderStatus>) {}
    /** Desktop AI provider availability, execution mode, and selection updated. */
    fun onVoiceProviders(active: String, providers: List<com.coucou.android.core.VoiceProviderStatus>, executionMode: String) {
        onVoiceProviders(active, providers)
    }
    /** Desktop AI provider availability, execution mode, selection, and Full PC Access policy. */
    fun onVoiceProviders(
        active: String,
        providers: List<com.coucou.android.core.VoiceProviderStatus>,
        executionMode: String,
        fullPcEnabled: Boolean,
        fullPcDuration: String,
    ) {
        onVoiceProviders(active, providers, executionMode)
    }
    /** Desktop voice execution progress or final verified result. */
    fun onVoiceTaskUpdate(update: ServerMsg.VoiceTaskUpdate) {}
    /** Parakeet transcription returned by desktop for recorded mobile audio. */
    fun onVoiceTranscriptResult(result: ServerMsg.VoiceTranscriptResult) {}

    /** Vayli Drop file transfer events */
    fun onDropOffer(offer: ServerMsg.DropOffer) {}
    fun onDropChunk(chunk: ServerMsg.DropChunk) {}
    fun onDropCancel(cancel: ServerMsg.DropCancel) {}
    fun onDropPause(transferId: String, origin: String = "windows") {}
    fun onDropResume(transferId: String, origin: String = "windows", offset: Long = 0L) {}
    fun onDropAccept(transferId: String) {}
    fun onDropAccept(accept: ServerMsg.DropAccept) { onDropAccept(accept.transferId) }
    fun onDropReject(transferId: String, reason: String) {}
    fun onDropProgress(transferId: String, bytes: Long, total: Long) {}
    fun onDropDone(transferId: String, sha256: String) {}
}

/** What the UI talks to: the real [LinkClient] or the offline [DemoLink]. */
interface DesktopLink {
    val approvals: ApprovalBook
    val desktopHost: String get() = ""
    val certSha256: String get() = ""
    fun start()
    fun stop()
    /** Try the connection again now (the network changed); the demo has nothing to retry. */
    fun retryNow() {}
    /**
     * Is the link alive right now? Connected: asks the computer for a pong and drops the connection (so it reconnects) if none
     * comes in time. Not connected: reconnects at once. Called when the screen turns on, when a network appears, and by the alarm.
     */
    fun checkNow() {}
    /** allow/deny for a pending approval; false if unknown, expired, already decided or not connected. */
    fun decide(fingerprint: String, allow: Boolean): Boolean

    /** Sends the picks for a question; false if the link is down or the computer did not offer `answers`. */
    fun answer(fingerprint: String, picks: List<List<String>>): Boolean = false

    /** Sends a wardrobe outfit/skin choice to the computer (`prefs` cap); returns false if offline or unsupported. */
    fun setOutfit(outfit: String): Boolean = false

    /** Asks for the lines of a file in a session's list; false if the link is down or the computer did not offer `diffs`. */
    fun getDiff(pillId: String, fileId: Long): Boolean = false

    /**
     * Asks the computer for a new Claude Code session in [project] (an id of the list it sent) with [prompt]; false if the link is down
     * or the computer did not offer `launch`. The answer arrives through the listener. The lock check is the caller's, before this.
     */
    fun launch(id: String, project: String, prompt: String): Boolean = false

    // Chat through the computer (docs/ANDROID_LINK.md). Not offered by the demo.
    fun chatModels() {}
    /** False if the link is down; the answer arrives through the listener. */
    fun chatSend(id: String, model: String, text: String): Boolean = false
    fun chatCancel(id: String) {}
    fun chatReset() {}
    /** Voice command execution over authenticated desktop link (`cap = voice`). */
    fun voiceProviders(): Boolean = false
    fun voiceSetProvider(provider: String): Boolean = false
    fun voiceSetMode(mode: String): Boolean = false
    fun voiceSetFullPcAccess(enabled: Boolean, durationMode: String = "session"): Boolean = false
    fun voiceRun(id: String, text: String, provider: String?, speakReply: Boolean, mode: String? = null): Boolean = false
    fun voicePause(id: String): Boolean = false
    fun voiceResume(id: String): Boolean = false
    fun voiceEmergencyStop(id: String): Boolean = false
    fun voiceSync(): Boolean = false
    fun voiceTranscribeChunks(id: String, b64Chunks: List<String>): Boolean = false
    fun voiceCancel(id: String): Boolean = false

    /** Vayli Drop file transfer commands */
    fun dropAccept(transferId: String): Boolean = false
    fun dropAccept(transferId: String, protocolVersion: Int = 1, dataPort: Int = 0, token: String = "", offset: Long = 0L): Boolean = dropAccept(transferId)
    fun dropReject(transferId: String, reason: String): Boolean = false
    fun dropProgress(transferId: String, bytes: Long, total: Long): Boolean = false
    fun dropDone(transferId: String, sha256: String): Boolean = false
    fun dropCancel(transferId: String, reason: String): Boolean = false
    fun dropPause(transferId: String): Boolean = false
    fun dropResume(transferId: String, offset: Long = 0L): Boolean = false
    fun dropOffer(transferId: String, name: String, size: Long, sha256: String, mimeType: String = "application/octet-stream"): Boolean = false
    fun dropOffer(transferId: String, name: String, size: Long, sha256: String, mimeType: String = "application/octet-stream", protocolVersion: Int = 1, dataPort: Int = 0, token: String = ""): Boolean = dropOffer(transferId, name, size, sha256, mimeType)
    fun dropOffer(transferId: String, name: String, size: Long, sha256: String, mimeType: String = "application/octet-stream", protocolVersion: Int = 1, dataPort: Int = 0, token: String = "", batchId: String = "", batchIndex: Int = 0, batchTotal: Int = 0): Boolean =
        dropOffer(transferId, name, size, sha256, mimeType, protocolVersion, dataPort, token)
    fun dropChunk(transferId: String, index: Int, total: Int, data: String): Boolean = false
}

/** Opens the (TLS) connection to the desktop. Swappable so tests can use plain sockets. */
fun interface Connector { fun connect(timeoutMs: Int): Socket }

object PinnedTls {
    private const val HANDSHAKE_TIMEOUT_MS = 10_000

    fun connector(p: PairingPayload) = Connector { timeoutMs ->
        val ctx = SSLContext.getInstance("TLS").apply {
            init(null, arrayOf(PinnedTrustManager(p.certSha256)), SecureRandom())
        }
        val raw = Socket()
        raw.connect(InetSocketAddress(p.host, p.port), timeoutMs)
        val tls = ctx.socketFactory.createSocket(raw, p.host, p.port, true) as javax.net.ssl.SSLSocket
        tls.enabledProtocols = tls.supportedProtocols.filter { it == "TLSv1.3" || it == "TLSv1.2" }.toTypedArray()
        tls.soTimeout = HANDSHAKE_TIMEOUT_MS // the TCP connect above is quick (a wrong address must fail fast); the handshake gets longer
        tls.startHandshake()
        tls
    }
}

/**
 * Background connection to one paired desktop: hello, then messages until the link drops, then
 * reconnect with backoff. Plain threads, no coroutines, no polling: the thread blocks on the
 * socket, so an idle link costs no CPU. Listener callbacks arrive on the link thread.
 */
class LinkClient(
    private val pairing: PairingPayload,
    private val deviceName: String,
    private val listener: LinkListener,
    private val connector: Connector = PinnedTls.connector(pairing),
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val readTimeoutMs: Int = 60_000,
    private val pingEveryMs: Long = 20_000,
    private val backoffMs: LongArray = longArrayOf(1_000, 2_000, 4_000, 8_000, 16_000, 30_000),
    /** The optional features asked for in the hello; empty is what an app without them sends. */
    private val caps: List<String> = Protocol.CAPABILITIES,
    /** How long the saved address gets to accept the connection before it counts as a failure (then the network is searched). */
    private val connectTimeoutMs: Int = DiscoveryPolicy.SAVED_CONNECT_TIMEOUT_MS,
    /** How long a liveness check ([checkNow]) waits for any answer before it gives the connection up. */
    private val pongWaitMs: Long = 8_000,
) : DesktopLink {
    override val approvals = ApprovalBook(clockMs)

    @Volatile private var running = false
    /** Set by an auth or version error: retrying with the same pairing can never work. */
    @Volatile private var fatal = false
    /** The computer's welcome offered `answers` on this connection. */
    @Volatile private var answersOffered = false
    /** The computer's welcome offered `prefs` on this connection. */
    @Volatile private var prefsOffered = false
    /** The computer's welcome offered `room` on this connection. */
    @Volatile private var roomOffered = false
    /** The computer's welcome offered `diffs` on this connection. */
    @Volatile private var diffsOffered = false
    /** The computer's welcome offered `usage` on this connection. */
    @Volatile private var usageOffered = false
    /** The computer's welcome offered `recap` on this connection. */
    @Volatile private var recapOffered = false
    /** The computer's welcome offered `services` on this connection. */
    @Volatile private var servicesOffered = false
    /** The computer's welcome offered `relay` on this connection. */
    @Volatile private var relayOffered = false
    /** The computer offered `launch` on this connection. */
    @Volatile private var launchOffered = false
    /** The computer's welcome offered `drop` on this connection. */
    @Volatile private var dropOffered = false
    /** The computer's welcome offered remote `voice` execution on this connection. */
    @Volatile private var voiceOffered = false
    @Volatile private var socket: Socket? = null
    /** When the last line arrived (the clock of [clockMs]); a liveness check compares it with the moment it asked. */
    @Volatile private var lastInboundMs = 0L
    /** Set when a liveness check closed the socket itself, so the loss is reported as silence, not as a network error. */
    @Volatile private var probeKilled = false
    @Volatile private var out: OutputStream? = null
    @Volatile private var thread: Thread? = null
    private val writeLock = Any()
    /** Released by [retryNow] to cut a backoff wait short (the network changed). */
    private val wake = java.util.concurrent.Semaphore(0)
    /** Android forbids network I/O on the main thread, and the UI calls decide() and stop(): writes happen here. */
    @Volatile private var writer: ExecutorService? = null

    @Synchronized override fun start() {
        if (running) return
        running = true
        fatal = false
        writer = Executors.newSingleThreadExecutor { r -> Thread(r, "coucou-link-writer").apply { isDaemon = true } }
        thread = Thread(::loop, "coucou-link").apply { isDaemon = true; start() }
    }

    @Synchronized override fun stop() {
        running = false
        val s = socket
        // Sent and closed off the caller's thread; "bye" is best effort.
        writer?.let { w ->
            runCatching { w.execute { runCatching { send(ClientMsg.Bye) }; runCatching { s?.close() } } }
            w.shutdown()
        } ?: runCatching { s?.close() }
        writer = null
        thread?.interrupt()
        thread = null
    }

    /** Try again now instead of waiting out the backoff: the network changed, or a new address was found. */
    override fun retryNow() { wake.release() }

    override fun checkNow() {
        if (!running) return
        val s = socket
        if (out == null || s == null) { wake.release(); return } // not connected: do not wait out the backoff
        val asked = clockMs()
        if (!queue(ClientMsg.Ping)) return
        // Any line that arrives after the question proves the connection works. If none does, it is half-dead
        // (the phone slept, the Wi-Fi changed): close it, and the loop reconnects.
        Thread({
            try {
                Thread.sleep(pongWaitMs)
                if (running && socket === s && lastInboundMs < asked) {
                    probeKilled = true
                    runCatching { s.close() }
                }
            } catch (_: InterruptedException) { }
        }, "coucou-link-check").apply { isDaemon = true; start() }
    }

    /** Sends allow/deny for a pending approval. False if it is unknown, expired, decided or the link is down. */
    override fun decide(fingerprint: String, allow: Boolean): Boolean {
        val w = writer
        if (out == null || w == null) return false
        val age = approvals.ageMs(fingerprint) ?: 0L
        val request = approvals.claim(fingerprint) ?: return false
        // If it cannot be sent it goes back with the time it has already used, not a fresh 120 s.
        val back = { approvals.restore(request, clockMs() - age) }
        return try {
            w.execute {
                try {
                    send(ClientMsg.Decision(request.fingerprint, allow))
                } catch (_: IOException) {
                    back() // not sent: keep it so the user can retry while it is still valid
                    listener.onError("send", "could not reach the desktop")
                }
            }
            true
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            back()
            false
        }
    }

    /** Queues a message on the writer thread (never on the caller's: it may be the main thread). */
    private fun queue(m: ClientMsg): Boolean {
        val w = writer
        if (out == null || w == null) return false
        return try {
            w.execute { try { send(m) } catch (_: IOException) { listener.onError("send", "could not reach the desktop") } }
            true
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            false
        }
    }

    override fun setOutfit(outfit: String): Boolean =
        prefsOffered && Protocol.CAP_PREFS in caps && com.coucou.android.mochi.outfit.Wardrobe.isProtocolValid(outfit) && queue(ClientMsg.SetPrefs(outfit))

    /** Asks for the lines of a file of the session list. False if the computer did not offer `diffs` or the link is down. */
    override fun getDiff(pillId: String, fileId: Long): Boolean =
        diffsOffered && Protocol.CAP_DIFFS in caps && queue(ClientMsg.GetDiff(pillId, fileId))

    override fun answer(fingerprint: String, picks: List<List<String>>): Boolean =
        answersOffered && Protocol.CAP_ANSWERS in caps && queue(ClientMsg.Answer(fingerprint, picks))

    override fun launch(id: String, project: String, prompt: String): Boolean =
        launchOffered && Protocol.CAP_LAUNCH in caps && queue(ClientMsg.Launch(id, project, prompt))

    override fun chatModels() { queue(ClientMsg.ChatModels) }
    override fun chatSend(id: String, model: String, text: String) = queue(ClientMsg.ChatSend(id, model, text))
    override fun chatCancel(id: String) { queue(ClientMsg.ChatCancel(id)) }
    override fun chatReset() { queue(ClientMsg.ChatReset) }
    override fun voiceProviders(): Boolean = voiceOffered && Protocol.CAP_VOICE in caps && queue(ClientMsg.VoiceProviders)
    override fun voiceSetProvider(provider: String): Boolean =
        voiceOffered && Protocol.CAP_VOICE in caps && queue(ClientMsg.VoiceSetProvider(provider))
    override fun voiceSetMode(mode: String): Boolean =
        voiceOffered && Protocol.CAP_VOICE in caps && queue(ClientMsg.VoiceSetMode(mode))
    override fun voiceSetFullPcAccess(enabled: Boolean, durationMode: String): Boolean =
        voiceOffered && Protocol.CAP_VOICE in caps && queue(ClientMsg.VoiceSetFullPcAccess(enabled, durationMode))
    override fun voiceRun(id: String, text: String, provider: String?, speakReply: Boolean, mode: String?): Boolean =
        voiceOffered && Protocol.CAP_VOICE in caps && queue(ClientMsg.VoiceRun(id, text, provider, speakReply, mode))
    override fun voicePause(id: String): Boolean =
        voiceOffered && Protocol.CAP_VOICE in caps && queue(ClientMsg.VoicePause(id))
    override fun voiceResume(id: String): Boolean =
        voiceOffered && Protocol.CAP_VOICE in caps && queue(ClientMsg.VoiceResume(id))
    override fun voiceEmergencyStop(id: String): Boolean =
        voiceOffered && Protocol.CAP_VOICE in caps && queue(ClientMsg.VoiceEmergencyStop(id))
    override fun voiceSync(): Boolean =
        voiceOffered && Protocol.CAP_VOICE in caps && queue(ClientMsg.VoiceSync)
    override fun voiceTranscribeChunks(id: String, b64Chunks: List<String>): Boolean {
        if (!voiceOffered || Protocol.CAP_VOICE !in caps || b64Chunks.isEmpty()) return false
        if (!queue(ClientMsg.VoiceTranscribeStart(id))) return false
        for (chunk in b64Chunks) {
            if (!queue(ClientMsg.VoiceTranscribeChunk(id, chunk))) return false
        }
        return queue(ClientMsg.VoiceTranscribeFinish(id))
    }
    override fun voiceCancel(id: String): Boolean =
        voiceOffered && Protocol.CAP_VOICE in caps && queue(ClientMsg.VoiceCancel(id))

    override val desktopHost: String get() = pairing.host
    override val certSha256: String get() = pairing.certSha256

    override fun dropAccept(transferId: String): Boolean = dropAccept(transferId, 1, 0, "", 0L)
    override fun dropAccept(transferId: String, protocolVersion: Int, dataPort: Int, token: String, offset: Long): Boolean =
        queue(ClientMsg.DropAccept(transferId, protocolVersion, dataPort, token, offset))
    override fun dropReject(transferId: String, reason: String): Boolean = queue(ClientMsg.DropReject(transferId, reason))
    override fun dropProgress(transferId: String, bytes: Long, total: Long): Boolean = queue(ClientMsg.DropProgress(transferId, bytes, total))
    override fun dropDone(transferId: String, sha256: String): Boolean = queue(ClientMsg.DropDone(transferId, sha256))
    override fun dropCancel(transferId: String, reason: String): Boolean = queue(ClientMsg.DropCancel(transferId, reason, "android"))
    override fun dropPause(transferId: String): Boolean = queue(ClientMsg.DropPause(transferId, "android"))
    override fun dropResume(transferId: String, offset: Long): Boolean = queue(ClientMsg.DropResume(transferId, "android", offset))
    override fun dropOffer(transferId: String, name: String, size: Long, sha256: String, mimeType: String): Boolean =
        dropOffer(transferId, name, size, sha256, mimeType, 1, 0, "")
    override fun dropOffer(transferId: String, name: String, size: Long, sha256: String, mimeType: String, protocolVersion: Int, dataPort: Int, token: String): Boolean =
        dropOffer(transferId, name, size, sha256, mimeType, protocolVersion, dataPort, token, "", 0, 0)
    override fun dropOffer(transferId: String, name: String, size: Long, sha256: String, mimeType: String, protocolVersion: Int, dataPort: Int, token: String, batchId: String, batchIndex: Int, batchTotal: Int): Boolean =
        queue(ClientMsg.DropOffer(transferId, name, size, sha256, mimeType, protocolVersion, dataPort, token, batchId, batchIndex, batchTotal))
    override fun dropChunk(transferId: String, index: Int, total: Int, data: String): Boolean =
        queue(ClientMsg.DropChunk(transferId, index, total, data))

    private fun send(m: ClientMsg) {
        val o = out ?: throw IOException("not connected")
        synchronized(writeLock) {
            o.write((Wire.encode(m) + "\n").toByteArray(Charsets.UTF_8))
            o.flush()
        }
    }

    private fun loop() {
        var attempt = 0
        while (running) {
            listener.onState(LinkState.CONNECTING)
            var connectedOnce = false
            var lost: LostReason? = null
            probeKilled = false
            try {
                val s = connector.connect(connectTimeoutMs)
                socket = s
                s.soTimeout = readTimeoutMs
                s.tcpNoDelay = true
                // The system's own probe of a silent connection; its default delay is long, so the real liveness
                // checks are the app's pings and checkNow(). It costs nothing and catches a connection the network dropped.
                runCatching { s.keepAlive = true }
                lastInboundMs = clockMs()
                out = s.getOutputStream()
                send(ClientMsg.Hello(Protocol.VERSION, pairing.token, deviceName, caps))
                val pinger = startPinger()
                try {
                    read(BufferedInputStream(s.getInputStream())) { connectedOnce = true }
                } finally {
                    pinger.interrupt()
                }
            } catch (e: java.net.SocketTimeoutException) {
                lost = LostReason.SILENT
            } catch (_: IOException) {
                lost = LostReason.NETWORK
            } catch (_: InterruptedException) {
                // stop() was called
            } finally {
                out = null
                answersOffered = false
                prefsOffered = false
                diffsOffered = false
                roomOffered = false
                usageOffered = false
                recapOffered = false
                servicesOffered = false
                relayOffered = false
                launchOffered = false
                dropOffered = false
                runCatching { socket?.close() }
                socket = null
                approvals.clear()
            }
            if (fatal) running = false
            if (!running) break
            // A link that had been working and ended on its own: say why (a clean end of the stream is the computer closing it).
            if (connectedOnce) listener.onLinkLost(if (probeKilled) LostReason.SILENT else lost ?: LostReason.CLOSED)
            listener.onState(LinkState.DISCONNECTED)
            if (connectedOnce) attempt = 0 else listener.onConnectFailed(attempt + 1)
            val wait = backoffMs[minOf(attempt, backoffMs.size - 1)]
            attempt++
            wake.drainPermits()
            try { wake.tryAcquire(wait, java.util.concurrent.TimeUnit.MILLISECONDS) } catch (_: InterruptedException) { break }
        }
        listener.onState(LinkState.DISCONNECTED)
    }

    private fun startPinger() = Thread({
        try {
            while (true) {
                Thread.sleep(pingEveryMs)
                send(ClientMsg.Ping)
            }
        } catch (_: Exception) {
            // interrupted or link closed: the reader notices on its own
        }
    }, "coucou-link-ping").apply { isDaemon = true; start() }

    private fun read(input: InputStream, onFirstMessage: () -> Unit) {
        var first = true
        while (running) {
            val line = readLine(input) ?: return
            lastInboundMs = clockMs()
            val msg = Wire.decodeServer(line) ?: continue
            if (first) { first = false; onFirstMessage() }
            when (msg) {
                is ServerMsg.Welcome -> {
                    if (msg.version != Protocol.VERSION) { listener.onError("version", "desktop speaks v${msg.version}"); fatal = true; return }
                    // Stored before anyone is told, so a listener that reacts to the welcome can already use what was offered.
                    answersOffered = Protocol.CAP_ANSWERS in msg.caps
                    prefsOffered = Protocol.CAP_PREFS in msg.caps
                    diffsOffered = Protocol.CAP_DIFFS in msg.caps
                    roomOffered = Protocol.CAP_ROOM in msg.caps
                    usageOffered = Protocol.CAP_USAGE in msg.caps
                    recapOffered = Protocol.CAP_RECAP in msg.caps
                    servicesOffered = Protocol.CAP_SERVICES in msg.caps
                    relayOffered = Protocol.CAP_RELAY in msg.caps
                    launchOffered = Protocol.CAP_LAUNCH in msg.caps
                    dropOffered = Protocol.CAP_DROP in msg.caps
                    voiceOffered = Protocol.CAP_VOICE in msg.caps
                    listener.onState(LinkState.CONNECTED)
                    listener.onWelcome(msg.desktopName, msg.os)
                    listener.onCaps(msg.caps)
                    // Told what it may use right away, so the Chat screen has its list when it opens.
                    if (Protocol.CAP_CHAT in msg.caps && Protocol.CAP_CHAT in caps) queue(ClientMsg.ChatModels)
                    if (voiceOffered && Protocol.CAP_VOICE in caps) {
                        queue(ClientMsg.VoiceProviders)
                        queue(ClientMsg.VoiceSync)
                    }
                }
                is ServerMsg.Sessions -> listener.onSessions(msg.sessions)
                is ServerMsg.Approval -> { approvals.add(msg.request); listener.onApproval(msg.request) }
                is ServerMsg.ApprovalResolved -> { approvals.resolve(msg.fingerprint); listener.onApprovalResolved(msg.fingerprint) }
                // Only offered to a phone that asked and was offered `answers`; ignored from a computer that did not.
                is ServerMsg.Question -> if (answersOffered && Protocol.CAP_ANSWERS in caps) listener.onQuestion(msg.request)
                // Only after the phone asked for it, and only on a connection that was offered `diffs`.
                is ServerMsg.Diff -> if (diffsOffered && Protocol.CAP_DIFFS in caps) listener.onDiff(msg)
                is ServerMsg.Services -> if (servicesOffered && Protocol.CAP_SERVICES in caps) listener.onServices(msg.cards)
                is ServerMsg.Usage -> if (usageOffered && Protocol.CAP_USAGE in caps) listener.onUsage(msg.usage)
                is ServerMsg.RecapMsg -> if (recapOffered && Protocol.CAP_RECAP in caps) listener.onRecap(msg.recap)
                // Only on a connection that was offered `relay`, and only a well-formed key.
                is ServerMsg.RelayAccess -> if (relayOffered && Protocol.CAP_RELAY in caps) listener.onRelayAccess(msg.access)
                is ServerMsg.Prefs -> if (prefsOffered && Protocol.CAP_PREFS in caps) listener.onPrefs(msg.outfit)
                is ServerMsg.Room -> if (roomOffered && Protocol.CAP_ROOM in caps) listener.onRoom(msg.snapshot)
                ServerMsg.Pong -> {}
                // Only on a connection that was offered `launch`: a computer that did not offer it cannot fill the list.
                is ServerMsg.Projects -> if (launchOffered && Protocol.CAP_LAUNCH in caps) listener.onProjects(msg.projects)
                is ServerMsg.LaunchResult -> if (launchOffered && Protocol.CAP_LAUNCH in caps) listener.onLaunchResult(msg.id, msg.ok, msg.reason)
                is ServerMsg.ChatModels -> listener.onChatModels(msg.models)
                is ServerMsg.ChatDelta -> listener.onChatDelta(msg.id, msg.text)
                is ServerMsg.ChatDone -> listener.onChatDone(msg.id, msg.text)
                is ServerMsg.ChatError -> listener.onChatError(msg.id, msg.reason, msg.message)
                is ServerMsg.VoiceProviders -> if (voiceOffered && Protocol.CAP_VOICE in caps) listener.onVoiceProviders(msg.active, msg.providers, msg.executionMode, msg.fullPcEnabled, msg.fullPcDuration)
                is ServerMsg.VoiceTaskUpdate -> if (voiceOffered && Protocol.CAP_VOICE in caps) listener.onVoiceTaskUpdate(msg)
                is ServerMsg.VoiceTranscriptResult -> if (voiceOffered && Protocol.CAP_VOICE in caps) listener.onVoiceTranscriptResult(msg)
                is ServerMsg.DropOffer -> if (dropOffered && Protocol.CAP_DROP in caps) listener.onDropOffer(msg)
                is ServerMsg.DropChunk -> if (dropOffered && Protocol.CAP_DROP in caps) listener.onDropChunk(msg)
                is ServerMsg.DropCancel -> if (dropOffered && Protocol.CAP_DROP in caps) listener.onDropCancel(msg)
                is ServerMsg.DropPause -> if (dropOffered && Protocol.CAP_DROP in caps) listener.onDropPause(msg.transferId, msg.origin)
                is ServerMsg.DropResume -> if (dropOffered && Protocol.CAP_DROP in caps) listener.onDropResume(msg.transferId, msg.origin, msg.offset)
                is ServerMsg.DropAccept -> if (dropOffered && Protocol.CAP_DROP in caps) listener.onDropAccept(msg)
                is ServerMsg.DropReject -> if (dropOffered && Protocol.CAP_DROP in caps) listener.onDropReject(msg.transferId, msg.reason)
                is ServerMsg.DropProgress -> if (dropOffered && Protocol.CAP_DROP in caps) listener.onDropProgress(msg.transferId, msg.bytes, msg.total)
                is ServerMsg.DropDone -> if (dropOffered && Protocol.CAP_DROP in caps) listener.onDropDone(msg.transferId, msg.sha256)
                is ServerMsg.Error -> { listener.onError(msg.code, msg.message); if (msg.code == "auth") { fatal = true; return } }
            }
        }
    }

    /** Reads one '\n'-terminated line; null at end of stream. Throws if a line passes the size limit. */
    private fun readLine(input: InputStream): String? {
        val buf = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b < 0) return null
            if (b == '\n'.code) return String(buf.toByteArray(), Charsets.UTF_8)
            if (buf.size() >= Protocol.MAX_LINE_BYTES) throw IOException("line too long")
            buf.write(b)
        }
    }
}
