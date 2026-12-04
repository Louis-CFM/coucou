package com.coucou.android.room

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.coucou.android.R
import com.coucou.android.mochi.BotState
import com.coucou.android.mochi.MochiEngine
import com.coucou.android.mochi.MochiPainter.drawMochiBox
import com.coucou.android.mochi.SoundSink
import com.coucou.android.ui.MochiTouch
import java.time.LocalTime
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlin.math.sin

private const val ART_W = 1344f
private const val ART_H = 752f

private object RoomArtCoords {
    val window = Rect(24f, 80f, 24f + 140f, 80f + 345f)
    val screen = Rect(968f, 269f, 968f + 145f, 269f + 88f)
    val clock = Offset(668f, 143f)
    val pot = Offset(295f, 231f)
    val door = Rect(1176f, 52f, 1176f + 158f, 52f + 590f)
    val frameXs = listOf(433f, 520f, 607f, 694f, 780f)
    const val FRAME_Y = 232f
    const val FRAME_W = 59f
    const val FRAME_H = 79f
    const val MOCHI_SIZE = 118f

    fun feetFor(spot: RoomSpot): Offset = when (spot) {
        RoomSpot.BED -> Offset(250f, 452f)
        RoomSpot.DESK -> Offset(962f, 486f)
        RoomSpot.DOOR -> Offset(1112f, 648f)
    }
}

private fun toolIconRes(id: RoomToolId): Int = when (id) {
    RoomToolId.STRIPE -> R.drawable.room_logo_stripe
    RoomToolId.GITHUB -> R.drawable.room_logo_github
    RoomToolId.VERCEL -> R.drawable.room_logo_vercel
    RoomToolId.N8N -> R.drawable.room_logo_n8n
    RoomToolId.CALCOM -> R.drawable.room_logo_calcom
}

/**
 * Animated room canvas matching desktop `windows/src/hub/pages/room.ts` at native 1344x752 aspect ratio.
 * Keeps its own fixed scene palette inside `package com.coucou.android.room`.
 */
@Composable
fun RoomSceneView(
    state: RoomViewState,
    outfitSelection: String,
    reducedMotion: Boolean,
    soundSink: SoundSink,
    clockTag: String,
    streakTag: String,
    accessibilitySummary: String,
    modifier: Modifier = Modifier,
) {
    val roomArt = ImageBitmap.imageResource(R.drawable.mochi_room)
    val windowMask = ImageBitmap.imageResource(R.drawable.mochi_room_window)
    val clockMs = remember { { android.os.SystemClock.elapsedRealtimeNanos() / 1e6 } }
    val mochi = remember {
        MochiEngine(clockMs, sound = soundSink).apply { setState(BotState.SLEEPING, force = true) }
    }
    val touch = remember { MochiTouch(mochi, soundSink) { state.mochiState } }
    var initializedOutfit by remember { mutableStateOf(false) }

    LaunchedEffect(outfitSelection) {
        mochi.setOutfit(outfitSelection, animated = initializedOutfit)
        initializedOutfit = true
    }

    var feetX by remember { mutableStateOf(RoomArtCoords.feetFor(state.spot).x) }
    var feetY by remember { mutableStateOf(RoomArtCoords.feetFor(state.spot).y) }
    var hopPhase by remember { mutableStateOf(0f) }
    var animTime by remember { mutableStateOf(0.0) }
    val frameTrigger = remember { mutableLongStateOf(0L) }

    SideEffect { mochi.reduceMotion = reducedMotion }

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(state.spot, state.mochiState, reducedMotion, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            var lastNs = 0L
            while (true) {
                if (reducedMotion) {
                    val target = RoomArtCoords.feetFor(state.spot)
                    feetX = target.x
                    feetY = target.y
                    hopPhase = 0f
                    if (mochi.state != state.mochiState && !touch.dizzy) {
                        mochi.setState(state.mochiState)
                    }
                    mochi.update(0.25)
                    frameTrigger.longValue += 1
                    if (!mochi.busy) {
                        kotlinx.coroutines.delay(500L)
                        lastNs = 0L
                        continue
                    }
                }
                withFrameNanos { ns ->
                    val dt = if (lastNs == 0L) 1.0 / 60 else ((ns - lastNs) / 1e9).coerceIn(0.0, 0.1)
                    lastNs = ns
                    animTime += dt
                    val target = RoomArtCoords.feetFor(state.spot)
                    val dx = target.x - feetX
                    val dy = target.y - feetY
                    val dist = hypot(dx, dy)
                    if (dist > 1f && !reducedMotion) {
                        val step = minOf(dist, (320.0 * dt).toFloat())
                        feetX += (dx / dist) * step
                        feetY += (dy / dist) * step
                        hopPhase += (dt * 12.0).toFloat()
                        if (mochi.state != BotState.IDLE && !touch.dizzy) mochi.setState(BotState.IDLE)
                    } else {
                        feetX = target.x
                        feetY = target.y
                        hopPhase = 0f
                        if (mochi.state != state.mochiState && !touch.dizzy) mochi.setState(state.mochiState)
                    }
                    mochi.update(dt)
                    frameTrigger.longValue = ns
                }
            }
        }
    }

    BoxWithConstraints(
        modifier
            .fillMaxWidth()
            .aspectRatio(ART_W / ART_H)
            .clipToBounds()
            .semantics { contentDescription = accessibilitySummary }
            .then(touch.modifier),
    ) {
        val density = LocalDensity.current
        val sceneWidthDp = maxWidth
        val sceneHeightDp = maxHeight
        val sDp = sceneWidthDp / ART_W

        Canvas(Modifier.fillMaxSize()) {
            frameTrigger.longValue
            val wPx = size.width.roundToInt().coerceAtLeast(1)
            val hPx = size.height.roundToInt().coerceAtLeast(1)
            val s = size.width / ART_W
            val t = if (reducedMotion) 0.0 else animTime
            val nowTime = LocalTime.now()

            drawImage(roomArt, dstSize = IntSize(wPx, hPx))
            paintWindow(windowMask, wPx, hPx, s, t, state.weather, state.night)
            paintScreen(s, t, state.spot == RoomSpot.DESK && state.connected)
            paintClock(s, nowTime)
            paintPlant(s, t, state.plant)
            if (state.doorLit) paintDoorGlow(s, t)
            paintRoomLighting(s, wPx, hPx, state.night)

            // Mochi shadow & sprite in scene pixel space.
            val mochiSize = RoomArtCoords.MOCHI_SIZE
            val lift = abs(sin(hopPhase)) * mochiSize * 0.08f
            val footX = feetX * s
            val footY = feetY * s
            drawOval(
                color = Color(0f, 0f, 0f, 0.30f),
                topLeft = Offset(footX - mochiSize * 0.26f * s, footY - (mochiSize * 0.005f + mochiSize * 0.045f) * s),
                size = Size(mochiSize * 0.52f * s, mochiSize * 0.09f * s),
            )
            val boxPx = (mochiSize * s).toDouble()
            translate(left = (feetX - mochiSize / 2f) * s, top = (feetY - mochiSize * 0.92f - lift) * s) {
                drawMochiBox(mochi, t, boxPx, boxPx)
            }
        }

        // Five wall frames & tag pills placed accurately in scene art coordinates.
        state.frames.forEachIndexed { idx, frame ->
            if (frame == null) return@forEachIndexed
            val fx = RoomArtCoords.frameXs[idx]
            val fW = sDp * RoomArtCoords.FRAME_W
            val fH = sDp * RoomArtCoords.FRAME_H
            Box(
                Modifier
                    .offset(x = sDp * fx, y = sDp * RoomArtCoords.FRAME_Y)
                    .size(fW, fH)
                    .padding(horizontal = 2.dp, vertical = 2.dp),
                contentAlignment = Alignment.Center,
            ) {
                val iconH = (sDp * 13f).coerceAtLeast(7.dp)
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                ) {
                    Icon(
                        painter = painterResource(toolIconRes(frame.tool)),
                        contentDescription = null,
                        tint = Color(frame.tool.colorArgb),
                        modifier = Modifier.size(width = (iconH * 1.9f).coerceAtMost(fW * 0.8f), height = iconH),
                    )
                    if (sDp * 10f >= with(density) { 4.dp }) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            frame.dot?.let { d ->
                                Box(
                                    Modifier
                                        .size(4.dp)
                                        .clip(CircleShape)
                                        .background(if (d == FrameDot.GREEN) Color(0xFF34D399) else Color(0xFFF87171)),
                                )
                            }
                            Text(
                                frame.value,
                                color = Color(0xFFF1F5F9),
                                fontSize = ((sDp.value * 26f) / density.fontScale).coerceIn(5.5f, 8.5f).sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }

        // Clock & Streak tags (clock tag sits cleanly below the clock dial above Frame #3; streak tag below the pot).
        ScenePillTag(
            text = clockTag,
            centerX = sDp * RoomArtCoords.clock.x,
            topY = sDp * (RoomArtCoords.clock.y + 33f),
            scaleFactor = sDp.value,
        )
        ScenePillTag(
            text = streakTag,
            centerX = sDp * RoomArtCoords.pot.x,
            topY = sDp * 284f,
            scaleFactor = sDp.value,
        )
    }
}

@Composable
private fun ScenePillTag(
    text: String,
    centerX: androidx.compose.ui.unit.Dp,
    topY: androidx.compose.ui.unit.Dp,
    scaleFactor: Float,
) {
    if (text.isBlank()) return
    val density = LocalDensity.current
    val textSp = ((scaleFactor * 28f) / density.fontScale).coerceIn(6.5f, 8.5f).sp
    Box(
        Modifier
            .offset(x = (centerX - 58.dp).coerceAtLeast(0.dp), y = topY)
            .width(116.dp)
            .wrapContentHeight(),
        contentAlignment = Alignment.TopCenter,
    ) {
        Box(
            Modifier
                .clip(RoundedCornerShape(50))
                .background(Color(0xA60E111B))
                .padding(horizontal = 5.dp, vertical = 0.5.dp),
        ) {
            Text(
                text = text,
                color = Color(0xFFE2E8F0),
                fontSize = textSp,
                lineHeight = textSp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                textAlign = TextAlign.Center,
            )
        }
    }
}

private fun DrawScope.paintWindow(
    mask: ImageBitmap,
    wPx: Int,
    hPx: Int,
    s: Float,
    time: Double,
    weather: RoomWeather,
    night: Boolean,
) {
    val w = RoomArtCoords.window
    drawIntoCanvas { c ->
        c.saveLayer(Rect(0f, 0f, size.width, size.height), Paint())
        val topY = (w.top - 10f) * s
        val botY = (w.bottom + 10f) * s
        val skyColors = when {
            weather == RoomWeather.STORM -> listOf(Color(0xFF262B40), Color(0xFF3D4560))
            weather == RoomWeather.RAIN && night -> listOf(Color(0xFF151C33), Color(0xFF2B3552))
            weather == RoomWeather.RAIN -> listOf(Color(0xFF4A5A7A), Color(0xFF7D8CA8))
            night -> listOf(Color(0xFF0B1430), Color(0xFF1C2B58))
            weather == RoomWeather.CLOUDY -> listOf(Color(0xFF7FA6D8), Color(0xFFC9D8EC))
            else -> listOf(Color(0xFF5AA8FF), Color(0xFFBFE2FF))
        }
        drawRect(
            brush = Brush.verticalGradient(skyColors, startY = topY, endY = botY),
            topLeft = Offset((w.left - 10f) * s, topY),
            size = Size((w.width + 20f) * s, (w.height + 20f) * s),
        )
        val fair = weather == RoomWeather.SUN || weather == RoomWeather.CLEAR
        if (night) {
            for (i in 0 until 16) {
                val sx = (w.left + 10f + ((i * 53) % 120)) * s
                val sy = (w.top + 14f + ((i * 97) % 250)) * s
                val a = (0.35 + 0.65 * abs(sin(time * 1.3 + i))).toFloat().coerceIn(0f, 1f)
                drawCircle(Color.White.copy(alpha = a), 1.3f * s, Offset(sx, sy))
            }
            if (fair) {
                drawCircle(Color(0xFFF5F1DC), 17f * s, Offset(115f * s, 145f * s))
            }
        } else if (fair) {
            val haloAlpha = (0.25 + 0.1 * sin(time * 1.2)).toFloat().coerceIn(0f, 1f)
            drawCircle(Color(0xFFFFD66B).copy(alpha = haloAlpha), 38f * s, Offset(110f * s, 150f * s))
            drawCircle(Color(0xFFFFD66B), 22f * s, Offset(110f * s, 150f * s))
        }
        if (!fair) {
            val cloudColor = when {
                weather == RoomWeather.STORM -> Color(0xFF59617A)
                night -> Color(0xFF3A4566)
                else -> Color(0xFFEEF2F8)
            }
            val tracks = listOf(
                Triple(150f, 1f, 7.0 to 0.0),
                Triple(236f, 0.75f, 4.5 to 120.0),
                Triple(310f, 0.9f, 5.5 to 60.0),
            )
            val span = w.width + 160f
            for ((cy, k, timing) in tracks) {
                val cx = w.left - 110f + ((time * timing.first + timing.second) % span).toFloat()
                drawCloud(cx, cy, k, s, cloudColor)
            }
        }
        if (weather == RoomWeather.RAIN || weather == RoomWeather.STORM) {
            val count = if (weather == RoomWeather.STORM) 46 else 32
            for (i in 0 until count) {
                val seed = i * 12.9898
                val r1 = (abs(sin(seed) * 43758.5453) % 1.0).toFloat()
                val r2 = (abs(sin(seed * 1.7) * 24634.6345) % 1.0).toFloat()
                val length = 9f + r1 * 9f
                val fall = ((time * (360.0 + r2 * 220.0) + r2 * 900.0) % (w.height + 40f)).toFloat()
                val dx = (w.left + r1 * (w.width + 30f) - fall * 0.12f) * s
                val dy = (w.top - 20f + fall) * s
                drawLine(
                    color = Color(0xFFC7DBFF).copy(alpha = (0.35f + r2 * 0.4f).coerceIn(0f, 1f)),
                    start = Offset(dx, dy),
                    end = Offset(dx - length * 0.25f * s, dy + length * s),
                    strokeWidth = 1.6f * s,
                    cap = StrokeCap.Round,
                )
            }
        }
        if (weather == RoomWeather.STORM && (time % 5.0) < 0.12) {
            drawRect(
                color = Color.White.copy(alpha = 0.55f),
                topLeft = Offset((w.left - 10f) * s, topY),
                size = Size((w.width + 20f) * s, (w.height + 20f) * s),
            )
        }
        drawImage(mask, dstSize = IntSize(wPx, hPx), blendMode = BlendMode.DstIn)
        c.restore()
    }
}

private fun DrawScope.drawCloud(x: Float, y: Float, k: Float, s: Float, color: Color) {
    val brush = Brush.verticalGradient(
        listOf(color, color.copy(alpha = 0.78f)),
        startY = (y - 46f * k) * s,
        endY = (y + 12f * k) * s,
    )
    drawRoundRect(
        brush = brush,
        topLeft = Offset(x * s, (y - 14f * k) * s),
        size = Size(96f * k * s, 26f * k * s),
        cornerRadius = CornerRadius(13f * k * s, 13f * k * s),
    )
    drawCircle(brush, 19f * k * s, Offset((x + 29f * k) * s, (y - 15f * k) * s))
    drawCircle(brush, 22f * k * s, Offset((x + 58f * k) * s, (y - 24f * k) * s))
    drawCircle(brush, 14f * k * s, Offset((x + 78f * k) * s, (y - 16f * k) * s))
}

private fun DrawScope.paintScreen(s: Float, time: Double, busy: Boolean) {
    val r = RoomArtCoords.screen
    drawRect(
        color = Color(0xFF0C1226),
        topLeft = Offset(r.left * s, r.top * s),
        size = Size(r.width * s, r.height * s),
    )
    if (busy) {
        val barColors = listOf(Color(0xFFA78BFA), Color(0xFF5AA8FF), Color(0xFF34D399), Color(0xFFFB923C))
        val step = time / 0.22
        val first = kotlin.math.floor(step).toInt()
        val typed = (step - first).toFloat()
        for (i in 0 until 7) {
            val line = first + i
            val width = 20f + ((line * 37) % 72)
            val indent = ((line * 13) % 3) * 10f
            val w = if (i == 6) width * typed else width
            val x = (r.left + 8f + indent) * s
            val y = (r.top + 7f + i * 11f) * s
            drawRoundRect(
                color = barColors[Math.floorMod(line, barColors.size)].copy(alpha = 0.9f),
                topLeft = Offset(x, y),
                size = Size((w * s).coerceAtMost((r.width - 12f - indent) * s).coerceAtLeast(1f), 4f * s),
                cornerRadius = CornerRadius(2f * s, 2f * s),
            )
        }
        drawRect(
            color = Color(0xFF8C73F2).copy(alpha = 0.06f),
            topLeft = Offset(r.left * s, r.top * s),
            size = Size(r.width * s, r.height * s),
        )
    } else if (kotlin.math.floor(time * 1.6).toInt() % 2 == 0) {
        drawRect(
            color = Color(0xFF5AA8FF).copy(alpha = 0.8f),
            topLeft = Offset((r.left + 10f) * s, (r.top + 10f) * s),
            size = Size(7f * s, 10f * s),
        )
    }
}

private fun DrawScope.paintClock(s: Float, now: LocalTime) {
    val c = RoomArtCoords.clock
    val seconds = now.second.toDouble()
    val minutes = now.minute + seconds / 60.0
    val hours = (now.hour % 12) + minutes / 60.0
    val ink = Color(0xFF2B2236)
    drawClockHand(c, s, hours / 12.0, 24f, 5f, ink)
    drawClockHand(c, s, minutes / 60.0, 34f, 4f, ink)
    drawClockHand(c, s, seconds / 60.0, 38f, 1.6f, Color(0xFFFB923C))
    drawCircle(ink, 4f * s, Offset(c.x * s, c.y * s))
}

private fun DrawScope.drawClockHand(center: Offset, s: Float, turn: Double, length: Float, width: Float, color: Color) {
    val a = turn * 2.0 * PI
    val cx = center.x * s
    val cy = center.y * s
    drawLine(
        color = color,
        start = Offset(cx, cy),
        end = Offset(cx + sin(a).toFloat() * length * s, cy - cos(a).toFloat() * length * s),
        strokeWidth = width * s,
        cap = StrokeCap.Round,
    )
}

private fun DrawScope.paintPlant(s: Float, time: Double, stage: PlantStage) {
    val p = RoomArtCoords.pot
    val px = p.x * s
    val py = p.y * s
    val swayDeg = (sin(time * 1.1) * 0.05 * 180.0 / PI).toFloat()
    rotate(swayDeg, Offset(px, py)) {
        val dark = Color(0xFF2FB86C)
        val light = Color(0xFF3DDC84)
        when (stage) {
            PlantStage.SEED -> {
                drawOval(
                    Color(0xFFC9A27A),
                    topLeft = Offset(px - 4f * s, py - 5f * s),
                    size = Size(8f * s, 6f * s),
                )
            }
            PlantStage.SPROUT -> {
                drawStem(px, py, 18f, s, dark)
                drawLeaf(px, py - 16f * s, -0.9f, 0.7f, s, light)
                drawLeaf(px, py - 16f * s, 0.9f, 0.7f, s, dark)
            }
            PlantStage.LEAFY, PlantStage.BLOOM -> {
                drawStem(px, py, 50f, s, dark)
                drawLeaf(px - 1f * s, py - 18f * s, -0.95f, 1f, s, light)
                drawLeaf(px + 1f * s, py - 30f * s, 0.85f, 1f, s, dark)
                drawLeaf(px, py - 42f * s, -0.6f, 0.85f, s, light)
                if (stage == PlantStage.BLOOM) {
                    val petal = Color(0xFFF472B6)
                    for (k in 0 until 5) {
                        val a = (k / 5.0) * 2.0 * PI
                        drawCircle(
                            petal,
                            5f * s,
                            Offset(px + cos(a).toFloat() * 6f * s, py - 58f * s + sin(a).toFloat() * 6f * s),
                        )
                    }
                    drawCircle(Color(0xFFFFD66B), 4f * s, Offset(px, py - 58f * s))
                }
            }
        }
    }
}

private fun DrawScope.drawStem(px: Float, py: Float, height: Float, s: Float, color: Color) {
    val path = Path().apply {
        moveTo(px, py)
        quadraticBezierTo(px + 3f * s, py - height * 0.5f * s, px, py - height * s)
    }
    drawPath(path, color, style = Stroke(width = 4f * s, cap = StrokeCap.Round))
}

private fun DrawScope.drawLeaf(lx: Float, ly: Float, angleRad: Float, size: Float, s: Float, color: Color) {
    rotate((angleRad * 180f / PI.toFloat()), Offset(lx, ly)) {
        val rx = 6f * size * s
        val ry = 11f * size * s
        drawOval(
            color = color,
            topLeft = Offset(lx - rx, ly - 9f * size * s - ry),
            size = Size(rx * 2f, ry * 2f),
        )
    }
}

private fun DrawScope.paintDoorGlow(s: Float, time: Double) {
    val d = RoomArtCoords.door
    val a = (0.42 + 0.22 * sin(time * 3.0)).toFloat().coerceIn(0f, 1f)
    val center = Offset((d.left + d.width / 2f) * s, (d.top + d.height / 2f) * s)
    drawRect(
        brush = Brush.radialGradient(
            listOf(Color(0xFFFFBE5A).copy(alpha = a), Color.Transparent),
            center = center,
            radius = 300f * s,
        ),
        topLeft = Offset((d.left - 220f) * s, (d.top - 60f) * s),
        size = Size((d.width + 440f) * s, (d.height + 120f) * s),
        blendMode = BlendMode.Plus,
    )
    drawRect(
        color = Color(0xFFFFCF7A).copy(alpha = (a + 0.2f).coerceIn(0f, 1f)),
        topLeft = Offset((d.left + 8f) * s, (d.bottom - 6f) * s),
        size = Size((d.width - 16f) * s, 6f * s),
        blendMode = BlendMode.Plus,
    )
}

private fun DrawScope.paintRoomLighting(s: Float, wPx: Int, hPx: Int, night: Boolean) {
    if (night) {
        drawRect(Color(0f, 0f, 0f, 0.14f), size = Size(wPx.toFloat(), hPx.toFloat()))
    }
    val lx = (if (night) 905f else 120f) * s
    val ly = (if (night) 330f else 260f) * s
    val radius = (if (night) 260f else 520f) * s
    val glowColor = if (night) Color(0xFFFFB45A).copy(alpha = 0.16f) else Color(0xFF9CC8FF).copy(alpha = 0.12f)
    drawRect(
        brush = Brush.radialGradient(listOf(glowColor, Color.Transparent), center = Offset(lx, ly), radius = radius),
        size = Size(wPx.toFloat(), hPx.toFloat()),
        blendMode = BlendMode.Plus,
    )
}
