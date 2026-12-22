package com.coucou.android.mochi.skin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The formula language of the skin files, as windows/src/mochi/skins.ts reads it (the PC's own tests are the model). */
class SkinFormulaTest {
    private fun eval(s: String, env: Env = emptyMap()) = SkinFormula.compile(s)(env)
    private fun refused(s: String) {
        try { SkinFormula.compile(s)(mapOf("a" to 1.0)); fail("should have been refused: $s") } catch (_: SkinError) {}
    }

    @Test fun arithmeticFollowsTheUsualPrecedence() {
        assertEquals(7.0, eval("1 + 2 * 3"), 0.0)
        assertEquals(9.0, eval("(1 + 2) * 3"), 0.0)
        assertEquals(-5.0, eval("-2 - 3"), 0.0)
        assertEquals(2.0, eval("8 / 2 / 2"), 0.0)
        assertEquals(6.0, eval("--6"), 0.0)
        assertEquals(0.5, eval(".5"), 0.0)
        assertEquals(1.0, eval("1."), 0.0)
    }

    @Test fun variablesAndFunctionsAreReadFromTheEnvironment() {
        val env = mapOf("R" to 10.0, "yaw" to 0.0)
        assertEquals(5.0, eval("R*0.5", env), 1e-12)
        assertEquals(1.0, eval("cos(yaw)", env), 1e-12)
        assertEquals(3.0, eval("min(7, 3, 9)", env), 0.0)
        assertEquals(9.0, eval("max(7, 3, 9)", env), 0.0)
        assertEquals(8.0, eval("pow(2, 3)"), 0.0)
        assertEquals(3.0, eval("sqrt(9)"), 0.0)
        assertEquals(2.0, eval("abs(-2)"), 0.0)
    }

    @Test fun roundGoesUpOnHalvesLikeJavaScript() {
        assertEquals(3.0, eval("round(2.5)"), 0.0)
        assertEquals(-2.0, eval("round(-2.5)"), 0.0)
        assertEquals(-3.0, eval("round(-2.6)"), 0.0)
    }

    @Test fun theHeadFunctionIsTheSilhouetteOfMochisHead() {
        assertEquals(1.0, eval("head(0)"), 1e-12)
        assertEquals(1.0, eval("head()"), 1e-12) // no argument means the middle
        assertEquals(0.0, eval("head(1)"), 1e-12)
        assertEquals(0.0, eval("head(-3)"), 1e-12) // beyond the sides is clamped
        assertTrue(eval("head(0.5)") in 0.9..1.0)
    }

    @Test fun missingArgumentsGiveWhatJavaScriptGives() {
        assertTrue(eval("sin()").isNaN())
        assertTrue(eval("pow(2)").isNaN())
        assertEquals(Double.POSITIVE_INFINITY, eval("min()"), 0.0)
        assertEquals(Double.NEGATIVE_INFINITY, eval("max()"), 0.0)
    }

    @Test fun dividingByZeroIsInfinityNotAnError() {
        assertEquals(Double.POSITIVE_INFINITY, eval("1/0"), 0.0)
    }

    @Test fun anythingBrokenOrUnknownIsRefused() {
        refused("1 +")
        refused("(1 + 2")
        refused("1 2")
        refused("1 + * 2")
        refused("a(1)") // a variable is not a function
        refused("exec(1)") // an unknown function
        refused("b + 1") // an unknown variable, found when it is computed
        refused("1 ; 2")
        refused("constructor")
        refused("toString(1)")
        refused("1 + " + "1 + ".repeat(100) + "1") // over 200 characters
    }

    @Test fun aFormulaIsCompiledOnceAndReused() {
        assertTrue(SkinFormula.compile("R*2") === SkinFormula.compile("R*2"))
    }
}
