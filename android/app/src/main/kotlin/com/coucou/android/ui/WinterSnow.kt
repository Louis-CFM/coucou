package com.coucou.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.coucou.android.core.Snow

/**
 * Light snow and a faint frosty tint over every screen but the camera, only while the winter theme shows (the caller decides). It draws nothing for touches
 * and says nothing to TalkBack. The frame loop runs only while the lifecycle is STARTED (not with the screen off or the app in the
 * background) and not at all when animations are reduced: then the snow is a still picture, drawn once, so it costs no CPU.
 */
@Composable
fun WinterSnow(modifier: Modifier = Modifier) {
    val flakes = remember { Snow.flakes() }
    val reduced = reducedMotion()
    val clockNs = remember { mutableLongStateOf(0L) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    if (!reduced) {
        LaunchedEffect(lifecycle) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                var last = 0L
                while (true) {
                    androidx.compose.runtime.withFrameNanos { ns ->
                        if (last == 0L) { last = ns; return@withFrameNanos }
                        val gap = (ns - last) / 1e9
                        if (!Snow.shouldDraw(gap)) return@withFrameNanos
                        last = ns
                        clockNs.longValue += (gap.coerceAtMost(0.1) * 1e9).toLong()
                    }
                }
            }
        }
    }
    val frost = remember { Brush.verticalGradient(0f to Color(Snow.FROST).copy(alpha = 0.04f), 1f to Color(Snow.FROST)) }
    androidx.compose.foundation.layout.Box(modifier) {
        // The frost never moves: it is drawn once, on its own, so it is not redrawn with the flakes.
        Canvas(Modifier.fillMaxSize()) { drawRect(frost) }
        // Its own render layer: the moving flakes redraw only this layer, never the screen underneath.
        Canvas(Modifier.fillMaxSize().graphicsLayer()) {
            val t = (if (reduced) 0L else clockNs.longValue) / 1e9
            for (f in flakes) {
                val (x, y) = Snow.position(f, t)
                drawCircle(Color(Snow.FLAKE).copy(alpha = f.alpha * 0.8f), radius = f.size * size.width, center = Offset(x * size.width, y * size.height))
            }
        }
    }
}
