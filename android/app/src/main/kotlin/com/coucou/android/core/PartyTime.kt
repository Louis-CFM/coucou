package com.coucou.android.core

import java.time.Clock
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime

/**
 * Party time: a short festive greeting when Home opens. Merry Christmas on 24 and 25 December; Happy New Year on 31 December from
 * 18:00 and on 1 January. By the phone's own date and time, pure and clock-injectable so the edges are unit tests. Each greeting shows
 * once per day ([dayKey]); the user's switch (Settings) and reduced motion are asked by [shows], which is all the screen needs.
 */
object PartyTime {
    enum class Kind { CHRISTMAS, NEW_YEAR }

    private val EVE_FROM = LocalTime.of(18, 0)

    /** Which greeting the moment calls for, or null. 17:59 on 31 December is still ordinary; 18:00 is not. */
    fun kind(now: LocalDateTime): Kind? {
        val m = now.monthValue
        val d = now.dayOfMonth
        return when {
            m == 12 && (d == 24 || d == 25) -> Kind.CHRISTMAS
            m == 12 && d == 31 && !now.toLocalTime().isBefore(EVE_FROM) -> Kind.NEW_YEAR
            m == 1 && d == 1 -> Kind.NEW_YEAR
            else -> null
        }
    }

    fun kind(clock: Clock): Kind? = kind(LocalDateTime.now(clock))

    /** The local day a greeting was shown on, as kept: "2026-12-24". */
    fun dayKey(date: LocalDate): String = date.toString()

    /**
     * Whether to show a greeting now: the user's switch is on, motion is not reduced (the greeting is an animation, so with animations off
     * there is none), the moment calls for one, and it was not already shown today ([seenDay] is the day key kept).
     */
    fun shows(enabled: Boolean, reducedMotion: Boolean, now: LocalDateTime, seenDay: String): Kind? {
        if (!enabled || reducedMotion) return null
        val k = kind(now) ?: return null
        return if (seenDay == dayKey(now.toLocalDate())) null else k
    }

    /** Santa's sleigh crosses the sky on Christmas Day only. */
    fun santaFlies(date: LocalDate): Boolean = date.monthValue == 12 && date.dayOfMonth == 25

    /** How long a greeting stays when nobody taps it. */
    fun durationS(kind: Kind): Float = if (kind == Kind.CHRISTMAS) 7f else 9f
}
