package com.coucou.android.ui

import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import kotlin.math.abs
import kotlin.math.sin

private val RED = Color(0xFFC8242B)
private val RED_DARK = Color(0xFF8E1620)
private val RED_LIGHT = Color(0xFFE8473F)
private val GOLD = Color(0xFFF2B632)
private val GOLD_DARK = Color(0xFFB8841A)
private val CREAM = Color(0xFFFFF8EC)
private val SKIN = Color(0xFFF3C9A5)
private val FUR = Color(0xFFA7713F)
private val FUR_DARK = Color(0xFF6E4624)
private val FUR_LIGHT = Color(0xFFE9D3B0)
private val ROPE = Color(0xFF4A2E16)

/**
 * Santa's sleigh with two reindeer, drawn in code (no images), flying to the right: a curled gold runner and a red body with a gold
 * trim, a sack and presents behind, Santa with his beard, hat and belt holding the reins, and two galloping reindeer with branched
 * antlers, harness bells and a glowing red nose on the leader. [at] is the middle of the sleigh, [u] one unit, [t] the time in seconds
 * (the gallop and the sparkle trail).
 */
fun DrawScope.santaSleigh(at: Offset, u: Float, t: Float) {
    fun o(x: Float, y: Float) = Offset(at.x + x * u, at.y + y * u)
    fun line(c: Color, a: Offset, b: Offset, wU: Float) = drawLine(c, a, b, wU * u, StrokeCap.Round)

    // Sparkle trail: little four-point stars that fade behind the sleigh.
    for (i in 0 until 9) {
        val k = i / 9f
        val a = (1f - k) * 0.85f
        val c = o(-6.5f - i * 1.7f, 1.2f + sin(t * 6f + i * 1.3f) * 1.4f)
        val r = (0.55f - k * 0.3f) * u
        val col = (if (i % 2 == 0) GOLD else CREAM).copy(alpha = a)
        drawLine(col, Offset(c.x - r, c.y), Offset(c.x + r, c.y), 0.16f * u, StrokeCap.Round)
        drawLine(col, Offset(c.x, c.y - r), Offset(c.x, c.y + r), 0.16f * u, StrokeCap.Round)
    }

    // Reins and traces from the sleigh to the reindeer.
    line(ROPE, o(4.2f, -1.3f), o(10.4f, -1.9f), 0.14f)
    line(ROPE, o(4.6f, 0.0f), o(9.5f, 0.2f), 0.16f)
    line(ROPE, o(10.8f, 0.2f), o(15.5f, 0.2f), 0.16f)

    // Reindeer, the leader (i = 1) last so its nose is on top.
    for (i in 0..1) reindeer(at, u, t, 9.5f + i * 6f, i * 1.9f, leader = i == 1)

    // Gold runner with its front curl, and the two struts.
    val runner = Path().apply {
        moveTo(at.x - 5.0f * u, at.y + 2.2f * u)
        quadraticTo(at.x - 5.7f * u, at.y + 3.0f * u, at.x - 4.6f * u, at.y + 3.1f * u)
        lineTo(at.x + 3.6f * u, at.y + 3.1f * u)
        cubicTo(at.x + 5.2f * u, at.y + 3.1f * u, at.x + 5.8f * u, at.y + 2.0f * u, at.x + 5.1f * u, at.y + 1.0f * u)
    }
    drawPath(runner, GOLD_DARK, style = androidx.compose.ui.graphics.drawscope.Stroke(0.5f * u, cap = StrokeCap.Round))
    drawPath(runner, GOLD, style = androidx.compose.ui.graphics.drawscope.Stroke(0.34f * u, cap = StrokeCap.Round))
    line(GOLD_DARK, o(-2.4f, 1.0f), o(-2.4f, 3.0f), 0.3f)
    line(GOLD_DARK, o(2.4f, 1.0f), o(2.4f, 3.0f), 0.3f)

    // Sack and presents behind Santa.
    val sack = Path().apply {
        moveTo(at.x - 4.2f * u, at.y - 1.4f * u)
        cubicTo(at.x - 5.4f * u, at.y - 3.4f * u, at.x - 3.4f * u, at.y - 5.6f * u, at.x - 1.9f * u, at.y - 4.4f * u)
        cubicTo(at.x - 1.4f * u, at.y - 3.6f * u, at.x - 1.3f * u, at.y - 2.4f * u, at.x - 1.2f * u, at.y - 1.4f * u)
        close()
    }
    drawPath(sack, Color(0xFFB07A3E))
    line(Color(0xFF7C5224), o(-3.4f, -3.9f), o(-2.2f, -4.1f), 0.22f)
    // Presents: a green one with a gold ribbon and a blue one with a red ribbon.
    drawRoundRect(Color(0xFF2E9C57), o(-1.4f, -3.1f), Size(1.6f * u, 1.7f * u), CornerRadius(0.15f * u))
    line(GOLD, o(-0.6f, -3.1f), o(-0.6f, -1.4f), 0.22f)
    line(GOLD, o(-1.4f, -2.3f), o(0.2f, -2.3f), 0.22f)
    drawRoundRect(Color(0xFF3D7FD9), o(-5.5f, -2.3f), Size(1.4f * u, 1.3f * u), CornerRadius(0.15f * u))
    line(RED, o(-4.8f, -2.3f), o(-4.8f, -1.0f), 0.2f)

    // Sleigh body: a curved red hull that curls up at the front, with a lighter top band and a gold trim.
    val hull = Path().apply {
        moveTo(at.x - 4.2f * u, at.y - 1.5f * u)
        cubicTo(at.x - 5.0f * u, at.y - 1.4f * u, at.x - 4.9f * u, at.y + 0.2f * u, at.x - 3.7f * u, at.y + 0.9f * u)
        quadraticTo(at.x + 0.2f * u, at.y + 2.1f * u, at.x + 3.8f * u, at.y + 1.0f * u)
        cubicTo(at.x + 5.4f * u, at.y + 0.4f * u, at.x + 5.8f * u, at.y - 1.3f * u, at.x + 5.0f * u, at.y - 2.3f * u)
        cubicTo(at.x + 4.5f * u, at.y - 1.7f * u, at.x + 4.0f * u, at.y - 1.5f * u, at.x + 3.2f * u, at.y - 1.5f * u)
        close()
    }
    drawPath(hull, Brush.verticalGradient(listOf(RED_LIGHT, RED, RED_DARK), at.y - 2.3f * u, at.y + 2.1f * u))
    line(GOLD, o(-4.4f, -1.45f), o(3.4f, -1.45f), 0.3f)
    line(GOLD, o(-3.9f, 0.55f), o(3.6f, 0.65f), 0.18f)
    drawCircle(GOLD, 0.3f * u, o(5.0f, -2.3f))

    // Santa: coat, belt, arm and mitten.
    drawRoundRect(RED, o(-0.2f, -4.6f), Size(2.8f * u, 3.4f * u), CornerRadius(1.1f * u))
    drawRoundRect(CREAM, o(-0.2f, -2.1f), Size(2.8f * u, 0.55f * u), CornerRadius(0.25f * u))
    drawRect(Color(0xFF241A18), o(-0.2f, -2.9f), Size(2.8f * u, 0.5f * u))
    drawRoundRect(GOLD, o(0.85f, -3.0f), Size(0.7f * u, 0.7f * u), CornerRadius(0.12f * u))
    line(RED_DARK, o(2.1f, -3.9f), o(3.9f, -2.1f), 0.8f)
    drawCircle(Color(0xFF241A18), 0.5f * u, o(4.1f, -1.9f))

    // Head: face, rosy cheek, eye, then a full beard and moustache, and the hat with its white fur trim and pom-pom.
    drawCircle(SKIN, 0.95f * u, o(1.2f, -5.5f))
    drawCircle(Color(0xFFEE9A8E), 0.28f * u, o(1.7f, -5.2f))
    drawCircle(Color(0xFF2B1D17), 0.12f * u, o(1.6f, -5.7f))
    val beard = Path().apply {
        moveTo(at.x + 0.3f * u, at.y - 5.3f * u)
        cubicTo(at.x - 0.1f * u, at.y - 3.4f * u, at.x + 1.9f * u, at.y - 3.0f * u, at.x + 2.3f * u, at.y - 4.6f * u)
        cubicTo(at.x + 2.0f * u, at.y - 4.9f * u, at.x + 1.1f * u, at.y - 4.9f * u, at.x + 0.3f * u, at.y - 5.3f * u)
        close()
    }
    drawPath(beard, CREAM)
    drawOval(CREAM, o(1.1f, -5.0f), Size(1.5f * u, 0.55f * u))
    drawCircle(Color(0xFFE2877E), 0.17f * u, o(2.5f, -5.15f))
    val hat = Path().apply {
        moveTo(at.x + 0.2f * u, at.y - 6.2f * u)
        cubicTo(at.x + 0.2f * u, at.y - 7.8f * u, at.x + 1.6f * u, at.y - 8.1f * u, at.x - 0.6f * u, at.y - 8.9f * u)
        cubicTo(at.x - 1.2f * u, at.y - 8.3f * u, at.x - 1.0f * u, at.y - 7.4f * u, at.x - 0.2f * u, at.y - 6.7f * u)
        lineTo(at.x + 2.2f * u, at.y - 6.2f * u)
        cubicTo(at.x + 2.0f * u, at.y - 7.4f * u, at.x + 1.1f * u, at.y - 8.1f * u, at.x + 0.4f * u, at.y - 8.2f * u)
        close()
    }
    drawPath(hat, RED)
    drawRoundRect(CREAM, o(0.0f, -6.5f), Size(2.4f * u, 0.7f * u), CornerRadius(0.35f * u))
    drawCircle(CREAM, 0.45f * u, o(-0.7f, -8.8f))
}

/** One reindeer at [x] (units from the sleigh's middle), galloping with [phase]; the [leader] has the glowing red nose. */
private fun DrawScope.reindeer(at: Offset, u: Float, t: Float, x: Float, phase: Float, leader: Boolean) {
    fun o(px: Float, py: Float) = Offset(at.x + px * u, at.y + py * u)
    val run = t * 9f + phase
    val bob = sin(run) * 0.35f
    val y = -0.6f + bob
    // Legs first, so the body covers the tops. Each leg swings from the hip; the hoof trails the knee.
    for ((lx, off) in listOf(x - 1.5f to 0f, x - 0.8f to 1.6f, x + 1.0f to 3.1f, x + 1.6f to 4.7f)) {
        val s = sin(run + off)
        val hip = o(lx, y + 0.7f)
        val knee = o(lx + s * 0.55f, y + 1.9f)
        val hoof = o(lx + s * 1.1f - 0.15f * abs(s), y + 3.0f - 0.3f * (1f - abs(s)))
        drawLine(FUR_DARK, hip, knee, 0.42f * u, StrokeCap.Round)
        drawLine(FUR_DARK, knee, hoof, 0.32f * u, StrokeCap.Round)
        drawCircle(Color(0xFF2B1D17), 0.22f * u, hoof)
    }
    // Body and lighter belly, rump and tail.
    drawOval(FUR, o(x - 2.2f, y - 1.05f), Size(4.6f * u, 2.3f * u))
    drawOval(FUR_LIGHT, o(x - 1.4f, y + 0.0f), Size(3.0f * u, 1.0f * u))
    drawCircle(Color.White, 0.4f * u, o(x - 2.3f, y - 0.5f))
    // Neck, head, muzzle and ear.
    drawLine(FUR, o(x + 1.4f, y - 0.4f), o(x + 2.7f, y - 2.3f), 1.25f * u, StrokeCap.Round)
    val head = o(x + 3.2f, y - 2.7f)
    drawOval(FUR, Offset(head.x - 0.9f * u, head.y - 0.55f * u), Size(1.9f * u, 1.15f * u))
    drawOval(FUR_LIGHT, Offset(head.x + 0.35f * u, head.y - 0.1f * u), Size(0.8f * u, 0.55f * u))
    drawOval(FUR_DARK, Offset(head.x - 0.45f * u, head.y - 1.05f * u), Size(0.38f * u, 0.8f * u))
    drawCircle(Color(0xFF241A18), 0.1f * u, Offset(head.x + 0.2f * u, head.y - 0.2f * u))
    // Branched antlers (two on the far side, a little darker).
    for ((dx, col) in listOf(0f to FUR_DARK, 0.45f to Color(0xFFC9A57A))) {
        val b = Offset(head.x - 0.3f * u + dx * u, head.y - 0.9f * u)
        drawLine(col, b, Offset(b.x - 0.5f * u, b.y - 1.9f * u), 0.2f * u, StrokeCap.Round)
        drawLine(col, Offset(b.x - 0.3f * u, b.y - 1.0f * u), Offset(b.x + 0.5f * u, b.y - 1.8f * u), 0.15f * u, StrokeCap.Round)
        drawLine(col, Offset(b.x - 0.5f * u, b.y - 1.9f * u), Offset(b.x - 1.1f * u, b.y - 2.5f * u), 0.15f * u, StrokeCap.Round)
        drawLine(col, Offset(b.x - 0.5f * u, b.y - 1.9f * u), Offset(b.x + 0.1f * u, b.y - 2.7f * u), 0.15f * u, StrokeCap.Round)
    }
    // Harness: a red strap round the body, a collar with a gold bell.
    drawLine(RED, o(x + 0.5f, y - 1.05f), o(x + 0.5f, y + 1.2f), 0.3f * u)
    drawLine(RED, o(x + 1.9f, y - 1.3f), o(x + 2.3f, y - 0.1f), 0.3f * u)
    drawCircle(GOLD, 0.28f * u, o(x + 2.15f, y - 0.1f))
    if (leader) {
        val nose = Offset(head.x + 1.0f * u, head.y - 0.05f * u)
        drawCircle(Color(0xFFFF3B30).copy(alpha = 0.28f), 0.95f * u, nose)
        drawCircle(Color(0xFFFF3B30), 0.36f * u, nose)
        drawCircle(Color(0xFFFFB3AD), 0.12f * u, Offset(nose.x - 0.1f * u, nose.y - 0.1f * u))
    } else {
        drawCircle(Color(0xFF241A18), 0.26f * u, Offset(head.x + 1.0f * u, head.y - 0.05f * u))
    }
}
