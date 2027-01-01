package com.coucou.android.core

import java.time.Clock
import java.time.LocalDate

/**
 * The winter theme runs from 23 December to 5 January, both days included, by the phone's own calendar. Pure and clock-injectable so
 * the edges are unit tests. The theme never decides on its own whether it shows: [shows] also asks the user's switch (Settings).
 */
object WinterSeason {
    const val START_MONTH = 12
    const val START_DAY = 23
    const val END_MONTH = 1
    const val END_DAY = 5

    fun isActive(date: LocalDate): Boolean {
        val m = date.monthValue
        val d = date.dayOfMonth
        return (m == START_MONTH && d >= START_DAY) || (m == END_MONTH && d <= END_DAY)
    }

    fun isActive(clock: Clock): Boolean = isActive(LocalDate.now(clock))

    /** The theme is on inside the window, unless the user turned it off. Outside the window nothing changes. */
    fun shows(enabled: Boolean, date: LocalDate): Boolean = enabled && isActive(date)
}
