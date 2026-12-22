package com.coucou.android.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.unit.dp
import com.coucou.android.core.StatusPalette
import com.coucou.android.core.VoiceRecordingState
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

private const val BAR_COUNT = 24

/** Compact acoustic waveform driven by live microphone RMS while listening; respects [reducedMotion]. */
@Composable
fun VoiceWaveform(
    state: VoiceRecordingState,
    amplitude: Float,
    modifier: Modifier = Modifier,
) {
    val t = tokens()
    val reduced = reducedMotion()
    val smoothAmp by animateFloatAsState(
        targetValue = amplitude.coerceIn(0f, 1f),
        animationSpec = if (reduced) snap() else spring(dampingRatio = 0.72f, stiffness = 360f),
        label = "voice_amp",
    )
    val clockPhase = if (reduced || state != VoiceRecordingState.LISTENING) {
        0f
    } else {
        val transition = rememberInfiniteTransition(label = "voice_wave")
        val value by transition.animateFloat(
            initialValue = 0f,
            targetValue = (2f * PI).toFloat(),
            animationSpec = infiniteRepeatable(tween(1500, easing = LinearEasing), RepeatMode.Restart),
            label = "wave_angle",
        )
        value
    }
    val barColor = when (state) {
        VoiceRecordingState.LISTENING -> t.online.c()
        VoiceRecordingState.PAUSED, VoiceRecordingState.STOPPING -> androidx.compose.ui.graphics.Color(StatusPalette.BUSY)
        VoiceRecordingState.IDLE -> t.textFaint.c()
    }

    Canvas(modifier.fillMaxWidth().height(40.dp)) {
        val barWidth = 3.dp.toPx()
        val gap = (size.width - barWidth * BAR_COUNT) / (BAR_COUNT - 1).coerceAtLeast(1)
        val centerY = size.height / 2f
        val maxHalf = size.height * 0.44f
        val minHalf = 2.dp.toPx()
        for (i in 0 until BAR_COUNT) {
            val normCenter = 1f - abs((i - (BAR_COUNT - 1) / 2f) / ((BAR_COUNT - 1) / 2f))
            val envelope = 0.25f + 0.75f * normCenter
            val wave = abs(sin(clockPhase + i * 0.45f))
            val level = when (state) {
                VoiceRecordingState.LISTENING -> (0.18f + smoothAmp * 0.82f) * envelope * (0.45f + 0.55f * wave)
                VoiceRecordingState.PAUSED, VoiceRecordingState.STOPPING -> 0.16f * envelope
                VoiceRecordingState.IDLE -> 0.08f
            }
            val halfHeight = (minHalf + (maxHalf - minHalf) * level).coerceIn(minHalf, maxHalf)
            val x = i * (barWidth + gap)
            drawRoundRect(
                color = barColor.copy(alpha = if (state == VoiceRecordingState.IDLE) 0.45f else 0.92f),
                topLeft = Offset(x, centerY - halfHeight),
                size = Size(barWidth, halfHeight * 2f),
                cornerRadius = CornerRadius(barWidth / 2f, barWidth / 2f),
            )
        }
    }
}
