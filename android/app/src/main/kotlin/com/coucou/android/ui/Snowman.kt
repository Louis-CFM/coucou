package com.coucou.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.clearAndSetSemantics

private val CREAM_TOP = Color(0xFFFFF6E2)
private val CREAM_BOTTOM = Color(0xFFEBD6AE)
private val INK = Color(0xFF3B2A1A)
private val BLUSH = Color(0xFFF2A99C)
private val WOOL = Color(0xFFD02B2B)

/**
 * The winter snowman: three small Mochis stacked on top of each other (big at the bottom, small on top), each with Mochi's soft cream
 * squircle body, two eyes and a rosy cheek. The top one wears a red woolly hat, the one below a red scarf, and stick arms come out of
 * the middle one. A still picture drawn in code (no frame loop, no cost); it is decoration, so TalkBack skips it.
 */
@Composable
fun Snowman(modifier: Modifier = Modifier) {
    Canvas(modifier.aspectRatio(100f / 120f).clearAndSetSemantics {}) {
        val s = size.width / 100f
        // Arms first, behind the middle Mochi.
        drawLine(Color(0xFF7A5230), Offset(26f * s, 64f * s), Offset(6f * s, 50f * s), 3f * s, StrokeCap.Round)
        drawLine(Color(0xFF7A5230), Offset(13f * s, 54f * s), Offset(9f * s, 44f * s), 2f * s, StrokeCap.Round)
        drawLine(Color(0xFF7A5230), Offset(74f * s, 64f * s), Offset(94f * s, 50f * s), 3f * s, StrokeCap.Round)
        drawLine(Color(0xFF7A5230), Offset(87f * s, 54f * s), Offset(91f * s, 44f * s), 2f * s, StrokeCap.Round)
        // Bottom (happy, eyes closed), middle and top Mochi, with a little lean for charm.
        mochi(s, x = 15f, y = 76f, w = 70f, h = 42f, r = 20f, happy = true)
        mochi(s, x = 23f, y = 44f, w = 54f, h = 38f, r = 18f, happy = false)
        mochi(s, x = 29.5f, y = 18f, w = 41f, h = 32f, r = 15f, happy = false)
        // Scarf at the neck of the top Mochi, with a tail.
        drawRoundRect(WOOL, Offset(28f * s, 44f * s), Size(44f * s, 7f * s), CornerRadius(3.5f * s))
        drawRoundRect(WOOL, Offset(58f * s, 47f * s), Size(8f * s, 18f * s), CornerRadius(2f * s))
        drawLine(Color(0xFFF6F0E4), Offset(58f * s, 55f * s), Offset(66f * s, 55f * s), 1.5f * s)
        drawLine(Color(0xFFF6F0E4), Offset(58f * s, 60f * s), Offset(66f * s, 60f * s), 1.5f * s)
        // Woolly hat on the top Mochi: a red dome, a cream cuff and a pom-pom.
        val dome = Path().apply {
            moveTo(30f * s, 24f * s)
            cubicTo(30f * s, 5f * s, 70f * s, 5f * s, 70f * s, 24f * s)
            close()
        }
        drawPath(dome, WOOL)
        drawRoundRect(Color(0xFFF6F0E4), Offset(28f * s, 21f * s), Size(44f * s, 7f * s), CornerRadius(3.5f * s))
        drawCircle(Color(0xFFF6F0E4), 4.2f * s, Offset(50f * s, 6f * s))
    }
}

/** One little Mochi: a cream squircle with a soft shade, two eyes (or happy closed ones) and a rosy cheek on each side. */
private fun DrawScope.mochi(s: Float, x: Float, y: Float, w: Float, h: Float, r: Float, happy: Boolean) {
    val tl = Offset(x * s, y * s)
    drawRoundRect(Brush.verticalGradient(listOf(CREAM_TOP, CREAM_BOTTOM), startY = y * s, endY = (y + h) * s), tl, Size(w * s, h * s), CornerRadius(r * s))
    val ey = (y + h * 0.5f) * s
    val ex = w * 0.25f
    for (side in listOf(-1f, 1f)) {
        val cx = (x + w / 2f + side * ex) * s
        if (happy) {
            val arc = Path().apply {
                moveTo(cx - 2.6f * s, ey + 0.8f * s)
                quadraticTo(cx, ey - 2.6f * s, cx + 2.6f * s, ey + 0.8f * s)
            }
            drawPath(arc, INK, style = Stroke(1.6f * s, cap = StrokeCap.Round))
        } else {
            drawOval(INK, Offset(cx - 1.7f * s, ey - 2.4f * s), Size(3.4f * s, 4.8f * s))
        }
        drawCircle(BLUSH.copy(alpha = 0.7f), 2.6f * s, Offset(cx + side * 3.4f * s, ey + 4f * s))
    }
}
