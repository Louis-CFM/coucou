package com.coucou.android.mochi.outfit

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.sign
import kotlin.math.sin

/**
 * The agents' outfits (the ready-made Mochis), a line-by-line port of the same part of windows/src/mochi/outfits.ts:
 * headlamp (Night Shift), hard hat (CI Fixer), monocle (PR Reviewer), knight helm (Deps & Security), deerstalker
 * (Issue Triage), captain hat (Ship Log), headset (Prod Watch), aviator cap (Release Prep), straw hat (Memory Gardener).
 */

/** The head above ring y, at scale s: a cap's dome. */
private fun dome(ctx: Ctx2D, h: Head, y: Double, s: Double, fill: Style) {
    ctx.save()
    ctx.clip(capClip(h, y, s))
    ctx.fillStyle = fill
    ctx.fill(bodyOutline(h.rx * s, h.ry * s))
    ctx.restore()
}

/** The band of the head between rings y0 < y1, at scale s. */
private fun band(ctx: Ctx2D, h: Head, y0: Double, y1: Double, s: Double, fill: Style) {
    ctx.save()
    ctx.clip(capClip(h, y0, s))
    ctx.clip(invert(capClip(h, y1, s), h), true)
    ctx.fillStyle = fill
    ctx.fill(bodyOutline(h.rx * s, h.ry * s))
    ctx.restore()
}

/** Shadow a cap casts on the head just under its edge. */
private fun capShadow(ctx: Ctx2D, h: Head, body: Path2D, y: Double, a: Double = 0.12) {
    ctx.save()
    ctx.clip(body)
    ctx.clip(capClip(h, y - 0.12, 1.0))
    ctx.fillStyle("rgba(30,30,50,$a)")
    ctx.fillAll(h)
    ctx.restore()
}

/** A flat ring at height y from radius r0 to r1 (head units), longitudes -span…span. */
private fun brimPath(h: Head, y: Double, r0: Double, r1: Double, span: Double, droop: Double = 0.0): Path2D {
    val n = 48
    val p = Path2D()
    for (i in 0..n) {
        val a = -span + i.toDouble() / n * 2 * span
        val d = droop * abs(sin(a)).pow(2)
        val q = proj(h, r1 * sin(a), y - d, r1 * cos(a))
        if (i > 0) p.lineTo(q.x, q.y) else p.moveTo(q.x, q.y)
    }
    for (i in n downTo 0) {
        val a = -span + i.toDouble() / n * 2 * span
        val q = proj(h, r0 * sin(a), y, r0 * cos(a))
        p.lineTo(q.x, q.y)
    }
    p.closePath()
    return p
}

/** A gloss on the upper-right of a cap. */
private fun capGloss(ctx: Ctx2D, h: Head, y: Double, s: Double, a: Double = 0.35) {
    ctx.save()
    ctx.clip(capClip(h, y, s))
    ctx.clip(bodyOutline(h.rx * s, h.ry * s))
    ctx.fillStyle = ctx.rad(h.rx * 0.32, -h.ry * 0.9, 0.0, h.R * 0.55, listOf(0.0 to "rgba(255,255,255,$a)", 1.0 to "rgba(255,255,255,0)"))
    ctx.fillAll(h)
    ctx.restore()
}

// ── Headlamp — Night Shift ────────────────────────────────────────────────────

internal fun headlamp(ctx: Ctx2D, h: Head, body: Path2D, simple: Boolean) {
    val s = 1.04
    val y0 = 0.5
    val y1 = 0.66
    capShadow(ctx, h, body, y0 + 0.08, 0.1)
    band(ctx, h, y0, y1, s, ctx.lin(0.0, -h.ry * 0.7, 0.0, -h.ry * 0.35, listOf(0.0 to "#3A3F4B", 1.0 to "#22252D")))
    if (!simple) {
        // stitched edges of the strap
        ctx.save()
        ctx.lineDash = doubleArrayOf(h.R * 0.05, h.R * 0.05)
        ctx.strokeStyle("rgba(255,255,255,0.22)")
        ctx.lineWidth = h.R * 0.02
        for (y in listOf(y0 + 0.025, y1 - 0.025)) {
            ctx.polyline(frontArc(h, y, s * 1.002).pts())
            ctx.stroke()
        }
        ctx.restore()
    }
    val c = proj(h, surf((y0 + y1) / 2, 0.0, s * 1.06))
    if (c.z < -0.05) return
    val sq = max(0.35, cos(h.yaw))
    val w = h.R * 0.42
    val hh = h.R * 0.3
    // the light it throws
    ctx.save()
    ctx.additive = true
    ctx.fillStyle = ctx.rad(c.x, c.y, 0.0, h.R * 0.9, listOf(0.0 to "rgba(255,226,140,0.55)", 0.4 to "rgba(255,210,110,0.18)", 1.0 to "rgba(255,200,90,0)"))
    ctx.beginPath()
    ctx.arc(c.x, c.y, h.R * 0.9, 0.0, PI * 2)
    ctx.fill()
    ctx.restore()
    ctx.save()
    ctx.translate(c.x, c.y)
    ctx.scale(sq, 1.0)
    ctx.roundRect(-w / 2, -hh / 2, w, hh, hh * 0.35)
    ctx.fillStyle = ctx.lin(0.0, -hh / 2, 0.0, hh / 2, listOf(0.0 to "#5A606C", 1.0 to "#2B2F37"))
    ctx.fill()
    ctx.beginPath()
    ctx.arc(0.0, 0.0, hh * 0.36, 0.0, PI * 2)
    ctx.fillStyle = ctx.rad(-hh * 0.08, -hh * 0.1, 0.0, hh * 0.4, listOf(0.0 to "#FFFBE6", 0.6 to "#FFE08A", 1.0 to "#F5B83D"))
    ctx.fill()
    ctx.lineWidth = h.R * 0.035
    ctx.strokeStyle("#BFC4CC")
    ctx.stroke()
    ctx.restore()
}

// ── Hard hat — CI Fixer ───────────────────────────────────────────────────────

internal fun hardHat(ctx: Ctx2D, h: Head, body: Path2D, simple: Boolean) {
    val s = 1.09
    val y = 0.44
    capShadow(ctx, h, body, y + 0.04, 0.14)
    // the brim, all round, wider at the front
    val brimF = brimPath(h, y, 0.92, 1.3, 1.25, 0.06)
    ctx.fillStyle = ctx.lin(0.0, -h.ry * 0.5, 0.0, -h.ry * 0.2, listOf(0.0 to "#F7C21B", 1.0 to "#D99A06"))
    ctx.fill(brimF)
    ctx.save()
    ctx.clip(capClip(h, y, s, 4.0))
    ctx.fillStyle = ctx.lin(h.rx * 0.6, -h.ry * 1.25, -h.rx * 0.7, -h.ry * 0.2, listOf(0.0 to "#FFE15A", 0.55 to "#FFC21A", 1.0 to "#E39A00"))
    ctx.beginPath()
    ctx.ellipse(0.0, -h.ry * 0.06, h.rx * s, h.ry * s * 1.1, 0.0, 0.0, PI * 2)
    ctx.fill()
    ctx.restore()
    if (!simple) {
        // the ridge down the middle
        val ridge = ArrayList<P3>()
        for (i in 0..20) {
            val q = proj(h, surf(y + 0.06 + (1.04 - y - 0.06) * i / 20, 0.0, s * 1.01))
            if (q.z > -0.1) ridge.add(q)
        }
        if (ridge.size > 1) {
            ctx.polyline(ridge.pts())
            ctx.strokeStyle("rgba(255,245,200,0.85)")
            ctx.lineWidth = h.R * 0.11
            ctx.lineCap = Cap.ROUND
            ctx.stroke()
            ctx.polyline(ridge.pts())
            ctx.strokeStyle("rgba(170,110,0,0.35)")
            ctx.lineWidth = h.R * 0.03
            ctx.stroke()
        }
        // a green cross sticker on the side
        val st = proj(h, surf(0.66, 0.62, s * 1.01))
        if (st.z > 0.15) {
            val k = h.R * 0.11
            ctx.save()
            ctx.translate(st.x, st.y)
            ctx.scale(max(0.4, st.z), 1.0)
            ctx.fillStyle("#22C55E")
            ctx.beginPath()
            ctx.arc(0.0, 0.0, k * 1.15, 0.0, PI * 2)
            ctx.fill()
            ctx.fillStyle("#FFFFFF")
            ctx.fillRect(-k * 0.65, -k * 0.2, k * 1.3, k * 0.4)
            ctx.fillRect(-k * 0.2, -k * 0.65, k * 0.4, k * 1.3)
            ctx.restore()
        }
    }
    capGloss(ctx, h, y, s, 0.4)
}

// ── Monocle — PR Reviewer ─────────────────────────────────────────────────────

internal fun monocle(ctx: Ctx2D, h: Head, body: Path2D) {
    val e = eyeFrames(h)[1]
    if (!e.visible) return
    val d = h.R * 0.62
    // the chain, down to the side
    val sx = e.x + d / 2 * e.fx * 0.7
    val sy = e.y + d * 0.35
    val ex = h.rx * 0.78
    val ey = h.ry * 0.62
    ctx.save()
    ctx.clip(body)
    ctx.lineDash = doubleArrayOf(h.R * 0.035, h.R * 0.03)
    ctx.lineCap = Cap.ROUND
    ctx.strokeStyle("#E7B53C")
    ctx.lineWidth = h.R * 0.035
    ctx.beginPath()
    ctx.moveTo(sx, sy)
    ctx.quadraticCurveTo(sx + h.rx * 0.05, ey + h.ry * 0.1, ex, ey)
    ctx.stroke()
    ctx.restore()
    ctx.save()
    ctx.translate(e.x, e.y)
    ctx.scale(e.fx, e.fy)
    ctx.beginPath()
    ctx.arc(0.0, 0.0, d / 2, 0.0, PI * 2)
    ctx.fillStyle("rgba(200,230,255,0.2)")
    ctx.fill()
    ctx.lineWidth = h.R * 0.075
    ctx.strokeStyle = ctx.lin(-d / 2, -d / 2, d / 2, d / 2, listOf(0.0 to "#FFE7A0", 0.5 to "#E0A52A", 1.0 to "#9C6A08"))
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(0.0, 0.0, d / 2 - h.R * 0.04, PI * 1.1, PI * 1.5)
    ctx.strokeStyle("rgba(255,255,255,0.7)")
    ctx.lineWidth = h.R * 0.03
    ctx.stroke()
    ctx.restore()
}

// ── Knight helm — Deps & Security ─────────────────────────────────────────────

internal fun knightHelm(ctx: Ctx2D, h: Head, body: Path2D, simple: Boolean) {
    val s = 1.08
    val y = 0.36
    capShadow(ctx, h, body, y + 0.04, 0.16)
    // plume, behind the crest
    val top = proj(h, 0.0, 1.02 * s, -0.05)
    ctx.save()
    ctx.translate(top.x, top.y)
    ctx.rotate(-0.35 + h.physDx * 0.25)
    val ph = h.R * 0.75
    for (k in 0 until 5) {
        val off = (k - 2) * h.R * 0.07
        ctx.beginPath()
        ctx.moveTo(off * 0.3, 0.0)
        ctx.bezierCurveTo(off - h.R * 0.2, -ph * 0.5, off + h.R * 0.1, -ph * 0.95, off + h.R * 0.35, -ph)
        ctx.bezierCurveTo(off + h.R * 0.2, -ph * 0.6, off + h.R * 0.12, -ph * 0.3, off * 0.3 + h.R * 0.08, 0.0)
        ctx.closePath()
        ctx.fillStyle(if (k % 2 != 0) "#DC2626" else "#EF4444")
        ctx.fill()
    }
    ctx.restore()
    dome(ctx, h, y, s, ctx.lin(h.rx * 0.6, -h.ry * 1.2, -h.rx * 0.8, -h.ry * 0.1, listOf(0.0 to "#F4F6FA", 0.45 to "#B9C0CC", 1.0 to "#6B7280")))
    // brow band with rivets
    band(ctx, h, y, y + 0.14, s * 1.02, ctx.lin(0.0, -h.ry * 0.55, 0.0, -h.ry * 0.25, listOf(0.0 to "#9AA3B2", 1.0 to "#5B6372")))
    if (!simple) {
        for (k in -4..4) {
            val q = proj(h, surf(y + 0.07, k * 0.32, s * 1.03))
            if (q.z < 0.1) continue
            ctx.beginPath()
            ctx.arc(q.x, q.y, h.R * 0.035, 0.0, PI * 2)
            ctx.fillStyle("#E9EDF3")
            ctx.fill()
        }
    }
    // nose guard
    val n0 = proj(h, surf(y + 0.05, 0.0, s * 1.03))
    val n1 = proj(h, surf(0.02, 0.0, 1.02))
    if (n0.z > 0) {
        ctx.beginPath()
        ctx.moveTo(n0.x - h.R * 0.07, n0.y)
        ctx.lineTo(n0.x + h.R * 0.07, n0.y)
        ctx.lineTo(n1.x + h.R * 0.045, n1.y)
        ctx.quadraticCurveTo(n1.x, n1.y + h.R * 0.06, n1.x - h.R * 0.045, n1.y)
        ctx.closePath()
        ctx.fillStyle = ctx.lin(n0.x - h.R * 0.07, 0.0, n0.x + h.R * 0.07, 0.0, listOf(0.0 to "#C7CDD7", 1.0 to "#7C8494"))
        ctx.fill()
    }
    capGloss(ctx, h, y, s, 0.55)
}

// ── Deerstalker — Issue Triage ────────────────────────────────────────────────

internal fun deerstalker(ctx: Ctx2D, h: Head, body: Path2D, simple: Boolean) {
    val s = 1.07
    val y = 0.46
    capShadow(ctx, h, body, y + 0.04, 0.14)
    // the front peak
    ctx.fillStyle = ctx.lin(0.0, -h.ry * 0.5, 0.0, -h.ry * 0.15, listOf(0.0 to "#A47148", 1.0 to "#6F4A2B"))
    ctx.fill(brimPath(h, y, 0.9, 1.42, 0.62, -0.1))
    dome(ctx, h, y, s, ctx.lin(h.rx * 0.6, -h.ry * 1.2, -h.rx * 0.7, -h.ry * 0.2, listOf(0.0 to "#C9996A", 1.0 to "#8B5E3C")))
    if (!simple) {
        // the check
        ctx.save()
        ctx.clip(capClip(h, y, s))
        ctx.clip(bodyOutline(h.rx * s, h.ry * s))
        ctx.lineWidth = h.R * 0.035
        ctx.strokeStyle("rgba(70,40,15,0.32)")
        for (k in -4..4) {
            val pts = ArrayList<P3>()
            for (i in 0..14) {
                val q = proj(h, surf(y + (0.92 - y) * i / 14, k * 0.36, s))
                if (q.z > 0) pts.add(q)
            }
            if (pts.size > 1) { ctx.polyline(pts.pts()); ctx.stroke() }
        }
        ctx.strokeStyle("rgba(255,230,190,0.28)")
        for (yy in listOf(0.58, 0.72, 0.86)) {
            ctx.polyline(frontArc(h, yy, s).pts())
            ctx.stroke()
        }
        ctx.restore()
    }
    // ear flaps tied up on top, and the little bow
    for (sd in listOf(-1.0, 1.0)) {
        val b = proj(h, sd * 0.78 * s, 0.7 * s, 0.25)
        ctx.save()
        ctx.translate(b.x, b.y)
        ctx.rotate(sd * 1.05)
        ctx.beginPath()
        ctx.moveTo(-h.R * 0.16, h.R * 0.04)
        ctx.quadraticCurveTo(0.0, -h.R * 0.42, h.R * 0.16, h.R * 0.04)
        ctx.closePath()
        ctx.fillStyle = ctx.lin(0.0, -h.R * 0.4, 0.0, 0.0, listOf(0.0 to "#B98557", 1.0 to "#7A5232"))
        ctx.fill()
        ctx.restore()
    }
    val t = proj(h, 0.0, 1.02 * s, 0.1)
    ctx.fillStyle("#5C3B1E")
    for (sd in listOf(-1.0, 1.0)) {
        ctx.beginPath()
        ctx.ellipse(t.x + sd * h.R * 0.09, t.y, h.R * 0.09, h.R * 0.05, sd * 0.3, 0.0, PI * 2)
        ctx.fill()
    }
    capGloss(ctx, h, y, s, 0.18)
}

// ── Captain hat — Ship Log ────────────────────────────────────────────────────

internal fun captainHat(ctx: Ctx2D, h: Head, body: Path2D, simple: Boolean) {
    val s = 1.06
    val y = 0.5
    capShadow(ctx, h, body, y + 0.04, 0.16)
    // crown: the head above the band, then a wider flat top
    dome(ctx, h, y + 0.14, s * 1.02, ctx.lin(h.rx * 0.5, -h.ry * 1.2, -h.rx * 0.6, -h.ry * 0.4, listOf(0.0 to "#FFFFFF", 1.0 to "#D7DCE5")))
    val topRing = ArrayList<P3>()
    for (i in 0..64) {
        val a = i / 64.0 * PI * 2
        topRing.add(proj(h, 1.12 * sin(a), 1.0, 1.12 * cos(a)))
    }
    val tl = topRing.reduce { m, q -> if (q.x < m.x) q else m }
    val tr = topRing.reduce { m, q -> if (q.x > m.x) q else m }
    val bandTop = frontArc(h, y + 0.16, s * 1.02)
    if (bandTop.size > 1) {
        val side = Path2D()
        side.moveTo(tl.x, tl.y)
        side.lineTo(bandTop[0].x, bandTop[0].y)
        for (q in bandTop) side.lineTo(q.x, q.y)
        side.lineTo(tr.x, tr.y)
        side.closePath()
        ctx.fillStyle = ctx.lin(tl.x, 0.0, tr.x, 0.0, listOf(0.0 to "#E9ECF2", 0.4 to "#FFFFFF", 1.0 to "#C9CFDA"))
        ctx.fill(side)
    }
    ctx.fillStyle = ctx.lin(0.0, -h.ry * 1.3, 0.0, -h.ry * 0.8, listOf(0.0 to "#FFFFFF", 1.0 to "#E6E9EF"))
    ctx.fill(closedPath(topRing.pts()))
    ctx.strokeStyle("rgba(120,130,150,0.35)")
    ctx.lineWidth = h.R * 0.025
    ctx.stroke(closedPath(topRing.pts()))
    // band
    band(ctx, h, y, y + 0.16, s * 1.02, ctx.lin(0.0, -h.ry * 0.6, 0.0, -h.ry * 0.3, listOf(0.0 to "#1E2A4A", 1.0 to "#0F1830")))
    // visor
    ctx.fillStyle = ctx.lin(0.0, -h.ry * 0.5, 0.0, -h.ry * 0.15, listOf(0.0 to "#2A2F3A", 1.0 to "#0B0D12"))
    ctx.fill(brimPath(h, y, 0.88, 1.28, 0.95, -0.06))
    // gold cord and anchor
    val cl = proj(h, surf(y + 0.03, -0.75, s * 1.04))
    val cr = proj(h, surf(y + 0.03, 0.75, s * 1.04))
    val cc = proj(h, surf(y + 0.01, 0.0, s * 1.06))
    if (cc.z > 0) {
        ctx.beginPath()
        ctx.moveTo(cl.x, cl.y)
        ctx.quadraticCurveTo(cc.x, cc.y + h.R * 0.04, cr.x, cr.y)
        ctx.strokeStyle("#F2C14E")
        ctx.lineWidth = h.R * 0.04
        ctx.stroke()
        val a = proj(h, surf(y + 0.1, 0.0, s * 1.05))
        val k = h.R * 0.14
        ctx.save()
        ctx.translate(a.x, a.y)
        ctx.scale(max(0.4, cos(h.yaw)), 1.0)
        ctx.strokeStyle("#F2C14E")
        ctx.lineWidth = h.R * 0.035
        ctx.lineCap = Cap.ROUND
        ctx.beginPath()
        ctx.moveTo(0.0, -k * 0.75)
        ctx.lineTo(0.0, k * 0.7)
        ctx.moveTo(-k * 0.35, -k * 0.35)
        ctx.lineTo(k * 0.35, -k * 0.35)
        ctx.moveTo(-k * 0.55, k * 0.25)
        ctx.quadraticCurveTo(0.0, k * 0.95, k * 0.55, k * 0.25)
        ctx.stroke()
        if (!simple) {
            ctx.beginPath()
            ctx.arc(0.0, -k * 0.85, k * 0.14, 0.0, PI * 2)
            ctx.stroke()
        }
        ctx.restore()
    }
}

// ── Headset — Prod Watch ──────────────────────────────────────────────────────

internal fun headset(ctx: Ctx2D, h: Head, simple: Boolean) {
    val s = 1.07
    val yc = 0.08
    // the band over the top, in the head's x-y plane
    val arc = ArrayList<P3>()
    for (i in 0..40) {
        val t = 0.12 + i / 40.0 * (PI - 0.24)
        val ct = cos(t)
        val st = sin(t)
        val x = s * sign(ct) * abs(ct).pow(2 / EXP)
        val y = s * abs(st).pow(2 / EXP)
        arc.add(proj(h, x, max(y, yc + 0.1), -0.05))
    }
    ctx.polyline(arc.pts())
    ctx.strokeStyle("#16181D")
    ctx.lineWidth = h.R * 0.16
    ctx.lineCap = Cap.ROUND
    ctx.stroke()
    ctx.polyline(arc.pts())
    ctx.strokeStyle("#3A3F4A")
    ctx.lineWidth = h.R * 0.07
    ctx.stroke()
    // ear cups
    for (sd in listOf(-1.0, 1.0)) {
        val c = proj(h, sd * 1.03 * s, yc, 0.0)
        val w = h.R * 0.26
        val hh = h.R * 0.48
        ctx.roundRect(c.x - w / 2, c.y - hh / 2, w, hh, w * 0.48)
        ctx.fillStyle = ctx.lin(c.x - w / 2, 0.0, c.x + w / 2, 0.0, listOf(0.0 to "#2B2F38", 1.0 to "#101216"))
        ctx.fill()
        ctx.roundRect(c.x - w * 0.32, c.y - hh * 0.36, w * 0.64, hh * 0.72, w * 0.3)
        ctx.fillStyle("#3D434F")
        ctx.fill()
    }
    // mic boom from the right cup to the mouth
    val c = proj(h, 1.03 * s, yc - 0.12, 0.0)
    val m = proj(h, surf(-0.42, 0.32, 1.06))
    ctx.beginPath()
    ctx.moveTo(c.x, c.y)
    ctx.quadraticCurveTo(c.x - h.rx * 0.05, m.y + h.ry * 0.05, m.x, m.y)
    ctx.strokeStyle("#1C1F26")
    ctx.lineWidth = h.R * 0.05
    ctx.stroke()
    ctx.beginPath()
    ctx.ellipse(m.x, m.y, h.R * 0.1, h.R * 0.085, 0.0, 0.0, PI * 2)
    ctx.fillStyle("#262A33")
    ctx.fill()
    if (!simple) {
        // on-air light
        val l = proj(h, 1.03 * s * 1.0, yc + 0.18, 0.05)
        ctx.beginPath()
        ctx.arc(l.x, l.y, h.R * 0.045, 0.0, PI * 2)
        ctx.fillStyle("#34D399")
        ctx.fill()
    }
}

// ── Aviator cap — Release Prep ────────────────────────────────────────────────

internal fun aviator(ctx: Ctx2D, h: Head, body: Path2D, simple: Boolean) {
    val s = 1.06
    val y = 0.42
    capShadow(ctx, h, body, y + 0.06, 0.14)
    val leather = ctx.lin(h.rx * 0.6, -h.ry * 1.2, -h.rx * 0.7, h.ry * 0.3, listOf(0.0 to "#B7764A", 0.55 to "#8A5130", 1.0 to "#5E331C"))
    // ear flaps down the sides
    for (sd in listOf(-1.0, 1.0)) {
        val pts = ArrayList<P3>()
        val lon0 = sd * 0.95
        val lon1 = sd * 1.55
        for (i in 0..10) pts.add(proj(h, surf(y + 0.02, lon0 + (lon1 - lon0) * i / 10, s)))
        for (i in 0..10) {
            val u = i / 10.0
            val lon = lon1 + (lon0 - lon1) * u
            val yy = -0.2 - 0.12 * sin(PI * u)
            pts.add(proj(h, surf(yy, lon, s)))
        }
        if (pts.all { it.z < -0.05 }) continue
        ctx.fillStyle = leather
        ctx.fill(closedPath(pts.pts()))
    }
    dome(ctx, h, y, s, leather)
    if (!simple) {
        // seam down the middle
        val seam = ArrayList<P3>()
        for (i in 0..16) {
            val q = proj(h, surf(y + (1.04 - y) * i / 16, 0.0, s * 1.005))
            if (q.z > 0) seam.add(q)
        }
        if (seam.size > 1) {
            ctx.save()
            ctx.lineDash = doubleArrayOf(h.R * 0.05, h.R * 0.04)
            ctx.polyline(seam.pts())
            ctx.strokeStyle("rgba(255,225,190,0.5)")
            ctx.lineWidth = h.R * 0.025
            ctx.stroke()
            ctx.restore()
        }
    }
    // goggles pushed up on the forehead
    val gy = y + 0.2
    val strap = frontArc(h, gy, s * 1.02)
    ctx.polyline(strap.pts())
    ctx.strokeStyle("#4A2A17")
    ctx.lineWidth = h.R * 0.1
    ctx.stroke()
    for (sd in listOf(-1.0, 1.0)) {
        val g = proj(h, surf(gy, sd * 0.36, s * 1.06))
        if (g.z < 0.05) continue
        val r = h.R * 0.2
        ctx.save()
        ctx.translate(g.x, g.y)
        ctx.scale(max(0.35, g.z), 0.9)
        ctx.beginPath()
        ctx.arc(0.0, 0.0, r, 0.0, PI * 2)
        ctx.fillStyle = ctx.rad(-r * 0.3, -r * 0.3, 0.0, r, listOf(0.0 to "#CFF4FF", 0.6 to "#5FB7D9", 1.0 to "#2C6E8F"))
        ctx.fill()
        ctx.lineWidth = h.R * 0.06
        ctx.strokeStyle = ctx.lin(-r, -r, r, r, listOf(0.0 to "#E8EDF2", 1.0 to "#7D8794"))
        ctx.stroke()
        ctx.beginPath()
        ctx.arc(-r * 0.25, -r * 0.3, r * 0.22, 0.0, PI * 2)
        ctx.fillStyle("rgba(255,255,255,0.75)")
        ctx.fill()
        ctx.restore()
    }
}

// ── Straw hat — Memory Gardener ───────────────────────────────────────────────

private const val STRAW_Y = 0.6
/** The brim's radius (head units): wide enough to shade, short enough to stay inside Mochi's space. */
private const val STRAW_R = 1.18

private fun strawBrimPts(h: Head): List<P3> {
    val pts = ArrayList<P3>()
    for (i in 0..120) {
        val a = -PI + i / 120.0 * 2 * PI
        val wob = 1 + 0.025 * sin(a * 5 + 0.4)
        pts.add(proj(h, STRAW_R * wob * sin(a), STRAW_Y - 0.04 * abs(sin(a)).pow(2), STRAW_R * wob * cos(a)))
    }
    return pts
}

internal fun gardenHatBack(ctx: Ctx2D, h: Head) {
    ctx.fillStyle = ctx.lin(0.0, -h.ry, 0.0, -h.ry * 0.4, listOf(0.0 to "#C79A45", 1.0 to "#B07F2E"))
    ctx.fill(closedPath(strawBrimPts(h).pts()))
}

internal fun gardenHatFront(ctx: Ctx2D, h: Head, body: Path2D, simple: Boolean) {
    capShadow(ctx, h, body, STRAW_Y - 0.02, 0.12)
    val brim = closedPath(strawBrimPts(h).pts())
    val straw = ctx.lin(0.0, -h.ry * 1.0, 0.0, -h.ry * 0.3, listOf(0.0 to "#F3D58A", 1.0 to "#D9AE5A"))
    ctx.fillStyle = straw
    ctx.fill(brim)
    if (!simple) {
        ctx.save()
        ctx.clip(brim)
        ctx.strokeStyle("rgba(150,105,30,0.28)")
        ctx.lineWidth = h.R * 0.025
        for (r in listOf(1.0, 1.09)) {
            val ring2 = ArrayList<P3>()
            for (i in 0..60) {
                val a = -PI + i / 60.0 * 2 * PI
                ring2.add(proj(h, r * sin(a), STRAW_Y, r * cos(a)))
            }
            ctx.polyline(ring2.pts())
            ctx.stroke()
        }
        ctx.restore()
    }
    // low crown
    val s = 0.98
    val cr = Path2D()
    val base = frontArc(h, STRAW_Y + 0.02, s)
    val topY = STRAW_Y + 0.42
    if (base.size > 1) {
        cr.moveTo(base[0].x, base[0].y)
        val l = base[0]
        val r = base[base.size - 1]
        val tl = proj(h, -0.72, topY, 0.0)
        val tr = proj(h, 0.72, topY, 0.0)
        val tt = proj(h, 0.0, topY + 0.14, 0.0)
        cr.bezierCurveTo(l.x, l.y - h.ry * 0.25, tl.x, tl.y, tt.x - h.rx * 0.2, tt.y)
        cr.quadraticCurveTo(tt.x, tt.y - h.ry * 0.03, tt.x + h.rx * 0.2, tt.y)
        cr.bezierCurveTo(tr.x, tr.y, r.x, r.y - h.ry * 0.25, r.x, r.y)
        for (i in base.size - 1 downTo 0) cr.lineTo(base[i].x, base[i].y)
        cr.closePath()
        ctx.fillStyle = ctx.lin(l.x, tt.y, r.x, l.y, listOf(0.0 to "#F7DE9A", 0.6 to "#E2B864", 1.0 to "#C99A45"))
        ctx.fill(cr)
        // green ribbon
        ctx.save()
        ctx.clip(cr)
        val rb = frontArc(h, STRAW_Y + 0.12, s)
        ctx.polyline(rb.pts())
        ctx.strokeStyle("#16A34A")
        ctx.lineWidth = h.ry * 0.16
        ctx.stroke()
        ctx.restore()
        // sprout
        val stemBx = tt.x + h.rx * 0.04
        val stemBy = tt.y + h.R * 0.02
        val stemTx = stemBx + h.R * 0.08 + h.physDx * h.R * 0.1
        val stemTy = stemBy - h.R * 0.42
        ctx.beginPath()
        ctx.moveTo(stemBx, stemBy)
        ctx.quadraticCurveTo(stemBx - h.R * 0.06, (stemBy + stemTy) / 2, stemTx, stemTy)
        ctx.strokeStyle("#15803D")
        ctx.lineWidth = h.R * 0.05
        ctx.lineCap = Cap.ROUND
        ctx.stroke()
        for (sd in listOf(-1.0, 1.0)) {
            ctx.save()
            ctx.translate(stemTx, stemTy)
            ctx.rotate(sd * 0.9 - 0.15)
            ctx.beginPath()
            ctx.moveTo(0.0, 0.0)
            ctx.quadraticCurveTo(h.R * 0.12, -h.R * 0.14, 0.0, -h.R * 0.3)
            ctx.quadraticCurveTo(-h.R * 0.12, -h.R * 0.14, 0.0, 0.0)
            ctx.fillStyle = ctx.lin(0.0, -h.R * 0.3, 0.0, 0.0, listOf(0.0 to "#86EFAC", 1.0 to "#22C55E"))
            ctx.fill()
            ctx.restore()
        }
    }
}
