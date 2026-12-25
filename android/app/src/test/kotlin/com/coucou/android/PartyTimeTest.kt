package com.coucou.android

import com.coucou.android.core.KeyValueStore
import com.coucou.android.core.PartyParticles
import com.coucou.android.core.PartyTime
import com.coucou.android.core.PartyTime.Kind
import com.coucou.android.core.UserSettings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId

class PartyTimeTest {
    private fun at(y: Int, m: Int, d: Int, h: Int = 12, min: Int = 0) = LocalDateTime.of(y, m, d, h, min)

    @Test fun christmasIsThe24thAndThe25thOnly() {
        assertNull(PartyTime.kind(at(2026, 12, 23, 23, 59)))
        assertEquals(Kind.CHRISTMAS, PartyTime.kind(at(2026, 12, 24, 0, 0)))
        assertEquals(Kind.CHRISTMAS, PartyTime.kind(at(2026, 12, 25, 23, 59)))
        assertNull(PartyTime.kind(at(2026, 12, 26, 0, 0)))
        assertNull(PartyTime.kind(at(2026, 12, 23)))
        assertNull(PartyTime.kind(at(2026, 12, 26)))
    }

    @Test fun newYearsEveStartsAt1800() {
        assertNull(PartyTime.kind(at(2026, 12, 31, 17, 59)))
        assertEquals(Kind.NEW_YEAR, PartyTime.kind(at(2026, 12, 31, 18, 0)))
        assertEquals(Kind.NEW_YEAR, PartyTime.kind(at(2026, 12, 31, 23, 59)))
    }

    @Test fun newYearsDayIsThe1stOfJanuaryOnly() {
        assertEquals(Kind.NEW_YEAR, PartyTime.kind(at(2027, 1, 1, 0, 0)))
        assertEquals(Kind.NEW_YEAR, PartyTime.kind(at(2027, 1, 1, 23, 59)))
        assertNull(PartyTime.kind(at(2027, 1, 2)))
        assertNull(PartyTime.kind(at(2027, 1, 5)))
        assertNull(PartyTime.kind(at(2027, 1, 6)))
    }

    @Test fun otherDaysHaveNoGreeting() {
        assertNull(PartyTime.kind(at(2026, 6, 24)))
        assertNull(PartyTime.kind(at(2026, 7, 25)))
        assertNull(PartyTime.kind(at(2027, 12, 1)))
    }

    @Test fun theClockIsInjectableAndLocal() {
        val zone = ZoneId.of("Pacific/Auckland")
        // 31 Dec 17:30 UTC is already 1 Jan 06:30 in Auckland.
        assertEquals(Kind.NEW_YEAR, PartyTime.kind(Clock.fixed(Instant.parse("2026-12-31T17:30:00Z"), zone)))
        assertNull(PartyTime.kind(Clock.fixed(Instant.parse("2026-12-31T04:00:00Z"), zone)))
    }

    @Test fun itShowsOncePerDayAndTheSwitchAndReducedMotionTurnItOff() {
        val xmas = at(2026, 12, 24, 9, 0)
        assertEquals(Kind.CHRISTMAS, PartyTime.shows(true, false, xmas, ""))
        assertEquals(Kind.CHRISTMAS, PartyTime.shows(true, false, xmas, "2026-12-23"))
        assertNull("already shown today", PartyTime.shows(true, false, xmas, "2026-12-24"))
        assertEquals("the next day is a new one", Kind.CHRISTMAS, PartyTime.shows(true, false, at(2026, 12, 25), "2026-12-24"))
        assertNull("switch off", PartyTime.shows(false, false, xmas, ""))
        assertNull("animations off", PartyTime.shows(true, true, xmas, ""))
        assertNull("not a party day", PartyTime.shows(true, false, at(2026, 12, 26), ""))
    }

    @Test fun newYearsEveAndNewYearsDayAreTwoDays() {
        assertEquals(Kind.NEW_YEAR, PartyTime.shows(true, false, at(2026, 12, 31, 18, 0), ""))
        assertNull(PartyTime.shows(true, false, at(2026, 12, 31, 23, 0), "2026-12-31"))
        assertEquals(Kind.NEW_YEAR, PartyTime.shows(true, false, at(2027, 1, 1, 8, 0), "2026-12-31"))
        assertEquals("2026-12-31", PartyTime.dayKey(LocalDate.of(2026, 12, 31)))
    }

    @Test fun theSwitchIsOnByDefaultAndSaved() {
        val m = HashMap<String, Any>()
        val store = object : KeyValueStore {
            override fun getBoolean(key: String, default: Boolean) = m[key] as? Boolean ?: default
            override fun getInt(key: String, default: Int) = m[key] as? Int ?: default
            override fun getFloat(key: String, default: Float) = m[key] as? Float ?: default
            override fun getString(key: String, default: String) = m[key] as? String ?: default
            override fun put(key: String, value: Any) { m[key] = value }
        }
        assertTrue(UserSettings().party)
        UserSettings.save(store, UserSettings(party = false))
        assertFalse(UserSettings.load(store).party)
    }

    @Test fun theGreetingsLastAFewSeconds() {
        assertTrue(PartyTime.durationS(Kind.CHRISTMAS) in 3f..15f)
        assertTrue(PartyTime.durationS(Kind.NEW_YEAR) in 3f..15f)
    }

    @Test fun burstsAreTheSameEveryTimeAndStayInTheSky() {
        assertEquals(PartyParticles.bursts(), PartyParticles.bursts())
        for (b in PartyParticles.bursts()) {
            assertTrue(b.x in 0f..1f && b.y in 0f..0.5f)
            assertTrue(b.colour in PartyParticles.COLOURS.indices)
        }
    }

    @Test fun sparksExistOnlyDuringTheirLifeAndFadeOut() {
        val b = PartyParticles.Burst(1f, 0.5f, 0.3f, 0)
        assertTrue(PartyParticles.sparks(b, 0.9f).isEmpty())
        assertTrue(PartyParticles.sparks(b, 1f + PartyParticles.SPARK_LIFE_S + 0.01f).isEmpty())
        val early = PartyParticles.sparks(b, 1.1f)
        val late = PartyParticles.sparks(b, 2.4f)
        assertEquals(PartyParticles.SPARKS, early.size)
        assertTrue(early[0].alpha > late[0].alpha)
        // They fly outward: farther from the centre later on.
        assertTrue(Math.hypot(late[0].dx.toDouble(), late[0].dy.toDouble()) > Math.hypot(early[0].dx.toDouble(), early[0].dy.toDouble()))
    }

    @Test fun confettiStaysInsideTheAreaAndWraps() {
        assertEquals(PartyParticles.confetti(), PartyParticles.confetti())
        for (p in PartyParticles.confetti()) for (t in listOf(0f, 1.3f, 9f, 500f)) {
            val (x, y) = PartyParticles.position(p, t)
            assertTrue("x=$x", x in 0f..1f)
            assertTrue("y=$y", y in 0f..1f)
            assertTrue(PartyParticles.angle(p, t) in 0f..360f)
        }
    }

    @Test fun theGreetingRunsOnlyWhileTheAppIsOnScreenAndUsesNoPicturesOrNetwork() {
        val src = File("src/main/kotlin/com/coucou/android/ui/PartyOverlay.kt").readText()
        assertTrue(src.contains("repeatOnLifecycle(Lifecycle.State.STARTED)"))
        assertFalse(Regex("""painterResource|imageResource|ImageBitmap|java\.net|okhttp|Lottie""").containsMatchIn(src))
        val main = File("src/main/kotlin/com/coucou/android/MainActivity.kt").readText()
        assertTrue("never shown with animations off", main.contains("model.partyDue(com.coucou.android.ui.reducedMotion())"))
        assertTrue("the recap follows it", main.contains("party == null"))
    }

    @Test fun santaFliesOnChristmasDayOnly() {
        assertTrue(PartyTime.santaFlies(java.time.LocalDate.of(2026, 12, 25)))
        assertFalse(PartyTime.santaFlies(java.time.LocalDate.of(2026, 12, 24)))
        assertFalse(PartyTime.santaFlies(java.time.LocalDate.of(2027, 1, 1)))
    }
}
