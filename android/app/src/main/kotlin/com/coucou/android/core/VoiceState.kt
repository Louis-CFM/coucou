package com.coucou.android.core

/** Identifiers of the desktop execution providers selectable from mobile and desktop. */
enum class VoiceProviderId(val id: String) {
    LOCAL("local"),
    CLAUDE("claude"),
    CODEX("codex"),
    ;

    companion object {
        fun parse(id: String?): VoiceProviderId = when (id?.trim()?.lowercase()) {
            "claude" -> CLAUDE
            "codex" -> CODEX
            else -> LOCAL
        }
    }
}

/** Autonomy / execution level on desktop. */
enum class VoiceExecutionMode(val id: String) {
    ASK("ask"),
    ACTION("action"),
    AUTONOMOUS("autonomous"),
    ;

    companion object {
        fun parse(id: String?): VoiceExecutionMode = when (id?.trim()?.lowercase()) {
            "ask", "qa", "read", "readonly" -> ASK
            "autonomous", "auto", "mission" -> AUTONOMOUS
            else -> ACTION
        }
    }
}

/** How mobile voice recording begins, pauses, finalizes, and submits. */
enum class VoiceCaptureMode(val key: String) {
    /** User explicitly starts, pauses, resumes, stops -> reviews & edits -> presses Send. */
    MANUAL("manual"),
    /** Automatic silence endpoint detection with configurable pause window. */
    AUTO("auto"),
    /** Press and hold to capture multi-clause commands, release to review/send. */
    PUSH_TO_TALK("ptt"),
    ;

    companion object {
        fun parse(raw: String?): VoiceCaptureMode = when (raw?.trim()?.lowercase()) {
            "auto" -> AUTO
            "ptt", "push_to_talk", "hold" -> PUSH_TO_TALK
            else -> MANUAL
        }
    }
}

/** Configurable silence endpoint thresholds (ms) for Automatic mode. */
enum class AutoSilenceTimeout(val ms: Long) {
    SHORT_1800(1800L),
    BALANCED_3000(3000L),
    LONG_5000(5000L),
    ;

    companion object {
        fun parse(ms: Long): AutoSilenceTimeout = entries.minBy { kotlin.math.abs(it.ms - ms) }
    }
}

/** Capture source backend for mobile dictation. */
enum class VoiceAudioBackend(val key: String) {
    LIVE_STT("live_stt"),
    PARAKEET_WAV("parakeet_wav"),
    ;

    companion object {
        fun parse(raw: String?): VoiceAudioBackend = when (raw?.trim()?.lowercase()) {
            "parakeet_wav", "wav", "parakeet" -> PARAKEET_WAV
            else -> LIVE_STT
        }
    }
}

/** Client-side state machine for capturing and reviewing voice instructions cleanly. */
enum class VoiceRecordingState {
    IDLE,
    PREPARING,
    RECORDING,
    PAUSED,
    STOPPING,
    FINALIZING_TRANSCRIPT,
    REVIEWING_TRANSCRIPT,
    ;

    val isActiveCapture: Boolean
        get() = this == PREPARING || this == RECORDING || this == PAUSED
}

/** Provider readiness snapshot published by the paired desktop without leaking credentials or local paths. */
data class VoiceProviderStatus(
    val id: String,
    val label: String,
    val ready: Boolean,
    val state: String,
    val model: String = "",
    val isCloud: Boolean = false,
)

/** Structured desktop subtask tracked across autonomous execution iterations. */
data class PlanStepItem(
    val id: String,
    val title: String,
    val domain: String = "core",
    val status: String = "pending",
    val detail: String? = null,
)

/** Real lifecycle phase of a mobile voice command / desktop task turn. */
enum class VoicePhase {
    IDLE,
    LISTENING,
    TRANSCRIBING,
    THINKING,
    EXECUTING,
    PAUSED,
    AWAITING_APPROVAL,
    SPEAKING,
    COMPLETED,
    PARTIALLY_COMPLETED,
    FAILED,
    CANCELLED,
    ;

    val isRunning: Boolean
        get() = this == LISTENING || this == TRANSCRIBING || this == THINKING ||
            this == EXECUTING || this == PAUSED || this == AWAITING_APPROVAL

    val isTerminal: Boolean
        get() = this == COMPLETED || this == PARTIALLY_COMPLETED || this == FAILED || this == CANCELLED

    companion object {
        fun fromDesktopState(state: String?): VoicePhase = when (state?.trim()?.lowercase()) {
            "idle" -> IDLE
            "understanding", "planning" -> THINKING
            "executing", "verifying" -> EXECUTING
            "paused" -> PAUSED
            "awaiting_approval" -> AWAITING_APPROVAL
            "completed" -> COMPLETED
            "partially_completed" -> PARTIALLY_COMPLETED
            "cancelled" -> CANCELLED
            "failed" -> FAILED
            else -> THINKING
        }
    }
}

/** Recorded or in-flight voice / desktop action item displayed in Voice Sheet & Activity timeline. */
data class VoiceTaskItem(
    val id: String,
    val command: String,
    val provider: String,
    val mode: String = VoiceExecutionMode.ACTION.id,
    val phase: VoicePhase,
    val statusLine: String = "",
    val steps: List<String> = emptyList(),
    val planSteps: List<PlanStepItem> = emptyList(),
    val filesModified: List<String> = emptyList(),
    val replyText: String = "",
    val generatedPrompt: String? = null,
    val acted: Boolean = false,
    val errorText: String? = null,
    val atMs: Long = 0L,
)

/** Input validation and cleanup for spoken or typed remote commands. */
object VoiceTranscriptFilter {
    const val MAX_CHARS = 4000

    fun clean(raw: String?): String? {
        val normalized = raw
            ?.replace('\r', ' ')
            ?.replace('\n', ' ')
            ?.filter { !it.isISOControl() }
            ?.trim()
            ?.replace(Regex("\\s+"), " ")
            ?: return null
        if (normalized.isEmpty()) return null
        return normalized.take(MAX_CHARS)
    }

    fun cleanMultiline(raw: String?): String? {
        val normalized = raw
            ?.replace("\r\n", "\n")
            ?.replace('\r', '\n')
            ?.filter { it == '\n' || !it.isISOControl() }
            ?.lines()
            ?.joinToString("\n") { it.trim().replace(Regex("[ \\t]+"), " ") }
            ?.trim()
            ?.replace(Regex("\n{3,}"), "\n\n")
            ?: return null
        if (normalized.isEmpty()) return null
        return normalized.take(MAX_CHARS)
    }
}
