package com.coucou.android

import com.coucou.android.core.RecapStory
import com.coucou.android.core.RecapStory.Persona
import com.coucou.android.core.RecapStory.Slide
import com.coucou.android.core.YearTotals
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RecapStoryTest {
    private fun totals(finished: Int = 0, allowed: Int = 0, denied: Int = 0, agents: Map<String, Int> = emptyMap()) =
        YearTotals(2026, LocalDate.of(2026, 12, 23), finished, allowed, denied, agents)

    @Test fun aSlideWithNothingToSayIsLeftOut() {
        assertEquals(listOf(Slide.INTRO, Slide.PERSONA, Slide.SUMMARY), RecapStory.slides(totals(allowed = 1)))
        assertEquals(Slide.entries.toList(), RecapStory.slides(totals(1, 1, 0, mapOf("a" to 1))))
    }

    @Test fun oneRefusalNeverReadsAsAllAllowed() {
        assertEquals(99, RecapStory.allowedPercent(totals(allowed = 999, denied = 1)))
        assertNull(RecapStory.allowedPercent(totals(finished = 4)))
    }

    @Test fun theTypeFollowsHowOftenYouSaidYes() {
        assertEquals(Persona.TRUSTING, RecapStory.persona(totals(allowed = 90, denied = 10)))
        assertEquals(Persona.BALANCED, RecapStory.persona(totals(allowed = 89, denied = 11)))
        assertEquals(Persona.BALANCED, RecapStory.persona(totals(allowed = 70, denied = 30)))
        assertEquals(Persona.CAREFUL, RecapStory.persona(totals(allowed = 69, denied = 31)))
        assertEquals(Persona.HANDS_OFF, RecapStory.persona(totals(finished = 4)))
    }

    @Test fun theTopThreeAreBestFirstAndTiesGoById() {
        val t = totals(agents = mapOf("d" to 1, "c" to 5, "b" to 5, "a" to 2))
        assertEquals(listOf("b" to 5, "c" to 5, "a" to 2), RecapStory.top(t))
    }

    @Test fun aTapOnTheStartSideGoesBackAndTheStoryStopsAtItsEnds() {
        assertTrue(RecapStory.tapGoesBack(10f, 300f, rtl = false))
        assertFalse(RecapStory.tapGoesBack(200f, 300f, rtl = false))
        assertTrue(RecapStory.tapGoesBack(290f, 300f, rtl = true))
        assertEquals(0, RecapStory.move(0, back = true, count = 5))
        assertEquals(4, RecapStory.move(4, back = false, count = 5))
        assertEquals(2, RecapStory.move(1, back = false, count = 5))
    }
}
