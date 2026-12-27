package com.coucou.android.ui

import android.os.SystemClock
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.coucou.android.R
import com.coucou.android.core.PartyParticles
import com.coucou.android.core.PartyTime
import com.coucou.android.core.Snow
import com.coucou.android.core.TypeScale
import com.coucou.android.mochi.BotState
import com.coucou.android.mochi.MochiEngine
import com.coucou.android.mochi.MochiView
import com.coucou.android.mochi.outfit.Outfit

private const val FADE_S = 0.7f

/**
 * The festive greeting over Home, drawn in code (Canvas): snow and "Merry Christmas" with Mochi in a Santa hat, or fireworks, confetti and
 * "Happy New Year" with Mochi in a party hat. It lasts a few seconds or until a tap, then calls [onDone] (the caller keeps that it was
 * shown today). The frame loop runs only while the lifecycle is STARTED (not with the screen off or the app in the background) and
 * only while the greeting is up; the caller never shows it when motion is reduced.
 */
@Composable
fun PartyOverlay(kind: PartyTime.Kind, santa: Boolean = false, onDone: () -> Unit) {
    val clock = remember { { SystemClock.elapsedRealtimeNanos() / 1e6 } }
    val engine = remember(kind) {
        MochiEngine(clock).apply {
            setWorn(if (kind == PartyTime.Kind.CHRISTMAS) Outfit.SANTA_HAT else Outfit.PARTY_HAT, null, animated = false)
            setState(BotState.FINISHED, force = true)
        }
    }
    val done by rememberUpdatedState(onDone)
    var elapsed by remember { mutableFloatStateOf(0f) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val duration = PartyTime.durationS(kind)
    LaunchedEffect(kind, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            var last = 0L
            while (elapsed < duration) {
                androidx.compose.runtime.withFrameNanos { ns ->
                    if (last == 0L) { last = ns; return@withFrameNanos }
                    val gap = (ns - last) / 1e9
                    if (!PartyParticles.shouldDraw(gap)) return@withFrameNanos
                    last = ns
                    elapsed += gap.coerceAtMost(0.1).toFloat()
                }
            }
            done()
        }
    }
    val flakes = remember { Snow.flakes(36, 24) }
    val bursts = remember { PartyParticles.bursts() }
    val pieces = remember { PartyParticles.confetti() }
    val title = stringResource(if (kind == PartyTime.Kind.CHRISTMAS) R.string.party_xmas else R.string.ny_happy)
    val sub = stringResource(if (kind == PartyTime.Kind.CHRISTMAS) R.string.party_xmas_sub else R.string.party_ny_sub)
    // Like an app's opening splash: an opaque gradient with Mochi in the middle; in its last moments it fades and grows a little, and
    // Home is there underneath.
    val splash = remember(kind) {
        Brush.verticalGradient(
            if (kind == PartyTime.Kind.CHRISTMAS) listOf(Color(0xFF2AABEE), Color(0xFF17508F)) else listOf(Color(0xFF3A1C71), Color(0xFF0D0A2C)),
        )
    }
    Box(
        Modifier.fillMaxSize()
            .semantics { contentDescription = "$title. $sub"; liveRegion = LiveRegionMode.Polite }
            .clickable(onClickLabel = stringResource(R.string.party_tap), role = Role.Button) { done() }
            .graphicsLayer {
                val p = ((elapsed - (duration - FADE_S)) / FADE_S).coerceIn(0f, 1f)
                alpha = 1f - p
                scaleX = 1f + 0.06f * p
                scaleY = 1f + 0.06f * p
            },
    ) {
        Canvas(Modifier.fillMaxSize().graphicsLayer()) {
            drawRect(splash)
            val w = size.width
            val h = size.height
            if (kind == PartyTime.Kind.CHRISTMAS) {
                for (f in flakes) {
                    val (x, y) = Snow.position(f, elapsed.toDouble())
                    drawCircle(Color(Snow.FLAKE).copy(alpha = (f.alpha + 0.25f).coerceAtMost(1f)), f.size * w * 2.4f, Offset(x * w, y * h))
                }
                if (santa) {
                    // Santa's sleigh crosses the sky from left to right, from 0.4 s to 6.4 s, with a gentle wave.
                    val p = ((elapsed - 0.4f) / 6f).coerceIn(0f, 1f)
                    if (p in 0.001f..0.999f) {
                        val u = w * 0.028f
                        santaSleigh(Offset(-14f * u + p * (w + 30f * u), h * 0.17f + kotlin.math.sin(p * 9f) * h * 0.02f), u, elapsed)
                    }
                }
            } else {
                for (b in bursts) for (s in PartyParticles.sparks(b, elapsed)) {
                    drawCircle(Color(PartyParticles.COLOURS[b.colour]).copy(alpha = s.alpha), 0.006f * w, Offset(b.x * w + s.dx * w, b.y * h + s.dy * w))
                }
                for (p in pieces) {
                    val (x, y) = PartyParticles.position(p, elapsed)
                    val side = p.size * w
                    rotate(PartyParticles.angle(p, elapsed), Offset(x * w, y * h)) {
                        drawRect(Color(PartyParticles.COLOURS[p.colour]), Offset(x * w - side, y * h - side / 2f), Size(side * 2f, side))
                    }
                }
            }
        }
        Column(
            Modifier.align(Alignment.Center).padding(horizontal = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            MochiView(engine, Modifier.size(180.dp))
            Text(title, style = TypeScale.DISPLAY.style(Color(PartyParticles.TEXT)), textAlign = TextAlign.Center)
            Text(sub, style = TypeScale.BODY.style(Color(PartyParticles.TEXT_DIM)), textAlign = TextAlign.Center)
        }
        Text(
            stringResource(R.string.party_tap), Modifier.align(Alignment.BottomCenter).padding(bottom = 48.dp),
            style = TypeScale.LABEL.style(Color(PartyParticles.TEXT_DIM)),
        )
    }
}
