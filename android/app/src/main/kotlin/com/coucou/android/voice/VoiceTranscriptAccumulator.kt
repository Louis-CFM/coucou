package com.coucou.android.voice

import com.coucou.android.core.VoiceTranscriptFilter

/**
 * Pure, testable multi-segment transcript accumulator for long-form mobile voice dictation.
 * Preserves completed speech segments across pauses/restarts, deduplicates tail/head overlaps
 * emitted by OS recognizers, and never silently discards incomplete or interrupted clauses.
 */
class VoiceTranscriptAccumulator {
    private val finalizedSegments = mutableListOf<String>()
    private var activePartial: String = ""

    val segmentCount: Int
        get() = finalizedSegments.size

    val isEmpty: Boolean
        get() = finalizedSegments.isEmpty() && activePartial.isBlank()

    /** Full assembled transcript including finalized segments plus any live in-progress partial text. */
    val fullText: String
        get() = buildString {
            for (seg in finalizedSegments) {
                if (seg.isNotBlank()) appendSegment(seg)
            }
            if (activePartial.isNotBlank()) {
                appendSegment(activePartial.trim())
            }
        }.take(VoiceTranscriptFilter.MAX_CHARS)

    /** Committed text strictly from finalized segments (excluding unfinalized live partial noise). */
    val committedText: String
        get() = buildString {
            for (seg in finalizedSegments) {
                if (seg.isNotBlank()) appendSegment(seg)
            }
        }.take(VoiceTranscriptFilter.MAX_CHARS)

    fun reset() {
        finalizedSegments.clear()
        activePartial = ""
    }

    fun onPartialResult(raw: String?) {
        val cleaned = raw?.trim()?.replace(Regex("[ \\t]+"), " ").orEmpty()
        if (cleaned.isNotEmpty()) {
            activePartial = cleaned
        }
    }

    /** Appends a finalized OS STT segment with word-overlap deduplication against prior segments. */
    fun onSegmentFinalized(raw: String?): String {
        val candidate = VoiceTranscriptFilter.cleanMultiline(raw) ?: return fullText
        activePartial = ""
        appendWithOverlapMerge(candidate)
        return fullText
    }

    /**
     * Flushes any non-blank live partial text into finalized segments on Pause/Stop/Restart so
     * trailing spoken words are preserved reliably when an OS recognizer stops early.
     */
    fun commitPartialIfPresent(): String {
        val pending = VoiceTranscriptFilter.cleanMultiline(activePartial)
        activePartial = ""
        if (pending != null) {
            appendWithOverlapMerge(pending)
        }
        return fullText
    }

    /** Replaces buffer with user-edited text from the review composer cleanly. */
    fun replaceWithUserEdit(edited: String) {
        finalizedSegments.clear()
        activePartial = ""
        val clean = VoiceTranscriptFilter.cleanMultiline(edited)
        if (clean != null) {
            finalizedSegments.add(clean)
        }
    }

    private fun appendWithOverlapMerge(candidate: String) {
        if (finalizedSegments.isEmpty()) {
            finalizedSegments.add(candidate)
            return
        }
        val prev = finalizedSegments.last()
        val prevWords = prev.split(Regex("\\s+")).filter { it.isNotEmpty() }
        val nextWords = candidate.split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (nextWords.isEmpty()) return

        // Exact repeat of last segment (common Android SpeechRecognizer bug across quick restarts)
        if (prev.equals(candidate, ignoreCase = true) ||
            (prevWords.size >= 3 && prev.lowercase().endsWith(candidate.lowercase()))
        ) {
            return
        }

        // Case where new segment starts with a full replay of previous words (cumulative recognizer)
        if (nextWords.size > prevWords.size &&
            prevWords.isNotEmpty() &&
            wordsMatchIgnoreCase(nextWords.take(prevWords.size), prevWords)
        ) {
            val remainder = nextWords.drop(prevWords.size).joinToString(" ")
            if (remainder.isNotBlank()) {
                finalizedSegments.add(remainder)
            }
            return
        }

        // Longest suffix(prev) == prefix(candidate) up to 6 words
        val maxOverlap = minOf(6, prevWords.size, nextWords.size)
        var overlap = 0
        for (k in maxOverlap downTo 1) {
            if (wordsMatchIgnoreCase(prevWords.takeLast(k), nextWords.take(k))) {
                overlap = k
                break
            }
        }
        val mergedTail = if (overlap > 0) {
            nextWords.drop(overlap).joinToString(" ")
        } else {
            candidate
        }
        if (mergedTail.isNotBlank()) {
            finalizedSegments.add(mergedTail)
        }
    }

    private fun wordsMatchIgnoreCase(a: List<String>, b: List<String>): Boolean {
        if (a.size != b.size) return false
        for (i in a.indices) {
            val cleanA = a[i].trimEnd('.', ',', ';', '?', '!')
            val cleanB = b[i].trimEnd('.', ',', ';', '?', '!')
            if (!cleanA.equals(cleanB, ignoreCase = true)) return false
        }
        return true
    }

    private fun StringBuilder.appendSegment(part: String) {
        if (isNotEmpty()) {
            val last = this[length - 1]
            if (last != ' ' && last != '\n' && !part.startsWith(",") && !part.startsWith(".")) {
                append(' ')
            }
        }
        append(part)
    }
}
