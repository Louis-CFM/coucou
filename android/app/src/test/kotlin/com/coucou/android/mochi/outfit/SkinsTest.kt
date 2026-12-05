package com.coucou.android.mochi.outfit

import com.coucou.android.mochi.MochiEngine
import com.coucou.android.mochi.SoundSink
import java.time.LocalDate
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SkinsTest {
    @Test fun allTwentySixBundledSkinsLoadAndOrderMatchesWardrobe() {
        Skins.ensureLoaded()
        val ids = Skins.skinSelections()
        assertEquals(26, ids.size)
        assertTrue(ids.contains("skin:alien"))
        assertTrue(ids.contains("skin:angelWings"))
        assertTrue(ids.contains("skin:topHat"))
        assertTrue(ids.contains("skin:watermelonSlice"))
        val all = Wardrobe.allSelections()
        assertEquals(Wardrobe.SELECTIONS.size + 26, all.size)
        assertEquals("auto", all.first())
        assertEquals("skin:alien", all[Wardrobe.SELECTIONS.size])
    }

    @Test fun everyBundledSkinRendersIconAndAllLayersWithoutNaN() {
        Skins.ensureLoaded()
        val head = makeHead(30.0, yaw = 0.25, pitch = -0.1, physDx = 0.05, physDy = -0.05)
        val state = Skins.SkinState(presence = 1.0, morph = 0.0)
        for (sel in Skins.skinSelections()) {
            val skin = Skins.skinFor(sel)
            assertNotNull("missing skin $sel", skin)
            val iconRec = RecGfx()
            Skins.drawSkinIcon(Ctx2D(iconRec), 40.0, skin!!)
            assertTrue("$sel icon drew ops", iconRec.result().length() > 0)

            var totalOps = 0
            for (layer in Skins.SkinLayer.entries) {
                val rec = RecGfx()
                Skins.drawSkin(Ctx2D(rec), skin, head, state, layer)
                totalOps += rec.result().length()
            }
            assertTrue("$sel body/front/behind drew ops", totalOps > 0)
        }
    }

    @Test fun adversarialAndBrokenSkinJsonIsRejectedSafely() {
        assertNull(Skins.parseJson("{}"))
        assertNull(Skins.parseJson("""{"id":"../bad","name":"Bad","shapes":[]}"""))
        assertNull(Skins.parseJson("""{"id":"bad","name":"","shapes":[]}"""))
        assertNull(Skins.parseJson("""{"id":"bad","name":"Eval","shapes":[{"type":"rect","x":"constructor","y":0,"w":1,"h":1}]}"""))
        assertNull(Skins.parseJson("""{"id":"bad","name":"Long","shapes":[{"type":"rect","x":"${"1+".repeat(120)}1","y":0,"w":1,"h":1}]}"""))
        assertNull(Skins.parseJson("""{"id":"bad","name":"Color","body":["javascript:alert(1)","#fff"],"shapes":[]}"""))
    }

    @Test fun unknownSkinPreferenceFallsBackToAutoAndKnownSkinResolvesCleanly() {
        Skins.ensureLoaded()
        assertEquals("skin:alien", Wardrobe.parse("skin:alien"))
        assertEquals("auto", Wardrobe.parse("skin:doesNotExist"))
        assertEquals("computer", Wardrobe.parseLocal("skin:doesNotExist"))
        assertEquals("skin:robot", Wardrobe.parseLocal("skin:robot"))

        val oct10 = LocalDate.of(2026, 10, 10)
        assertEquals("skin:robot", Wardrobe.resolveSelection("skin:robot", oct10))
        assertEquals(Outfit.WITCH_HAT.id, Wardrobe.resolveSelection("auto", oct10))

        var ms = 0.0
        val engine = MochiEngine({ ms }, Random(1), SoundSink { })
        engine.setOutfit("skin:alien", animated = false)
        assertEquals("skin:alien", engine.outfitId)
        assertEquals(Outfit.NONE, engine.outfit)
        assertEquals(1.0, engine.outfitPresence, 0.0)
        assertTrue(engine.rigidRoll)
        assertEquals(0.5, SkinOutfits.lookRange("skin:alien"), 1e-6)
        assertNotNull(SkinOutfits.bodyColors("skin:alien"))
    }
}
