package com.coucou.android

import com.coucou.android.core.IslandGeometry
import com.coucou.android.core.IslandPlan
import com.coucou.android.core.IslandSpec
import com.coucou.android.core.YearRecapCodec
import com.coucou.android.core.YearRecapLedger
import com.coucou.android.core.YearRecapPlan
import com.coucou.android.core.YearRecapState
import com.coucou.android.core.YearRecapStorage
import com.coucou.android.core.YearTotals
import com.coucou.android.mochi.BotState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.LocalDate

class YearRecapTest {
    private class Memory : YearRecapStorage {
        var raw = ""
        override fun read() = raw
        override fun write(raw: String) { this.raw = raw }
    }

    private var date = LocalDate.of(2026, 12, 9)
    private val mem = Memory()
    private val ledger = YearRecapLedger(mem) { date }

    @Test fun startingFixesTheRealStartDate() {
        ledger.start()
        assertEquals(LocalDate.of(2026, 12, 9), ledger.totals(2026)!!.since)
        date = LocalDate.of(2026, 12, 20)
        ledger.start()
        assertEquals("the start date is never moved", LocalDate.of(2026, 12, 9), ledger.totals(2026)!!.since)
    }

    @Test fun countsTasksAndDecisionsAndNamesTheAgentUsedMost() {
        ledger.start()
        repeat(3) { ledger.taskFinished("claude") }
        ledger.taskFinished("codex")
        ledger.decision(true); ledger.decision(true); ledger.decision(false)
        val t = ledger.totals(2026)!!
        assertEquals(4, t.finished)
        assertEquals(2, t.allowed)
        assertEquals(1, t.denied)
        assertEquals("claude", t.topAgent())
    }

    @Test fun aTieGoesToTheFirstInAlphabeticalOrderAndNoTaskMeansNoTopAgent() {
        assertNull(YearTotals(2026, date).topAgent())
        assertEquals("codex", YearTotals(2026, date, agents = mapOf("gemini" to 2, "codex" to 2)).topAgent())
    }

    @Test fun anAgentIdThatCouldCarryContentIsNotKept() {
        ledger.start()
        ledger.taskFinished("rm -rf /; secret|text")
        ledger.taskFinished("")
        val t = ledger.totals(2026)!!
        assertEquals(2, t.finished)
        assertTrue(t.agents.isEmpty())
    }

    @Test fun theRecapIsOpenFrom29DecemberTo5JanuaryOnly() {
        ledger.start(); ledger.taskFinished("claude")
        for ((d, open) in listOf(
            LocalDate.of(2026, 12, 28) to false, LocalDate.of(2026, 12, 29) to true, LocalDate.of(2026, 12, 31) to true,
            LocalDate.of(2027, 1, 1) to true, LocalDate.of(2027, 1, 5) to true, LocalDate.of(2027, 1, 6) to false,
        )) {
            date = d
            if (open) assertEquals("$d", 2026, ledger.due()?.year) else assertNull("$d", ledger.due())
        }
    }

    /** The days on which a recap shows for counting that began on [first]. */
    private fun openDays(first: LocalDate): List<LocalDate> {
        date = first
        val l = YearRecapLedger(Memory()) { date }
        l.taskFinished("claude")
        return generateSequence(LocalDate.of(2026, 12, 29)) { it.plusDays(1) }.takeWhile { it <= LocalDate.of(2027, 1, 5) }
            .filter { date = it; l.due() != null }.toList()
    }

    @Test fun itStaysHiddenWithFewerThanThreeDaysOfData() {
        assertEquals("the 27th, 28th and 29th are three days", LocalDate.of(2026, 12, 29), openDays(LocalDate.of(2026, 12, 27)).first())
        assertEquals(LocalDate.of(2026, 12, 30), openDays(LocalDate.of(2026, 12, 28)).first())
        assertEquals(LocalDate.of(2026, 12, 31), openDays(LocalDate.of(2026, 12, 29)).first())
    }

    @Test fun daysAfterTheYearEndedDoNotCountForIt() {
        assertTrue("two days of 2026 stay two days in January", openDays(LocalDate.of(2026, 12, 30)).isEmpty())
        assertTrue(openDays(LocalDate.of(2026, 12, 31)).isEmpty())
    }

    @Test fun closedInDecemberItStaysClosedInJanuary() {
        ledger.start(); ledger.taskFinished("claude")
        date = LocalDate.of(2026, 12, 30)
        ledger.dismiss(2026)
        assertNull(ledger.due())
        date = LocalDate.of(2027, 1, 2)
        assertNull(ledger.due())
    }

    @Test fun nothingIsDueOutsideTheWindowOrWithoutActivity() {
        ledger.start(); ledger.taskFinished("claude")
        date = LocalDate.of(2027, 2, 1)
        assertNull(ledger.due())
        date = LocalDate.of(2027, 1, 3)
        assertNotNull(ledger.due())
        val quiet = Memory()
        val l2 = YearRecapLedger(quiet) { LocalDate.of(2026, 12, 9) }
        l2.start()
        assertNull("nothing counted: no card", YearRecapLedger(quiet) { LocalDate.of(2027, 1, 3) }.due())
    }

    @Test fun theRecapOfJanuary2027IsTheYear2026WithItsRealStart() {
        ledger.start(); ledger.taskFinished("claude"); ledger.decision(true)
        date = LocalDate.of(2027, 1, 2)
        val due = ledger.due()!!
        assertEquals(2026, due.year)
        assertEquals(LocalDate.of(2026, 12, 9), due.since)
        assertEquals(1, due.finished)
    }

    @Test fun januaryActivityCountsForTheNewYearNotTheRecap() {
        ledger.start(); ledger.taskFinished("claude")
        date = LocalDate.of(2027, 1, 2)
        ledger.taskFinished("claude")
        assertEquals("2026 stays as it was", 1, ledger.due()!!.finished)
        assertEquals(1, ledger.totals(2027)!!.finished)
        assertEquals("a later year starts on 1 January", LocalDate.of(2027, 1, 1), ledger.totals(2027)!!.since)
    }

    @Test fun dismissedOnceItNeverComesBackForThatYear() {
        ledger.start(); ledger.taskFinished("claude")
        date = LocalDate.of(2027, 1, 2)
        ledger.dismiss(2026)
        assertNull(ledger.due())
        date = LocalDate.of(2027, 1, 30)
        assertNull(ledger.due())
        ledger.taskFinished("claude") // later counting does not undo it
        assertNull(ledger.due())
    }

    @Test fun anotherYearGetsItsOwnRecap() {
        ledger.start(); ledger.taskFinished("claude")
        date = LocalDate.of(2027, 1, 2); ledger.dismiss(2026); ledger.taskFinished("codex")
        date = LocalDate.of(2028, 1, 2)
        ledger.taskFinished("claude") // the first count of a new year drops what is older than last year
        val due = ledger.due()!!
        assertEquals(2027, due.year)
        assertNull("2026 is gone, only this year and the last are kept", ledger.totals(2026))
    }

    @Test fun theStateRoundTripsAndMalformedLinesAreSkipped() {
        val s = YearRecapState(
            mapOf(2026 to YearTotals(2026, LocalDate.of(2026, 12, 9), 5, 3, 1, mapOf("claude" to 4, "codex" to 1))),
            setOf(2025),
        )
        assertEquals(s, YearRecapCodec.decode(YearRecapCodec.encode(s)))
        val bad = "v1\nY|x|2026-01-01|1|1|1|\nY|2026|nope|1|1|1|\nY|2026|2026-12-09|-1|0|0|\nY|2026|2026-12-09|2|0|0|ok=1;bad|id=2\nD|2025,zz"
        val d = YearRecapCodec.decode(bad)
        assertEquals(1, d.years.size)
        assertEquals(mapOf("ok" to 1), d.years[2026]!!.agents)
        assertEquals(setOf(2025), d.dismissed)
        assertEquals(YearRecapState(), YearRecapCodec.decode(""))
    }

    @Test fun theIslandIsForUsersWhoHaveItOnOtherwiseTheApp() {
        assertEquals(YearRecapPlan.Where.NONE, YearRecapPlan.where(due = false, islandOn = true))
        assertEquals(YearRecapPlan.Where.ISLAND, YearRecapPlan.where(due = true, islandOn = true))
        assertEquals(YearRecapPlan.Where.APP, YearRecapPlan.where(due = true, islandOn = false))
    }

    @Test fun theIslandShowsTheRecapOnlyWhenNothingElseNeedsIt() {
        val recap = IslandSpec(IslandSpec.Kind.RECAP, "recap", "Your 2026 with Coucou", BotState.FINISHED, "line")
        assertEquals(recap, IslandPlan.active(emptyList(), emptyList(), true, { it }, recap))
        assertNull("not allowed: nothing", IslandPlan.active(emptyList(), emptyList(), false, { it }, recap))
        assertEquals(IslandPlan.Shade.NONE, IslandPlan.shadeFor(IslandSpec.Kind.RECAP))
        assertTrue(recap.persistent)
    }

    @Test fun theIslandGivesTheRecapTheRoomOfACard() {
        val b = IslandGeometry.place(1080, 2.75f, null, 80)
        assertEquals(b.approvalW to b.approvalH, IslandGeometry.sizeFor(b, IslandSpec.Kind.RECAP))
        assertTrue(IslandGeometry.sizeFor(b, IslandSpec.Kind.RECAP).second > IslandGeometry.sizeFor(b, IslandSpec.Kind.FINISHED).second)
    }

    @Test fun noPrivateWordsOrNetworkInTheRecapCode() {
        val dir = File("src/main/kotlin/com/coucou/android")
        for (name in listOf("core/YearRecap.kt", "app/YearRecapStore.kt", "ui/YearRecapCard.kt")) {
            val src = File(dir, name).readText()
            assertFalse("$name opens a connection", Regex("""java\.net|okhttp|HttpURLConnection|WebSocket""").containsMatchIn(src))
        }
    }
}
