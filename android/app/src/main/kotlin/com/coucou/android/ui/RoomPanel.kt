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


private fun DrawScope.drawRoom(night: Boolean, doorTone: Color?, screenTone: Color?, front: Boolean, occlude: RoomSpot?) {
    val w = size.width
    val h = size.height
    fun c(v: Long) = Color(RoomPalette.shade(v, night))
    fun rect(x0: Float, y0: Float, x1: Float, y1: Float, color: Color, round: Float = 0f) =
        drawRoundRect(color, Offset(x0 * w, y0 * h), Size((x1 - x0) * w, (y1 - y0) * h), CornerRadius(round * w))
    fun disc(cx: Float, cy: Float, r: Float, color: Color) = drawCircle(color, r * w, Offset(cx * w, cy * h))

    if (front) {
        when (occlude) {
            // The blanket drawn again over Mochi.
            RoomSpot.BED -> rect(0.14f, 0.575f, 0.36f, 0.69f, c(RoomPalette.BLANKET), 0.012f)
            // The desk's front board, so he sits behind it.
            RoomSpot.DESK -> {
                rect(0.43f, 0.6f, 0.77f, 0.76f, c(RoomPalette.DESK_DARK))
                rect(0.43f, 0.6f, 0.77f, 0.625f, c(RoomPalette.DESK))
            }
            else -> Unit
        }
        return
    }

    // Wall and floor.
    drawRect(Brush.verticalGradient(listOf(c(RoomPalette.WALL_TOP), c(RoomPalette.WALL_BOTTOM)), 0f, h * 0.74f), Offset.Zero, Size(w, h * 0.74f))
    rect(0f, 0.74f, 1f, 1f, c(RoomPalette.FLOOR))
    rect(0f, 0.735f, 1f, 0.755f, c(RoomPalette.BASEBOARD))

    // The window: a sky, dark with a moon at night, bright with a sun by day.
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
        for ((sx, sy) in listOf(0.085f to 0.17f, 0.12f to 0.3f, 0.18f to 0.37f, 0.095f to 0.43f, 0.15f to 0.14f)) disc(sx, sy, 0.0025f, Color(RoomPalette.STAR))
    } else {
        disc(0.17f, 0.2f, 0.018f, Color(RoomPalette.SUN))
        rect(0.075f, 0.32f, 0.135f, 0.35f, Color(RoomPalette.CLOUD), 0.012f)
        rect(0.095f, 0.30f, 0.15f, 0.33f, Color(RoomPalette.CLOUD), 0.012f)
    }
    rect(0.128f, 0.12f, 0.138f, 0.5f, c(RoomPalette.WINDOW_FRAME))
    rect(0.06f, 0.30f, 0.2f, 0.315f, c(RoomPalette.WINDOW_FRAME))

    // The bed: a frame, a mattress, a pillow, and the blanket over its far end.
    rect(0.04f, 0.5f, 0.07f, 0.76f, c(RoomPalette.BED_FRAME), 0.006f)
    rect(0.04f, 0.67f, 0.37f, 0.76f, c(RoomPalette.BED_FRAME), 0.006f)
    rect(0.06f, 0.585f, 0.36f, 0.69f, c(RoomPalette.MATTRESS), 0.015f)
    rect(0.075f, 0.545f, 0.165f, 0.605f, c(RoomPalette.PILLOW), 0.02f)
    rect(0.14f, 0.575f, 0.36f, 0.69f, c(RoomPalette.BLANKET), 0.012f)

    // A plant between the bed and the desk.
    rect(0.385f, 0.69f, 0.425f, 0.76f, c(RoomPalette.POT), 0.006f)
    drawOval(c(RoomPalette.LEAF), Offset(0.37f * w, 0.57f * h), Size(0.025f * w, 0.14f * h))
    drawOval(c(RoomPalette.LEAF), Offset(0.4f * w, 0.55f * h), Size(0.025f * w, 0.16f * h))
    drawOval(c(RoomPalette.LEAF), Offset(0.385f * w, 0.52f * h), Size(0.025f * w, 0.18f * h))

    // The desk, its screen (lit in the agent's colour while someone works) and its lamp.
    rect(0.45f, 0.62f, 0.47f, 0.76f, c(RoomPalette.DESK_DARK))
    rect(0.73f, 0.62f, 0.75f, 0.76f, c(RoomPalette.DESK_DARK))
    rect(0.46f, 0.38f, 0.585f, 0.56f, c(RoomPalette.MONITOR), 0.008f)
    rect(0.468f, 0.395f, 0.577f, 0.545f, screenTone?.copy(alpha = 0.85f) ?: c(RoomPalette.SCREEN_OFF), 0.004f)
    if (screenTone != null) for (i in 0 until 4) rect(0.48f, 0.42f + i * 0.03f, 0.48f + 0.06f + (i % 2) * 0.03f, 0.432f + i * 0.03f, Color(RoomPalette.STAR).copy(alpha = 0.55f), 0.004f)
    rect(0.51f, 0.56f, 0.535f, 0.6f, c(RoomPalette.MONITOR))
    rect(0.7f, 0.5f, 0.708f, 0.6f, c(RoomPalette.MONITOR))
    drawOval(c(RoomPalette.LAMP), Offset(0.685f * w, 0.47f * h), Size(0.04f * w, 0.05f * h))
    rect(0.44f, 0.6f, 0.78f, 0.625f, c(RoomPalette.DESK), 0.004f)

    // The door, with a light over it that turns on in the colour of what waits (a request orange, a question cyan).
    rect(0.835f, 0.12f, 0.975f, 0.755f, c(RoomPalette.DOOR_FRAME), 0.008f)
    rect(0.845f, 0.135f, 0.965f, 0.755f, c(RoomPalette.DOOR), 0.006f)
    disc(0.945f, 0.46f, 0.008f, c(RoomPalette.KNOB))
    if (doorTone != null) {
        drawRect(
            Brush.verticalGradient(listOf(doorTone.copy(alpha = 0.55f), Color.Transparent), h * 0.04f, h * 0.4f),
            Offset(0.82f * w, 0.04f * h), Size(0.17f * w, 0.36f * h),
        )
        rect(0.86f, 0.07f, 0.95f, 0.095f, doorTone, 0.012f)
    }
}
