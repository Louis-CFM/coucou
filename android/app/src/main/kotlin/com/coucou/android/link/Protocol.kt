package com.coucou.android.link

import com.coucou.android.mochi.BotState
import com.coucou.android.mochi.outfit.Wardrobe
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * Wire format of the desktop link (docs/ANDROID_LINK.md): newline-delimited JSON over TLS.
 * Pure Kotlin plus org.json, so it runs in JVM unit tests.
 */
object Protocol {
    const val VERSION = 1
    /** The desktop dismisses an approval after 115 s; the phone stops offering it at 120 s. */
    const val APPROVAL_TTL_MS = 120_000L
    /** One message never exceeds this; a longer line is a protocol error. */
    const val MAX_LINE_BYTES = 64 * 1024
    /** Optional features this app understands; the desktop offers back the ones it has switched on. */
    val CAPABILITIES = listOf("chat", "details", "answers", "prefs", "diffs", "usage", "recap", "services", "room", "relay", "drop", "launch", "voice")
    const val CAP_CHAT = "chat"
    const val CAP_VOICE = "voice"
    /** Steps, last line, project folder name and colour of each session. */
    const val CAP_DETAILS = "details"
    /** Answering the questions Claude Code asks, from the phone (each answer confirmed with the screen lock). */
    const val CAP_ANSWERS = "answers"
    /** What Mochi wears on the computer (no switch there: it is no secret). */
    const val CAP_PREFS = "prefs"
    /** Mochi's room live telemetry (coded time today, streak, CI weather, tool frames). */
    const val CAP_ROOM = "room"
    /** The files an agent changed (a list on each session) and, when asked for one, its lines. */
    const val CAP_DIFFS = "diffs"
    /** How much of the Claude and Codex plans is used, and when they reset. */
    const val CAP_USAGE = "usage"
    /** Last week's numbers (counts and the busiest agent), when the user turned it on on the computer. */
    const val CAP_RECAP = "recap"
    /** Read-only cards of the services the user ticked on the computer (Stripe, GitHub...). */
    const val CAP_SERVICES = "services"
    /** The computer's relay switch is on: it sends the new access key when the user replaces it (docs/RELAY_LINK.md). */
    const val CAP_RELAY = "relay"
    /** Vayli Drop: Zero-QR device-aware peer-to-peer file transfer over authenticated Coucou link. */
    const val CAP_DROP = "drop"
    /** Starting a Claude Code session on the computer, in one of the projects it lists (its switch must be on). */
    const val CAP_LAUNCH = "launch"
    /** The computer lists at most this many projects. */
    const val MAX_PROJECTS = 10
    /** What the computer accepts as the words for a new session; longer is refused there, so it is refused here first. */
    const val LAUNCH_MAX_TEXT = 4000
    /** A week has 10 080 minutes; no count of a week is larger than the computer's own caps. */
    const val RECAP_MAX_MINUTES = 10_080
    const val RECAP_MAX_SESSIONS = 100_000
    const val RECAP_MAX_COUNT = 10_000_000
    const val RECAP_MAX_AGENT_CHARS = 24
    const val MAX_SERVICES = 7
    const val MAX_SERVICE_ITEMS = 3
    const val MAX_SERVICE_TEXT = 80
    const val MAX_FILES = 20
    const val MAX_FILE_NAME_CHARS = 80
    /** The computer sends at most this many lines of one file, each cut at [MAX_DIFF_LINE_CHARS], in parts of at most [PART_LINES]. */
    const val MAX_DIFF_LINES = 200
    const val MAX_DIFF_LINE_CHARS = 400
    const val PART_LINES = 100
    const val MAX_DIFF_PARTS = 4
    const val MAX_QUESTIONS = 4
    const val MAX_OPTIONS = 8
    const val MAX_STEPS = 20
    const val MAX_STEP_CHARS = 200
    const val MAX_PROJECT_CHARS = 64
    /** What the desktop accepts for one chat message; longer is refused there, so it is refused here first. */
    const val CHAT_MAX_TEXT = 4000
}

/** A model the user allowed on the computer for the phone. [id] is "provider/model". */
data class ChatModel(val id: String, val provider: String, val label: String)

/** One window of a plan: whole percent used (0..100) and when it resets (epoch ms). */
data class PlanWindow(val pct: Int, val resetsAtMs: Long)

/** What the computer knows of one plan. [plan] is a short name such as "plus"; [resetCredits] Codex's free resets. */
data class PlanUsage(
    val fiveHour: PlanWindow?, val sevenDay: PlanWindow?, val resetCredits: Int? = null, val plan: String? = null, val updatedAtMs: Long = 0,
)

/** Both plans; null for one the computer does not know. */
data class UsageSnapshot(val claude: PlanUsage?, val codex: PlanUsage?)

/**
 * Last completed week as the computer counted it. [week] is the Monday that starts it (`YYYY-MM-DD`). Counts only; [topAgent] is the agent
 * used most and [project] the top project's folder name (only sent when the user also showed session details). Nothing here is a command, a
 * file name or a prompt.
 */
data class Recap(
    val week: String, val minutes: Int, val sessions: Int, val files: Int, val linesAdded: Int, val linesRemoved: Int,
    val commands: Int, val allowed: Int, val denied: Int, val topAgent: String? = null, val project: String? = null,
)

/** One tool frame in Mochi's room. */
data class RoomFrameMsg(val id: String, val value: String, val label: String, val dot: String? = null)

/** Aggregate desktop snapshot for Mochi's room (no paths, secrets, emails, or command text). */
data class RoomSnapshotMsg(
    val minutes: Int,
    val allowed: Int,
    val denied: Int,
    val streak: Int,
    val weather: String,
    val deploysToday: String,
    val connectedTools: Set<String>,
    val frames: List<RoomFrameMsg>,
)

/** One line of a service card. */
data class ServiceLine(val label: String, val detail: String)

/** What one service's pill shows: a headline, why, up to three lines. Read-only. */
data class ServiceCard(val id: String, val title: String, val headline: String, val reason: String?, val items: List<ServiceLine>)

/**
 * A project the computer offers for a new Claude Code session. [name] is a folder name, never a path; [id] is the computer's own name
 * for it (it says nothing about the path) and is all the phone ever sends back.
 */
data class LaunchProject(val id: String, val name: String)

/** A file an agent changed. [name] is a file name, never a path. */
data class FileChange(val id: Long, val name: String, val added: Int, val removed: Int, val tooLarge: Boolean = false, val isNew: Boolean = false)

/** One line of a diff: [kind] is '+', '-', ' ' (context) or '@' (a hunk starts). */
data class DiffRow(val kind: Char, val text: String)

data class SessionInfo(
    val pillId: String,
    val agent: String,
    val state: BotState,
    val statusText: String,
    val stepIndex: Int,
    val stepCount: Int,
    val updatedAtMs: Long,
    // Only with the "details" capability (the user's switch on the computer); empty or null otherwise.
    val steps: List<String> = emptyList(),
    val finalLine: String? = null,
    /** A folder name, never a path. */
    val project: String? = null,
    /** "#RRGGBB" or null. */
    val color: String? = null,
    /** Only with the "diffs" capability (the user's switch on the computer). */
    val files: List<FileChange> = emptyList(),
)

data class ApprovalRequest(
    val pillId: String,
    val fingerprint: String,
    val tool: String,
    val command: String,
    val createdAtMs: Long,
    /** The computer cut the command to fit (it sends at most 500 characters): what is shown is not all of it. Additive; absent means false. */
    val truncated: Boolean = false,
)

/** One option of a question Claude Code asked. */
data class AskedOption(val label: String, val description: String)

/** One question of an AskUserQuestion call. */
data class AskedQuestion(val question: String, val options: List<AskedOption>, val multiSelect: Boolean)

/** A question waiting for an answer (cap `answers`). */
data class QuestionRequest(val pillId: String, val fingerprint: String, val questions: List<AskedQuestion>, val createdAtMs: Long)

sealed interface ServerMsg {
    data class Welcome(val version: Int, val desktopName: String, val os: String, val caps: Set<String> = emptySet()) : ServerMsg
    data class Sessions(val sessions: List<SessionInfo>) : ServerMsg
    data class Approval(val request: ApprovalRequest) : ServerMsg
    data class ApprovalResolved(val fingerprint: String) : ServerMsg
    data class Question(val request: QuestionRequest) : ServerMsg
    /** What Mochi wears on the computer: "auto", a built-in outfit, or `skin:<id>`. */
    data class Prefs(val outfit: String) : ServerMsg
    /** Aggregate Mochi's room telemetry pushed from desktop when `room` capability is active. */
    data class Room(val snapshot: RoomSnapshotMsg) : ServerMsg
    /** The relay's access key was replaced on the computer (only with the `relay` capability). */
    data class RelayAccess(val access: String) : ServerMsg
    /** The service cards the user allowed; an empty list takes them away. */
    data class Services(val cards: List<ServiceCard>) : ServerMsg
    /** The plan usage; both null means the computer has nothing to say any more. */
    data class Usage(val usage: UsageSnapshot) : ServerMsg
    /** Last week's recap; null means the computer has nothing to show (or sent something that is not one), so the card goes. */
    data class RecapMsg(val recap: Recap?) : ServerMsg
    /** One part of a file's diff; [gone]: the computer no longer has it; [truncated]: there were more lines than it sends. */
    data class Diff(
        val pillId: String, val fileId: Long, val name: String, val added: Int, val removed: Int,
        val tooLarge: Boolean, val gone: Boolean, val truncated: Boolean, val part: Int, val parts: Int, val lines: List<DiffRow>,
    ) : ServerMsg
    data object Pong : ServerMsg
    /** The projects a new session can start in (only with the `launch` capability). */
    data class Projects(val projects: List<LaunchProject>) : ServerMsg
    /** The computer's answer to a `launch`: started, or refused with a reason word. */
    data class LaunchResult(val id: String, val ok: Boolean, val reason: String) : ServerMsg
    data class ChatModels(val models: List<ChatModel>) : ServerMsg
    /** [text] is appended to the answer being written. */
    data class ChatDelta(val id: String, val text: String) : ServerMsg
    /** [text], when present, is the full answer and replaces what was streamed. */
    data class ChatDone(val id: String, val text: String?) : ServerMsg
    /** [reason] is a fixed code (off, busy, rate, auth...); [message] a fixed sentence written by the computer. */
    data class ChatError(val id: String, val reason: String, val message: String) : ServerMsg
    /** Snapshot of desktop voice providers (`local` / `claude` / `codex`), active selection, and execution mode. */
    data class VoiceProviders(
        val active: String,
        val providers: List<com.coucou.android.core.VoiceProviderStatus>,
        val executionMode: String = "action",
        val fullPcEnabled: Boolean = false,
        val fullPcDuration: String = "session",
    ) : ServerMsg
    /** Streaming milestone or final verified result from desktop voice agent loop. */
    data class VoiceTaskUpdate(
        val id: String,
        val provider: String,
        val mode: String = "action",
        val state: String,
        val stepText: String? = null,
        val acted: Boolean = false,
        val spokenText: String? = null,
        val displayText: String? = null,
        val generatedPrompt: String? = null,
        val filesModified: List<String> = emptyList(),
        val errorReason: String? = null,
        val steps: List<String> = emptyList(),
        val planSteps: List<com.coucou.android.core.PlanStepItem> = emptyList(),
    ) : ServerMsg
    /** Parakeet transcription response from desktop for uploaded mobile WAV audio. */
    data class VoiceTranscriptResult(
        val id: String,
        val ok: Boolean,
        val text: String = "",
        val error: String? = null,
    ) : ServerMsg
    data class Error(val code: String, val message: String) : ServerMsg

    /** Vayli Drop: file offer from desktop. */
    data class DropOffer(
        val transferId: String,
        val name: String,
        val size: Long,
        val sha256: String,
        val mimeType: String = "application/octet-stream",
        val protocolVersion: Int = 1,
        val dataPort: Int = 0,
        val token: String = "",
        val batchId: String = "",
        val batchIndex: Int = 0,
        val batchTotal: Int = 0,
    ) : ServerMsg
    /** Vayli Drop: file chunk data (base64). */
    data class DropChunk(
        val transferId: String,
        val index: Int,
        val total: Int,
        val data: String,
    ) : ServerMsg
    /** Vayli Drop: cancel transfer. */
    data class DropCancel(
        val transferId: String,
        val reason: String = "cancelled",
        val origin: String = "windows",
    ) : ServerMsg
    /** Vayli Drop: pause transfer. */
    data class DropPause(
        val transferId: String,
        val origin: String = "windows",
    ) : ServerMsg
    /** Vayli Drop: resume transfer. */
    data class DropResume(
        val transferId: String,
        val origin: String = "windows",
        val offset: Long = 0L,
    ) : ServerMsg
    /** Vayli Drop: desktop accepted the phone's file offer. */
    data class DropAccept(
        val transferId: String,
        val protocolVersion: Int = 1,
        val dataPort: Int = 0,
        val token: String = "",
        val offset: Long = 0L,
    ) : ServerMsg
    /** Vayli Drop: desktop rejected the phone's file offer. */
    data class DropReject(val transferId: String, val reason: String) : ServerMsg
    /** Vayli Drop: desktop reports transfer progress. */
    data class DropProgress(val transferId: String, val bytes: Long, val total: Long) : ServerMsg
    /** Vayli Drop: desktop verified transfer with SHA-256. */
    data class DropDone(val transferId: String, val sha256: String) : ServerMsg
}

sealed interface ClientMsg {
    data class Hello(val version: Int, val token: String, val deviceName: String, val caps: List<String> = emptyList()) : ClientMsg
    /** Only allow and deny exist from the phone: no "always". */
    data class Decision(val fingerprint: String, val allow: Boolean) : ClientMsg
    data object Ping : ClientMsg
    data object Bye : ClientMsg
    /** [picks]: one list of labels per question, in order (exactly one for a single choice). */
    data class Answer(val fingerprint: String, val picks: List<List<String>>) : ClientMsg
    /** The lines of one file the session list showed (cap `diffs`). */
    data class GetDiff(val pillId: String, val fileId: Long) : ClientMsg
    data object ChatModels : ClientMsg
    data class ChatSend(val id: String, val model: String, val text: String) : ClientMsg
    data class ChatCancel(val id: String) : ClientMsg
    /** Updates Mochi's wardrobe selection on the computer (cap `prefs`). */
    data class SetPrefs(val outfit: String) : ClientMsg
    /** New chat: the computer forgets its side of the conversation and stops a running answer. */
    data object ChatReset : ClientMsg
    /** Start a Claude Code session in [project] (an id of the computer's list, never a path) with [prompt]. */
    data class Launch(val id: String, val project: String, val prompt: String) : ClientMsg
    /** Request current desktop voice providers and readiness status. */
    data object VoiceProviders : ClientMsg
    /** Switch active desktop AI provider (`local`, `claude`, `codex`). */
    data class VoiceSetProvider(val provider: String) : ClientMsg
    /** Switch desktop execution autonomy mode (`ask`, `action`, `autonomous`). */
    data class VoiceSetMode(val mode: String) : ClientMsg
    /** Request toggling Full PC Access on desktop (enabling requires desktop confirmation). */
    data class VoiceSetFullPcAccess(val enabled: Boolean, val durationMode: String = "session") : ClientMsg
    /** Execute a spoken or typed instruction on the desktop agent runtime. */
    data class VoiceRun(
        val id: String,
        val text: String,
        val provider: String?,
        val speakReply: Boolean,
        val mode: String? = null,
    ) : ClientMsg
    /** Pause active desktop execution between steps. */
    data class VoicePause(val id: String) : ClientMsg
    /** Resume paused desktop execution. */
    data class VoiceResume(val id: String) : ClientMsg
    /** Immediately abort active voice execution on desktop. */
    data class VoiceEmergencyStop(val id: String) : ClientMsg
    /** Recover current/latest desktop task snapshot across reconnects or reopen. */
    data object VoiceSync : ClientMsg
    /** Chunked WAV audio upload for Desktop local Parakeet transcription. */
    data class VoiceTranscribeStart(val id: String) : ClientMsg
    data class VoiceTranscribeChunk(val id: String, val data: String) : ClientMsg
    data class VoiceTranscribeFinish(val id: String) : ClientMsg
    /** Cancel an active remote voice task by id. */
    data class VoiceCancel(val id: String) : ClientMsg

    /** Vayli Drop: phone accepted the file offer. */
    data class DropAccept(
        val transferId: String,
        val protocolVersion: Int = 1,
        val dataPort: Int = 0,
        val token: String = "",
        val offset: Long = 0L,
    ) : ClientMsg
    /** Vayli Drop: phone rejected the file offer. */
    data class DropReject(val transferId: String, val reason: String) : ClientMsg
    /** Vayli Drop: transfer progress. */
    data class DropProgress(val transferId: String, val bytes: Long, val total: Long) : ClientMsg
    /** Vayli Drop: transfer complete and verified with SHA-256. */
    data class DropDone(val transferId: String, val sha256: String) : ClientMsg
    /** Vayli Drop: transfer cancelled by phone. */
    data class DropCancel(val transferId: String, val reason: String = "cancelled", val origin: String = "android") : ClientMsg
    /** Vayli Drop: transfer paused by phone. */
    data class DropPause(val transferId: String, val origin: String = "android") : ClientMsg
    /** Vayli Drop: transfer resumed by phone. */
    data class DropResume(val transferId: String, val origin: String = "android", val offset: Long = 0L) : ClientMsg
    /** Vayli Drop: file offer from phone to desktop. */
    data class DropOffer(
        val transferId: String,
        val name: String,
        val size: Long,
        val sha256: String,
        val mimeType: String = "application/octet-stream",
        val protocolVersion: Int = 1,
        val dataPort: Int = 0,
        val token: String = "",
        val batchId: String = "",
        val batchIndex: Int = 0,
        val batchTotal: Int = 0,
    ) : ClientMsg
    /** Vayli Drop: file chunk data (base64) from phone to desktop. */
    data class DropChunk(
        val transferId: String,
        val index: Int,
        val total: Int,
        val data: String,
    ) : ClientMsg
}

object Wire {
    fun encode(m: ClientMsg): String {
        val o = JSONObject()
        when (m) {
            is ClientMsg.Hello -> {
                o.put("type", "hello").put("v", m.version).put("token", m.token).put("device", m.deviceName)
                // Only when there is something to say: an app with no optional features sends the v1 hello unchanged.
                if (m.caps.isNotEmpty()) o.put("caps", JSONArray(m.caps))
            }
            is ClientMsg.Decision -> o.put("type", "decision").put("fingerprint", m.fingerprint)
                .put("decision", if (m.allow) "allow" else "deny")
            ClientMsg.Ping -> o.put("type", "ping")
            ClientMsg.Bye -> o.put("type", "bye")
            is ClientMsg.Answer -> o.put("type", "answer").put("fingerprint", m.fingerprint)
                .put("picks", JSONArray(m.picks.map { JSONArray(it) }))
            is ClientMsg.GetDiff -> o.put("type", "getDiff").put("pillId", m.pillId).put("fileId", m.fileId)
            is ClientMsg.SetPrefs -> o.put("type", "setPrefs").put("outfit", m.outfit)
            ClientMsg.ChatModels -> o.put("type", "chatModels")
            is ClientMsg.ChatSend -> o.put("type", "chatSend").put("id", m.id).put("model", m.model).put("text", m.text)
            is ClientMsg.ChatCancel -> o.put("type", "chatCancel").put("id", m.id)
            ClientMsg.ChatReset -> o.put("type", "chatReset")
            is ClientMsg.Launch -> o.put("type", "launch").put("id", m.id).put("project", m.project).put("prompt", m.prompt)
            ClientMsg.VoiceProviders -> o.put("type", "voiceProviders")
            is ClientMsg.VoiceSetProvider -> o.put("type", "voiceSetProvider").put("provider", m.provider)
            is ClientMsg.VoiceSetMode -> o.put("type", "voiceSetMode").put("mode", m.mode)
            is ClientMsg.VoiceSetFullPcAccess -> o.put("type", "voiceSetFullPcAccess").put("enabled", m.enabled).put("durationMode", m.durationMode)
            is ClientMsg.VoiceRun -> {
                o.put("type", "voiceRun").put("id", m.id).put("text", m.text).put("speakReply", m.speakReply)
                if (!m.provider.isNullOrBlank()) o.put("provider", m.provider)
                if (!m.mode.isNullOrBlank()) o.put("mode", m.mode)
            }
            is ClientMsg.VoicePause -> o.put("type", "voicePause").put("id", m.id)
            is ClientMsg.VoiceResume -> o.put("type", "voiceResume").put("id", m.id)
            is ClientMsg.VoiceEmergencyStop -> o.put("type", "voiceEmergencyStop").put("id", m.id)
            ClientMsg.VoiceSync -> o.put("type", "voiceSync")
            is ClientMsg.VoiceTranscribeStart -> o.put("type", "voiceTranscribeStart").put("id", m.id)
            is ClientMsg.VoiceTranscribeChunk -> o.put("type", "voiceTranscribeChunk").put("id", m.id).put("data", m.data)
            is ClientMsg.VoiceTranscribeFinish -> o.put("type", "voiceTranscribeFinish").put("id", m.id)
            is ClientMsg.VoiceCancel -> o.put("type", "voiceCancel").put("id", m.id)

            is ClientMsg.DropAccept -> {
                o.put("type", "dropAccept").put("transferId", m.transferId)
                if (m.protocolVersion > 1) {
                    o.put("protocolVersion", m.protocolVersion)
                    if (m.dataPort > 0) o.put("dataPort", m.dataPort)
                    if (m.token.isNotEmpty()) o.put("token", m.token)
                    if (m.offset > 0L) o.put("offset", m.offset)
                }
            }
            is ClientMsg.DropReject -> o.put("type", "dropReject").put("transferId", m.transferId).put("reason", m.reason)
            is ClientMsg.DropProgress -> o.put("type", "dropProgress").put("transferId", m.transferId).put("bytes", m.bytes).put("bytesReceived", m.bytes).put("total", m.total)
            is ClientMsg.DropDone -> o.put("type", "dropDone").put("transferId", m.transferId).put("sha256", m.sha256)
            is ClientMsg.DropCancel -> o.put("type", "dropCancel").put("transferId", m.transferId).put("reason", m.reason).put("origin", m.origin)
            is ClientMsg.DropPause -> o.put("type", "dropPause").put("transferId", m.transferId).put("origin", m.origin)
            is ClientMsg.DropResume -> o.put("type", "dropResume").put("transferId", m.transferId).put("origin", m.origin).put("offset", m.offset)
            is ClientMsg.DropOffer -> {
                o.put("type", "dropOffer").put("transferId", m.transferId).put("name", m.name).put("size", m.size).put("sha256", m.sha256).put("mimeType", m.mimeType)
                if (m.protocolVersion > 1) {
                    o.put("protocolVersion", m.protocolVersion)
                    if (m.dataPort > 0) o.put("dataPort", m.dataPort)
                    if (m.token.isNotEmpty()) o.put("token", m.token)
                }
                if (m.batchId.isNotEmpty()) {
                    o.put("batchId", m.batchId)
                    if (m.batchIndex > 0) o.put("batchIndex", m.batchIndex)
                    if (m.batchTotal > 0) o.put("batchTotal", m.batchTotal)
                }
            }
            is ClientMsg.DropChunk -> o.put("type", "dropChunk").put("transferId", m.transferId).put("index", m.index).put("total", m.total).put("data", m.data)
        }
        return o.toString()
    }

    /** Returns null for anything malformed or unknown: a bad line never crashes the client. */
    fun decodeServer(line: String): ServerMsg? {
        if (line.length > Protocol.MAX_LINE_BYTES) return null
        return try {
            val o = JSONObject(line)
            when (o.getString("type")) {
                "welcome" -> ServerMsg.Welcome(o.getInt("v"), o.optString("desktop", ""), o.optString("os", ""), strings(o.optJSONArray("caps")))
                "sessions" -> ServerMsg.Sessions(o.getJSONArray("sessions").objects().map(::session))
                "approval" -> ServerMsg.Approval(
                    ApprovalRequest(
                        pillId = o.getString("pillId"),
                        fingerprint = o.getString("fingerprint").also { require(isFingerprint(it)) },
                        tool = o.getString("tool"),
                        command = o.getString("command"),
                        createdAtMs = o.getLong("createdAt"),
                        truncated = o.optBoolean("truncated", false),
                    ),
                )
                "approvalResolved" -> ServerMsg.ApprovalResolved(o.getString("fingerprint"))
                "question" -> question(o)?.let { ServerMsg.Question(it) }
                // A value this build does not know is dropped rather than guessed: the phone keeps what it had.
                "diff" -> diff(o)
                "services" -> ServerMsg.Services(services(o.getJSONArray("services")))
                "recap" -> ServerMsg.RecapMsg(recap(o))
                "usage" -> ServerMsg.Usage(UsageSnapshot(plan(o.optJSONObject("claude")), plan(o.optJSONObject("codex"))))
                "prefs" -> o.optString("outfit", "").takeIf { Wardrobe.isProtocolValid(it) }?.let { ServerMsg.Prefs(it) }
                "room" -> room(o)?.let { ServerMsg.Room(it) }
                "relayAccess" -> o.optString("access", "").takeIf(RelayPairing::isSecret)?.let { ServerMsg.RelayAccess(it) }
                "pong" -> ServerMsg.Pong
                "projects" -> ServerMsg.Projects(projects(o.getJSONArray("projects")))
                "launchResult" -> ServerMsg.LaunchResult(chatId(o), o.getBoolean("ok"), oneLine(o.optString("reason", ""), 32))
                "chatModels" -> ServerMsg.ChatModels(o.getJSONArray("models").objects().mapNotNull(::chatModel))
                "chatDelta" -> ServerMsg.ChatDelta(chatId(o), o.getString("text"))
                "chatDone" -> ServerMsg.ChatDone(chatId(o), if (o.has("text")) o.getString("text") else null)
                "chatError" -> ServerMsg.ChatError(chatId(o), o.optString("reason", "internal"), o.optString("message", ""))
                "voiceProviders" -> voiceProvidersMsg(o)
                "voiceTaskUpdate" -> voiceTaskUpdateMsg(o)
                "voiceTranscriptResult" -> ServerMsg.VoiceTranscriptResult(
                    id = chatId(o),
                    ok = o.optBoolean("ok", false),
                    text = o.optString("text", "").take(Protocol.CHAT_MAX_TEXT).trim(),
                    error = o.optString("error", "").let { oneLine(it, Protocol.MAX_STEP_CHARS) }.ifBlank { null },
                )
                "error" -> ServerMsg.Error(o.optString("code", ""), o.optString("message", ""))

                "dropOffer" -> ServerMsg.DropOffer(
                    transferId = o.getString("transferId"),
                    name = o.getString("name"),
                    size = o.getLong("size"),
                    sha256 = o.optString("sha256", ""),
                    mimeType = o.optString("mimeType", "application/octet-stream"),
                    protocolVersion = o.optInt("protocolVersion", 1),
                    dataPort = o.optInt("dataPort", 0),
                    token = o.optString("token", ""),
                    batchId = o.optString("batchId", ""),
                    batchIndex = o.optInt("batchIndex", 0),
                    batchTotal = o.optInt("batchTotal", 0),
                )
                "dropChunk" -> ServerMsg.DropChunk(
                    transferId = o.getString("transferId"),
                    index = o.getInt("index"),
                    total = o.getInt("total"),
                    data = o.getString("data"),
                )
                "dropCancel" -> ServerMsg.DropCancel(
                    transferId = o.getString("transferId"),
                    reason = o.optString("reason", "cancelled"),
                    origin = o.optString("origin", "windows"),
                )
                "dropPause" -> ServerMsg.DropPause(
                    transferId = o.getString("transferId"),
                    origin = o.optString("origin", "windows"),
                )
                "dropResume" -> ServerMsg.DropResume(
                    transferId = o.getString("transferId"),
                    origin = o.optString("origin", "windows"),
                    offset = o.optLong("offset", 0L),
                )
                "dropAccept" -> ServerMsg.DropAccept(
                    transferId = o.getString("transferId"),
                    protocolVersion = o.optInt("protocolVersion", 1),
                    dataPort = o.optInt("dataPort", 0),
                    token = o.optString("token", ""),
                    offset = o.optLong("offset", 0L),
                )
                "dropReject" -> ServerMsg.DropReject(o.getString("transferId"), o.optString("reason", "rejected"))
                "dropProgress" -> ServerMsg.DropProgress(o.getString("transferId"), o.getLong("bytes"), o.getLong("total"))
                "dropDone" -> ServerMsg.DropDone(o.getString("transferId"), o.getString("sha256"))
                else -> null
            }
        } catch (_: JSONException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    private fun session(o: JSONObject) = SessionInfo(
        pillId = o.getString("pillId"),
        agent = o.optString("agent", ""),
        state = BotState.entries.firstOrNull { it.key == o.optString("state") } ?: BotState.IDLE,
        statusText = o.optString("statusText", ""),
        stepIndex = o.optInt("stepIndex", 0),
        stepCount = o.optInt("stepCount", 0),
        updatedAtMs = o.optLong("updatedAt", 0),
        steps = stringList(o.optJSONArray("steps")).take(Protocol.MAX_STEPS).map { it.take(Protocol.MAX_STEP_CHARS) },
        finalLine = o.optString("finalLine", "").take(Protocol.MAX_STEP_CHARS).ifBlank { null },
        project = folderName(o.optString("project", "")),
        color = o.optString("color", "").takeIf { isColor(it) },
        files = files(o.optJSONArray("files")),
    )

    private val SERVICE_IDS = setOf(
        "integration_stripe", "integration_github", "integration_vercel", "integration_n8n",
        "integration_resend", "integration_notion", "integration_calcom",
    )

    /** At most [Protocol.MAX_PROJECTS], each with a well-formed id (once) and a folder name; anything else is dropped. */
    private fun projects(a: JSONArray): List<LaunchProject> {
        val out = ArrayList<LaunchProject>()
        for (i in 0 until a.length()) {
            if (out.size >= Protocol.MAX_PROJECTS) break
            val o = a.optJSONObject(i) ?: continue
            val id = o.optString("id", "")
            val name = folderName(o.optString("name", "")) ?: continue
            if (!isChatId(id) || out.any { it.id == id }) continue
            out.add(LaunchProject(id, name))
        }
        return out
    }

    private fun oneLine(s: String, max: Int) = s.filter { !it.isISOControl() }.trim().take(max)

    /** Cards of the services this app knows, each cut to size; anything else is skipped. */
    private fun services(a: JSONArray): List<ServiceCard> {
        val seen = HashSet<String>()
        return (0 until a.length()).mapNotNull { i ->
            val o = a.optJSONObject(i) ?: return@mapNotNull null
            val id = o.optString("id", "")
            if (id !in SERVICE_IDS || !seen.add(id)) return@mapNotNull null
            val items = o.optJSONArray("items")?.let { arr ->
                (0 until arr.length()).mapNotNull { j ->
                    val it = arr.optJSONObject(j) ?: return@mapNotNull null
                    val label = oneLine(it.optString("label", ""), Protocol.MAX_SERVICE_TEXT)
                    if (label.isEmpty()) null else ServiceLine(label, oneLine(it.optString("detail", ""), Protocol.MAX_SERVICE_TEXT))
                }.take(Protocol.MAX_SERVICE_ITEMS)
            }.orEmpty()
            ServiceCard(
                id, oneLine(o.optString("title", ""), Protocol.MAX_SERVICE_TEXT), oneLine(o.optString("headline", ""), Protocol.MAX_SERVICE_TEXT),
                oneLine(o.optString("reason", ""), Protocol.MAX_SERVICE_TEXT).ifBlank { null }, items,
            )
        }.take(Protocol.MAX_SERVICES)
    }

    /** A whole number of [Protocol]'s range, or null when it is missing, fractional, negative or too large (then the whole recap is dropped). */
    private fun count(o: JSONObject, key: String, max: Int): Int? {
        if (!o.has(key)) return null
        val v = o.opt(key)
        val n = when (v) {
            is Int -> v.toLong()
            is Long -> v
            else -> return null
        }
        return if (n in 0..max) n.toInt() else null
    }

    private fun recapWeek(s: String): Boolean {
        if (s.length != 10 || s[4] != '-' || s[7] != '-') return false
        val digits = s.filterIndexed { i, _ -> i != 4 && i != 7 }
        if (!digits.all { it in '0'..'9' }) return false
        return s.substring(5, 7).toInt() in 1..12 && s.substring(8, 10).toInt() in 1..31
    }

    /** The recap, or null if it is empty or breaks a limit the computer keeps (so it cannot be a real one). */
    private fun recap(o: JSONObject): Recap? {
        val week = o.optString("week", "")
        if (!recapWeek(week)) return null
        val sessions = count(o, "sessions", Protocol.RECAP_MAX_SESSIONS) ?: return null
        if (sessions == 0) return null
        val big = Protocol.RECAP_MAX_COUNT
        val agent = o.optString("topAgent", "").filter { it.isLetterOrDigit() || it == ' ' || it == '-' || it == '.' || it == '_' }
            .trim().take(Protocol.RECAP_MAX_AGENT_CHARS).ifBlank { null }
        val project = o.optString("project", "").let { fileNameOf(it) }?.take(Protocol.MAX_PROJECT_CHARS)
        return Recap(
            week = week,
            minutes = count(o, "minutes", Protocol.RECAP_MAX_MINUTES) ?: return null,
            sessions = sessions,
            files = count(o, "files", big) ?: return null,
            linesAdded = count(o, "added", big) ?: return null,
            linesRemoved = count(o, "removed", big) ?: return null,
            commands = count(o, "commands", big) ?: return null,
            allowed = count(o, "allowed", big) ?: return null,
            denied = count(o, "denied", big) ?: return null,
            topAgent = agent,
            project = project,
        )
    }

    private fun window(o: JSONObject?): PlanWindow? {
        if (o == null || !o.has("pct") || !o.has("resetsAt")) return null
        val pct = o.optInt("pct", -1)
        val at = o.optLong("resetsAt", 0)
        return if (pct in 0..100 && at > 0) PlanWindow(pct, at) else null
    }

    private fun plan(o: JSONObject?): PlanUsage? {
        if (o == null) return null
        val five = window(o.optJSONObject("fiveHour"))
        val seven = window(o.optJSONObject("sevenDay"))
        if (five == null && seven == null) return null
        val name = o.optString("plan", "").filter { it.isLetterOrDigit() || it == ' ' || it == '-' }.trim().take(20).ifBlank { null }
        val credits = if (o.has("resetCredits")) o.optInt("resetCredits", -1).takeIf { it in 0..99 } else null
        return PlanUsage(five, seven, credits, name, o.optLong("updatedAt", 0).coerceAtLeast(0))
    }

    /** Files with an id and a name, as names only (even if a path were sent), at most [Protocol.MAX_FILES]. */
    private fun files(a: JSONArray?): List<FileChange> {
        if (a == null) return emptyList()
        return (0 until a.length()).mapNotNull { i ->
            val f = a.optJSONObject(i) ?: return@mapNotNull null
            if (!f.has("id")) return@mapNotNull null
            val id = f.optLong("id", -1)
            val name = fileNameOf(f.optString("name", "")) ?: return@mapNotNull null
            if (id < 0) return@mapNotNull null
            FileChange(id, name, f.optInt("added", 0).coerceAtLeast(0), f.optInt("removed", 0).coerceAtLeast(0), f.optBoolean("tooLarge", false), f.optBoolean("isNew", false))
        }.takeLast(Protocol.MAX_FILES)
    }

    private val ROOM_TOOL_IDS = setOf("stripe", "github", "vercel", "n8n", "calcom")
    private val ROOM_WEATHER_IDS = setOf("sun", "cloudy", "rain", "storm", "clear")

    private fun room(o: JSONObject): RoomSnapshotMsg? {
        val weather = o.optString("weather", "clear").takeIf { it in ROOM_WEATHER_IDS } ?: "clear"
        val minutes = o.optInt("minutes", -1).takeIf { it in 0..1440 } ?: return null
        val allowed = o.optInt("allowed", 0).coerceIn(0, 100_000)
        val denied = o.optInt("denied", 0).coerceIn(0, 100_000)
        val streak = o.optInt("streak", 0).coerceIn(0, 10_000)
        val deploysToday = oneLine(o.optString("deploysToday", "–"), 24).ifBlank { "–" }
        val connected = strings(o.optJSONArray("connectedTools")).filter { it in ROOM_TOOL_IDS }.toSet()
        val frames = o.optJSONArray("frames")?.let { arr ->
            (0 until arr.length()).mapNotNull { i ->
                val f = arr.optJSONObject(i) ?: return@mapNotNull null
                val id = f.optString("id", "").takeIf { it in ROOM_TOOL_IDS } ?: return@mapNotNull null
                val value = oneLine(f.optString("value", "–"), 32).ifBlank { "–" }
                val label = oneLine(f.optString("label", ""), 40)
                val dot = f.optString("dot", "").takeIf { it == "green" || it == "red" }
                RoomFrameMsg(id, value, label, dot)
            }.distinctBy { it.id }
        }.orEmpty()
        return RoomSnapshotMsg(minutes, allowed, denied, streak, weather, deploysToday, connected, frames)
    }

    /** The last segment of a path, without control characters and cut; null if nothing is left. */
    fun fileNameOf(raw: String): String? {
        val last = raw.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').filter { !it.isISOControl() }.trim().take(Protocol.MAX_FILE_NAME_CHARS)
        return last.takeIf { it.isNotEmpty() && it != "." && it != ".." }
    }

    /** A part of a diff, or null if it breaks the limits the computer keeps (so it cannot be a real one). */
    private fun diff(o: JSONObject): ServerMsg.Diff? {
        val parts = o.getInt("parts")
        val part = o.getInt("part")
        if (parts !in 1..Protocol.MAX_DIFF_PARTS || part !in 0 until parts) return null
        val arr = o.getJSONArray("lines")
        if (arr.length() > Protocol.PART_LINES) return null
        val rows = (0 until arr.length()).map { i ->
            val r = arr.getJSONArray(i)
            val k = r.getString(0)
            val kind = if (k.length == 1 && k[0] in "+-@") k[0] else ' '
            DiffRow(kind, r.getString(1).take(Protocol.MAX_DIFF_LINE_CHARS))
        }
        return ServerMsg.Diff(
            pillId = o.getString("pillId"), fileId = o.getLong("fileId"), name = fileNameOf(o.optString("name", "")).orEmpty(),
            added = o.optInt("added", 0).coerceAtLeast(0), removed = o.optInt("removed", 0).coerceAtLeast(0),
            tooLarge = o.optBoolean("tooLarge", false), gone = o.optBoolean("gone", false), truncated = o.optBoolean("truncated", false),
            part = part, parts = parts, lines = rows,
        )
    }

    /**
     * A question as the computer offers it, or null if it breaks the limits (the computer would not send such a
     * one): 1 to 4 questions, each with 1 to 8 options that have different, non-blank labels.
     */
    private fun question(o: JSONObject): QuestionRequest? {
        val fingerprint = o.getString("fingerprint").also { require(isFingerprint(it)) }
        val items = o.getJSONArray("questions").objects().map { q ->
            val options = q.getJSONArray("options").objects().map { AskedOption(it.getString("label"), it.optString("description", "")) }
            AskedQuestion(q.getString("question"), options, q.optBoolean("multiSelect", false))
        }
        val ok = items.isNotEmpty() && items.size <= Protocol.MAX_QUESTIONS && items.all { i ->
            i.question.isNotBlank() && i.options.isNotEmpty() && i.options.size <= Protocol.MAX_OPTIONS &&
                i.options.all { it.label.isNotBlank() } && i.options.map { it.label }.distinct().size == i.options.size
        }
        return if (ok) QuestionRequest(o.getString("pillId"), fingerprint, items, o.optLong("createdAt", 0)) else null
    }

    /** Strings of a JSON array, in order; anything else in it is skipped. */
    private fun stringList(a: JSONArray?): List<String> =
        if (a == null) emptyList() else (0 until a.length()).mapNotNull { (a.opt(it) as? String)?.takeIf { s -> s.isNotBlank() } }

    /** Even from a computer that should not send one, never a path: only the last segment is kept. */
    fun folderName(raw: String): String? {
        val last = raw.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
            .filter { !it.isISOControl() }.trim().take(Protocol.MAX_PROJECT_CHARS)
        return last.takeIf { it.isNotEmpty() && it != "." && it != ".." }
    }

    fun isColor(s: String) = s.length == 7 && s[0] == '#' && s.drop(1).all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }

    private fun strings(a: JSONArray?): Set<String> =
        if (a == null) emptySet() else (0 until a.length()).mapNotNull { a.optString(it, "").takeIf { s -> s.isNotEmpty() } }.toSet()

    /** A model without a usable id is dropped; a missing label shows the id. */
    private fun chatModel(o: JSONObject): ChatModel? {
        val id = o.optString("id", "")
        if (id.isBlank() || id.length > 300 || id.indexOf('/') <= 0) return null
        return ChatModel(id, o.optString("provider", id.substringBefore('/')), o.optString("label", "").ifBlank { id })
    }

    private fun chatId(o: JSONObject): String = o.getString("id").also { require(isChatId(it)) }

    private fun voiceProvidersMsg(o: JSONObject): ServerMsg.VoiceProviders {
        val active = com.coucou.android.core.VoiceProviderId.parse(o.optString("active", "local")).id
        val execMode = com.coucou.android.core.VoiceExecutionMode.parse(o.optString("executionMode", "action")).id
        val items = o.optJSONArray("providers")?.let { arr ->
            (0 until arr.length()).mapNotNull { i ->
                val p = arr.optJSONObject(i) ?: return@mapNotNull null
                val rawId = p.optString("id", "").trim().lowercase()
                if (rawId !in setOf("local", "claude", "codex")) return@mapNotNull null
                com.coucou.android.core.VoiceProviderStatus(
                    id = rawId,
                    label = oneLine(p.optString("label", rawId), 32),
                    ready = p.optBoolean("ready", false),
                    state = oneLine(p.optString("state", ""), 48),
                    model = oneLine(p.optString("model", ""), 80),
                    isCloud = p.optBoolean("isCloud", rawId != "local"),
                )
            }
        }.orEmpty()
        val fpc = o.optJSONObject("fullPcAccess")
        val fpcEnabled = fpc?.optBoolean("enabled", false) ?: false
        val fpcDuration = fpc?.optString("durationMode", "session").orEmpty().ifBlank { "session" }
        return ServerMsg.VoiceProviders(active, items, execMode, fpcEnabled, fpcDuration)
    }

    private fun voiceTaskUpdateMsg(o: JSONObject): ServerMsg.VoiceTaskUpdate {
        val id = chatId(o)
        val provider = com.coucou.android.core.VoiceProviderId.parse(o.optString("provider", "local")).id
        val mode = com.coucou.android.core.VoiceExecutionMode.parse(o.optString("mode", "action")).id
        val state = oneLine(o.optString("state", "executing"), 32)
        val files = stringList(o.optJSONArray("filesModified")).mapNotNull(::fileNameOf).take(Protocol.MAX_FILES)
        val steps = stringList(o.optJSONArray("steps")).map { oneLine(it, Protocol.MAX_STEP_CHARS) }.filter { it.isNotEmpty() }.take(Protocol.MAX_STEPS)
        val planSteps = o.optJSONArray("planSteps")?.let { arr ->
            (0 until arr.length()).mapNotNull { i ->
                val obj = arr.optJSONObject(i) ?: return@mapNotNull null
                val title = oneLine(obj.optString("title", ""), Protocol.MAX_STEP_CHARS)
                if (title.isEmpty()) return@mapNotNull null
                com.coucou.android.core.PlanStepItem(
                    id = oneLine(obj.optString("id", "s${i + 1}"), 24),
                    title = title,
                    domain = oneLine(obj.optString("domain", "core"), 24),
                    status = oneLine(obj.optString("status", "pending"), 24),
                    detail = obj.optString("detail", "").let { oneLine(it, 140) }.ifBlank { null },
                )
            }
        }.orEmpty()
        return ServerMsg.VoiceTaskUpdate(
            id = id,
            provider = provider,
            mode = mode,
            state = state,
            stepText = o.optString("stepText", "").let { oneLine(it, Protocol.MAX_STEP_CHARS) }.ifBlank { null },
            acted = o.optBoolean("acted", false),
            spokenText = o.optString("spokenText", "").take(Protocol.CHAT_MAX_TEXT).trim().ifBlank { null },
            displayText = o.optString("displayText", "").take(Protocol.CHAT_MAX_TEXT).trim().ifBlank { null },
            generatedPrompt = o.optString("generatedPrompt", "").take(Protocol.CHAT_MAX_TEXT).trim().ifBlank { null },
            filesModified = files,
            errorReason = o.optString("errorReason", "").let { oneLine(it, Protocol.MAX_STEP_CHARS) }.ifBlank { null },
            steps = steps,
            planSteps = planSteps,
        )
    }

    private fun JSONArray.objects(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }

    /** The id the phone makes for a chat message and the computer echoes: 1 to 64 of letters, digits, - and _. */
    fun isChatId(s: String) = s.isNotEmpty() && s.length <= 64 && s.all { it.isLetterOrDigit() && it.code < 128 || it == '-' || it == '_' }

    fun isFingerprint(s: String) = s.length == 64 && s.all { it in '0'..'9' || it in 'a'..'f' }
}

/** Same derivation as ApprovalRelay.fingerprint on the Mac: SHA-256 of the fields joined by U+001F. */
object Fingerprint {
    fun of(pillId: String, sessionId: String, tool: String, command: String, inputKey: String): String {
        val raw = listOf(pillId, sessionId, tool, command, inputKey).joinToString("\u001F")
        return MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
    }
}
