package com.coucou.android.mochi.skin

import com.coucou.android.ReferenceFiles
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The skins shipped in the app are the PC's files, byte for byte: a skin added or changed there that is not copied here fails the build. */
class SkinAssetsTest {
    private val assets = File("src/main/assets/skins")
    private val pc get() = ReferenceFiles.file("windows/src/mochi/skin-files")

    @Test fun theAppShipsExactlyThePcsSkinFiles() {
        val here = assets.listFiles { f -> f.extension == "json" }!!.map { it.name }.sorted()
        val there = pc.listFiles { f -> f.extension == "json" }!!.map { it.name }.sorted()
        assertEquals(there, here)
        assertTrue(here.size >= 26)
        for (name in here) assertEquals("$name differs from the PC's", File(pc, name).readText(), File(assets, name).readText())
    }

    @Test fun everyShippedFileIsAUsableSkinWithItsFileNameAsId() {
        for (f in assets.listFiles { x -> x.extension == "json" }!!) {
            val s = SkinParser.parse(f.readText())
            assertTrue("${f.name} is not a usable skin", s != null)
            assertEquals(f.nameWithoutExtension, s!!.id)
        }
    }

    @Test fun theCatalogOffersThemSortedAsSkinValues() {
        SkinCatalog.install(assets.listFiles { f -> f.extension == "json" }!!.map { it.readText() })
        val all = SkinCatalog.selections()
        assertEquals(26, all.size)
        assertEquals(all.sorted(), all)
        assertTrue(all.all { it.startsWith("skin:") })
        assertTrue(SkinCatalog.isSelection("skin:alien"))
        assertTrue(!SkinCatalog.isSelection("skin:nope"))
        assertTrue(!SkinCatalog.isSelection("alien"))
        assertEquals("Alien", SkinCatalog.label("skin:alien"))
    }
}
