package com.coucou.android.mochi.skin

import com.coucou.android.link.ServerMsg
import com.coucou.android.link.Wire
import com.coucou.android.mochi.MochiEngine
import com.coucou.android.mochi.SoundSink
import com.coucou.android.mochi.outfit.Outfit
import com.coucou.android.mochi.outfit.Wardrobe
import java.time.LocalDate
import kotlin.random.Random
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** How a skin is chosen, stored, received from the computer and worn by the engine. */
class SkinWearingTest {
    private fun file(id: String, extra: String = "") =
        """{ "id": "$id", "name": "Skin $id", $extra "shapes": [ { "type": "ellipse", "x": 0, "y": 0, "w": "R", "h": 4, "fill": "#ff0000" } ] }"""

    @Before fun catalog() {
        SkinCatalog.install(listOf(file("zebra"), file("apple", extra = """"body": ["#ff0000", "#aa0000"], "lookRange": 0.4,""")))
    }

    @After fun clean() { SkinCatalog.install(emptyList()) }

    private val day = LocalDate.of(2026, 10, 10) // witch hat season

    @Test fun aSkinValueIsAChoiceOfTheWardrobeLikeAnOutfit() {
        assertTrue(Wardrobe.isSelection("skin:apple"))
        assertEquals("skin:apple", Wardrobe.parse("skin:apple"))
        assertEquals("skin:apple", Wardrobe.parseLocal("skin:apple"))
        assertEquals("a skin this build has not got reads as auto, like an unknown outfit", "auto", Wardrobe.parse("skin:nope"))
        assertEquals("computer", Wardrobe.parseLocal("skin:nope"))
        assertEquals("auto", Wardrobe.parse("apple"))
    }

    @Test fun followingTheComputerWearsItsSkin() {
        assertEquals("skin:zebra", Wardrobe.choose(Wardrobe.FOLLOW, "skin:zebra"))
        assertEquals("skin:apple", Wardrobe.choose("skin:apple", "beanie"))
        assertEquals("auto", Wardrobe.choose(Wardrobe.FOLLOW, "skin:gone"))
    }

    @Test fun wearingASkinIsNoBuiltInOutfit() {
        val w = Wardrobe.wear("skin:apple", day)
        assertEquals(Outfit.NONE, w.outfit)
        assertEquals("apple", w.skin!!.id)
        val beanie = Wardrobe.wear("beanie", day)
        assertEquals(Outfit.BEANIE, beanie.outfit)
        assertNull(beanie.skin)
        assertEquals("auto still follows the seasons", Outfit.WITCH_HAT, Wardrobe.wear("auto", day).outfit)
    }

    @Test fun theWardrobeListsTheOutfitsThenTheSkinsByName() {
        val all = Wardrobe.allSelections()
        assertEquals(Wardrobe.SELECTIONS + listOf("skin:apple", "skin:zebra"), all)
        assertEquals("Skin apple", Wardrobe.skinLabel("skin:apple"))
        assertNull(Wardrobe.skinLabel("beanie"))
    }

    @Test fun theComputersPrefsMessageCanCarryASkin() {
        assertEquals(ServerMsg.Prefs("skin:zebra"), Wire.decodeServer("""{"type":"prefs","outfit":"skin:zebra"}"""))
        assertNull(Wire.decodeServer("""{"type":"prefs","outfit":"skin:nope"}"""))
        assertNull(Wire.decodeServer("""{"type":"prefs","outfit":"skin:"}"""))
    }

    // ── The engine ──────────────────────────────────────────────────────────────

    private class Clock { var ms = 10_000.0 }
    private fun engine(c: Clock) = MochiEngine({ c.ms }, Random(1), SoundSink { })
    private fun MochiEngine.run(c: Clock, ms: Int) { repeat(ms / 16) { c.ms += 16; update(0.016) } }
    private fun skin(id: String) = SkinCatalog.skinFor("skin:$id")!!

    @Test fun aSkinDropsInLikeAnOutfitAndTurnsTheBodyAsOnePiece() {
        val c = Clock()
        val e = engine(c)
        assertFalse(e.rigidRoll)
        e.setWorn(Outfit.NONE, skin("apple"))
        assertEquals("chosen at once", "apple", e.skin!!.id)
        e.run(c, 500)
        assertEquals(1.0, e.outfitPresence, 1e-9)
        assertTrue(e.rigidRoll)
    }

    @Test fun aSkinLeavesOver180msAndThenIsGone() {
        val c = Clock()
        val e = engine(c)
        e.setWorn(Outfit.NONE, skin("apple"), animated = false)
        assertEquals(1.0, e.outfitPresence, 0.0)
        e.setWorn(Outfit.NONE, null)
        assertNotNull("still drawn while it leaves", e.skin)
        e.run(c, 240)
        assertNull(e.skin)
        assertEquals(0.0, e.outfitPresence, 1e-9)
        assertFalse(e.rigidRoll)
    }

    @Test fun anotherSkinWaitsForTheFirstToLeave() {
        val c = Clock()
        val e = engine(c)
        e.setWorn(Outfit.NONE, skin("apple"), animated = false)
        e.setWorn(Outfit.NONE, skin("zebra"))
        assertEquals("apple", e.skin!!.id)
        e.run(c, 100)
        assertEquals("apple", e.skin!!.id)
        e.run(c, 500) // the first leaves (180 ms), the second drops in (350 ms)
        assertEquals("zebra", e.skin!!.id)
        assertEquals(1.0, e.outfitPresence, 1e-9)
    }

    @Test fun theSameSkinAgainChangesNothing() {
        val c = Clock()
        val e = engine(c)
        e.setWorn(Outfit.NONE, skin("apple"), animated = false)
        val before = e.skin
        e.setWorn(Outfit.NONE, skin("apple"))
        assertSame(before, e.skin)
        assertEquals(1.0, e.outfitPresence, 0.0)
    }

    @Test fun aSkinReplacesABuiltInOutfitAndBack() {
        val c = Clock()
        val e = engine(c)
        e.setOutfit(Outfit.CROWN, animated = false)
        e.setWorn(Outfit.NONE, skin("apple"))
        e.run(c, 600)
        assertEquals(Outfit.NONE, e.outfit)
        assertEquals("apple", e.skin!!.id)
        e.setOutfit(Outfit.BEANIE)
        e.run(c, 600)
        assertEquals(Outfit.BEANIE, e.outfit)
        assertNull(e.skin)
    }
}
