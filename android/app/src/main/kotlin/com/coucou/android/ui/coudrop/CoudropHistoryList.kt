package com.coucou.android.ui.coudrop

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.coucou.android.R
import com.coucou.android.core.IconKind
import com.coucou.android.core.Spacing
import com.coucou.android.core.TypeScale
import com.coucou.android.drop.CoudropRecord
import com.coucou.android.drop.TransferDirection
import com.coucou.android.drop.TransferStatus
import com.coucou.android.ui.CoucouIcon
import com.coucou.android.ui.StatusColors
import com.coucou.android.ui.c
import com.coucou.android.ui.style
import com.coucou.android.ui.tnum
import com.coucou.android.ui.tokens

private fun formatHistoryBytes(bytes: Long): String = when {
    bytes < 1024 -> "$bytes B"
    bytes < 1024 * 1024 -> "${bytes / 1024} KB"
    else -> "%.1f MB".format(bytes / (1024.0 * 1024.0))
}

private fun openTransferredFile(context: Context, record: CoudropRecord) {
    val uriStr = record.uriString ?: return
    runCatching {
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(Uri.parse(uriStr), record.mimeType)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }
}

internal enum class HistoryMetaState {
    SENT,
    RECEIVED,
    CANCELLED,
    INTERRUPTED,
    AWAITING_CONFIRMATION,
    FAILED,
}

internal fun historyMetaState(status: TransferStatus, direction: TransferDirection): HistoryMetaState = when {
    status == TransferStatus.CANCELLED -> HistoryMetaState.CANCELLED
    status == TransferStatus.INTERRUPTED -> HistoryMetaState.INTERRUPTED
    status == TransferStatus.AWAITING_CONFIRMATION -> HistoryMetaState.AWAITING_CONFIRMATION
    status != TransferStatus.COMPLETED -> HistoryMetaState.FAILED
    direction == TransferDirection.INCOMING -> HistoryMetaState.RECEIVED
    else -> HistoryMetaState.SENT
}

/** Single recent transfer row placed inside the grouped CouDrop history panel. */
@Composable
fun CoudropHistoryRow(
    record: CoudropRecord,
    relativeTime: String = "",
    modifier: Modifier = Modifier,
) {
    val t = tokens()
    val context = LocalContext.current
    val metaState = historyMetaState(record.status, record.direction)
    val isSuccess = metaState == HistoryMetaState.SENT || metaState == HistoryMetaState.RECEIVED
    val statusTint = when (metaState) {
        HistoryMetaState.SENT, HistoryMetaState.RECEIVED -> StatusColors.online
        HistoryMetaState.CANCELLED -> t.textDim.c()
        HistoryMetaState.INTERRUPTED, HistoryMetaState.AWAITING_CONFIRMATION -> t.warning.c()
        HistoryMetaState.FAILED -> t.danger.c()
    }
    val dirLabel = when (metaState) {
        HistoryMetaState.SENT -> stringResource(R.string.coudrop_sent_meta)
        HistoryMetaState.RECEIVED -> stringResource(R.string.coudrop_received_meta)
        HistoryMetaState.CANCELLED -> stringResource(R.string.coudrop_cancelled_meta)
        HistoryMetaState.INTERRUPTED -> stringResource(R.string.coudrop_interrupted_meta)
        HistoryMetaState.AWAITING_CONFIRMATION -> stringResource(R.string.coudrop_unconfirmed_meta)
        HistoryMetaState.FAILED -> stringResource(R.string.coudrop_failed_meta)
    }
    val timePart = if (relativeTime.isNotBlank()) " · $relativeTime" else ""

    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .clickable(enabled = record.uriString != null, role = Role.Button) {
                openTransferredFile(context, record)
            }
            .padding(horizontal = Spacing.INSIDE.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(32.dp)
                .clip(CircleShape)
                .background(statusTint.copy(alpha = 0.14f)),
            contentAlignment = Alignment.Center,
        ) {
            CoucouIcon(
                kind = if (isSuccess) IconKind.CHECK else IconKind.CLOSE,
                tint = statusTint,
                size = 15.dp,
            )
        }

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = record.name,
                style = TypeScale.BODY.style(t.text.c()).copy(fontWeight = FontWeight.Medium),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = "$dirLabel · ${formatHistoryBytes(record.size)}$timePart",
                style = TypeScale.SECONDARY.style(t.textDim.c()).tnum(),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        if (record.uriString != null) {
            CoucouIcon(
                kind = IconKind.CHEVRON,
                tint = t.textFaint.c(),
                size = 16.dp,
            )
        }
    }
}
