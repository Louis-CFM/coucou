package com.coucou.android.ui.coudrop

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.coucou.android.R
import com.coucou.android.core.Spacing
import com.coucou.android.core.TypeScale
import com.coucou.android.drop.ActiveTransferUiState
import com.coucou.android.drop.TransferDirection
import com.coucou.android.drop.TransferStatus
import com.coucou.android.ui.PillButton
import com.coucou.android.ui.PillKind
import com.coucou.android.ui.c
import com.coucou.android.ui.style
import com.coucou.android.ui.tnum
import com.coucou.android.ui.tokens

private fun formatTransferBytes(bytes: Long): String = when {
    bytes < 1024 -> "$bytes B"
    bytes < 1024 * 1024 -> "${bytes / 1024} KB"
    else -> "%.1f MB".format(bytes / (1024.0 * 1024.0))
}

/** Single active transfer row placed inside a grouped CouDrop panel. */
@Composable
fun CoudropTransferRow(
    state: ActiveTransferUiState,
    onCancel: (String) -> Unit,
    onPause: ((String) -> Unit)? = null,
    onResume: ((String) -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val t = tokens()
    val record = state.record
    val pct = (state.progress * 100).toInt().coerceIn(0, 100)
    val isSending = record.direction == TransferDirection.OUTGOING
    val isPaused = state.isPaused || record.status == TransferStatus.PAUSED
    val isQueued = record.status == TransferStatus.PENDING
    val isAwaitingAck = record.status == TransferStatus.AWAITING_CONFIRMATION

    val headline = when {
        isQueued -> stringResource(R.string.coudrop_queued, record.name)
        isPaused -> stringResource(R.string.coudrop_paused, record.name)
        isAwaitingAck -> stringResource(R.string.coudrop_awaiting_confirmation, record.name)
        isSending -> stringResource(R.string.coudrop_sending, record.name)
        else -> stringResource(R.string.coudrop_receiving, record.name)
    }
    val transferredBytes = (state.progress * record.size).toLong()
    val speedSuffix = if (!isQueued && !isPaused && state.speedMBps > 0.05) " · %.1f MB/s".format(state.speedMBps) else ""
    val subtitle = "${formatTransferBytes(transferredBytes)} / ${formatTransferBytes(record.size)}$speedSuffix"
    val barColor = if (isPaused) t.warning.c() else t.accent.c()

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(Spacing.INSIDE.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = headline,
                style = TypeScale.BODY.style(t.text.c()).copy(fontWeight = FontWeight.Medium),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = "$pct%",
                style = TypeScale.SECONDARY.style(t.text.c()).copy(fontWeight = FontWeight.SemiBold).tnum(),
                modifier = Modifier.padding(start = 10.dp),
            )
        }

        Box(
            Modifier
                .fillMaxWidth()
                .height(4.dp)
                .clip(CircleShape)
                .background(t.panel2.c()),
        ) {
            Box(
                Modifier
                    .fillMaxWidth(state.progress.coerceIn(0.02f, 1f))
                    .fillMaxHeight()
                    .clip(CircleShape)
                    .background(barColor),
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = subtitle,
                style = TypeScale.SECONDARY.style(t.textDim.c()).tnum(),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (isPaused && onResume != null) {
                    PillButton(
                        text = stringResource(R.string.coudrop_resume),
                        onClick = { onResume(record.id) },
                        kind = PillKind.SECONDARY,
                        sidePadding = 14.dp,
                    )
                } else if (!isPaused && onPause != null) {
                    PillButton(
                        text = stringResource(R.string.coudrop_pause),
                        onClick = { onPause(record.id) },
                        kind = PillKind.SECONDARY,
                        sidePadding = 14.dp,
                    )
                }
                PillButton(
                    text = stringResource(R.string.coudrop_cancel),
                    onClick = { onCancel(record.id) },
                    kind = PillKind.DANGER,
                    sidePadding = 14.dp,
                )
            }
        }
    }
}
