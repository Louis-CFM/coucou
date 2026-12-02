package com.coucou.android.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.coucou.android.R
import com.coucou.android.core.BarFit
import com.coucou.android.core.IconKind
import com.coucou.android.core.Spacing
import com.coucou.android.core.SpokenLabels
import com.coucou.android.core.Tab
import com.coucou.android.core.TypeScale

private fun Tab.icon() = when (this) {
    Tab.HOME -> IconKind.HOME
    Tab.ACTIVITY -> IconKind.ACTIVITY
    Tab.COUDROP -> IconKind.COUDROP
    Tab.SETTINGS -> IconKind.SLIDERS
}

private fun Tab.label() = when (this) {
    Tab.HOME -> R.string.tab_home
    Tab.ACTIVITY -> R.string.tab_activity
    Tab.COUDROP -> R.string.tab_coudrop
    Tab.SETTINGS -> R.string.tab_settings
}

/**
 * Refined docked Apple iOS-style tab bar: crisp 0.8 dp top hairline separator, clean icon + label
 * alignment across Home, Activity, CouDrop, and Settings, zero heavy capsule shadows, and 48 dp+ targets.
 * [alert] puts an understated amber dot on Home when a biometric approval is pending.
 */
@Composable
fun BottomBar(tabs: List<Tab>, selected: Tab?, onSelect: (Tab) -> Unit, alert: Boolean, modifier: Modifier = Modifier) {
    val t = tokens()
    val homeAlert = stringResource(R.string.tab_home_alert)
    val reduced = reducedMotion()

    Column(modifier = modifier.fillMaxWidth().background(t.hero.c())) {
        Box(Modifier.fillMaxWidth().height(0.8.dp).background(t.line.c()))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(IntrinsicSize.Min).heightIn(min = 64.dp)
                .padding(horizontal = BarFit.BAR_SIDE_MARGIN_DP.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            for (tab in tabs) {
                val on = tab == selected
                val label = stringResource(tab.label())
                val tintTarget = if (on) t.accent.c() else t.textDim.c()
                val iconTint by animateColorAsState(
                    targetValue = tintTarget,
                    animationSpec = if (reduced) tween(0) else tween(160),
                    label = "tab_icon",
                )
                val labelTint by animateColorAsState(
                    targetValue = tintTarget,
                    animationSpec = if (reduced) tween(0) else tween(160),
                    label = "tab_label",
                )

                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .heightIn(min = Spacing.MIN_TOUCH.dp)
                        .selectable(selected = on, role = Role.Tab, onClick = { onSelect(tab) })
                        .semantics { contentDescription = SpokenLabels.tab(label, alert && tab == Tab.HOME, homeAlert) },
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        modifier = Modifier.padding(horizontal = BarFit.ITEM_SIDE_PADDING_DP.dp, vertical = 6.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        Box(contentAlignment = Alignment.TopEnd) {
                            CoucouIcon(tab.icon(), tint = iconTint, size = 22.dp)
                            if (alert && tab == Tab.HOME) {
                                Box(
                                    Modifier
                                        .size(8.dp)
                                        .clip(CircleShape)
                                        .background(t.warning.c())
                                        .border(1.2.dp, t.hero.c(), CircleShape),
                                )
                            }
                        }
                        Text(
                            label,
                            style = TypeScale.LABEL.style(labelTint).copy(
                                fontSize = 11.sp,
                                lineHeight = 14.sp,
                                fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium,
                                letterSpacing = 0.1.sp,
                            ),
                            maxLines = 1, softWrap = false,
                        )
                    }
                }
            }
        }
    }
}
