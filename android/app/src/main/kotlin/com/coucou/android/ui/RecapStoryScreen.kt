package com.coucou.android.ui

import android.content.Context
import android.os.SystemClock
import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.coucou.android.R
import com.coucou.android.core.PartyParticles
import com.coucou.android.core.RecapStory
import com.coucou.android.core.Spacing
import com.coucou.android.core.TypeScale
import com.coucou.android.core.YearTotals
import com.coucou.android.mochi.MochiEngine
import com.coucou.android.mochi.MochiView
import com.coucou.android.mochi.outfit.Outfit
import java.text.NumberFormat
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlin.math.roundToInt

/** The colours of one slide: the page, the words on it and the one that stands out. The story has its own, apart from the app's theme. */
internal class RecapColors(val bg: Color, val ink: Color, val accent: Color)

/** One set for the light theme and one for the dark theme, one entry per [RecapStory.Slide]. */
internal fun recapColors(slide: RecapStory.Slide, dark: Boolean): RecapColors {
    fun c(bg: Long, ink: Long, accent: Long) = RecapColors(Color(bg), Color(ink), Color(accent))
    return when (slide) {
        RecapStory.Slide.INTRO -> if (dark) c(0xFF2A0E05, 0xFFFFE9DF, 0xFFFF7A45) else c(0xFFFF7A45, 0xFF2A0F04, 0xFF2A0F04)
        RecapStory.Slide.TASKS -> if (dark) c(0xFF150A33, 0xFFE7DCFF, 0xFFFFD166) else c(0xFFE9DEFF, 0xFF2E1466, 0xFF6B2FD6)
        RecapStory.Slide.PERSONA -> if (dark) c(0xFF03241A, 0xFFD9FFF0, 0xFF6CF0BE) else c(0xFFC9F5E1, 0xFF05392A, 0xFF0B7A55)
        RecapStory.Slide.AGENTS -> if (dark) c(0xFF1F1703, 0xFFFFF0C9, 0xFFFFD166) else c(0xFFFFE7A8, 0xFF3D2B00, 0xFF8A5A00)
        RecapStory.Slide.SUMMARY -> if (dark) c(0xFF0D0F14, 0xFFF6EFE3, 0xFFFF7A45) else c(0xFFFFF6EA, 0xFF1F140A, 0xFFB8430F)
    }
}

internal fun recapPersonaName(context: Context, p: RecapStory.Persona): String = context.getString(
    when (p) {
        RecapStory.Persona.TRUSTING -> R.string.recap_trusting
        RecapStory.Persona.BALANCED -> R.string.recap_balanced
        RecapStory.Persona.CAREFUL -> R.string.recap_careful
        RecapStory.Persona.HANDS_OFF -> R.string.recap_builder
    },
)

internal fun recapNumber(n: Int): String = NumberFormat.getIntegerInstance().format(n)

/** Moves up and fades in, [delayMs] after the slide appears; in place at once when motion is reduced. */
@Composable
private fun Rise(delayMs: Int, still: Boolean, content: @Composable () -> Unit) {
    val p = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(still) {
        if (still) p.snapTo(1f) else {
            kotlinx.coroutines.delay(delayMs.toLong())
            p.animateTo(1f, spring(dampingRatio = 0.62f, stiffness = Spring.StiffnessLow))
        }
    }
    Box(Modifier.graphicsLayer { alpha = p.value.coerceIn(0f, 1f); translationY = (1f - p.value) * 36.dp.toPx() }) { content() }
}

/** [to], counted up from zero. */
@Composable
private fun counted(to: Int, still: Boolean): Int {
    val p = remember(to) { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(to, still) { if (still) p.snapTo(1f) else p.animateTo(1f, tween(1400, delayMillis = 300, easing = FastOutSlowInEasing)) }
    return (to * p.value).roundToInt()
}

@Composable
private fun RecapMochi(still: Boolean) {
    val engine = remember { MochiEngine({ SystemClock.elapsedRealtimeNanos() / 1e6 }).apply { setWorn(Outfit.PARTY_HAT, null, animated = false) } }
    val hop = if (still) 0f else {
        val t = rememberInfiniteTransition(label = "hop")
        val v by t.animateFloat(0f, 1f, infiniteRepeatable(tween(650, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "hop")
        v
    }
    MochiView(engine, Modifier.size(168.dp).graphicsLayer { translationY = -hop * 14.dp.toPx() })
}

@Composable
private fun Confetti() {
    val pieces = remember { PartyParticles.confetti() }
    var t by remember { mutableFloatStateOf(0f) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            var last = 0L
            while (true) {
                androidx.compose.runtime.withFrameNanos { ns ->
                    if (last == 0L) { last = ns; return@withFrameNanos }
                    val gap = (ns - last) / 1e9
                    if (!PartyParticles.shouldDraw(gap)) return@withFrameNanos
                    last = ns
                    t += gap.coerceAtMost(0.1).toFloat()
                }
            }
        }
    }
    Canvas(Modifier.fillMaxSize().graphicsLayer()) {
        for (p in pieces) {
            val (x, y) = PartyParticles.position(p, t)
            val side = p.size * size.width
            val at = Offset(x * size.width, y * size.height)
            rotate(PartyParticles.angle(p, t), at) {
                drawRect(Color(PartyParticles.COLOURS[p.colour]), Offset(at.x - side, at.y - side / 2f), Size(side * 2f, side))
            }
        }
    }
}

/**
 * The year's recap as a full-screen story: one fact per slide, progress bars on top, a tap to go on (or back, on the start side), a press
 * to pause, Close at any time. It moves on by itself except on the last slide, with motion reduced, with a screen reader exploring by
 * touch, or while [paused] (a sheet is over it). Nothing leaves the phone unless the person shares the picture.
 */
@Composable
fun RecapStoryScreen(totals: YearTotals, nameOf: (String) -> String, paused: Boolean, onClose: () -> Unit) {
    val context = LocalContext.current
    val dark = tokens().isDark
    val still = reducedMotion()
    val slides = remember(totals) { RecapStory.slides(totals) }
    var index by rememberSaveable { mutableStateOf(0) }
    val at = index.coerceIn(0, slides.lastIndex)
    val slide = slides[at]
    val colors = recapColors(slide, dark)
    var held by remember { mutableStateOf(false) }
    var progress by remember { mutableFloatStateOf(0f) }
    val stop by rememberUpdatedState(held || paused)
    val exploring = remember { (context.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager)?.isTouchExplorationEnabled == true }
    val auto = !still && !exploring && at < slides.lastIndex
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(at, auto, lifecycle) {
        progress = if (auto) 0f else 1f
        if (!auto) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            var last = 0L
            while (progress < 1f) {
                androidx.compose.runtime.withFrameNanos { ns ->
                    if (last != 0L && !stop) progress += (((ns - last) / 1e9).coerceAtMost(0.1) / RecapStory.SLIDE_S).toFloat()
                    last = ns
                }
            }
            index = RecapStory.move(at, back = false, slides.size)
        }
    }
    fun go(back: Boolean) { index = RecapStory.move(at, back, slides.size) }
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val title = stringResource(R.string.ny_title, totals.year)
    val next = stringResource(R.string.question_next)
    val previous = stringResource(R.string.action_back)
    Box(
        Modifier.fillMaxSize().background(colors.bg)
            .semantics {
                paneTitle = title
                customActions = listOf(CustomAccessibilityAction(next) { go(false); true }, CustomAccessibilityAction(previous) { go(true); true })
            }
            .pointerInput(at, slides.size, rtl) {
                detectTapGestures(
                    onPress = { held = true; tryAwaitRelease(); held = false },
                    onLongPress = { },
                    onTap = { go(RecapStory.tapGoesBack(it.x, size.width.toFloat(), rtl)) },
                )
            },
    ) {
        if (!still && (slide == RecapStory.Slide.INTRO || slide == RecapStory.Slide.SUMMARY)) Confetti()
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 24.dp, vertical = 12.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                slides.indices.forEach { i ->
                    Canvas(Modifier.weight(1f).height(4.dp)) {
                        val round = CornerRadius(size.height / 2f)
                        drawRoundRect(colors.ink.copy(alpha = 0.25f), cornerRadius = round)
                        val f = when { i < at -> 1f; i == at -> progress.coerceIn(0f, 1f); else -> 0f }
                        if (f > 0f) drawRoundRect(colors.ink, Offset(if (rtl) size.width * (1f - f) else 0f, 0f), Size(size.width * f, size.height), round)
                    }
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("coucou · ${totals.year}", Modifier.weight(1f), style = TypeScale.LABEL.style(colors.ink))
                val close = stringResource(R.string.action_close)
                Box(
                    Modifier.size(Spacing.MIN_TOUCH.dp).clip(CircleShape).clickable(role = Role.Button, onClickLabel = close, onClick = onClose),
                    contentAlignment = Alignment.Center,
                ) { Text("✕", Modifier.semantics { contentDescription = close }, style = TypeScale.TITLE.style(colors.ink)) }
            }
            BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
                key(at) {
                    Column(
                        Modifier.fillMaxWidth().heightIn(min = maxHeight).verticalScroll(rememberScrollState()).heightIn(min = maxHeight),
                        verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) { SlideBody(slide, totals, nameOf, colors, still) }
                }
            }
        }
    }
}

@Composable
private fun Big(text: String, color: Color, size: Int) {
    Text(
        text, Modifier.fillMaxWidth(), textAlign = TextAlign.Center,
        style = TypeScale.DISPLAY.style(color).copy(fontSize = size.sp, lineHeight = (size * 1.15f).sp),
    )
}

@Composable
private fun Small(text: String, color: Color) {
    Text(text, Modifier.fillMaxWidth(), textAlign = TextAlign.Center, style = TypeScale.HEADLINE.style(color))
}

@Composable
private fun SlideBody(slide: RecapStory.Slide, t: YearTotals, nameOf: (String) -> String, c: RecapColors, still: Boolean) {
    val context = LocalContext.current
    val since = stringResource(R.string.ny_since, DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).format(t.since))
    when (slide) {
        RecapStory.Slide.INTRO -> {
            Rise(100, still) { RecapMochi(still) }
            Rise(350, still) { Big(stringResource(R.string.recap_intro), c.ink, 40) }
            Rise(650, still) { Small(since, c.ink) }
            Rise(1200, still) { Small(stringResource(R.string.party_tap), c.ink) }
        }
        RecapStory.Slide.TASKS -> {
            Rise(100, still) { Small(stringResource(R.string.recap_finished_lead), c.ink) }
            Rise(300, still) { Big(recapNumber(counted(t.finished, still)), c.accent, 84) }
            Rise(600, still) { Small(stringResource(R.string.ny_finished), c.ink) }
        }
        RecapStory.Slide.PERSONA -> {
            Rise(100, still) { Small(stringResource(R.string.recap_you_are), c.ink) }
            Rise(500, still) { Big(recapPersonaName(context, RecapStory.persona(t)), c.accent, 44) }
            RecapStory.allowedPercent(t)?.let { pct ->
                Rise(1100, still) { Big(NumberFormat.getPercentInstance().format(counted(pct, still) / 100.0), c.ink, 56) }
                Rise(1300, still) { Small(stringResource(R.string.recap_allowed_denied, t.allowed, t.denied), c.ink) }
            }
        }
        RecapStory.Slide.AGENTS -> {
            Rise(100, still) { Big(stringResource(R.string.recap_top_agents), c.ink, 34) }
            Spacer(Modifier.height(8.dp))
            val top = RecapStory.top(t)
            val most = top.firstOrNull()?.second ?: 1
            top.forEachIndexed { i, (id, count) ->
                Rise(350 + i * 250, still) { AgentBar(i + 1, nameOf(id), count, count.toFloat() / most, c, still) }
            }
        }
        RecapStory.Slide.SUMMARY -> {
            Rise(100, still) { RecapMochi(still) }
            Rise(300, still) { Big(stringResource(R.string.ny_title, t.year), c.ink, 32) }
            val rows = remember(t) { yearRecapWords(context, t, nameOf).rows }
            Rise(500, still) {
                Column(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).border(BorderStroke(2.dp, c.ink.copy(alpha = 0.25f)), RoundedCornerShape(20.dp))
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    for ((label, value) in rows) {
                        Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { }) {
                            Text(label, Modifier.weight(1f), style = TypeScale.BODY.style(c.ink))
                            Text(value, style = TypeScale.BODY.style(c.accent), textAlign = TextAlign.End)
                        }
                    }
                }
            }
            Rise(700, still) { Small(since, c.ink) }
            Rise(900, still) {
                val share = stringResource(R.string.recap_share)
                Box(
                    Modifier.fillMaxWidth().heightIn(min = 56.dp).clip(CircleShape).background(c.ink)
                        .clickable(role = Role.Button) { RecapShare.share(context, t, nameOf, c.bg, c.ink, c.accent) },
                    contentAlignment = Alignment.Center,
                ) { Text(share, style = TypeScale.HEADLINE.style(c.bg)) }
            }
        }
    }
}

@Composable
private fun AgentBar(place: Int, name: String, count: Int, part: Float, c: RecapColors, still: Boolean) {
    val grow = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(still) { if (still) grow.snapTo(1f) else grow.animateTo(1f, tween(1100, delayMillis = 500, easing = FastOutSlowInEasing)) }
    Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).semantics(mergeDescendants = true) { }) {
        Canvas(Modifier.matchParentSize()) {
            val w = size.width * part * grow.value
            drawRect(c.accent.copy(alpha = 0.28f), Offset(if (layoutDirection == LayoutDirection.Rtl) size.width - w else 0f, 0f), Size(w, size.height))
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = if (place == 1) 18.dp else 12.dp), verticalAlignment = Alignment.CenterVertically) {
            val style = (if (place == 1) TypeScale.TITLE else TypeScale.BODY).style(c.ink)
            Text("$place  $name", Modifier.weight(1f), style = style)
            Text(recapNumber(count), style = style)
        }
    }
}
