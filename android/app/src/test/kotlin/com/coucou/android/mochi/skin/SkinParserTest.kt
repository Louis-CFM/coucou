package com.coucou.android.mochi.skin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The checks on a skin file (windows/src/mochi/skins.ts `parseSkin`): a broken file is refused, a good one keeps its order. */
class SkinParserTest {
    private fun skin(body: String, id: String = "\"x\"", extra: String = "") =
        """{ "id": $id, "name": "X", $extra "shapes": [ $body ] }"""

    private val ellipse = """{ "type": "ellipse", "x": 0, "y": 0, "w": "R", "h": 4, "fill": "#ff0000" }"""

    @Test fun aSmallSkinIsRead() {
        val s = SkinParser.parse(skin(ellipse))
        assertNotNull(s)
        assertEquals("x", s!!.id)
        assertEquals(Kind.HAT, s.kind)
        assertEquals(Layer.FRONT, s.layer)
        assertEquals(1.0, s.lookRange, 0.0)
        assertNull(s.body); assertNull(s.glow)
    }

    @Test fun theVarsKeepTheOrderOfTheFile() {
        val s = SkinParser.parse(skin(ellipse, extra = """"vars": { "zz": "R", "aa": "zz*2", "mm": "aa+1" },"""))!!
        assertEquals(listOf("zz", "aa", "mm"), s.vars.map { it.first })
    }

    @Test fun kindLayerBodyGlowAndLookRangeAreRead() {
        val s = SkinParser.parse(skin(ellipse, extra = """"kind": "face", "layer": "behind", "body": ["#112233", "rgba(1,2,3,0.5)"], "glow": "#a3e635", "lookRange": 0.01,"""))!!
        assertEquals(Kind.FACE, s.kind)
        assertEquals(Layer.BEHIND, s.layer)
        assertEquals("#112233" to "rgba(1,2,3,0.5)", s.body)
        assertEquals("#a3e635", s.glow)
        assertEquals("the range is kept between 0.1 and 1", 0.1, s.lookRange, 0.0)
        assertEquals(1.0, SkinParser.parse(skin(ellipse, extra = """"lookRange": 7,"""))!!.lookRange, 0.0)
    }

    @Test fun aBadIdOrNameRefusesTheFile() {
        assertNull(SkinParser.parse(skin(ellipse, id = "\"has space\"")))
        assertNull(SkinParser.parse(skin(ellipse, id = "\"" + "a".repeat(41) + "\"")))
        assertNull(SkinParser.parse(skin(ellipse, id = "7")))
        assertNull(SkinParser.parse("""{ "id": "x", "name": "", "shapes": [] }"""))
        assertNull(SkinParser.parse("""{ "id": "x", "name": "${"n".repeat(41)}", "shapes": [] }"""))
        assertNull(SkinParser.parse("""{ "id": "x", "name": "X" }"""))
        assertNull(SkinParser.parse("not json"))
        assertNull(SkinParser.parse("[]"))
    }

    @Test fun aBadFormulaColourOrShapeRefusesTheFile() {
        assertNull(SkinParser.parse(skin("""{ "type": "ellipse", "x": "1 +", "y": 0, "w": 1, "h": 1 }""")))
        assertNull(SkinParser.parse(skin("""{ "type": "ellipse", "x": 0, "y": 0, "w": 1, "h": 1, "fill": "red" }""")))
        assertNull(SkinParser.parse(skin("""{ "type": "ellipse", "x": 0, "y": 0, "w": 1, "h": 1, "fill": null }""")))
        assertNull(SkinParser.parse(skin("""{ "type": "star", "x": 0 }""")))
        assertNull(SkinParser.parse(skin(ellipse, extra = """"glow": null,""")))
        assertNull(SkinParser.parse(skin("""{ "type": "poly", "points": [[0,0],[1,1]] }""")))
        assertNull(SkinParser.parse(skin("""{ "type": "ellipse", "x": 0, "y": 0, "w": 1 }""")))
    }

    @Test fun aColourAndroidCannotReadIsRefusedRatherThanFailingEveryFrame() {
        // Valid for a browser (#rgba, 4 digits) but not something Css.parse reads.
        assertNull(SkinParser.parse(skin("""{ "type": "ellipse", "x": 0, "y": 0, "w": 1, "h": 1, "fill": "#abcd" }""")))
    }

    @Test fun moreThan120ShapesRefuseTheFile() {
        assertNotNull(SkinParser.parse(skin(List(120) { ellipse }.joinToString(","))))
        assertNull(SkinParser.parse(skin(List(121) { ellipse }.joinToString(","))))
        // A repeat counts as a shape, and so does everything inside it.
        assertNull(SkinParser.parse(skin("""{ "type": "repeat", "count": 3, "shapes": [ ${List(120) { ellipse }.joinToString(",")} ] }""")))
    }

    @Test fun aPolyNeedsThreeToFortyPoints() {
        fun poly(n: Int) = skin("""{ "type": "poly", "points": [ ${List(n) { "[$it, 0]" }.joinToString(",")} ], "fill": "#fff" }""")
        assertNull(SkinParser.parse(poly(2)))
        assertNotNull(SkinParser.parse(poly(3)))
        assertNotNull(SkinParser.parse(poly(40)))
        assertNull(SkinParser.parse(poly(41)))
    }

    @Test fun stepsAreKeptInRange() {
        val s = SkinParser.parse(skin("""{ "type": "band", "x": "u", "top": 0, "bottom": 1, "steps": 1000 }, { "type": "band", "x": "u", "top": 0, "bottom": 1, "steps": 1 }"""))!!
        val steps = s.shapes.map { ((it as Shape.Paint).geometry as Geometry.Band).steps }
        assertEquals(listOf(48, 4), steps)
    }

    @Test fun aRepeatKeepsItsNameCountAndVars() {
        val s = SkinParser.parse(skin("""{ "type": "repeat", "count": 3, "as": "k", "every": 2.9, "vars": { "q": "k*2" }, "shapes": [ $ellipse ] }"""))!!
        val r = s.shapes.single() as Shape.Repeat
        assertEquals("k", r.name)
        assertEquals(2, r.every)
        assertEquals(listOf("q"), r.vars.map { it.first })
        assertEquals("a bad name falls back to i", "i", ((SkinParser.parse(skin("""{ "type": "repeat", "count": 1, "as": "1x", "shapes": [ $ellipse ] }"""))!!.shapes.single()) as Shape.Repeat).name)
    }

    @Test fun theNamesInOtherLanguagesAreKeptWhenUsable() {
        val s = SkinParser.parse(skin(ellipse, extra = """"names": { "it": "Ciao", "fr": "", "de": 5 },"""))!!
        assertEquals(mapOf("it" to "Ciao"), s.names)
    }

    @Test fun theJsonReaderKeepsOrderAndRefusesTrailingText() {
        assertNull(SkinParser.parse(skin(ellipse) + " x"))
        val parsed = SkinJson.parse("""{"b":1,"a":2,"b":3}""") as Map<*, *>
        assertEquals(listOf("b", "a"), parsed.keys.toList())
        assertEquals(3.0, parsed["b"])
        assertTrue(SkinJson.parse("""{"s":"aA\n"}""").let { (it as Map<*, *>)["s"] == "aA\n" })
    }
}
