package com.coucou.android.core

import java.time.LocalDate
import java.time.temporal.ChronoUnit

/**
 * "Your year with Coucou": running totals kept on this phone, never contents. Only counts: agent tasks finished, permissions allowed and
 * denied, the finished-task count per agent (by its pill id, so the agent used most can be named) and the day counting started. No
 * command, path, file name or message is ever stored, and nothing leaves the phone.
 *
 * The totals only run from the day this feature first ran, so the card says "since <date>" with that real date: the computers keep 12
 * weeks of history, the phone keeps what it counted itself, and neither is a full year unless it was counted for one.
 */
data class YearTotals(
    val year: Int,
    /** The day counting started: the day this feature first ran, or 1 January for a later year (counting went on). */
    val since: LocalDate,
    val finished: Int = 0,
    val allowed: Int = 0,
    val denied: Int = 0,
    /** Finished tasks per agent (pill id). */
    val agents: Map<String, Int> = emptyMap(),
) {
    val total: Int get() = finished + allowed + denied

    /** The pill id of the agent with the most finished tasks; on a tie the first in alphabetical order; null when none finished. */
    fun topAgent(): String? =
        agents.entries.maxWithOrNull(compareBy<Map.Entry<String, Int>> { it.value }.thenByDescending { it.key })?.key
}

/** Every year kept (this one and the one before) and the years whose recap was closed. */
data class YearRecapState(val years: Map<Int, YearTotals> = emptyMap(), val dismissed: Set<Int> = emptySet())

/** Text form of the state, kept in the app's private preferences. Anything malformed is skipped, never thrown. */
object YearRecapCodec {
    private const val HEADER = "v1"
    const val MAX_AGENTS = 40

    /** A pill id as stored: letters, digits, dot, dash, underscore, at most 48 of them; anything else makes it unusable. */
    fun cleanAgent(id: String): String? = id.takeIf { it.isNotEmpty() && it.length <= 48 && it.all { c -> c.isLetterOrDigit() && c.code < 128 || c == '.' || c == '-' || c == '_' } }

    fun encode(s: YearRecapState): String {
        val lines = ArrayList<String>()
        lines += HEADER
        for (t in s.years.values.sortedBy { it.year }) {
            val agents = t.agents.entries.sortedBy { it.key }.take(MAX_AGENTS).joinToString(";") { "${it.key}=${it.value}" }
            lines += "Y|${t.year}|${t.since}|${t.finished}|${t.allowed}|${t.denied}|$agents"
        }
        if (s.dismissed.isNotEmpty()) lines += "D|" + s.dismissed.sorted().joinToString(",")
        return lines.joinToString("\n")
    }

    fun decode(raw: String): YearRecapState {
        val years = HashMap<Int, YearTotals>()
        var dismissed = emptySet<Int>()
        for (line in raw.lines()) {
            val f = line.split("|")
            when (f.firstOrNull()) {
                "Y" -> parseYear(f)?.let { years[it.year] = it }
                "D" -> dismissed = f.getOrNull(1).orEmpty().split(",").mapNotNull { it.toIntOrNull() }.toSet()
            }
        }
        return YearRecapState(years, dismissed)
    }

    private fun parseYear(f: List<String>): YearTotals? {
        if (f.size < 6) return null
        val year = f[1].toIntOrNull() ?: return null
        val since = runCatching { LocalDate.parse(f[2]) }.getOrNull() ?: return null
        val n = (3..5).map { f[it].toIntOrNull()?.takeIf { v -> v >= 0 } ?: return null }
        val agents = LinkedHashMap<String, Int>()
        for (pair in f.getOrNull(6).orEmpty().split(";")) {
            val (id, count) = pair.split("=").takeIf { it.size == 2 } ?: continue
            val c = count.toIntOrNull()?.takeIf { it > 0 } ?: continue
            if (cleanAgent(id) != null && agents.size < MAX_AGENTS) agents[id] = c
        }
        return YearTotals(year, since, n[0], n[1], n[2], agents)
    }
}

/** Where the state is kept (private preferences in the app, a plain string in tests). */
interface YearRecapStorage {
    fun read(): String
    fun write(raw: String)
}

/**
 * Adds to the running totals and says whether a recap is due. [today] is injectable for tests. A recap is due from 29 December to 5 January
 * for the year that is ending or has just ended, once, if anything was counted in it, it holds [MIN_DAYS] days and it was not closed.
 */
class YearRecapLedger(private val storage: YearRecapStorage, private val today: () -> LocalDate = { LocalDate.now() }) {
    private companion object {
        /** The fewest days of counting a year needs before its recap is shown. */
        const val MIN_DAYS = 3
    }

    private fun load() = YearRecapCodec.decode(storage.read())

    /** The totals of the year in force, created on first use; a year after the first starts on 1 January, the first starts today. */
    private fun current(s: YearRecapState, date: LocalDate): Pair<YearRecapState, YearTotals> {
        s.years[date.year]?.let { return s to it }
        val since = if (s.years.isEmpty()) date else LocalDate.of(date.year, 1, 1)
        val t = YearTotals(date.year, since)
        // Only this year and the one before are kept: January shows last year's, and nothing older is wanted.
        val kept = s.years.filterKeys { it >= date.year - 1 } + (date.year to t)
        return YearRecapState(kept, s.dismissed.filter { it >= date.year - 1 }.toSet()) to t
    }

    private fun update(change: (YearTotals) -> YearTotals) {
        val date = today()
        val (s, t) = current(load(), date)
        val next = change(t)
        storage.write(YearRecapCodec.encode(s.copy(years = s.years + (next.year to next))))
    }

    /** Called when the app starts: fixes the day counting started, so "since" is real even if nothing has happened yet. */
    @Synchronized
    fun start() = update { it }

    @Synchronized
    fun taskFinished(pillId: String) = update { t ->
        val id = YearRecapCodec.cleanAgent(pillId)
        val agents = if (id != null && (id in t.agents || t.agents.size < YearRecapCodec.MAX_AGENTS)) t.agents + (id to ((t.agents[id] ?: 0) + 1)) else t.agents
        t.copy(finished = t.finished + 1, agents = agents)
    }

    @Synchronized
    fun decision(allowed: Boolean) = update { if (allowed) it.copy(allowed = it.allowed + 1) else it.copy(denied = it.denied + 1) }

    /**
     * The recap to show now, or null. It is open from 29 December to 5 January: from 29 to 31 December it is the year that is ending
     * (counted so far), from 1 to 5 January the year that just ended. Null outside those days, when nothing was counted, or once closed
     * (closing it in December closes it for January too: it is the same year). Null too while the year holds fewer than [MIN_DAYS] days,
     * so nobody is shown a nearly empty one.
     */
    @Synchronized
    fun due(): YearTotals? {
        val date = today()
        val year = when {
            date.monthValue == 12 && date.dayOfMonth >= 29 -> date.year
            date.monthValue == 1 && date.dayOfMonth <= 5 -> date.year - 1
            else -> return null
        }
        return load().let { s -> s.years[year]?.takeIf { it.total > 0 && year !in s.dismissed && daysCounted(it, date) >= MIN_DAYS } }
    }

    /** Calendar days of [t]'s year counted up to [date], first and last included; nothing after 31 December counts for that year. */
    private fun daysCounted(t: YearTotals, date: LocalDate): Long =
        ChronoUnit.DAYS.between(t.since, minOf(date, LocalDate.of(t.year, 12, 31))) + 1

    /** Closed for good: it never comes back for that year. */
    @Synchronized
    fun dismiss(year: Int) {
        val s = load()
        storage.write(YearRecapCodec.encode(s.copy(dismissed = s.dismissed + year)))
    }

    @Synchronized
    fun totals(year: Int): YearTotals? = load().years[year]
}

/** Where a due recap is shown. */
object YearRecapPlan {
    enum class Where { NONE, ISLAND, APP }

    /** On the island if the user has it on, otherwise inside the app. Nothing when no recap is due. */
    fun where(due: Boolean, islandOn: Boolean): Where = when {
        !due -> Where.NONE
        islandOn -> Where.ISLAND
        else -> Where.APP
    }
}
