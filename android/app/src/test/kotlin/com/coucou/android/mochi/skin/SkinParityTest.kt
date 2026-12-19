package com.coucou.android.mochi.skin

import com.coucou.android.ReferenceFiles
import com.coucou.android.mochi.outfit.Ctx2D
import com.coucou.android.mochi.outfit.Head
import com.coucou.android.mochi.outfit.OutfitState
import com.coucou.android.mochi.outfit.RecGfx
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * The Kotlin skins against the TypeScript ones: android/tools/skin-trace.mjs runs windows/src/mochi/skins.ts on all 26 shipped skins
 * (five head poses, the fade and drop-in states, the three layers, the wardrobe icon) and this test replays the same cases with the
 * port and compares every drawing call, number by number. Skipped without node.
 */
class SkinParityTest {
    private fun node(): Boolean = try {
        ProcessBuilder("node", "--version").redirectErrorStream(true).start().also { it.inputStream.readBytes() }.waitFor() == 0
    } catch (_: Exception) { false }

    private fun trace(): JSONObject {
        assumeTrue("node not available", node())
        val setup = ReferenceFiles.file("windows/tests/setup.mjs").absolutePath
        val script = ReferenceFiles.file("android/tools/skin-trace.mjs").absolutePath
        val out = File.createTempFile("skin-trace", ".json")
        try {
            val p = ProcessBuilder("node", "--import", setup, script).redirectOutput(out).redirectError(ProcessBuilder.Redirect.INHERIT)
                .directory(ReferenceFiles.file("windows")).start()
            assertTrue("trace timed out", p.waitFor(180, TimeUnit.SECONDS))
            assertEquals("trace failed", 0, p.exitValue())
            return JSONObject(out.readText())
        } finally { out.delete() }
    }

    /** The shipped files as the PC has them (not the app's copies: SkinAssetsTest keeps those equal). */
    private fun reference(): Map<String, Skin> =
        ReferenceFiles.file("windows/src/mochi/skin-files").listFiles { f -> f.extension == "json" }!!.sortedBy { it.name }
            .mapNotNull { SkinParser.parse(it.readText()) }.associateBy { it.id }

    private fun replay(c: JSONObject, skins: Map<String, Skin>): JSONArray {
        val rec = RecGfx()
        val ctx = Ctx2D(rec)
        val skin = skins.getValue(c.getString("id"))
        when (val kind = c.getString("kind")) {
            "icon" -> drawSkinIcon(ctx, c.getDouble("size"), skin)
            else -> {
                val hd = c.getJSONObject("head")
                val st = c.getJSONObject("state")
                val h = Head(hd.getDouble("R"), hd.getDouble("rx"), hd.getDouble("ry"), hd.getDouble("yaw"), hd.getDouble("pitch"), 0.0, 0.0)
                val layer = when (kind) { "behind" -> Layer.BEHIND; "body" -> Layer.BODY; else -> Layer.FRONT }
                drawSkin(ctx, skin, h, OutfitState(st.getDouble("presence"), st.getDouble("morph")), layer)
            }
        }
        return rec.result()
    }

    private fun same(path: String, a: Any?, b: Any?) {
        when {
            a is JSONArray && b is JSONArray -> {
                assertEquals("$path length", a.length(), b.length())
                for (i in 0 until a.length()) same("$path[$i]", a.get(i), b.get(i))
            }
            a is Number && b is Number -> {
                val x = a.toDouble()
                val y = b.toDouble()
                assertTrue("$path: $x vs $y", abs(x - y) <= 1e-7 * maxOf(1.0, abs(x), abs(y)))
            }
            else -> assertEquals(path, a, b)
        }
    }

    @Test fun thePhoneReadsExactlyTheSkinsThePcReads() {
        val t = trace()
        val pc = (0 until t.getJSONArray("skins").length()).map { t.getJSONArray("skins").getString(it) }
        assertEquals(26, pc.size)
        assertEquals(pc, reference().keys.sorted())
    }

    @Test fun everyDrawingCallMatchesTheTypeScriptOriginal() {
        val t = trace()
        val skins = reference()
        val cases = t.getJSONArray("cases")
        assertTrue(cases.length() > 700)
        var compared = 0
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val label = "${c.getString("kind")} ${c.getString("id")} " + (c.optJSONObject("head")?.toString() ?: "") + (c.optJSONObject("state")?.toString() ?: "")
            same(label, c.getJSONArray("ops"), replay(c, skins))
            compared += c.getJSONArray("ops").length()
        }
        assertTrue("only $compared calls compared", compared > 10_000)
    }

    @Test fun theTraceReallyDrawsSomethingForEverySkin() {
        val t = trace()
        val drawn = HashSet<String>()
        val cases = t.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            if (c.getJSONArray("ops").length() > 0) drawn.add(c.getString("id"))
        }
        assertEquals(26, drawn.size)
    }
}
