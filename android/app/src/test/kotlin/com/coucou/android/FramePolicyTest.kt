package com.coucou.android

import com.coucou.android.core.FramePolicy
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FramePolicyTest {
    /** The frames a screen of [hz] offers for one second, and how many of them are drawn. */
    private fun drawn(hz: Int): Int {
        val step = 1.0 / hz
        var last = 0.0
        var count = 0
        var t = 0.0
        repeat(hz) {
            t += step
            if (FramePolicy.shouldDraw(if (count == 0) 0.0 else t - last)) { count++; last = t }
        }
        return count
    }

    @Test fun aSixtyOrNinetyHertzScreenIsLeftAlone() {
        assertEquals(60, drawn(60))
        assertEquals(90, drawn(90))
    }

    @Test fun aHundredAndTwentyHertzScreenIsBroughtToSixty() {
        assertEquals(60, drawn(120))
    }

    @Test fun aVeryFastScreenStaysWellUnderItsRate() {
        assertTrue(drawn(144) in 60..75)
        assertTrue(drawn(240) < 125)
    }

    @Test fun theFirstFrameIsAlwaysDrawn() {
        assertTrue(FramePolicy.shouldDraw(0.0))
        assertTrue(FramePolicy.shouldDraw(-1.0))
        assertFalse(FramePolicy.shouldDraw(0.0083))
        assertTrue(FramePolicy.shouldDraw(0.0167))
    }

    @Test fun everyMochiHostGoesThroughThePolicy() {
        val view = File("src/main/kotlin/com/coucou/android/mochi/MochiView.kt").readText()
        assertTrue(view.contains("FramePolicy.shouldDraw("))
        // A skipped frame must not move the clock, or the motion would run slow.
        assertTrue(view.indexOf("shouldDraw") < view.indexOf("last = ns"))
    }
}
