package com.coucou.android

import com.coucou.android.core.KeyValueStore
import com.coucou.android.core.Snow
import com.coucou.android.core.UserSettings
import com.coucou.android.core.WinterSeason
import com.coucou.android.mochi.outfit.Outfit
import com.coucou.android.mochi.outfit.Wardrobe
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

class WinterThemeTest {
    private fun d(y: Int, m: Int, day: Int) = LocalDate.of(y, m, day)

    @Test fun theWindowIsTwentyThirdOfDecemberToFifthOfJanuaryInclusive() {
        assertFalse(WinterSeason.isActive(d(2026, 12, 22)))
        assertTrue(WinterSeason.isActive(d(2026, 12, 23)))
        assertTrue(WinterSeason.isActive(d(2026, 12, 31)))
        assertTrue(WinterSeason.isActive(d(2027, 1, 1)))
        assertTrue(WinterSeason.isActive(d(2027, 1, 5)))
        assertFalse(WinterSeason.isActive(d(2027, 1, 6)))
    }

    @Test fun otherMonthsAreOutside() {
        assertFalse(WinterSeason.isActive(d(2026, 6, 23)))
        assertFalse(WinterSeason.isActive(d(2026, 12, 1)))
        assertFalse(WinterSeason.isActive(d(2027, 2, 3)))
    }

    @Test fun theClockIsInjectable() {
        val zone = ZoneId.of("Pacific/Auckland")
        fun at(iso: String) = Clock.fixed(Instant.parse(iso), zone)
        // Local date, not UTC: 22 Dec 23:30 UTC is already 23 Dec 12:30 in Auckland.
        assertTrue(WinterSeason.isActive(at("2026-12-22T23:30:00Z")))
        assertFalse(WinterSeason.isActive(at("2026-12-22T10:00:00Z")))
    }

    @Test fun theSwitchTurnsItOffAndNeverOnOutsideTheWindow() {
        assertTrue(WinterSeason.shows(true, d(2026, 12, 25)))
        assertFalse(WinterSeason.shows(false, d(2026, 12, 25)))
        assertFalse(WinterSeason.shows(true, d(2027, 1, 6)))
    }

    @Test fun itIsOnByDefaultAndTheSwitchIsSaved() {
        val m = HashMap<String, Any>()
        val store = object : KeyValueStore {
            override fun getBoolean(key: String, default: Boolean) = m[key] as? Boolean ?: default
            override fun getInt(key: String, default: Int) = m[key] as? Int ?: default
            override fun getFloat(key: String, default: Float) = m[key] as? Float ?: default
            override fun getString(key: String, default: String) = m[key] as? String ?: default
            override fun put(key: String, value: Any) { m[key] = value }
        }
        assertTrue(UserSettings().winterTheme)
        assertTrue(UserSettings.load(store).winterTheme)
        UserSettings.save(store, UserSettings(winterTheme = false))
        assertFalse(UserSettings.load(store).winterTheme)
    }

    @Test fun autoMochiWearsAScarfOnlyOnDaysTheSeasonLeavesBare() {
        // 28 December and 4 January: the season gives nothing, so the scarf.
        assertEquals(Outfit.SCARF, Wardrobe.winterOutfit("auto", d(2026, 12, 28), true))
        assertEquals(Outfit.SCARF, Wardrobe.winterOutfit("auto", d(2027, 1, 4), true))
        // Santa hat and party hat keep their days.
        assertEquals(Outfit.SANTA_HAT, Wardrobe.winterOutfit("auto", d(2026, 12, 24), true))
        assertEquals(Outfit.PARTY_HAT, Wardrobe.winterOutfit("auto", d(2027, 1, 1), true))
    }

    @Test fun aChosenOutfitIsNeverReplaced() {
        assertEquals(Outfit.NONE, Wardrobe.winterOutfit("none", d(2026, 12, 28), true))
        assertEquals(Outfit.CROWN, Wardrobe.winterOutfit("crown", d(2026, 12, 28), true))
    }

    @Test fun aChosenSkinIsNeverReplaced() {
        com.coucou.android.mochi.skin.SkinCatalog.install(listOf(
            """{ "id": "cat", "name": "Skin cat", "shapes": [ { "type": "ellipse", "x": 0, "y": 0, "w": "R", "h": 4, "fill": "#ff0000" } ] }""",
        ))
        val w = Wardrobe.wear("skin:cat", d(2026, 12, 28), true)
        assertEquals(Outfit.NONE, w.outfit)
        assertTrue(w.skin != null)
        com.coucou.android.mochi.skin.SkinCatalog.install(emptyList())
    }

    @Test fun withTheThemeOffOrOutsideTheWindowAutoIsAsItWas() {
        assertEquals(Outfit.NONE, Wardrobe.winterOutfit("auto", d(2026, 12, 28), false))
        assertEquals(Wardrobe.resolve("auto", d(2027, 3, 3)), Wardrobe.winterOutfit("auto", d(2027, 3, 3), false))
    }

    @Test fun snowIsTheSameEveryTimeAndStaysInsideTheArea() {
        assertEquals(Snow.flakes(), Snow.flakes())
        assertEquals(Snow.COUNT, Snow.flakes().size)
        for (f in Snow.flakes()) for (t in listOf(0.0, 0.5, 13.7, 1000.0)) {
            val (x, y) = Snow.position(f, t)
            assertTrue("x=$x", x in 0f..1f)
            assertTrue("y=$y", y in 0f..1f)
        }
    }

    @Test fun aFlakeFallsAndWrapsToTheTop() {
        val f = Snow.Flake(x = 0.5f, y0 = 0.9f, size = 0.005f, fallPerS = 0.1f, sway = 0f, phase = 0f, alpha = 0.5f)
        assertEquals(0.9f, Snow.position(f, 0.0).second, 1e-5f)
        assertEquals(0.95f, Snow.position(f, 0.5).second, 1e-5f)
        assertEquals(0.05f, Snow.position(f, 1.5).second, 1e-4f)
    }

    @Test fun snowRedrawsAtMostAboutTwentyTimesASecond() {
        assertTrue(Snow.shouldDraw(0.0))
        assertFalse(Snow.shouldDraw(0.016))
        assertTrue(Snow.shouldDraw(0.05))
    }
}
