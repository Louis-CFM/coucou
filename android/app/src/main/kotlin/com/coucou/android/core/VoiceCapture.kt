package com.coucou.android.core

import com.coucou.android.link.Protocol

/** How the user controls microphone capture before reviewing and manually sending a task instruction. */
enum class VoiceCaptureMode(val key: String) {
    MANUAL("manual"),
    AUTO("auto"),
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

/** Silence endpoint timeout (ms) used in [VoiceCaptureMode.AUTO]. */
enum class AutoSilenceTimeout(val ms: Long) {
    SHORT_1800(1800L),
    BALANCED_3000(3000L),
    LONG_5000(5000L),
}

/** Client-only recording state inside the new-session sheet; dictation never auto-sends. */
enum class VoiceRecordingState {
    IDLE,
    LISTENING,
    PAUSED,
    STOPPING,
    ;

    val isActive: Boolean get() = this == LISTENING || this == PAUSED
}

/** Read-only notice that the paired computer is waiting for a local approval decision on the desktop itself. */
data class DesktopOnlyApproval(
    val fingerprint: String,
    val pillId: String,
    val tool: String,
    val createdAtMs: Long,
)

/** Input hygiene for dictated task instructions: strips control characters and caps length to [Protocol.LAUNCH_MAX_TEXT]. */
object VoiceTranscriptFilter {
    const val MAX_CHARS = Protocol.LAUNCH_MAX_TEXT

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
