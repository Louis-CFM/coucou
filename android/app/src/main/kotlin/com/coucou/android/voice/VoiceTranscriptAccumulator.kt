package com.coucou.android.voice

import com.coucou.android.core.VoiceTranscriptFilter

/**
 * Pure, testable multi-segment transcript accumulator for mobile voice dictation.
 * Preserves completed segments across pauses/restarts, deduplicates tail/head overlaps emitted by
 * OS recognizers, and never silently discards incomplete clauses.
 */
class VoiceTranscriptAccumulator {
    private val finalizedSegments = mutableListOf<String>()
    private var activePartial: String = ""

    val segmentCount: Int get() = finalizedSegments.size
    val isEmpty: Boolean get() = finalizedSegments.isEmpty() && activePartial.isBlank()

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

    fun reset() {
        finalizedSegments.clear()
        activePartial = ""
    }

    fun onPartialResult(raw: String?) {
        val cleaned = raw?.filter { !it.isISOControl() }?.trim()?.replace(Regex("[ \\t]+"), " ").orEmpty()
        if (cleaned.isNotEmpty()) {
            activePartial = cleaned
        }
    }

    fun onSegmentFinalized(raw: String?): String {
        val candidate = VoiceTranscriptFilter.cleanMultiline(raw) ?: return fullText
        activePartial = ""
        appendWithOverlapMerge(candidate)
        return fullText
    }

    fun commitPartialIfPresent(): String {
        val pending = VoiceTranscriptFilter.cleanMultiline(activePartial)
        activePartial = ""
        if (pending != null) {
            appendWithOverlapMerge(pending)
        }
        return fullText
    }

    fun replaceWithUserEdit(edited: String) {
        finalizedSegments.clear()
        activePartial = ""
        VoiceTranscriptFilter.cleanMultiline(edited)?.let { finalizedSegments.add(it) }
    }

    private fun appendWithOverlapMerge(candidate: String) {
        if (finalizedSegments.isEmpty()) {
            finalizedSegments.add(candidate)
            return
        }
        val prev = finalizedSegments.last()
        val prevWords = prev.split(Regex("\\s+")).filter { it.isNotEmpty() }
        val allPrevWords = finalizedSegments.flatMap { it.split(Regex("\\s+")).filter { w -> w.isNotEmpty() } }
        val nextWords = candidate.split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (nextWords.isEmpty()) return

        if (prev.equals(candidate, ignoreCase = true) ||
            (prevWords.size >= 3 && prev.lowercase().endsWith(candidate.lowercase())) ||
            (allPrevWords.size >= nextWords.size && wordsMatchIgnoreCase(allPrevWords.takeLast(nextWords.size), nextWords))
        ) {
            return
        }

        // Cumulative replay of the tail of all committed segments (e.g. "unit tests in the android project please").
        val maxWindow = minOf(allPrevWords.size, nextWords.size - 1)
        for (k in maxWindow downTo 2) {
            if (wordsMatchIgnoreCase(allPrevWords.takeLast(k), nextWords.take(k))) {
                val remainder = nextWords.drop(k).joinToString(" ")
                if (remainder.isNotBlank()) finalizedSegments.add(remainder)
                return
            }
        }
        for (start in (allPrevWords.size - 1) downTo 0) {
            val tailLen = allPrevWords.size - start
            if (tailLen < nextWords.size && wordsMatchIgnoreCase(allPrevWords.subList(start, allPrevWords.size), nextWords.take(tailLen))) {
                val remainder = nextWords.drop(tailLen).joinToString(" ")
                if (remainder.isNotBlank()) finalizedSegments.add(remainder)
                return
            }
            if (tailLen >= 3 && tailLen < nextWords.size && start + tailLen <= allPrevWords.size) {
                // Check if candidate starts at an earlier word inside allPrevWords and replays through the end.
                continue
            }
        }
        // Replay starting mid-transcript (e.g. segments ["run the unit tests in", "the android project"],
        // next "unit tests in the android project please").
        if (nextWords.size > 2) {
            for (k in (nextWords.size - 1) downTo 3) {
                if (containsSubsequence(allPrevWords, nextWords.take(k)) &&
                    wordsMatchIgnoreCase(allPrevWords.takeLast(minOf(k, allPrevWords.size)), nextWords.subList(k - minOf(k, allPrevWords.size), k))
                ) {
                    val remainder = nextWords.drop(k).joinToString(" ")
                    if (remainder.isNotBlank()) finalizedSegments.add(remainder)
                    return
                }
            }
        }

        if (nextWords.size > prevWords.size &&
            prevWords.isNotEmpty() &&
            wordsMatchIgnoreCase(nextWords.take(prevWords.size), prevWords)
        ) {
            val remainder = nextWords.drop(prevWords.size).joinToString(" ")
            if (remainder.isNotBlank()) finalizedSegments.add(remainder)
            return
        }

        val maxOverlap = minOf(6, prevWords.size, nextWords.size)
        var overlap = 0
        for (k in maxOverlap downTo 1) {
            if (wordsMatchIgnoreCase(prevWords.takeLast(k), nextWords.take(k))) {
                overlap = k
                break
            }
        }
        val mergedTail = if (overlap > 0) nextWords.drop(overlap).joinToString(" ") else candidate
        if (mergedTail.isNotBlank()) finalizedSegments.add(mergedTail)
    }

    private fun containsSubsequence(haystack: List<String>, needle: List<String>): Boolean {
        if (needle.isEmpty() || needle.size > haystack.size) return false
        for (i in 0..(haystack.size - needle.size)) {
            if (wordsMatchIgnoreCase(haystack.subList(i, i + needle.size), needle)) return true
        }
        return false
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
