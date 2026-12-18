package com.coucou.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.coucou.android.R
import com.coucou.android.core.BarFit
import com.coucou.android.core.IconKind
import com.coucou.android.core.Spacing
import com.coucou.android.core.SpokenLabels
import com.coucou.android.core.Tab
import com.coucou.android.core.TypeScale
import com.coucou.android.mochi.BotState
import com.coucou.android.mochi.MochiConst

private fun Tab.icon() = when (this) {
    Tab.HOME -> IconKind.HOME
    Tab.CHAT -> IconKind.CHAT
    Tab.COUDROP -> IconKind.COUDROP
    Tab.SETTINGS -> IconKind.SLIDERS
}

private fun Tab.label() = when (this) {
    Tab.HOME -> R.string.tab_home
    Tab.CHAT -> R.string.tab_chat
    Tab.COUDROP -> R.string.tab_coudrop
    Tab.SETTINGS -> R.string.tab_settings
}

/**
 * The floating bar: a black pill with Home, Chat (only when offered), CouDrop and Settings. Labels are always
 * shown; the open tab has a lighter pill behind it. [alert] puts the approval colour's dot on Home when
 * a request is waiting. Every item is at least 48 dp high and announces itself as a tab.
 */
@Composable
fun BottomBar(tabs: List<Tab>, selected: Tab?, onSelect: (Tab) -> Unit, alert: Boolean, modifier: Modifier = Modifier) {
    val t = tokens()
    val homeAlert = stringResource(R.string.tab_home_alert)
    Row(
        // At least 64 dp, taller when the font is large, so labels are never cut.
        modifier.fillMaxWidth().padding(horizontal = BarFit.BAR_SIDE_MARGIN_DP.dp).height(IntrinsicSize.Min).heightIn(min = 64.dp)
            .clip(CircleShape).background(t.panel.c()).border(1.dp, t.line.c(), CircleShape).padding(BarFit.BAR_PADDING_DP.dp),
        horizontalArrangement = Arrangement.spacedBy(BarFit.ITEM_GAP_DP.dp),
    ) {
        for (tab in tabs) {
            val on = tab == selected
            val label = stringResource(tab.label())
            Box(
                Modifier.weight(1f).fillMaxHeight().heightIn(min = Spacing.MIN_TOUCH.dp).clip(CircleShape).background(if (on) t.panel2.c() else Color.Transparent)
                    .selectable(selected = on, role = Role.Tab, onClick = { onSelect(tab) })
                    .semantics { contentDescription = SpokenLabels.tab(label, alert && tab == Tab.HOME, homeAlert) },
                contentAlignment = Alignment.Center,
            ) {
                Column(Modifier.padding(horizontal = BarFit.ITEM_SIDE_PADDING_DP.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    CoucouIcon(tab.icon(), tint = if (on) t.text.c() else t.textDim.c(), size = 22.dp)
                    Text(label, style = TypeScale.LABEL.style(if (on) t.text.c() else t.textDim.c()).copy(fontSize = BarFit.LABEL_SP.sp), maxLines = 1, softWrap = false)
                }
                if (alert && tab == Tab.HOME) {
                    val amber = MochiConst.STATES[BotState.APPROVAL]?.color?.let(::rgbColor) ?: Color(0xFFF5A524)
                    Box(Modifier.align(Alignment.TopCenter).padding(start = 22.dp, top = 4.dp).size(9.dp).clip(CircleShape).background(amber).border(2.dp, t.panel.c(), CircleShape))
                }
            }
        }
    }
}
