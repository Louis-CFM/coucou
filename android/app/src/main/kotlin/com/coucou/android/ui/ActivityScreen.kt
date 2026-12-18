package com.coucou.android.ui

import android.content.Intent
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.coucou.android.R
import com.coucou.android.app.AppModel
import com.coucou.android.core.HistoryDays
import com.coucou.android.core.HistoryExport
import com.coucou.android.core.HomeText
import com.coucou.android.core.IconKind
import com.coucou.android.core.Spacing
import com.coucou.android.core.TypeScale
import com.coucou.android.core.VoicePhase
import com.coucou.android.core.VoiceProviderId
import com.coucou.android.link.LinkState
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/**
 * Unified Apple Activity timeline: surfaces recent remote voice/AI command executions (provider,
 * verified status, modified file names, copyable generated prompts) alongside biometric security
 * approval decisions with instant search and plain-sentence text export.
 */
@Composable
fun ActivityScreen(
    model: AppModel,
    onBack: (() -> Unit)? = null,
    onOpenVoice: () -> Unit = {},
) {
    val t = tokens()
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val connected = model.linkState == LinkState.CONNECTED
    val subtitle = if (connected && !model.desktopName.isNullOrBlank()) {
        stringResource(R.string.activity_subtitle_connected, model.desktopName!!)
    } else {
        stringResource(R.string.activity_subtitle_offline)
    }

    var query by rememberSaveable { mutableStateOf("") }
    var copiedId by remember { mutableStateOf<String?>(null) }

    val zone = remember { ZoneId.systemDefault() }
    val timeFormat = remember { DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT) }
    val dateFormat = remember { DateTimeFormatter.ofLocalizedDate(FormatStyle.SHORT) }
    val now = System.currentTimeMillis()
    val exportHeader = stringResource(R.string.history_export_header)
    val exportTitle = stringResource(R.string.history_export)

    val q = query.trim().lowercase()
    val voiceItems = remember(model.voiceHistory, q) {
        if (q.isEmpty()) model.voiceHistory
        else model.voiceHistory.filter { item ->
            item.command.lowercase().contains(q) ||
                item.replyText.lowercase().contains(q) ||
                item.provider.lowercase().contains(q)
        }
    }
    val filteredDecisions = remember(model.decisions, query) {
        HistoryExport.filter(model.decisions, query)
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(t.bg.c()),
        contentPadding = PaddingValues(horizontal = Gutter, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            CoucouTopBar(
                title = stringResource(R.string.activity_title),
                subtitle = subtitle,
                onBack = onBack,
                trailing = {
                    if (connected) {
                        HeaderIconButton(
                            icon = IconKind.MIC,
                            description = stringResource(R.string.home_voice_cta),
                            onClick = onOpenVoice,
                            tint = t.accent.c(),
                        )
                    }
                },
            )
        }

        if (model.voiceHistory.isNotEmpty() || model.decisions.isNotEmpty()) {
            item {
                CoucouTextField(
                    value = query,
                    onValueChange = { query = it.take(HistoryExport.MAX_QUERY) },
                    placeholder = stringResource(R.string.history_search),
                    leading = IconKind.SEARCH,
                    clearable = true,
                )
            }
        }

        if (voiceItems.isEmpty() && filteredDecisions.isEmpty()) {
            item {
                Panel {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = Spacing.INSIDE.dp, vertical = 32.dp),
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
                            CoucouIcon(IconKind.ACTIVITY, tint = t.textDim.c(), size = 20.dp)
                        }
                        Text(
                            stringResource(if (q.isEmpty()) R.string.activity_empty_title else R.string.history_no_match),
                            style = TypeScale.HEADLINE.style(t.text.c()),
                        )
                        if (q.isEmpty()) {
                            Text(
                                stringResource(R.string.activity_empty_body),
                                style = TypeScale.SECONDARY.style(t.textDim.c()),
                            )
                        }
                    }
                }
            }
        }

        if (voiceItems.isNotEmpty()) {
            item { SectionHeading(stringResource(R.string.activity_voice_section)) }
            item {
                Panel {
                    voiceItems.forEachIndexed { idx, item ->
                        if (idx > 0) RowDivider(startIndent = 32.dp)
                        val dotColor = when (item.phase) {
                            VoicePhase.COMPLETED -> StatusColors.online
                            VoicePhase.FAILED, VoicePhase.CANCELLED -> t.danger.c()
                            VoicePhase.PAUSED, VoicePhase.AWAITING_APPROVAL, VoicePhase.PARTIALLY_COMPLETED -> t.warning.c()
                            else -> t.accent.c()
                        }
                        val providerLabel = when (item.provider) {
                            VoiceProviderId.CLAUDE.id -> stringResource(R.string.provider_claude)
                            VoiceProviderId.CODEX.id -> stringResource(R.string.provider_codex)
                            else -> stringResource(R.string.provider_local)
                        }
                        val statusBadge = when {
                            item.acted -> stringResource(R.string.activity_status_acted)
                            item.phase == VoicePhase.COMPLETED -> stringResource(R.string.activity_status_answered)
                            item.phase == VoicePhase.PARTIALLY_COMPLETED -> stringResource(R.string.voice_partially_completed)
                            item.phase == VoicePhase.CANCELLED -> stringResource(R.string.voice_cancelled)
                            item.phase == VoicePhase.FAILED -> stringResource(R.string.voice_failed)
                            else -> item.statusLine
                        }
                        val (day, date) = HistoryDays.classify(item.atMs, now, zone)
                        val whenStr = when (day) {
                            HistoryDays.Day.TODAY -> timeFormat.format(Instant.ofEpochMilli(item.atMs).atZone(zone).toLocalTime())
                            HistoryDays.Day.YESTERDAY -> stringResource(R.string.history_yesterday)
                            HistoryDays.Day.OTHER -> dateFormat.format(date)
                        }

                        Column(
                            Modifier
                                .fillMaxWidth()
                                .padding(Spacing.INSIDE.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                StateDot(dotColor)
                                Text(
                                    item.command,
                                    Modifier.weight(1f),
                                    style = TypeScale.BODY.style(t.text.c()).copy(fontWeight = FontWeight.Medium),
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(whenStr, style = TypeScale.LABEL.style(t.textDim.c()).tnum())
                            }

                            if (item.replyText.isNotBlank() || item.errorText != null) {
                                Text(
                                    item.errorText ?: item.replyText,
                                    style = TypeScale.SECONDARY.style(if (item.errorText != null) t.danger.c() else t.textDim.c()),
                                    maxLines = 3,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }

                            Row(
                                Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Chip(providerLabel)
                                if (statusBadge.isNotBlank()) {
                                    Chip(statusBadge, tint = dotColor)
                                }
                                item.generatedPrompt?.let { prompt ->
                                    Spacer(Modifier.weight(1f))
                                    val isCopied = copiedId == item.id
                                    Row(
                                        Modifier
                                            .heightIn(min = Spacing.MIN_TOUCH.dp)
                                            .clip(CircleShape)
                                            .background(t.panel2.c())
                                            .clickable(role = Role.Button) {
                                                clipboard.setText(AnnotatedString(prompt))
                                                copiedId = item.id
                                            }
                                            .padding(horizontal = 12.dp, vertical = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                                    ) {
                                        CoucouIcon(if (isCopied) IconKind.CHECK else IconKind.COPY, tint = t.accent.c(), size = 14.dp)
                                        Text(
                                            stringResource(if (isCopied) R.string.voice_copied else R.string.voice_copy_prompt),
                                            style = TypeScale.LABEL.style(t.accent.c()),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if (filteredDecisions.isNotEmpty()) {
            item {
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    SectionHeading(stringResource(R.string.activity_decisions_section), Modifier.weight(1f))
                    Text(
                        exportTitle,
                        Modifier
                            .heightIn(min = Spacing.MIN_TOUCH.dp)
                            .clickable(role = Role.Button) {
                                val text = HistoryExport.text(filteredDecisions, exportHeader, zone)
                                val send = Intent(Intent.ACTION_SEND).apply {
                                    type = "text/plain"
                                    putExtra(Intent.EXTRA_TEXT, text)
                                }
                                context.startActivity(Intent.createChooser(send, exportTitle))
                            }
                            .padding(horizontal = 8.dp, vertical = 14.dp),
                        style = TypeScale.LABEL.style(t.accent.c()).copy(fontWeight = FontWeight.SemiBold),
                    )
                }
            }
            item {
                Panel {
                    filteredDecisions.forEachIndexed { idx, d ->
                        if (idx > 0) RowDivider(startIndent = 32.dp)
                        val (day, date) = HistoryDays.classify(d.atMs, now, zone)
                        val whenStr = when (day) {
                            HistoryDays.Day.TODAY -> timeFormat.format(Instant.ofEpochMilli(d.atMs).atZone(zone).toLocalTime())
                            HistoryDays.Day.YESTERDAY -> stringResource(R.string.history_yesterday)
                            HistoryDays.Day.OTHER -> dateFormat.format(date)
                        }
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = 56.dp)
                                .padding(horizontal = Spacing.INSIDE.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            StateDot(if (d.allowed) StatusColors.online else t.danger.c())
                            Text(
                                HomeText.decision(d.allowed, d.agent, d.tool),
                                Modifier.weight(1f),
                                style = TypeScale.BODY.style(t.text.c()),
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                whenStr,
                                style = TypeScale.SECONDARY.style(t.textDim.c()).tnum(),
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }

        item { Spacer(Modifier.height(16.dp)) }
    }
}
