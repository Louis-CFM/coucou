package com.coucou.android.core

import com.coucou.android.link.MemoryItem
import com.coucou.android.link.Protocol

/** Why a search did not give results. */
enum class MemoryProblem { COMPUTER_ERROR, NO_ANSWER, NOT_SENT }

/** What the search screen shows. Held in memory only: never saved, never logged, forgotten when the screen closes. */
sealed interface MemoryState {
    data object Idle : MemoryState
    data class Searching(val id: String) : MemoryState
    /** [items] may be empty: nothing matched. */
    data class Results(val items: List<MemoryItem>) : MemoryState
    /** [detail] is the computer's own short reason, when it gave one (cut to one short line). */
    data class Failed(val problem: MemoryProblem, val detail: String? = null) : MemoryState
}

/**
 * Searching the computer's memory from the phone (docs/ANDROID_LINK.md, capability `memory`), pure so each rule is a unit test. The
 * phone sends a few words; the computer searches itself and sends back short results. Nothing is kept here: the results live in the
 * screen's state and go when it closes.
 */
object MemoryFlow {
    /** How long the phone waits for the computer's answer. */
    const val ANSWER_WAIT_MS = 15_000L

    /** The words as they are sent: control characters and runs of spaces become one space, trimmed, at most [Protocol.MEMORY_QUERY_MAX] characters. */
    fun clean(query: String): String {
        val spaced = query.map { if (it.isISOControl()) ' ' else it }.joinToString("")
        val collapsed = spaced.trim().replace(Regex("""\s+"""), " ")
        return if (collapsed.codePointCount(0, collapsed.length) <= Protocol.MEMORY_QUERY_MAX) collapsed
        else collapsed.substring(0, collapsed.offsetByCodePoints(0, Protocol.MEMORY_QUERY_MAX)).trim()
    }

    /** Search is offered: connected, the computer offered `memory`, there are words, and no search is on its way. */
    fun canSearch(connected: Boolean, offered: Boolean, query: String, state: MemoryState): Boolean =
        connected && offered && clean(query).isNotEmpty() && state !is MemoryState.Searching

    /** A new id for a request: 16 hex characters. */
    fun newId(random: java.util.Random): String = (0 until 16).joinToString("") { "0123456789abcdef"[random.nextInt(16)].toString() }

    /** The answer for the search that is waiting; an answer for another id (an old one) changes nothing. */
    fun onResults(now: MemoryState, id: String, ok: Boolean, items: List<MemoryItem>, error: String?): MemoryState = when {
        now !is MemoryState.Searching || now.id != id -> now
        ok -> MemoryState.Results(items.take(Protocol.MAX_MEMORY_ITEMS))
        else -> MemoryState.Failed(MemoryProblem.COMPUTER_ERROR, error?.takeIf { it.isNotBlank() })
    }

    /** No answer in time, or the link dropped while waiting. */
    fun onSilence(now: MemoryState): MemoryState = if (now is MemoryState.Searching) MemoryState.Failed(MemoryProblem.NO_ANSWER) else now

    /** For TalkBack: one sentence per result, the title first, then where it comes from and when. */
    fun spoken(item: MemoryItem): String =
        listOf(item.title, item.snippet, listOf(item.source, item.date).filter { it.isNotBlank() }.joinToString(", ")).filter { it.isNotBlank() }.joinToString(". ")
}
