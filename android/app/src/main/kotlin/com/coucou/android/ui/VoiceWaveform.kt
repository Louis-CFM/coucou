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
import com.coucou.android.core.VoicePhase
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

private const val BAR_COUNT = 24

/**
 * Refined Apple-grade precision acoustic waveform: symmetric rounded capsule bars driven by live
 * microphone RMS input during Listening, fluid steady oscillation during Thinking/Executing/Speaking,
 * and calm flat baseline in Idle/Completed. Respects [reducedMotion] with instant snaps.
 */
@Composable
fun VoiceWaveform(
    phase: VoicePhase,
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

    val clockPhase = if (reduced || phase == VoicePhase.IDLE || phase.isTerminal) {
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

    val barColor = when (phase) {
        VoicePhase.LISTENING, VoicePhase.TRANSCRIBING -> t.accent.c()
        VoicePhase.THINKING, VoicePhase.EXECUTING -> t.accent.c()
        VoicePhase.SPEAKING -> StatusColors.online
        VoicePhase.PAUSED, VoicePhase.AWAITING_APPROVAL, VoicePhase.PARTIALLY_COMPLETED -> t.warning.c()
        VoicePhase.COMPLETED -> StatusColors.online
        VoicePhase.FAILED, VoicePhase.CANCELLED -> t.danger.c()
        VoicePhase.IDLE -> t.textFaint.c()
    }

    Canvas(modifier.fillMaxWidth().height(56.dp)) {
        val barWidth = 3.5.dp.toPx()
        val gap = (size.width - barWidth * BAR_COUNT) / (BAR_COUNT - 1).coerceAtLeast(1)
        val centerY = size.height / 2f
        val maxHalf = size.height * 0.44f
        val minHalf = 2.5.dp.toPx()

        for (i in 0 until BAR_COUNT) {
            val normCenter = 1f - abs((i - (BAR_COUNT - 1) / 2f) / ((BAR_COUNT - 1) / 2f))
            val envelope = 0.25f + 0.75f * normCenter
            val wave = abs(sin(clockPhase + i * 0.45f))
            val level = when (phase) {
                VoicePhase.LISTENING, VoicePhase.TRANSCRIBING ->
                    (0.18f + smoothAmp * 0.82f) * envelope * (0.45f + 0.55f * wave)
                VoicePhase.THINKING, VoicePhase.EXECUTING ->
                    0.35f * envelope * (0.4f + 0.6f * wave)
                VoicePhase.SPEAKING ->
                    0.55f * envelope * (0.35f + 0.65f * wave)
                VoicePhase.PAUSED -> 0.16f * envelope
                VoicePhase.AWAITING_APPROVAL -> 0.22f * envelope
                VoicePhase.COMPLETED, VoicePhase.PARTIALLY_COMPLETED -> 0.14f
                VoicePhase.FAILED, VoicePhase.CANCELLED -> 0.12f
                VoicePhase.IDLE -> 0.08f
            }
            val halfHeight = (minHalf + (maxHalf - minHalf) * level).coerceIn(minHalf, maxHalf)
            val x = i * (barWidth + gap)
            drawRoundRect(
                color = barColor.copy(alpha = if (phase == VoicePhase.IDLE) 0.45f else 0.92f),
                topLeft = Offset(x, centerY - halfHeight),
                size = Size(barWidth, halfHeight * 2f),
                cornerRadius = CornerRadius(barWidth / 2f, barWidth / 2f),
            )
        }
    }
}
