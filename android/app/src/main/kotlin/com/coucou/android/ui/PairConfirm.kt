package com.coucou.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.coucou.android.R
import com.coucou.android.app.AppModel
import com.coucou.android.core.IconKind
import com.coucou.android.core.TypeScale
import com.coucou.android.link.PairingPayload

/**
 * Asked before a scanned code, or a link opened from the camera app, pairs anything. It names the computer and
 * its address on the network (and the relay's host when the link has one), never a secret in the link, and says when it replaces the current computer.
 */
@Composable
fun PairConfirm(model: AppModel, link: String) {
    val p = PairingPayload.parse(link)
    if (p == null) { model.cancelPairing(); return }
    val t = tokens()
    val title = stringResource(R.string.pair_confirm_title, p.desktopName.ifBlank { p.host })
    BottomSheetHost(onDismiss = { model.cancelPairing() }, announce = title) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                CoucouIcon(IconKind.LOCK, tint = t.accent.c(), size = 22.dp)
                Text(title, style = TypeScale.TITLE.style(t.heroText.c()))
            }
            Text(stringResource(R.string.pair_confirm_body, p.host, p.port), style = TypeScale.BODY.style(t.heroText.c()))
            Text(
                stringResource(R.string.pair_confirm_fingerprint, p.formattedFingerprint()),
                style = TypeScale.MONO.style(t.heroTextDim.c()).copy(fontFamily = FontFamily.Monospace),
            )
            p.relay?.relayUrl()?.host?.let { relayHost ->
                Text(stringResource(R.string.pair_confirm_relay, relayHost), style = TypeScale.SECONDARY.style(t.heroTextDim.c()))
            }
            if (model.isPaired) {
                Text(stringResource(R.string.pair_confirm_replace), style = TypeScale.SECONDARY.style(t.warning.c()))
            }
            Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                PillButton(stringResource(R.string.action_cancel), { model.cancelPairing() }, Modifier.weight(1f), PillKind.SECONDARY, onDark = true)
                PillButton(stringResource(R.string.pair_confirm_ok), { model.confirmPairing() }, Modifier.weight(1f), PillKind.PRIMARY, onDark = true)
            }
        }
    }
}
