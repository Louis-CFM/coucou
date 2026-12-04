package com.coucou.android.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.coucou.android.R
import com.coucou.android.app.AppModel
import com.coucou.android.core.ChatMessage
import com.coucou.android.core.ChatReasons
import com.coucou.android.core.ChatRole
import com.coucou.android.core.ChatSession
import com.coucou.android.core.ChatStatus
import com.coucou.android.core.ChatTab
import com.coucou.android.core.ChatTabState
import com.coucou.android.core.IconKind
import com.coucou.android.core.MarkdownLite
import com.coucou.android.core.MdBlock
import com.coucou.android.core.MdSpan
import com.coucou.android.core.Screen
import com.coucou.android.core.ShareDraft
import com.coucou.android.core.Spacing
import com.coucou.android.core.TypeScale
import com.coucou.android.link.Protocol
import com.coucou.android.mochi.BotState
import com.coucou.android.mochi.MochiEngine
import com.coucou.android.mochi.MochiView

/** The words for a code the computer (or this app) gives when an answer did not complete. */
@Composable
private fun reasonText(code: String?): String = stringResource(
    when (ChatReasons.key(code)) {
        "off" -> R.string.chat_err_off
        "not_allowed" -> R.string.chat_err_not_allowed
        "busy" -> R.string.chat_err_busy
        "rate" -> R.string.chat_err_rate
        "too_long" -> R.string.chat_err_too_long
        "empty" -> R.string.chat_err_empty
        "no_key" -> R.string.chat_err_no_key
        "unreachable" -> R.string.chat_err_unreachable
        "auth" -> R.string.chat_err_auth
        "provider" -> R.string.chat_err_provider
        "canceled" -> R.string.chat_err_canceled
        "connection" -> R.string.chat_err_connection
        "interrupted" -> R.string.chat_err_interrupted
        else -> R.string.chat_err_internal
    },
)

internal fun chatStateTitle(state: ChatTabState): Int = when (state) {
    ChatTabState.NOT_PAIRED -> R.string.chat_off_not_paired_title
    ChatTabState.NOT_CONNECTED -> R.string.chat_off_offline_title
    ChatTabState.CHAT_OFF -> R.string.chat_off_title
    ChatTabState.NO_MODELS -> R.string.chat_nomodel_title
    ChatTabState.READY -> R.string.chat_title
}

internal fun chatStateBody(state: ChatTabState): Int = when (state) {
    ChatTabState.NOT_PAIRED -> R.string.chat_off_not_paired_body
    ChatTabState.NOT_CONNECTED -> R.string.chat_off_offline_body
    ChatTabState.CHAT_OFF, ChatTabState.NO_MODELS -> R.string.chat_off_hint
    ChatTabState.READY -> R.string.chat_title
}

/** The Chat tab with nothing to chat with: a sleeping Mochi, what is wrong in plain words, and the one button that helps (if any). */
@Composable
private fun ChatEmpty(state: ChatTabState, onHome: () -> Unit, onSettings: () -> Unit) {
    val t = tokens()
    val engine = remember { MochiEngine({ android.os.SystemClock.elapsedRealtimeNanos() / 1e6 }).apply { setState(BotState.SLEEPING, force = true) } }
    Column(Modifier.fillMaxSize().padding(horizontal = Gutter)) {
        ScreenTitle(stringResource(R.string.chat_title), null)
        Column(
            Modifier.weight(1f).fillMaxWidth().padding(horizontal = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
        ) {
            MochiView(engine, Modifier.size(120.dp))
            Text(
                stringResource(chatStateTitle(state)), Modifier.padding(top = 18.dp),
                style = TypeScale.TITLE.style(t.text.c()).copy(textAlign = TextAlign.Center, letterSpacing = (-0.3).sp),
            )
            Text(
                stringResource(chatStateBody(state)), Modifier.padding(top = 8.dp, bottom = 24.dp),
                style = TypeScale.BODY.style(t.textDim.c()).copy(textAlign = TextAlign.Center),
            )
            when (ChatTab.action(state)) {
                Screen.HOME -> PillButton(stringResource(R.string.chat_go_pair), onHome, Modifier.fillMaxWidth(), PillKind.PRIMARY)
                Screen.SETTINGS -> PillButton(stringResource(R.string.chat_go_settings), onSettings, Modifier.fillMaxWidth(), PillKind.PRIMARY)
                else -> {}
            }
        }
    }
}

/**
 * Chat with the computer's AI providers, designed with an Apple iMessage conversational aesthetic:
 * your messages on the right, responses formatted in clean Markdown on the left, and smooth typing pulse.
 */
@Composable
fun ChatScreen(
    model: AppModel,
    onHome: () -> Unit,
    onSettings: () -> Unit,
    onOpenVoice: () -> Unit = {},
) {
    val t = tokens()
    var text by rememberSaveable { mutableStateOf("") }
    var refusal by remember { mutableStateOf<ChatSession.Refusal?>(null) }
    var confirmClear by remember { mutableStateOf(false) }
    var modelPickerOpen by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val messages = model.chatMessages

    LaunchedEffect(Unit) { model.chatRefreshModels() }
    val lastLength = messages.lastOrNull()?.text?.length ?: 0
    LaunchedEffect(messages.size, lastLength) {
        if (messages.isNotEmpty()) listState.scrollToItem(messages.size - 1)
    }

    val tabState = model.chatTabState
    val sharedChatOff = stringResource(R.string.share_chat_off)
    LaunchedEffect(tabState, model.shareVersion) {
        when (tabState) {
            ChatTabState.READY -> model.shareDraft.take()?.let { text = ShareDraft.into(text, it) }
            ChatTabState.CHAT_OFF, ChatTabState.NO_MODELS -> if (model.shareDraft.take() != null) model.message = sharedChatOff
            else -> {}
        }
    }

    if (tabState != ChatTabState.READY && messages.isEmpty()) {
        ChatEmpty(tabState, onHome, onSettings)
        return
    }

    Box(Modifier.fillMaxSize().background(t.bg.c())) {
        Column(Modifier.fillMaxSize().padding(horizontal = Gutter)) {
            ScreenTitle(
                stringResource(R.string.chat_title),
                onBack = onHome,
                trailing = {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (messages.isNotEmpty()) {
                            HeaderIconButton(
                                icon = IconKind.TRASH,
                                description = stringResource(R.string.chat_clear),
                                onClick = { confirmClear = true },
                                tint = t.danger.c(),
                            )
                        }
                        HeaderIconButton(
                            icon = IconKind.MIC,
                            description = stringResource(R.string.home_voice_cta),
                            onClick = onOpenVoice,
                            tint = t.accent.c(),
                            enabled = model.chatAvailable,
                        )
                    }
                },
            )

            Text(
                stringResource(R.string.chat_note),
                modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
                style = TypeScale.SECONDARY.style(t.textDim.c()),
            )

            if (!model.chatAvailable) {
                Panel(Modifier.padding(vertical = 4.dp)) {
                    Column(Modifier.padding(Gutter), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(stringResource(chatStateTitle(tabState)), style = TypeScale.HEADLINE.style(t.text.c()))
                        Text(stringResource(chatStateBody(tabState)), style = TypeScale.SECONDARY.style(t.textDim.c()))
                    }
                }
            }

            Box(Modifier.weight(1f).fillMaxWidth()) {
                if (messages.isEmpty()) {
                    Text(
                        stringResource(R.string.chat_empty),
                        Modifier.align(Alignment.Center).padding(Gutter),
                        style = TypeScale.BODY.style(t.textDim.c()).copy(textAlign = TextAlign.Center),
                    )
                } else {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier.fillMaxSize(),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        items(messages, key = { it.id }) { m -> Bubble(m) }
                    }
                }
            }

            Composer(
                model,
                text,
                refusal,
                onText = { text = it; refusal = null },
                onPickModel = { modelPickerOpen = true },
                onSend = {
                    val r = model.chatSend(text)
                    if (r == null) { text = ""; refusal = null } else refusal = r
                },
            )
        }

        if (confirmClear) {
            BottomSheetHost(onDismiss = { confirmClear = false }, announce = stringResource(R.string.chat_clear_title)) {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(stringResource(R.string.chat_clear_title), style = TypeScale.TITLE.style(t.heroText.c()))
                    Text(stringResource(R.string.chat_clear_body), style = TypeScale.BODY.style(t.heroTextDim.c()))
                    Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        PillButton(stringResource(R.string.action_cancel), { confirmClear = false }, Modifier.weight(1f), PillKind.SECONDARY, onDark = true)
                        PillButton(stringResource(R.string.chat_clear), { confirmClear = false; model.chatClear() }, Modifier.weight(1f), PillKind.DANGER, onDark = true)
                    }
                }
            }
        }

        if (modelPickerOpen) {
            BottomSheetHost(onDismiss = { modelPickerOpen = false }) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (m in model.chatModels) {
                        val picked = m.id == model.chatModel
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = Spacing.MIN_TOUCH.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(if (picked) t.heroButton.c() else androidx.compose.ui.graphics.Color.Transparent)
                                .clickable(role = Role.Button) { model.chatSelect(m.id); modelPickerOpen = false }
                                .semantics { selected = picked }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Text(m.label, Modifier.weight(1f), style = TypeScale.BODY.style(t.heroText.c()), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (picked) CoucouIcon(IconKind.CHECK, tint = t.accent.c(), size = 18.dp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Bubble(m: ChatMessage) {
    val t = tokens()
    if (m.role == ChatRole.USER) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            SelectionContainer {
                Text(
                    m.text,
                    Modifier.widthIn(max = 300.dp)
                        .clip(RoundedCornerShape(18.dp, 18.dp, 4.dp, 18.dp))
                        .background(t.panel2.c())
                        .border(1.dp, t.line.c(), RoundedCornerShape(18.dp, 18.dp, 4.dp, 18.dp))
                        .padding(horizontal = 16.dp, vertical = 11.dp),
                    style = TypeScale.BODY.style(t.text.c()).copy(lineHeight = 22.sp),
                )
            }
        }
        return
    }

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (m.text.isEmpty() && m.status == ChatStatus.STREAMING) TypingDots()
        else if (m.text.isNotEmpty()) SelectionContainer { MarkdownText(m.text) }
        if (m.status == ChatStatus.FAILED) {
            Text(reasonText(m.reason), style = TypeScale.SECONDARY.style(t.danger.c()))
        }
    }
}

/** The three dots of the animated typing indicator. */
@Composable
private fun TypingDots() {
    val transition = rememberInfiniteTransition(label = "typing")
    val phase by transition.animateFloat(
        initialValue = 0f, targetValue = 3f,
        animationSpec = infiniteRepeatable(tween(1200, easing = LinearEasing), RepeatMode.Restart), label = "dots",
    )
    Row(Modifier.padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        repeat(3) { i ->
            val on = phase.toInt() == i
            Box(
                Modifier.size(8.dp).clip(CircleShape)
                    .background(tokens().textDim.c().copy(alpha = if (on) 1f else 0.3f)),
            )
        }
    }
}

@Composable
private fun MarkdownText(text: String) {
    val blocks = remember(text) { MarkdownLite.parse(text) }
    val t = tokens()
    val code = t.panel2.c()
    val body = TypeScale.BODY.style(t.text.c())
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (b in blocks) {
            when (b) {
                is MdBlock.Para -> Text(styled(b.spans, code), style = body)
                is MdBlock.Bullet -> Row {
                    Text("•  ", style = body)
                    Text(styled(b.spans, code), Modifier.weight(1f), style = body)
                }
                is MdBlock.Code -> Text(
                    b.text,
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(code)
                        .border(1.dp, t.line.c(), RoundedCornerShape(14.dp)).padding(14.dp),
                    style = TypeScale.MONO.style(t.text.c()).copy(fontFamily = FontFamily.Monospace),
                )
            }
        }
    }
}

private fun styled(spans: List<MdSpan>, codeBackground: androidx.compose.ui.graphics.Color): AnnotatedString = buildAnnotatedString {
    for (s in spans) {
        val style = SpanStyle(
            fontWeight = if (s.bold) FontWeight.Bold else null,
            fontFamily = if (s.code) FontFamily.Monospace else null,
            background = if (s.code) codeBackground else androidx.compose.ui.graphics.Color.Unspecified,
        )
        withStyle(style) { append(s.text) }
    }
}

@Composable
private fun Composer(
    model: AppModel,
    text: String,
    refusal: ChatSession.Refusal?,
    onText: (String) -> Unit,
    onPickModel: () -> Unit,
    onSend: () -> Unit,
) {
    val limit = Protocol.CHAT_MAX_TEXT
    val length = text.trim().length
    val t = tokens()

    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        ModelChip(model, onPickModel)
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CoucouTextField(
                value = text,
                onValueChange = { if (model.chatAvailable) onText(it.take(limit + 200)) },
                placeholder = stringResource(R.string.chat_placeholder),
                modifier = Modifier.weight(1f),
                singleLine = false,
                maxLines = 4,
            )
            if (model.chatBusy) {
                PillButton(stringResource(R.string.chat_stop), { model.chatCancel() }, Modifier.height(52.dp))
            } else {
                val canSend = model.chatAvailable && length in 1..limit
                val send = stringResource(R.string.chat_send)
                Box(
                    Modifier.alpha(if (canSend) 1f else 0.35f).size(Spacing.MIN_TOUCH.dp).clip(CircleShape).background(t.accent.c())
                        .clickable(enabled = model.chatAvailable && length in 1..limit, role = Role.Button, onClick = onSend)
                        .semantics { contentDescription = send },
                    contentAlignment = Alignment.Center,
                ) { CoucouIcon(IconKind.SEND, tint = t.onAccent.c(), size = 20.dp) }
            }
        }
        val note = when {
            refusal == ChatSession.Refusal.TOO_LONG || length > limit -> stringResource(R.string.chat_ref_too_long)
            refusal == ChatSession.Refusal.NO_MODEL -> stringResource(R.string.chat_ref_no_model)
            refusal == ChatSession.Refusal.BUSY -> stringResource(R.string.chat_ref_busy)
            refusal == ChatSession.Refusal.OFFLINE -> stringResource(R.string.chat_ref_offline)
            else -> null
        }
        if (note != null) Text(note, style = TypeScale.SECONDARY.style(t.danger.c()))
        else if (length > limit * 9 / 10) {
            Text(stringResource(R.string.chat_count, length, limit), style = TypeScale.SECONDARY.style(t.textDim.c()).tnum())
        }
    }
}

/** Apple-style capsule model selector opening a clean sheet. */
@Composable
private fun ModelChip(model: AppModel, onOpen: () -> Unit) {
    val models = model.chatModels
    val current = models.firstOrNull { it.id == model.chatModel }
    val t = tokens()
    Row(
        Modifier.heightIn(min = Spacing.MIN_TOUCH.dp).clip(CircleShape).background(t.panel2.c())
            .clickable(enabled = models.size > 1, role = Role.Button, onClick = onOpen).padding(horizontal = 14.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            stringResource(R.string.chat_model, current?.label ?: "—"),
            style = TypeScale.LABEL.style(t.text.c()).copy(fontWeight = FontWeight.Medium),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (models.size > 1) CoucouIcon(IconKind.CHEVRON, tint = t.textDim.c(), size = 16.dp, modifier = Modifier.rotate(90f), mirror = false)
    }
}
