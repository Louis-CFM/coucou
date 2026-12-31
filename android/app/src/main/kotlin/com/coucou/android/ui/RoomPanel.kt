package com.coucou.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.coucou.android.core.RoomLayout
import com.coucou.android.core.RoomPalette
import com.coucou.android.core.RoomSpot
import com.coucou.android.core.RoomWalk
import com.coucou.android.mochi.BotState
import com.coucou.android.mochi.MochiConst
import com.coucou.android.mochi.MochiEngine
import com.coucou.android.mochi.MochiView
import com.coucou.android.mochi.SoundSink
import com.coucou.android.mochi.outfit.Wardrobe
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Mochi's room, drawn in code (Canvas, no pictures): a bed, a desk with a screen, a door, a plant and a window that is dark at night.
 * Mochi naps on the bed when nothing runs, sits at the desk while an agent works and runs to the door when one asks something.
 *
 * Nothing runs while nothing moves: the walk is a short frame loop that exists only while he is on his way (and only while the app is
 * on screen), and with reduced motion he simply is where he should be. His own animation is [MochiView]'s, with its usual rules.
 * [onDoor] is non-null only when the door can be answered from here (a request or an answerable question): then a tap on the room opens it.
 */
@Composable
internal fun RoomPanel(
    spot: RoomSpot, face: BotState, night: Boolean, worn: Wardrobe.Worn, clock: () -> Double, sound: SoundSink,
    description: String, onDoor: (() -> Unit)?, onDoorLabel: String,
) {
    val engine = remember { MochiEngine(clock, sound = sound) }
    // The face he returns to after a dizzy spell is the current one, not the one he had when the room first appeared.
    val faceNow by androidx.compose.runtime.rememberUpdatedState(face)
    val touch = remember(engine) { MochiTouch(engine, sound) { faceNow } }
    val reduced = reducedMotion()
    if (engine.state != face && !touch.dizzy) engine.setState(face)
    val dressed = remember { booleanArrayOf(false) }
    worn.let { w -> engine.setWorn(w.outfit, w.skin, animated = dressed[0]); dressed[0] = true }

    var x by remember { mutableFloatStateOf(RoomLayout.feetX(spot)) }
    var hopS by remember { mutableFloatStateOf(0f) }
    val target = RoomLayout.feetX(spot)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(spot, reduced) {
        if (reduced) { x = target; return@LaunchedEffect }
        // A frame loop only on his way, and only while the app is on screen: arrived (or hidden), nothing is scheduled.
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            var last = 0L
            while (!RoomWalk.arrived(x, target)) {
                androidx.compose.runtime.withFrameNanos { ns ->
                    val dt = if (last == 0L) 0.0 else ((ns - last) / 1e9).coerceIn(0.0, 0.1)
                    last = ns
                    x = RoomWalk.step(x, target, dt, RoomWalk.speed(spot))
                    hopS += dt.toFloat()
                }
            }
            x = target
        }
    }
    val walking = !RoomWalk.arrived(x, target)
    val seat = if (walking) null else spot
    val screenTone = if (spot == RoomSpot.DESK || spot == RoomSpot.DOOR) MochiConst.STATES[face]?.color?.let(::rgbColor) else null
    val doorTone = if (spot == RoomSpot.DOOR) MochiConst.STATES[face]?.color?.let(::rgbColor) else null

    BoxWithConstraints(
        Modifier.fillMaxWidth().aspectRatio(RoomLayout.ASPECT).clipToBounds()
            .semantics(mergeDescendants = true) { contentDescription = description }
            .sizeIn(minHeight = 120.dp)
            .then(if (onDoor != null) Modifier.clickable(onClickLabel = onDoorLabel, role = Role.Button, onClick = onDoor) else Modifier),
    ) {
        val wPx = constraints.maxWidth.toFloat()
        val hPx = constraints.maxHeight.toFloat()
        val sizePx = wPx * RoomLayout.MOCHI
        val sizeDp = with(LocalDensity.current) { sizePx.toDp() }
        Canvas(Modifier.matchParentSize()) { drawRoom(night, doorTone, screenTone, front = false, occlude = null) }
        // His feet are at (x, feetY); a little hop while he walks; asleep on the bed he lies a little on his side.
        Box(
            Modifier.size(sizeDp)
                .offset {
                    val hop = if (walking) abs(sin(hopS * 13f)) * sizePx * 0.06f else 0f
                    IntOffset((x * wPx - sizePx / 2f).roundToInt(), (RoomLayout.feetY(x) * hPx - sizePx * 0.92f - hop).roundToInt())
                }
                .graphicsLayer { rotationZ = if (seat == RoomSpot.BED) -12f else 0f },
        ) { MochiView(engine, Modifier.size(sizeDp).then(touch.modifier)) }
        // What Mochi sits behind: the blanket over him in bed, the desk's front board when he works.
        if (seat == RoomSpot.BED || seat == RoomSpot.DESK) Canvas(Modifier.matchParentSize()) { drawRoom(night, doorTone, screenTone, front = true, occlude = seat) }
    }
}


// Extra colours for the decoration (the room's base colours are in RoomPalette; every one here is shaded for the night the same way).
private const val WALL_PANEL = 0xFFD2C8E6L
private const val RAIL = 0xFFF3EEFAL
private const val RUG = 0xFFE8A9B8L
private const val RUG_RING = 0xFFF8DDE3L
private const val CURTAIN = 0xFFE88FA3L
private const val CURTAIN_DARK = 0xFFC76A82L
private const val FRAME_WOOD = 0xFFB98A5AL
private const val DOOR_PANEL = 0xFF5C4130L
private const val MAT = 0xFF8C6A55L
private const val MUG = 0xFFFFFFFFL
private const val KEYBOARD = 0xFFB9BBC6L
private val BOOKS = longArrayOf(0xFFE05D5DL, 0xFF4F8FD9L, 0xFFF2B632L, 0xFF4FAE6BL, 0xFF8C6BD9L)

private fun DrawScope.drawRoom(night: Boolean, doorTone: Color?, screenTone: Color?, front: Boolean, occlude: RoomSpot?) {
    val w = size.width
    val h = size.height
    fun c(v: Long) = Color(RoomPalette.shade(v, night))
    fun rect(x0: Float, y0: Float, x1: Float, y1: Float, color: Color, round: Float = 0f) =
        drawRoundRect(color, Offset(x0 * w, y0 * h), Size((x1 - x0) * w, (y1 - y0) * h), CornerRadius(round * w))
    fun disc(cx: Float, cy: Float, r: Float, color: Color) = drawCircle(color, r * w, Offset(cx * w, cy * h))
    fun oval(x0: Float, y0: Float, x1: Float, y1: Float, color: Color) = drawOval(color, Offset(x0 * w, y0 * h), Size((x1 - x0) * w, (y1 - y0) * h))
    fun line(x0: Float, y0: Float, x1: Float, y1: Float, color: Color, width: Float) = drawLine(color, Offset(x0 * w, y0 * h), Offset(x1 * w, y1 * h), width * w)

    // The blanket is drawn twice (behind Mochi and again over him in bed), so it is one piece: with a quilt's stripes and a folded edge.
    fun blanket() {
        rect(0.14f, 0.575f, 0.36f, 0.69f, c(RoomPalette.BLANKET), 0.012f)
        for (sx in listOf(0.19f, 0.24f, 0.29f, 0.335f)) rect(sx, 0.595f, sx + 0.012f, 0.69f, Color.White.copy(alpha = 0.16f))
        rect(0.14f, 0.575f, 0.36f, 0.6f, Color.White.copy(alpha = 0.2f), 0.012f)
    }
    // The desk's front board, so he sits behind it: two drawers with round knobs.
    fun deskFront() {
        rect(0.43f, 0.6f, 0.77f, 0.76f, c(RoomPalette.DESK_DARK))
        rect(0.43f, 0.6f, 0.77f, 0.625f, c(RoomPalette.DESK))
        for (dx in listOf(0.445f, 0.61f)) {
            rect(dx, 0.64f, dx + 0.145f, 0.735f, Color.Black.copy(alpha = 0.1f), 0.004f)
            disc(dx + 0.0725f, 0.688f, 0.006f, c(RoomPalette.KNOB))
        }
    }

    if (front) {
        when (occlude) {
            RoomSpot.BED -> blanket()
            RoomSpot.DESK -> deskFront()
            else -> Unit
        }
        return
    }

    // Wall: a soft gradient, faint wallpaper stripes, a darker panelled lower wall under a chair rail, and the baseboard.
    drawRect(Brush.verticalGradient(listOf(c(RoomPalette.WALL_TOP), c(RoomPalette.WALL_BOTTOM)), 0f, h * 0.74f), Offset.Zero, Size(w, h * 0.74f))
    var sx = 0.025f
    while (sx < 1f) { rect(sx, 0f, sx + 0.012f, 0.56f, Color.White.copy(alpha = 0.22f)); sx += 0.05f }
    rect(0f, 0.575f, 1f, 0.74f, c(WALL_PANEL))
    var px = 0.0f
    while (px < 1f) { rect(px, 0.575f, px + 0.003f, 0.74f, Color.Black.copy(alpha = 0.05f)); px += 0.125f }
    rect(0f, 0.555f, 1f, 0.58f, c(RAIL))
    rect(0f, 0.58f, 1f, 0.585f, Color.Black.copy(alpha = 0.08f))
    rect(0f, 0.735f, 1f, 0.755f, c(RoomPalette.BASEBOARD))

    // Floor: planks with staggered seams, a round rug, and soft shadows where the furniture stands.
    rect(0f, 0.755f, 1f, 1f, c(RoomPalette.FLOOR))
    for ((row, y) in listOf(0.8f, 0.85f, 0.9f, 0.95f).withIndex()) {
        rect(0f, y, 1f, y + 0.003f, Color.Black.copy(alpha = 0.08f))
        var x = if (row % 2 == 0) 0.12f else 0.27f
        while (x < 1f) { rect(x, y - 0.05f, x + 0.002f, y, Color.Black.copy(alpha = 0.06f)); x += 0.3f }
    }
    oval(0.3f, 0.82f, 0.74f, 0.96f, c(RUG))
    oval(0.33f, 0.84f, 0.71f, 0.94f, c(RUG_RING))
    oval(0.37f, 0.86f, 0.67f, 0.92f, c(RUG))
    oval(0.02f, 0.745f, 0.39f, 0.785f, Color.Black.copy(alpha = 0.13f))
    oval(0.42f, 0.745f, 0.8f, 0.785f, Color.Black.copy(alpha = 0.13f))
    oval(0.36f, 0.748f, 0.45f, 0.775f, Color.Black.copy(alpha = 0.12f))

    // Fairy lights along the top of the wall: a wire in three swags with small coloured bulbs (they glow at night).
    val bulb = longArrayOf(0xFFFFE08A, 0xFFFF9DB5, 0xFF9AD7FF, 0xFFA5E8A8)
    var prev: Offset? = null
    for (i in 0..17) {
        val t = i / 17f
        val seg = (t * 3f).coerceAtMost(2.999f)
        val f = seg - seg.toInt()
        val bx = 0.02f + t * 0.96f
        val by = 0.03f + 0.05f * 4f * f * (1f - f)
        val here = Offset(bx * w, by * h)
        prev?.let { drawLine(Color(0xFF5B5566).copy(alpha = 0.6f), it, here, 0.002f * w) }
        prev = here
        if (i % 2 == 1 || i == 0) {
            val col = Color(bulb[(i / 2) % bulb.size])
            if (night) drawCircle(col.copy(alpha = 0.22f), 0.022f * w, here + Offset(0f, 0.012f * w))
            drawCircle(col, 0.0075f * w, here + Offset(0f, 0.01f * w))
        }
    }

    // The window: a frame, a sky (dark with a moon and stars at night, bright with a sun and clouds by day), a glint on the glass, a sill,
    // and curtains tied back on a rod.
    rect(0.05f, 0.1f, 0.21f, 0.52f, c(RoomPalette.WINDOW_FRAME), 0.01f)
    drawRect(
        Brush.verticalGradient(
            listOf(c(if (night) RoomPalette.SKY_NIGHT_TOP else RoomPalette.SKY_DAY_TOP), c(if (night) RoomPalette.SKY_NIGHT_BOTTOM else RoomPalette.SKY_DAY_BOTTOM)),
            h * 0.12f, h * 0.5f,
        ),
        Offset(0.06f * w, 0.12f * h), Size(0.14f * w, 0.38f * h),
    )
    if (night) {
        disc(0.17f, 0.2f, 0.016f, Color(RoomPalette.MOON))
        for ((sx2, sy) in listOf(0.085f to 0.17f, 0.12f to 0.3f, 0.18f to 0.37f, 0.095f to 0.43f, 0.15f to 0.14f)) disc(sx2, sy, 0.0025f, Color(RoomPalette.STAR))
    } else {
        disc(0.17f, 0.2f, 0.018f, Color(RoomPalette.SUN))
        rect(0.075f, 0.32f, 0.135f, 0.35f, Color(RoomPalette.CLOUD), 0.012f)
        rect(0.095f, 0.30f, 0.15f, 0.33f, Color(RoomPalette.CLOUD), 0.012f)
    }
    val glint = androidx.compose.ui.graphics.Path().apply {
        moveTo(0.07f * w, 0.5f * h); lineTo(0.1f * w, 0.5f * h); lineTo(0.16f * w, 0.12f * h); lineTo(0.13f * w, 0.12f * h); close()
    }
    drawPath(glint, Color.White.copy(alpha = 0.14f))
    rect(0.128f, 0.12f, 0.138f, 0.5f, c(RoomPalette.WINDOW_FRAME))
    rect(0.06f, 0.30f, 0.2f, 0.315f, c(RoomPalette.WINDOW_FRAME))
    rect(0.042f, 0.515f, 0.218f, 0.54f, c(FRAME_WOOD), 0.004f)
    for (left in listOf(true, false)) {
        val x0 = if (left) 0.035f else 0.185f
        rect(x0, 0.09f, x0 + 0.04f, 0.5f, c(CURTAIN), 0.012f)
        rect(x0 + 0.012f, 0.1f, x0 + 0.018f, 0.5f, c(CURTAIN_DARK))
        rect(x0 + 0.027f, 0.1f, x0 + 0.032f, 0.5f, c(CURTAIN_DARK))
        rect(x0 - 0.002f, 0.33f, x0 + 0.042f, 0.355f, c(CURTAIN_DARK), 0.008f)
    }
    line(0.025f, 0.085f, 0.235f, 0.085f, c(FRAME_WOOD), 0.006f)
    disc(0.025f, 0.085f, 0.007f, c(RoomPalette.KNOB))
    disc(0.235f, 0.085f, 0.007f, c(RoomPalette.KNOB))

    // A framed picture between the window and the plant: sky, hills and a sun.
    rect(0.255f, 0.2f, 0.345f, 0.37f, c(FRAME_WOOD), 0.006f)
    drawRect(
        Brush.verticalGradient(listOf(c(RoomPalette.SKY_DAY_TOP), c(RoomPalette.SKY_DAY_BOTTOM)), 0.215f * h, 0.355f * h),
        Offset(0.262f * w, 0.215f * h), Size(0.076f * w, 0.14f * h),
    )
    disc(0.322f, 0.245f, 0.009f, c(RoomPalette.SUN))
    // The hills stay inside the picture.
    clipRect(0.262f * w, 0.215f * h, 0.338f * w, 0.355f * h) {
        oval(0.25f, 0.29f, 0.3f, 0.4f, c(RoomPalette.LEAF))
        oval(0.28f, 0.31f, 0.36f, 0.42f, c(0xFF3F9A5A))
    }

    // The bed: a frame with round post knobs, a mattress, two pillows, the blanket, and its shadow on the floor.
    rect(0.04f, 0.5f, 0.07f, 0.76f, c(RoomPalette.BED_FRAME), 0.006f)
    disc(0.055f, 0.5f, 0.0125f, c(RoomPalette.BED_FRAME))
    rect(0.04f, 0.67f, 0.37f, 0.76f, c(RoomPalette.BED_FRAME), 0.006f)
    rect(0.06f, 0.585f, 0.36f, 0.69f, c(RoomPalette.MATTRESS), 0.015f)
    rect(0.075f, 0.545f, 0.165f, 0.605f, c(RoomPalette.PILLOW), 0.02f)
    rect(0.09f, 0.535f, 0.17f, 0.585f, c(0xFFFFE9F0), 0.02f)
    blanket()

    // A fuller plant between the bed and the desk: a pot with a rim, and leaves fanning out.
    rect(0.385f, 0.69f, 0.425f, 0.76f, c(RoomPalette.POT), 0.006f)
    rect(0.381f, 0.685f, 0.429f, 0.705f, c(0xFFD27A5C), 0.005f)
    val potX = 0.405f * w
    val potY = 0.69f * h
    for ((deg, len) in listOf(-34f to 0.13f, -14f to 0.17f, 0f to 0.19f, 14f to 0.16f, 34f to 0.12f)) {
        rotate(deg, Offset(potX, potY)) {
            drawOval(c(if (deg % 2f == 0f) RoomPalette.LEAF else 0xFF3F9A5A), Offset(potX - 0.012f * w, potY - len * h), Size(0.024f * w, len * h))
        }
    }

    // The desk, a shelf with books above it, a screen (lit in the agent's colour while someone works), a keyboard, a mug and a lamp.
    rect(0.46f, 0.265f, 0.725f, 0.28f, c(FRAME_WOOD), 0.003f)
    var bx0 = 0.47f
    for ((k, bc) in BOOKS.withIndex()) {
        val bh = 0.07f + (k % 3) * 0.015f
        rect(bx0, 0.265f - bh, bx0 + 0.016f, 0.265f, c(bc), 0.002f)
        bx0 += 0.018f
    }
    rect(0.6f, 0.2f, 0.62f, 0.265f, c(RoomPalette.POT), 0.004f)
    oval(0.592f, 0.16f, 0.628f, 0.215f, c(RoomPalette.LEAF))
    rect(0.45f, 0.62f, 0.47f, 0.76f, c(RoomPalette.DESK_DARK))
    rect(0.73f, 0.62f, 0.75f, 0.76f, c(RoomPalette.DESK_DARK))
    rect(0.46f, 0.38f, 0.585f, 0.56f, c(RoomPalette.MONITOR), 0.008f)
    rect(0.468f, 0.395f, 0.577f, 0.545f, screenTone?.copy(alpha = 0.85f) ?: c(RoomPalette.SCREEN_OFF), 0.004f)
    if (screenTone != null) for (i in 0 until 4) rect(0.48f, 0.42f + i * 0.03f, 0.48f + 0.06f + (i % 2) * 0.03f, 0.432f + i * 0.03f, Color(RoomPalette.STAR).copy(alpha = 0.55f), 0.004f)
    rect(0.51f, 0.56f, 0.535f, 0.6f, c(RoomPalette.MONITOR))
    rect(0.485f, 0.583f, 0.56f, 0.6f, c(KEYBOARD), 0.004f)
    // A mug with a little steam.
    rect(0.625f, 0.565f, 0.652f, 0.6f, c(MUG), 0.005f)
    drawArc(c(MUG), -90f, 180f, false, Offset(0.645f * w, 0.572f * h), Size(0.014f * w, 0.02f * h), style = androidx.compose.ui.graphics.drawscope.Stroke(0.004f * w))
    line(0.633f, 0.55f, 0.636f, 0.53f, Color.White.copy(alpha = 0.5f), 0.003f)
    line(0.644f, 0.55f, 0.641f, 0.525f, Color.White.copy(alpha = 0.5f), 0.003f)
    rect(0.7f, 0.5f, 0.708f, 0.6f, c(RoomPalette.MONITOR))
    drawOval(c(RoomPalette.LAMP), Offset(0.685f * w, 0.47f * h), Size(0.04f * w, 0.05f * h))
    if (night) {
        // The lamp lights the corner at night.
        drawCircle(
            Brush.radialGradient(listOf(Color(RoomPalette.LAMP).copy(alpha = 0.35f), Color.Transparent), Offset(0.705f * w, 0.5f * h), 0.17f * w),
            0.17f * w, Offset(0.705f * w, 0.5f * h),
        )
    }
    rect(0.44f, 0.6f, 0.78f, 0.625f, c(RoomPalette.DESK), 0.004f)

    // The door: a frame, two inset panels, a knob, a mat, and a light over it that turns on in the colour of what waits
    // (a request orange, a question cyan).
    rect(0.835f, 0.12f, 0.975f, 0.755f, c(RoomPalette.DOOR_FRAME), 0.008f)
    rect(0.845f, 0.135f, 0.965f, 0.755f, c(RoomPalette.DOOR), 0.006f)
    rect(0.86f, 0.16f, 0.95f, 0.38f, c(DOOR_PANEL), 0.004f)
    rect(0.866f, 0.168f, 0.944f, 0.372f, c(RoomPalette.DOOR), 0.003f)
    rect(0.86f, 0.5f, 0.95f, 0.72f, c(DOOR_PANEL), 0.004f)
    rect(0.866f, 0.508f, 0.944f, 0.712f, c(RoomPalette.DOOR), 0.003f)
    disc(0.945f, 0.46f, 0.008f, c(RoomPalette.KNOB))
    rect(0.82f, 0.77f, 0.99f, 0.8f, c(MAT), 0.01f)
    rect(0.83f, 0.778f, 0.98f, 0.784f, Color.White.copy(alpha = 0.18f))
    rect(0.83f, 0.788f, 0.98f, 0.794f, Color.White.copy(alpha = 0.18f))
    if (doorTone != null) {
        drawRect(
            Brush.verticalGradient(listOf(doorTone.copy(alpha = 0.55f), Color.Transparent), h * 0.04f, h * 0.4f),
            Offset(0.82f * w, 0.04f * h), Size(0.17f * w, 0.36f * h),
        )
        rect(0.86f, 0.07f, 0.95f, 0.095f, doorTone, 0.012f)
    }

    // A soft vignette: the edges a little darker, so the room feels lit from the middle.
    drawRect(Brush.horizontalGradient(0f to Color.Black.copy(alpha = 0.1f), 0.2f to Color.Transparent, 0.8f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.1f)))
}
