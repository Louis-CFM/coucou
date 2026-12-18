package com.coucou.android.ui.coudrop

import android.text.format.DateUtils
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.coucou.android.R
import com.coucou.android.app.AppModel
import com.coucou.android.core.IconKind
import com.coucou.android.core.Spacing
import com.coucou.android.core.TypeScale
import com.coucou.android.link.LinkState
import com.coucou.android.ui.CoucouIcon
import com.coucou.android.ui.CoucouTopBar
import com.coucou.android.ui.Gutter
import com.coucou.android.ui.Panel
import com.coucou.android.ui.PillButton
import com.coucou.android.ui.PillKind
import com.coucou.android.ui.RowDivider
import com.coucou.android.ui.SectionHeading
import com.coucou.android.ui.StateDot
import com.coucou.android.ui.StatusColors
import com.coucou.android.ui.c
import com.coucou.android.ui.style
import com.coucou.android.ui.tnum
import com.coucou.android.ui.tokens

/**
 * CouDrop peer-to-peer encrypted transfer screen, styled like Apple Files / AirDrop:
 * clean action strip, active grouped transfer queue with tabular metrics, and recent transfer list.
 */
@Composable
fun CoudropScreen(
    model: AppModel,
    onBack: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val t = tokens()
    val isConnected = model.linkState == LinkState.CONNECTED
    val desktopName = model.desktopName ?: stringResource(R.string.app_name)
    val activeTransfers by model.coudropManager.activeTransfers.collectAsState()
    val history by model.coudropManager.history.collectAsState()
    val transferError by model.coudropManager.errorMessage.collectAsState()

    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) model.coudropManager.sendUris(uris)
    }

    val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { uris ->
        if (uris.isNotEmpty()) model.coudropManager.sendUris(uris)
    }

    val statusText = if (isConnected) {
        stringResource(R.string.coudrop_connected, desktopName)
    } else {
        stringResource(R.string.coudrop_offline)
    }

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .background(t.bg.c()),
        contentPadding = PaddingValues(horizontal = Gutter, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            CoucouTopBar(
                title = stringResource(R.string.coudrop_title),
                subtitle = statusText,
                onBack = onBack,
                trailing = {
                    Box(
                        Modifier
                            .clip(CircleShape)
                            .background(t.panel.c())
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                    ) {
                        StateDot(if (isConnected) StatusColors.online else StatusColors.offline)
                    }
                },
            )
        }

        // Send files / photos panel
        item {
            Panel {
                Column(
                    modifier = Modifier.padding(Spacing.INSIDE.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Text(
                        text = stringResource(if (isConnected) R.string.coudrop_hint_ready else R.string.coudrop_hint_offline),
                        style = TypeScale.SECONDARY.style(t.textDim.c()),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        PillButton(
                            text = stringResource(R.string.coudrop_send_files),
                            onClick = { filePicker.launch(arrayOf("*/*")) },
                            modifier = Modifier.fillMaxWidth(),
                            kind = PillKind.PRIMARY,
                            enabled = isConnected,
                            icon = {
                                CoucouIcon(
                                    IconKind.FOLDER,
                                    tint = t.onPrimaryButton.c(),
                                    size = 18.dp,
                                )
                            },
                        )
                        PillButton(
                            text = stringResource(R.string.coudrop_send_media),
                            onClick = {
                                photoPicker.launch(
                                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo),
                                )
                            },
                            modifier = Modifier.fillMaxWidth(),
                            kind = PillKind.SECONDARY,
                            enabled = isConnected,
                            icon = {
                                CoucouIcon(
                                    IconKind.PHOTO,
                                    tint = t.text.c(),
                                    size = 18.dp,
                                )
                            },
                        )
                    }
                }
            }
        }

        val errMsg = transferError
        if (!errMsg.isNullOrBlank()) {
            item {
                Panel {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = Spacing.INSIDE.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(28.dp)
                                .clip(CircleShape)
                                .background(t.warning.c().copy(alpha = 0.14f)),
                            contentAlignment = Alignment.Center,
                        ) {
                            CoucouIcon(IconKind.CLOSE, tint = t.warning.c(), size = 14.dp)
                        }
                        Text(
                            text = errMsg,
                            style = TypeScale.SECONDARY.style(t.text.c()),
                            modifier = Modifier.weight(1f),
                        )
                        Box(
                            modifier = Modifier
                                .heightIn(min = Spacing.MIN_TOUCH.dp)
                                .clip(CircleShape)
                                .clickable(role = Role.Button) { model.coudropManager.dismissError() }
                                .padding(horizontal = 8.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            CoucouIcon(IconKind.CLOSE, tint = t.textDim.c(), size = 14.dp)
                        }
                    }
                }
            }
        }

        // Active transfers in one crisp grouped Panel
        if (activeTransfers.isNotEmpty()) {
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    SectionHeading(
                        stringResource(R.string.coudrop_active_section),
                        Modifier.weight(1f),
                    )
                    if (activeTransfers.size > 1) {
                        Text(
                            text = stringResource(R.string.coudrop_cancel_all),
                            style = TypeScale.LABEL.style(t.danger.c()).copy(fontWeight = FontWeight.SemiBold),
                            modifier = Modifier
                                .heightIn(min = Spacing.MIN_TOUCH.dp)
                                .clickable(role = Role.Button) { model.coudropManager.cancelAllActive() }
                                .padding(horizontal = 8.dp, vertical = 14.dp),
                        )
                    }
                }
            }
            item {
                val activeList = activeTransfers.values.toList()
                Panel {
                    activeList.forEachIndexed { idx, activeState ->
                        if (idx > 0) RowDivider(startIndent = 16.dp)
                        CoudropTransferRow(
                            state = activeState,
                            onCancel = { model.coudropManager.cancel(it) },
                            onPause = { model.coudropManager.pause(it) },
                            onResume = { model.coudropManager.resume(it) },
                        )
                    }
                }
            }
        }

        // Recent transfers grouped table
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SectionHeading(stringResource(R.string.coudrop_recent_section), Modifier.weight(1f))
                if (history.isNotEmpty()) {
                    Text(
                        text = stringResource(R.string.coudrop_clear_history),
                        style = TypeScale.LABEL.style(t.accent.c()).copy(fontWeight = FontWeight.SemiBold),
                        modifier = Modifier
                            .heightIn(min = Spacing.MIN_TOUCH.dp)
                            .clickable(role = Role.Button) { model.coudropManager.clearHistory() }
                            .padding(horizontal = 8.dp, vertical = 14.dp),
                    )
                }
            }
        }

        item {
            Panel {
                if (history.isEmpty()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = Spacing.INSIDE.dp, vertical = 28.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(
                            Modifier
                                .size(44.dp)
                                .clip(CircleShape)
                                .background(t.panel2.c()),
                            contentAlignment = Alignment.Center,
                        ) {
                            CoucouIcon(IconKind.COUDROP, tint = t.textDim.c(), size = 20.dp)
                        }
                        Text(
                            text = stringResource(R.string.coudrop_empty),
                            style = TypeScale.SECONDARY.style(t.textDim.c()),
                        )
                    }
                } else {
                    history.forEachIndexed { idx, record ->
                        if (idx > 0) RowDivider(startIndent = 56.dp)
                        CoudropHistoryRow(
                            record = record,
                            relativeTime = DateUtils.getRelativeTimeSpanString(
                                record.timestampMs,
                                System.currentTimeMillis(),
                                DateUtils.MINUTE_IN_MILLIS,
                                DateUtils.FORMAT_ABBREV_RELATIVE,
                            ).toString(),
                        )
                    }
                }
            }
        }

        item { Spacer(Modifier.height(16.dp)) }
    }
}
