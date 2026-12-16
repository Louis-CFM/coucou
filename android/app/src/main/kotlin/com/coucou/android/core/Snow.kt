package com.coucou.android.core

import kotlin.math.sin
import kotlin.random.Random

/**
 * The light snow on Home during the winter theme. Every flake's place is a pure function of the time, so there is no per-flake state to
 * update: the screen redraws only while the app is on screen and motion is allowed (see ui/WinterSnow.kt), otherwise nothing runs.
 */
object Snow {
    /** A flake: all numbers are fractions of the area (0..1) except [size], a fraction of the area's width. */
    data class Flake(val x: Float, val y0: Float, val size: Float, val fallPerS: Float, val sway: Float, val phase: Float, val alpha: Float)

    const val COUNT = 26

    /** The colours, as 0xAARRGGBB: white flakes, and an ice-blue frost at about 14 % (the screens take their colours from the tokens, not from literals). */
    const val FLAKE = 0xFFFFFFFFL
    const val FROST = 0x24BFE3FFL

    /** Snow is slow and light: 20 frames a second are plenty and half of what Mochi's own loop may draw. */
    const val MIN_STEP_S = 0.045

    fun shouldDraw(sinceLastDrawnS: Double): Boolean = sinceLastDrawnS <= 0.0 || sinceLastDrawnS >= MIN_STEP_S

    /** The same flakes every time (a fixed seed): the layout of the snow is stable between recompositions. */
    fun flakes(count: Int = COUNT, seed: Long = 2026): List<Flake> {
        val r = Random(seed)
        return List(count) {
            Flake(
                x = r.nextFloat(), y0 = r.nextFloat(), size = 0.004f + r.nextFloat() * 0.006f,
                fallPerS = 0.035f + r.nextFloat() * 0.05f, sway = 0.01f + r.nextFloat() * 0.02f,
                phase = r.nextFloat() * 6.2831855f, alpha = 0.35f + r.nextFloat() * 0.4f,
            )
        }
    }

    /** Where a flake is at [tS] seconds: it falls, wraps to the top, and sways a little. Always inside 0..1. */
    fun position(f: Flake, tS: Double): Pair<Float, Float> {
        val fall = (f.y0 + f.fallPerS * tS) % 1.0
        val y = (if (fall < 0) fall + 1.0 else fall).toFloat()
        val x = (f.x + f.sway * sin(f.phase + tS * 0.9)).toFloat().coerceIn(0f, 1f)
        return x to y
    }
}
