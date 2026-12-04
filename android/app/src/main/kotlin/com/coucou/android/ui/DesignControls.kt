package com.coucou.android.ui

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.coucou.android.R
import com.coucou.android.core.IconKind
import com.coucou.android.core.Radii
import com.coucou.android.core.Spacing
import com.coucou.android.core.TypeScale
import kotlin.math.roundToInt

private val TRACK_W = 50.dp
private val TRACK_H = 30.dp
private val KNOB = 24.dp

/**
 * Refined Apple-proportioned toggle switch: 50 x 30 track, crisp white floating thumb with hairline outline,
 * snapping cleanly when Animations are off and preserving Role.Switch for TalkBack inside a 48 dp hit target.
 */
@Composable
fun CoucouSwitch(checked: Boolean, onChange: (Boolean) -> Unit, modifier: Modifier = Modifier, label: String? = null, enabled: Boolean = true) {
    val t = tokens()
    val reduced = reducedMotion()
    val knobX by animateDpAsState(if (checked) 20.dp else 0.dp, if (reduced) snap() else spring(dampingRatio = 0.78f, stiffness = 460f), label = "knob")
    Box(
        modifier.alpha(if (enabled) 1f else 0.4f).sizeIn(minWidth = TRACK_W, minHeight = Spacing.MIN_TOUCH.dp)
            .toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = onChange)
            .semantics { if (label != null) contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(TRACK_W, TRACK_H).clip(CircleShape)
                .background(if (checked) t.online.c() else t.panel2.c())
                .border(0.8.dp, if (checked) Color.Transparent else t.line.c(), CircleShape),
        ) {
            Box(
                Modifier.offset(x = 3.dp + knobX, y = 3.dp).size(KNOB).clip(CircleShape)
                    .background(Color.White)
                    .border(0.5.dp, Color.Black.copy(alpha = 0.14f), CircleShape),
            )
        }
    }
}

/**
 * Apple-style rounded text field replacing raw Material3 OutlinedTextField boxes across screens.
 * Supports multi-line or single-line input, optional leading icon, and optional clear button.
 */
@Composable
fun CoucouTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    leading: IconKind? = null,
    singleLine: Boolean = true,
    maxLines: Int = if (singleLine) 1 else 6,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    clearable: Boolean = false,
    onDark: Boolean = false,
) {
    val t = tokens()
    var focused by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(Radii.CONTROL.dp)
    val closeDesc = stringResource(R.string.action_close)
    val fillColor = if (onDark) Color(t.heroButton) else t.panel2.c()
    val borderColor = if (focused) t.accent.c() else if (onDark) Color(t.heroLine) else t.line.c()
    val textColor = if (onDark) Color(t.heroText) else t.text.c()
    val placeholderColor = if (onDark) Color(t.heroTextDim) else t.textFaint.c()
    val iconColor = if (focused) t.accent.c() else if (onDark) Color(t.heroTextDim) else t.textDim.c()
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = Spacing.MIN_TOUCH.dp)
            .clip(shape)
            .background(fillColor)
            .border(if (focused) 1.2.dp else 0.8.dp, borderColor, shape)
            .padding(start = 14.dp, end = if (clearable && value.isNotEmpty()) 4.dp else 14.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (leading != null) {
            CoucouIcon(leading, tint = iconColor, size = 18.dp)
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (value.isEmpty()) {
                Text(placeholder, style = TypeScale.BODY.style(placeholderColor), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                modifier = Modifier.fillMaxWidth().onFocusChanged { focused = it.isFocused },
                singleLine = singleLine,
                maxLines = maxLines,
                textStyle = TypeScale.BODY.style(textColor),
                cursorBrush = SolidColor(t.accent.c()),
                keyboardOptions = keyboardOptions,
                keyboardActions = keyboardActions,
            )
        }
        if (clearable && value.isNotEmpty()) {
            Box(
                Modifier.size(Spacing.MIN_TOUCH.dp).clip(CircleShape)
                    .clickable(role = Role.Button) { onValueChange("") }
                    .semantics { contentDescription = closeDesc },
                contentAlignment = Alignment.Center,
            ) {
                CoucouIcon(IconKind.CLOSE, tint = iconColor, size = 16.dp)
            }
        }
    }
}

/**
 * The slider: a 4 dp rail, the part before the knob in the text colour, and a 22 dp white round knob.
 * Tap or drag; TalkBack can step it through its progress action. 48 dp high so it is easy to hit.
 */
@Composable
fun CoucouSlider(
    value: Float, onChange: (Float) -> Unit, modifier: Modifier = Modifier,
    valueRange: ClosedFloatingPointRange<Float> = 0f..1f, enabled: Boolean = true, label: String = "",
) {
    val t = tokens()
    val latest by rememberUpdatedState(onChange)
    val density = LocalDensity.current
    BoxWithConstraints(modifier.alpha(if (enabled) 1f else 0.4f).fillMaxWidth().height(Spacing.MIN_TOUCH.dp)) {
        val widthPx = constraints.maxWidth.toFloat()
        val knobPx = with(density) { KNOB.toPx() }
        val usable = (widthPx - knobPx).coerceAtLeast(1f)
        val span = valueRange.endInclusive - valueRange.start
        val fraction = if (span <= 0f) 0f else ((value - valueRange.start) / span).coerceIn(0f, 1f)
        fun fromX(x: Float): Float = valueRange.start + ((x - knobPx / 2f) / usable).coerceIn(0f, 1f) * span
        Box(
            Modifier.fillMaxSize()
                .pointerInput(enabled, valueRange) { if (enabled) detectTapGestures { latest(fromX(it.x)) } }
                .pointerInput(enabled, valueRange) { if (enabled) detectHorizontalDragGestures { change, _ -> latest(fromX(change.position.x)) } }
                .semantics {
                    contentDescription = label
                    progressBarRangeInfo = ProgressBarRangeInfo(value.coerceIn(valueRange), valueRange)
                    setProgress { target -> latest(target.coerceIn(valueRange)); true }
                },
        ) {
            Box(Modifier.align(Alignment.CenterStart).fillMaxWidth().height(4.dp).clip(CircleShape).background(t.panel2.c()))
            Box(
                Modifier.align(Alignment.CenterStart).height(4.dp).clip(CircleShape).background(t.text.c())
                    .width(with(density) { (knobPx / 2f + fraction * usable).toDp() }),
            )
            Box(
                Modifier.align(Alignment.CenterStart).offset { IntOffset((fraction * usable).roundToInt(), 0) }
                    .size(KNOB).clip(CircleShape).background(Color.White).border(1.dp, Color.Black.copy(alpha = 0.25f), CircleShape),
            )
        }
    }
}
