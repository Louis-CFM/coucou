package com.coucou.android.mochi.skin

import com.coucou.android.core.Ease
import com.coucou.android.mochi.outfit.Ctx2D
import com.coucou.android.mochi.outfit.Head
import com.coucou.android.mochi.outfit.OutfitState
import com.coucou.android.mochi.outfit.Path2D
import com.coucou.android.mochi.outfit.roundRect
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sign
import kotlin.math.sin

/**
 * Draws a skin: a port, call for call, of the drawing half of windows/src/mochi/skins.ts. `android/tools/skin-trace.mjs` runs the
 * TypeScript on a set of poses and SkinParityTest replays them here and compares every drawing call number by number.
 */

/** Below this radius Mochi is a dot and is not dressed (the compact pill and the wardrobe icons have R of about 10: a skin shows there). */
private const val MIN_R = 5.0
private const val MAX_REPEAT = 60
/** Where the engine puts the eyes at rest (EYE_P): a feature follows them from there. */
private const val EYE_REST_PITCH = -0.12
private const val HEAD_EXP = 2.7

/** A number or the value of a formula; [fallback] when it is missing or is not a finite number. */
private fun num(v: Num?, env: Env, fallback: Double = 0.0): Double {
    if (v == null) return fallback
    val n = when (v) { is Num.Const -> v.v; is Num.Expr -> v.f(env) }
    return if (n.isFinite()) n else fallback
}

/** The variables every formula can use. */
private fun headVars(h: Head): MutableMap<String, Double> = hashMapOf(
    "R" to h.R, "rx" to h.rx, "ry" to h.ry, "yaw" to h.yaw, "pitch" to h.pitch,
    "xs" to cos(h.yaw), // foreshortening as the head turns
    "xShift" to sin(h.yaw) * h.rx * 0.28, // a hat follows the turn of the head
    "dir" to if (h.yaw >= 0) 1.0 else -1.0, // which way the face looks
)

private fun setFill(ctx: Ctx2D, fill: Fill, env: Env) {
    when (fill) {
        is Fill.Color -> ctx.fillStyle(fill.css)
        is Fill.Gradient -> ctx.fillStyle = ctx.createLinearGradient(
            num(fill.x0, env), num(fill.y0, env), num(fill.x1, env), num(fill.y1, env),
            listOf(0.0 to fill.from, 1.0 to fill.to),
        )
    }
}

private fun heart(ctx: Ctx2D, x: Double, y: Double, s: Double) {
    ctx.save()
    ctx.translate(x, y)
    ctx.beginPath()
    ctx.moveTo(0.0, s * 0.38)
    ctx.bezierCurveTo(-s * 1.05, -s * 0.15, -s * 0.5, -s * 0.95, 0.0, -s * 0.38)
    ctx.bezierCurveTo(s * 0.5, -s * 0.95, s * 1.05, -s * 0.15, 0.0, s * 0.38)
    ctx.closePath()
}

private fun layerOf(shape: Shape.Paint, skinLayer: Layer) = shape.base.layer ?: skinLayer

private fun drawShapes(ctx: Ctx2D, shapes: List<Shape>, env: Env, layer: Layer, skinLayer: Layer) {
    for (shape in shapes) {
        if (shape is Shape.Repeat) {
            val count = max(0, min(MAX_REPEAT, floor(num(shape.count, env)).toInt()))
            for (i in 0 until count) {
                if (shape.every != null && i % shape.every != 0) continue
                val inner = HashMap(env)
                inner[shape.name] = i.toDouble()
                for ((name, value) in shape.vars) inner[name] = num(value, inner)
                drawShapes(ctx, shape.shapes, inner, layer, skinLayer)
            }
            continue
        }
        shape as Shape.Paint
        val base = shape.base
        if (layerOf(shape, skinLayer) != layer) continue
        if (base.whenPositive != null && num(base.whenPositive, env, 0.0) <= 0) continue
        var restore = false
        val clipped = layer == Layer.BODY || base.clip
        if (clipped || base.follow) ctx.save()
        if (clipped) clipToBody(ctx, env)
        if (base.follow) followEyes(ctx, env)
        ctx.beginPath()
        when (val g = shape.geometry) {
            is Geometry.Rect -> {
                val x = num(g.x, env); val y = num(g.y, env); val w = num(g.w, env); val h = num(g.h, env)
                val r = max(0.0, num(g.r, env))
                if (r > 0) ctx.roundRect(x, y, w, h, r)
                else ctx.rect(x, y, w, h)
            }
            is Geometry.Ellipse -> {
                val x = num(g.x, env); val y = num(g.y, env); val w = num(g.w, env); val h = num(g.h, env)
                ctx.ellipse(x + w / 2, y + h / 2, abs(w / 2), abs(h / 2), 0.0, 0.0, PI * 2)
            }
            is Geometry.Dome -> {
                val cx = num(g.cx, env); val cy = num(g.cy, env); val r = num(g.r, env); val b = num(g.base, env)
                ctx.arc(cx, cy, abs(r), PI, 0.0)
                ctx.lineTo(cx + r, b)
                ctx.lineTo(cx - r, b)
                ctx.closePath()
            }
            is Geometry.Heart -> {
                heart(ctx, num(g.x, env), num(g.y, env), num(g.size, env))
                restore = true
            }
            is Geometry.Band -> {
                val steps = g.steps ?: 24
                val from = num(g.from, env, -1.0)
                val to = num(g.to, env, 1.0)
                fun at(i: Int) = from + (to - from) * i / steps
                val e = HashMap(env)
                for (i in 0..steps) {
                    e["u"] = at(i)
                    val x = num(g.x, e); val y = num(g.top, e)
                    if (i == 0) ctx.moveTo(x, y) else ctx.lineTo(x, y)
                }
                for (i in steps downTo 0) {
                    e["u"] = at(i)
                    ctx.lineTo(num(g.x, e), num(g.bottom, e))
                }
                ctx.closePath()
            }
            is Geometry.Meridian -> {
                val lon = num(g.lon, env)
                // Round the back: nothing is added to the path (the fill and the stroke below then draw nothing).
                if (cos(lon + env.getValue("yaw")) >= -0.05) {
                    val w = abs(num(g.width, env, 0.1))
                    val from = num(g.from, env, -0.97)
                    val to = num(g.to, env, 0.97)
                    val steps = g.steps ?: 16
                    val yaw = env.getValue("yaw")
                    val rx = env.getValue("rx")
                    val ry = env.getValue("ry")
                    fun edge(a: Double, v: Double): Pair<Double, Double> {
                        val th = max(-PI / 2, min(PI / 2, a + yaw)) // folded at the limb
                        val ring = (1 - min(1.0, abs(v)).pow(HEAD_EXP)).pow(1 / HEAD_EXP)
                        return rx * ring * sin(th) to ry * v
                    }
                    for (i in 0..steps) {
                        val (x, y) = edge(lon - w, from + (to - from) * i / steps)
                        if (i == 0) ctx.moveTo(x, y) else ctx.lineTo(x, y)
                    }
                    for (i in steps downTo 0) {
                        val (x, y) = edge(lon + w, from + (to - from) * i / steps)
                        ctx.lineTo(x, y)
                    }
                    ctx.closePath()
                }
            }
            is Geometry.Poly -> {
                g.points.forEachIndexed { i, (px, py) ->
                    val x = num(px, env); val y = num(py, env)
                    if (i == 0) ctx.moveTo(x, y) else ctx.lineTo(x, y)
                }
                ctx.closePath()
            }
        }
        if (base.fill != null) {
            setFill(ctx, base.fill, env)
            ctx.fill()
        }
        if (base.stroke != null) {
            ctx.strokeStyle(base.stroke)
            ctx.lineWidth = num(base.lineWidth, env, 1.0)
            ctx.stroke()
        }
        if (restore) ctx.restore()
        if (clipped || base.follow) ctx.restore()
    }
}

/**
 * Moves the drawing with the eyes: when Mochi looks up or down the eyes slide over the face, so a nose or a screen drawn at a fixed
 * place would end up over them. The same shift, and the same narrowing at the extremes, keep every feature where it is relative to them.
 */
private fun followEyes(ctx: Ctx2D, env: Env) {
    val pitch = env.getValue("pitch")
    val ry = env.getValue("ry")
    val eyePitch = EYE_REST_PITCH + pitch
    val dy = -ry * sin(eyePitch) - ry * sin(-EYE_REST_PITCH)
    val sx = max(0.18, cos(eyePitch)) / cos(EYE_REST_PITCH)
    ctx.translate(0.0, dy)
    ctx.scale(sx, 1.0)
}

/** Mochi's silhouette, |x/rx|^2.7 + |y/ry|^2.7 = 1, as the clip of the "body" layer. */
private fun clipToBody(ctx: Ctx2D, env: Env) {
    val rx = env.getValue("rx")
    val ry = env.getValue("ry")
    val p = Path2D()
    for (i in 0..64) {
        val a = i / 64.0 * PI * 2
        val c = cos(a)
        val s = sin(a)
        val x = rx * sign(c) * abs(c).pow(2 / HEAD_EXP)
        val y = ry * sign(s) * abs(s).pow(2 / HEAD_EXP)
        if (i == 0) p.moveTo(x, y) else p.lineTo(x, y)
    }
    p.closePath()
    ctx.clip(p)
}

/** Draws one layer of [skin] in body space (the origin is the body's centre). */
internal fun drawSkin(ctx: Ctx2D, skin: Skin, h: Head, st: OutfitState, layer: Layer) {
    if (h.R < MIN_R) return
    val morphFade = 1 - min(1.0, max(0.0, (st.morph - 0.3) / 0.2))
    val alpha = morphFade * min(1.0, st.presence * 2.5)
    if (alpha <= 0.005) return

    val env = headVars(h)
    try {
        for ((name, value) in skin.vars) env[name] = num(value, env)
    } catch (_: SkinError) {
        return // a formula that cannot be computed draws nothing rather than failing every frame
    }

    val depth = ctx.depth
    ctx.save()
    if (skin.kind == Kind.HAT) {
        // The same drop-in as the built-in hats.
        val posP = Ease.back(st.presence)
        val hatScale = 0.85 + 0.15 * posP
        ctx.translate(0.0, -(1 - posP) * h.ry)
        ctx.scale(hatScale, hatScale)
    } else if (layer != Layer.BODY) {
        ctx.translate(0.0, (1 - st.presence) * 0.25 * h.ry)
    }
    ctx.globalAlpha *= alpha
    try {
        drawShapes(ctx, skin.shapes, env, layer, skin.layer)
    } catch (_: SkinError) {
        // an unknown variable in a shape: the frame stops here, and the stack is put back as it was
    }
    ctx.restoreTo(depth)
}

/** A little Mochi wearing the skin, for the wardrobe's buttons. */
internal fun drawSkinIcon(ctx: Ctx2D, size: Double, skin: Skin) {
    val r = size * 0.32 // big; the wardrobe shrinks any picture that then sticks out
    val h = Head(r, r * 1.14, r * 0.88, 0.0, 0.0, 0.0, 0.0)
    val st = OutfitState(1.0, 0.0)
    ctx.save()
    ctx.translate(size / 2, size * 0.60)
    drawSkin(ctx, skin, h, st, Layer.BEHIND)
    ctx.fillStyle = ctx.createLinearGradient(
        h.rx * 0.7, -h.ry * 0.85, -h.rx * 0.8, h.ry * 0.9,
        listOf(0.0 to (skin.body?.first ?: "rgb(237,237,239)"), 1.0 to (skin.body?.second ?: "rgb(196,197,202)")),
    )
    ctx.beginPath()
    ctx.ellipse(0.0, 0.0, h.rx, h.ry, 0.0, 0.0, PI * 2)
    ctx.fill()
    drawSkin(ctx, skin, h, st, Layer.BODY)
    ctx.fillStyle("rgb(26,20,18)")
    for (side in intArrayOf(-1, 1)) {
        ctx.beginPath()
        ctx.ellipse(side * h.rx * 0.37, h.ry * 0.12, r * 0.12, r * 0.17, 0.0, 0.0, PI * 2)
        ctx.fill()
    }
    drawSkin(ctx, skin, h, st, Layer.FRONT)
    ctx.restore()
}
