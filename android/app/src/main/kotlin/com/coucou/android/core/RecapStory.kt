package com.coucou.android.core

/**
 * The year's recap told as a story: which slides there are, the type the numbers give, and how a tap moves through it. Pure Kotlin, so
 * every rule is tested. Built from [YearTotals] only (counts and pill ids): the phone keeps no command, path or message to show.
 */
object RecapStory {
    enum class Slide { INTRO, TASKS, PERSONA, AGENTS, SUMMARY }

    /** How you answered your agents this year. [HANDS_OFF] is a year with no permission request at all. */
    enum class Persona { TRUSTING, BALANCED, CAREFUL, HANDS_OFF }

    /** How long a slide stays before the next one comes by itself, in seconds. */
    const val SLIDE_S = 5f
    const val TOP = 3

    /** A slide with nothing to say is left out. */
    fun slides(t: YearTotals): List<Slide> = listOfNotNull(
        Slide.INTRO,
        Slide.TASKS.takeIf { t.finished > 0 },
        Slide.PERSONA,
        Slide.AGENTS.takeIf { top(t).isNotEmpty() },
        Slide.SUMMARY,
    )

    /** The part of the requests that were allowed, 0 to 100, rounded down so one refusal never reads as 100; null without a request. */
    fun allowedPercent(t: YearTotals): Int? {
        val all = t.allowed.toLong() + t.denied
        return if (all == 0L) null else (t.allowed * 100L / all).toInt()
    }

    fun persona(t: YearTotals): Persona {
        val pct = allowedPercent(t) ?: return Persona.HANDS_OFF
        return when {
            pct >= 90 -> Persona.TRUSTING
            pct >= 70 -> Persona.BALANCED
            else -> Persona.CAREFUL
        }
    }

    /** The agents with the most finished tasks, best first; a tie goes by id, like [YearTotals.topAgent]. */
    fun top(t: YearTotals): List<Pair<String, Int>> =
        t.agents.entries.sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key }).take(TOP).map { it.key to it.value }

    /** A tap in the left third goes back, anywhere else goes on. [rtl] mirrors it for right-to-left languages. */
    fun tapGoesBack(x: Float, width: Float, rtl: Boolean): Boolean = width > 0f && (if (rtl) x > width * 2f / 3f else x < width / 3f)

    /** The slide after a tap. The first stays when going back and the last stays when going on: only Close leaves. */
    fun move(index: Int, back: Boolean, count: Int): Int = (if (back) index - 1 else index + 1).coerceIn(0, (count - 1).coerceAtLeast(0))
}
