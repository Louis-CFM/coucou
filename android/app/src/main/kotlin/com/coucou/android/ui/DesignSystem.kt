package com.coucou.android.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.coucou.android.R
import com.coucou.android.core.IconKind
import com.coucou.android.core.MotionPolicy
import com.coucou.android.core.MotionState
import com.coucou.android.core.Radii
import com.coucou.android.core.Spacing
import com.coucou.android.core.Tokens
import com.coucou.android.core.TypeScale
import com.coucou.android.core.TypeStep

// The app's building blocks: panels, pill buttons, the hero panel, the tokens of the (dark) theme.

/** The tokens of the current theme; CoucouTheme provides them. */
val LocalTokens = staticCompositionLocalOf { Tokens.DARK }

@Composable
@ReadOnlyComposable
fun tokens(): Tokens = LocalTokens.current

internal fun Long.c() = Color(this)

/**
 * True when motion is reduced: Android's "Remove animations" (unless the user chose otherwise in Settings > Reduce motion), or the
 * Settings choice to always reduce it. Springs and slides become plain fades or jumps, and Mochi stops his idle animations.
 */
@Composable
fun reducedMotion(): Boolean {
    val resolver = androidx.compose.ui.platform.LocalContext.current.contentResolver
    return MotionPolicy.reduced(MotionState.choice, android.provider.Settings.Global.getFloat(resolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f))
}

/** A step of the type scale as a Compose style. */
fun TypeStep.style(color: Color = Color.Unspecified) =
    TextStyle(fontSize = sizeSp.sp, lineHeight = lineSp.sp, fontWeight = FontWeight(weight), color = color)

/** Adds Apple-style tabular numerals for timestamps, counters, and transfer metrics. */
fun TextStyle.tnum(): TextStyle = copy(fontFeatureSettings = "tnum")

/** Subtle Apple tactile press feedback respecting reduced motion. */
fun Modifier.tactilePress(interactionSource: MutableInteractionSource): Modifier = composed {
    val pressed by interactionSource.collectIsPressedAsState()
    val reduced = reducedMotion()
    val scale by animateFloatAsState(
        targetValue = if (pressed && !reduced) 0.982f else 1f,
        animationSpec = if (reduced) snap() else spring(dampingRatio = 0.85f, stiffness = 520f),
        label = "press_scale",
    )
    graphicsLayer { scaleX = scale; scaleY = scale }
}

/**
 * Grouped surface panel: crisp `panel` colour, 0.8 dp hairline separator border, clean Apple geometry
 * without decorative gradient washes.
 */
@Composable
fun Panel(
    modifier: Modifier = Modifier,
    @Suppress("UNUSED_PARAMETER") wash: Color? = null,
    radius: Dp = Radii.GROUPED.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    val t = tokens()
    val shape = RoundedCornerShape(radius)
    Column(
        modifier.fillMaxWidth().clip(shape).background(t.panel.c()).border(0.8.dp, t.line.c(), shape),
        content = content,
    )
}

/** Retained as a no-op helper only if callers pass drawWash directly on non-app surfaces. */
@Suppress("UNUSED_PARAMETER")
internal fun DrawScope.drawWash(color: Color, alpha: Float) {}

/**
 * The hero container at the top of Home: pure elevated surface anchored cleanly from the status bar,
 * crisp 0.8 dp bottom border without radial gradient haze.
 */
@Composable
fun HeroPanel(
    modifier: Modifier = Modifier,
    @Suppress("UNUSED_PARAMETER") wash: Color? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val t = tokens()
    val shape = RoundedCornerShape(bottomStart = Radii.HERO_BOTTOM.dp, bottomEnd = Radii.HERO_BOTTOM.dp)
    Column(
        modifier.fillMaxWidth().clip(shape).background(t.hero.c()).border(0.8.dp, t.heroLine.c(), shape),
        content = content,
    )
}

/** Unified Apple top header bar: Large title for root tabs, 48 dp Chevron back button + title for sub-pages. */
@Composable
fun CoucouTopBar(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
) {
    val t = tokens()
    if (onBack == null) {
        Row(
            Modifier.fillMaxWidth().padding(top = Spacing.INSIDE.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    title,
                    style = TypeScale.DISPLAY.style(t.text.c()).copy(letterSpacing = (-0.6).sp, fontWeight = FontWeight.Bold),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!subtitle.isNullOrBlank()) {
                    Text(subtitle, style = TypeScale.SECONDARY.style(t.textDim.c()), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            trailing?.invoke()
        }
        return
    }
    val backLabel = stringResource(R.string.action_back)
    Row(
        Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            Modifier
                .size(Spacing.MIN_TOUCH.dp)
                .clip(CircleShape)
                .background(t.panel.c())
                .border(0.8.dp, t.line.c(), CircleShape)
                .clickable(role = Role.Button, onClick = onBack)
                .semantics { contentDescription = backLabel },
            contentAlignment = Alignment.Center,
        ) {
            CoucouIcon(IconKind.BACK, tint = t.text.c(), size = 20.dp)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(
                title,
                style = TypeScale.TITLE.style(t.text.c()).copy(letterSpacing = (-0.3).sp),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (!subtitle.isNullOrBlank()) {
                Text(subtitle, style = TypeScale.SECONDARY.style(t.textDim.c()), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        trailing?.invoke()
    }
}

/** 48 dp tactile icon action button for headers and toolbars. */
@Composable
fun HeaderIconButton(
    icon: IconKind,
    description: String,
    onClick: () -> Unit,
    tint: Color = tokens().text.c(),
    containerColor: Color = tokens().panel.c(),
    enabled: Boolean = true,
) {
    val t = tokens()
    val src = remember { MutableInteractionSource() }
    Box(
        Modifier
            .alpha(if (enabled) 1f else 0.4f)
            .size(Spacing.MIN_TOUCH.dp)
            .tactilePress(src)
            .clip(CircleShape)
            .background(containerColor)
            .border(0.8.dp, t.line.c(), CircleShape)
            .clickable(enabled = enabled, interactionSource = src, indication = null, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        CoucouIcon(icon, tint = tint, size = 20.dp)
    }
}

enum class PillKind { PRIMARY, SECONDARY, DANGER, ACCENT }

/**
 * Refined capsule button: high-contrast primary pill, clean neutral secondary, subtle tinted accent,
 * or semantic destructive pill. Always >= 48 dp high.
 */
@Composable
fun PillButton(
    text: String, onClick: () -> Unit, modifier: Modifier = Modifier, kind: PillKind = PillKind.SECONDARY,
    enabled: Boolean = true, onDark: Boolean = false, icon: (@Composable () -> Unit)? = null, sidePadding: Dp = 20.dp,
) {
    val t = tokens()
    val src = remember { MutableInteractionSource() }
    val bg = when {
        kind == PillKind.ACCENT -> t.accent
        onDark -> if (kind == PillKind.PRIMARY) t.heroPrimary else t.heroButton
        kind == PillKind.PRIMARY -> t.primaryButton
        else -> t.secondaryButton
    }
    val fg = when {
        kind == PillKind.ACCENT -> t.onAccent
        kind == PillKind.DANGER -> t.danger
        onDark -> if (kind == PillKind.PRIMARY) t.heroOnPrimary else t.heroText
        kind == PillKind.PRIMARY -> t.onPrimaryButton
        else -> t.text
    }
    Row(
        modifier.alpha(if (enabled) 1f else 0.4f).heightIn(min = Spacing.MIN_TOUCH.dp).tactilePress(src).clip(CircleShape).background(bg.c())
            .clickable(enabled = enabled, interactionSource = src, indication = androidx.compose.material3.ripple(), role = Role.Button, onClick = onClick)
            .padding(horizontal = sidePadding, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        icon?.invoke()
        Text(text, style = TypeScale.BODY.style(fg.c()).copy(fontWeight = FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** A small read-only capsule label: project name, model badge, or status chip. */
@Composable
fun Chip(text: String, modifier: Modifier = Modifier, tint: Color? = null) {
    val t = tokens()
    val bg = tint?.copy(alpha = 0.14f) ?: t.panel2.c()
    val fg = tint ?: t.text.c()
    Row(
        modifier.heightIn(min = 26.dp).clip(CircleShape).background(bg).padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        Text(text, style = TypeScale.LABEL.style(fg).copy(fontWeight = FontWeight.Medium), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** Grouped table section header in calm iOS hierarchy (no shouty all-caps overload). */
@Composable
fun SectionHeading(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        modifier.padding(start = 12.dp, top = 16.dp, bottom = 6.dp),
        style = TypeScale.SECONDARY.style(tokens().textDim.c()).copy(fontWeight = FontWeight.SemiBold),
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}

/** Apple-style segmented control with equal slots and crisp elevated active thumb. */
@Composable
fun <T> SegmentedControl(
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
) {
    val t = tokens()
    Row(
        modifier
            .fillMaxWidth()
            .clip(CircleShape)
            .background(t.panel2.c())
            .padding(3.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        for ((value, label) in options) {
            val isSelected = value == selected
            Box(
                Modifier
                    .weight(1f)
                    .heightIn(min = Spacing.MIN_TOUCH.dp)
                    .clip(CircleShape)
                    .background(if (isSelected) t.panel.c() else Color.Transparent)
                    .clickable(role = Role.RadioButton) { onSelect(value) }
                    .semantics { this.selected = isSelected }
                    .padding(horizontal = 8.dp, vertical = 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    style = TypeScale.LABEL.style(if (isSelected) t.text.c() else t.textDim.c()).copy(
                        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                    ),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** An iOS grouped row inside a panel: optional leading icon tile, title, hint under it, trailing accessory. */
@Composable
fun ListRow(
    title: String,
    modifier: Modifier = Modifier,
    hint: String? = null,
    leading: (@Composable () -> Unit)? = null,
    onClick: (() -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val t = tokens()
    Row(
        modifier.fillMaxWidth().heightIn(min = 56.dp)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(horizontal = Spacing.INSIDE.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(Spacing.GAP.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) {
            Box(
                Modifier.size(32.dp).clip(RoundedCornerShape(8.dp)).background(t.panel2.c()),
                contentAlignment = Alignment.Center,
            ) { leading() }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = TypeScale.BODY.style(t.text.c()).copy(fontWeight = FontWeight.Medium), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (hint != null) Text(hint, style = TypeScale.SECONDARY.style(t.textDim.c()), maxLines = 3, overflow = TextOverflow.Ellipsis)
        }
        trailing?.invoke(this)
    }
}

/** Hairline separator between grouped rows inside one panel. */
@Composable
fun RowDivider(startIndent: Dp = 0.dp) {
    Box(
        Modifier.fillMaxWidth().padding(start = startIndent).height(0.8.dp).background(tokens().line.c()),
    )
}

/** The coloured status dot with clean 10 dp breathing room. */
@Composable
fun StateDot(color: Color, modifier: Modifier = Modifier) {
    Box(
        modifier.size(10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(10.dp).clip(CircleShape).background(color.copy(alpha = 0.2f)))
        Box(Modifier.size(6.dp).clip(CircleShape).background(color))
    }
}
