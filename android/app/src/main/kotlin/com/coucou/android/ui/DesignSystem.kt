package com.coucou.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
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

/** Tabular numerals helper for live timers and counters. */
fun TextStyle.tnum(): TextStyle = copy(fontFeatureSettings = "tnum")

/** Top header bar used by Voice Activity screen. */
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
                Text(title, style = TypeScale.TITLE.style(t.text.c()).copy(fontWeight = FontWeight.Bold), maxLines = 1, overflow = TextOverflow.Ellipsis)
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
            Modifier.sizeIn(minWidth = Spacing.MIN_TOUCH.dp, minHeight = Spacing.MIN_TOUCH.dp)
                .clip(CircleShape)
                .clickable(role = Role.Button, onClick = onBack)
                .semantics { contentDescription = backLabel },
            contentAlignment = Alignment.Center,
        ) {
            CoucouIcon(IconKind.BACK, tint = t.text.c(), size = 22.dp)
        }
        Column(Modifier.weight(1f)) {
            Text(title, style = TypeScale.TITLE.style(t.text.c()), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!subtitle.isNullOrBlank()) {
                Text(subtitle, style = TypeScale.SECONDARY.style(t.textDim.c()), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        trailing?.invoke()
    }
}

/** Circular 48 dp icon button used in top bars and Voice sheets. */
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
    Box(
        Modifier
            .alpha(if (enabled) 1f else 0.4f)
            .size(Spacing.MIN_TOUCH.dp)
            .clip(CircleShape)
            .background(containerColor)
            .border(0.8.dp, t.line.c(), CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        CoucouIcon(icon, tint = tint, size = 20.dp)
    }
}

/**
 * The island panel: `panel` colour, a thin border, radius 20. With [wash], a soft glow of that colour
 * rises from the bottom edge (the PC's `.wash`). No shadow: depth comes from the border and the glow.
 */
@Composable
fun Panel(modifier: Modifier = Modifier, wash: Color? = null, content: @Composable ColumnScope.() -> Unit) {
    val t = tokens()
    val shape = RoundedCornerShape(Radii.PANEL.dp)
    Column(
        modifier.fillMaxWidth().clip(shape).background(t.panel.c()).border(1.dp, t.line.c(), shape)
            .then(if (wash != null) Modifier.drawBehind { drawWash(wash, t.washAlpha.toFloat()) } else Modifier),
        content = content,
    )
}

/** The glow: [color] at [alpha] under the bottom edge, gone by about 70% of the way up. */
internal fun DrawScope.drawWash(color: Color, alpha: Float) {
    drawRect(
        Brush.radialGradient(
            0f to color.copy(alpha = alpha), 1f to Color.Transparent,
            center = Offset(size.width / 2f, size.height * 1.3f), radius = size.width * 0.85f,
        ),
    )
}

/** The hero panel at the top of Home: black, hanging from the screen's top edge. */
@Composable
fun HeroPanel(modifier: Modifier = Modifier, wash: Color? = null, content: @Composable ColumnScope.() -> Unit) {
    val t = tokens()
    val shape = RoundedCornerShape(bottomStart = Radii.HERO_BOTTOM.dp, bottomEnd = Radii.HERO_BOTTOM.dp)
    Column(
        modifier.fillMaxWidth().clip(shape).background(t.hero.c())
            .border(1.dp, t.heroLine.c(), shape)
            .then(if (wash != null) Modifier.drawBehind { drawWash(wash, t.washAlpha.toFloat()) } else Modifier),
        content = content,
    )
}

enum class PillKind { PRIMARY, SECONDARY, DANGER, ACCENT }

/**
 * The PC's buttons: one white (dark theme) pill for the main action, grey pills for the rest, and a
 * grey pill with a red label for what is destructive. 48 dp high, whatever the font size.
 * [sidePadding]: 22 dp by default; a narrow pill sharing a row with others (a choice row) passes less, so its label isn't cut.
 */
@Composable
fun PillButton(
    text: String, onClick: () -> Unit, modifier: Modifier = Modifier, kind: PillKind = PillKind.SECONDARY,
    enabled: Boolean = true, onDark: Boolean = false, icon: (@Composable () -> Unit)? = null, sidePadding: Dp = 22.dp,
) {
    val t = tokens()
    // [onDark]: on a hero surface (the hero panel, a sheet, the island): the tokens in force there, dark on the island whatever the theme.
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
        modifier.alpha(if (enabled) 1f else 0.4f).heightIn(min = Spacing.MIN_TOUCH.dp).clip(CircleShape).background(bg.c())
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = sidePadding),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        icon?.invoke()
        Text(text, style = TypeScale.BODY.style(fg.c()).copy(fontWeight = FontWeight.SemiBold), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** A small read-only label: the project folder, a model name. Not a button. */
@Composable
fun Chip(text: String, modifier: Modifier = Modifier, tint: Color? = null) {
    val t = tokens()
    Row(
        modifier.heightIn(min = 28.dp).clip(CircleShape).background(tint?.copy(alpha = 0.16f) ?: t.panel2.c()).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, style = TypeScale.LABEL.style(tint ?: t.text.c()), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** The small heading above a panel, in sentence case. */
@Composable
fun SectionHeading(text: String, modifier: Modifier = Modifier) {
    Text(
        text, modifier.padding(start = 4.dp, top = 8.dp), style = TypeScale.LABEL.style(tokens().textDim.c()),
        maxLines = 1, overflow = TextOverflow.Ellipsis,
    )
}

/** A row inside a panel: a title, an optional hint under it, something at the end. Tappable when [onClick] is given. */
@Composable
fun ListRow(
    title: String, modifier: Modifier = Modifier, hint: String? = null, onClick: (() -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val t = tokens()
    Row(
        modifier.fillMaxWidth().heightIn(min = 56.dp)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(horizontal = Spacing.INSIDE.dp, vertical = Spacing.SCALE[2].dp),
        horizontalArrangement = Arrangement.spacedBy(Spacing.GAP.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = TypeScale.BODY.style(t.text.c()).copy(fontWeight = FontWeight.SemiBold))
            if (hint != null) Text(hint, style = TypeScale.SECONDARY.style(t.textDim.c()))
        }
        trailing?.invoke(this)
    }
}

/** The thin line between two rows of one panel. */
@Composable
fun RowDivider(startIndent: Dp = 0.dp) {
    Box(Modifier.fillMaxWidth().padding(start = startIndent).height(1.dp).background(tokens().line.c()))
}

/** The coloured dot of an agent or a connection. */
@Composable
fun StateDot(color: Color, modifier: Modifier = Modifier) {
    Box(modifier.size(8.dp).clip(CircleShape).background(color))
}
