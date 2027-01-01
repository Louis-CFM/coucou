package com.coucou.android.core

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.random.Random

/**
 * The fireworks and the confetti of the Happy New Year greeting, and the snow of the Christmas one. Every position is a pure function of
 * the time, so nothing is kept between frames and a test can check a frame: x and y are fractions of the width and the height of the area,
 * while sizes and distances of a spark are in widths (so a burst is round on any screen).
 */
object PartyParticles {
    /** Frames closer than this are skipped: 30 a second is plenty for a greeting that lasts seconds. */
    const val MIN_STEP_S = 0.03

    fun shouldDraw(sinceLastDrawnS: Double): Boolean = sinceLastDrawnS <= 0.0 || sinceLastDrawnS >= MIN_STEP_S

    /** The colours, 0xAARRGGBB (the screens take theirs from the tokens, not from literals). */
    val COLOURS = longArrayOf(0xFFFF5A24, 0xFFFFD66B, 0xFF4ADE80, 0xFF38BDF8, 0xFFC084FC, 0xFFF472B6)
    const val SCRIM = 0xB3070812
    const val TEXT = 0xFFFFFFFF
    const val TEXT_DIM = 0xFFD0D4DC

    const val SPARK_LIFE_S = 1.6f
    const val SPARKS = 22

    data class Burst(val atS: Float, val x: Float, val y: Float, val colour: Int)

    /** Seven bursts, one about every second, in the upper part of the area. The same every time. */
    fun bursts(count: Int = 8, seed: Long = 2027): List<Burst> {
        val r = Random(seed)
        return List(count) { i ->
            Burst(0.3f + i * 1.0f + r.nextFloat() * 0.3f, 0.15f + r.nextFloat() * 0.7f, 0.12f + r.nextFloat() * 0.3f, i % COLOURS.size)
        }
    }

    /** One spark of a burst: its offset from the burst's centre (in widths) and how bright it still is. */
    data class Spark(val dx: Float, val dy: Float, val alpha: Float)

    /** The sparks of [b] at [tS]: none before it goes off or after its life. They fly out, slow down and drop a little. */
    fun sparks(b: Burst, tS: Float): List<Spark> {
        val age = tS - b.atS
        if (age < 0f || age > SPARK_LIFE_S) return emptyList()
        val alpha = (1f - age / SPARK_LIFE_S).coerceIn(0f, 1f)
        return List(SPARKS) { i ->
            val angle = 2.0 * PI * i / SPARKS + (i % 3) * 0.08
            val reach = 0.10f + 0.12f * (((i * 7) % 5) / 4f)
            val dist = reach * (1f - exp(-3f * age))
            Spark((cos(angle) * dist).toFloat(), (sin(angle) * dist).toFloat() + 0.05f * age * age, alpha)
        }
    }

    /** A piece of confetti: start place, fall speed (heights a second), sway, spin (degrees a second), colour and size (widths). */
    data class Piece(val x: Float, val y0: Float, val fallPerS: Float, val sway: Float, val phase: Float, val spin: Float, val colour: Int, val size: Float)

    fun confetti(count: Int = 56, seed: Long = 1): List<Piece> {
        val r = Random(seed)
        return List(count) {
            Piece(
                r.nextFloat(), r.nextFloat(), 0.18f + r.nextFloat() * 0.2f, 0.01f + r.nextFloat() * 0.03f, r.nextFloat() * 6.2831855f,
                120f + r.nextFloat() * 300f, r.nextInt(COLOURS.size), 0.008f + r.nextFloat() * 0.01f,
            )
        }
    }

    /** Where a piece is at [tS]: it falls and wraps to the top, swaying. Always inside 0..1. */
    fun position(p: Piece, tS: Float): Pair<Float, Float> {
        val fall = (p.y0 + p.fallPerS * tS) % 1f
        return (p.x + p.sway * sin(p.phase + tS * 2.2f)).coerceIn(0f, 1f) to (if (fall < 0f) fall + 1f else fall)
    }

    fun angle(p: Piece, tS: Float): Float = (p.spin * tS) % 360f
}
