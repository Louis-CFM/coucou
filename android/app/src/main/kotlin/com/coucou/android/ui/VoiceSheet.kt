package com.coucou.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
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
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.coucou.android.R
import com.coucou.android.app.AppModel
import com.coucou.android.core.IconKind
import com.coucou.android.core.PlanStepItem
import com.coucou.android.core.Radii
import com.coucou.android.core.Spacing
import com.coucou.android.core.TypeScale
import com.coucou.android.core.VoiceAudioBackend
import com.coucou.android.core.VoiceCaptureMode
import com.coucou.android.core.VoiceExecutionMode
import com.coucou.android.core.VoicePhase
import com.coucou.android.core.VoiceProviderId
import com.coucou.android.core.VoiceRecordingState
import com.coucou.android.link.LinkState
import java.util.Locale

/**
 * Interactive Apple-grade Voice Control & Autonomous Desktop Monitor sheet for Coucou Mobile.
 *
 * - Supports Manual (Record -> Pause/Resume -> Stop -> Review/Edit -> Explicit Send), Automatic
 *   (configured pause window), and Push-to-Talk capture modes without premature auto-submit.
 * - Supports Pause/Resume/Emergency Stop of running desktop missions and streams real PlanSteps.
 */
@Composable
fun VoiceSheet(
    model: AppModel,
    onDismiss: () -> Unit,
    onRequestMicPermission: () -> Unit,
    onOpenChat: () -> Unit,
) {
    val t = tokens()
    val clipboard = LocalClipboardManager.current
    val phase = model.voicePhase
    val recState = model.voiceRecordingState
    val captureMode = model.settings.voiceCaptureMode
    val execMode = VoiceExecutionMode.parse(model.activeExecutionMode)
    val task = model.currentVoiceTask
    val providerId = task?.provider ?: model.activeVoiceProvider
    val providerName = when (providerId) {
        VoiceProviderId.CLAUDE.id -> stringResource(R.string.provider_claude)
        VoiceProviderId.CODEX.id -> stringResource(R.string.provider_codex)
        else -> stringResource(R.string.provider_local)
    }

    var typedCommand by rememberSaveable { mutableStateOf("") }
    var copiedPrompt by remember { mutableStateOf(false) }

    val statusText = when {
        recState == VoiceRecordingState.RECORDING -> stringResource(R.string.voice_listening)
        recState == VoiceRecordingState.PAUSED -> stringResource(R.string.voice_paused)
        recState == VoiceRecordingState.FINALIZING_TRANSCRIPT || model.voiceTranscribingWav ->
            stringResource(R.string.voice_transcribing_hd)
        recState == VoiceRecordingState.REVIEWING_TRANSCRIPT -> stringResource(R.string.voice_review_title)
        phase == VoicePhase.LISTENING -> stringResource(R.string.voice_listening)
        phase == VoicePhase.TRANSCRIBING -> stringResource(R.string.voice_transcribing)
        phase == VoicePhase.THINKING -> stringResource(R.string.voice_thinking)
        phase == VoicePhase.EXECUTING -> stringResource(R.string.voice_executing, providerName)
        phase == VoicePhase.PAUSED -> stringResource(R.string.voice_paused)
        phase == VoicePhase.AWAITING_APPROVAL -> stringResource(R.string.voice_awaiting_approval)
        phase == VoicePhase.SPEAKING -> stringResource(R.string.voice_speaking)
        phase == VoicePhase.COMPLETED -> stringResource(R.string.voice_completed)
        phase == VoicePhase.PARTIALLY_COMPLETED -> stringResource(R.string.voice_partially_completed)
        phase == VoicePhase.FAILED -> stringResource(R.string.voice_failed)
        phase == VoicePhase.CANCELLED -> stringResource(R.string.voice_cancelled)
        else -> stringResource(R.string.voice_idle_prompt)
    }

    val statusColor = when {
        recState == VoiceRecordingState.RECORDING -> t.accent.c()
        recState == VoiceRecordingState.PAUSED || phase == VoicePhase.PAUSED || phase == VoicePhase.AWAITING_APPROVAL || phase == VoicePhase.PARTIALLY_COMPLETED ->
            t.warning.c()
        recState == VoiceRecordingState.REVIEWING_TRANSCRIPT -> t.accent.c()
        phase == VoicePhase.COMPLETED || phase == VoicePhase.SPEAKING -> StatusColors.online
        phase == VoicePhase.FAILED || phase == VoicePhase.CANCELLED -> t.danger.c()
        phase == VoicePhase.IDLE -> t.heroTextDim.c()
        else -> t.accent.c()
    }

    val wavePhase = when (recState) {
        VoiceRecordingState.RECORDING -> VoicePhase.LISTENING
        VoiceRecordingState.PAUSED -> VoicePhase.PAUSED
        VoiceRecordingState.FINALIZING_TRANSCRIPT -> VoicePhase.TRANSCRIBING
        else -> phase
    }

    BottomSheetHost(onDismiss = onDismiss, announce = stringResource(R.string.voice_title)) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            // Header row: title + status + provider pill + close
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(stringResource(R.string.voice_title), style = TypeScale.TITLE.style(t.heroText.c()))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        StateDot(statusColor)
                        Text(
                            statusText,
                            style = TypeScale.SECONDARY.style(t.heroTextDim.c()),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Chip(providerName)
                HeaderIconButton(
                    icon = IconKind.CLOSE,
                    description = stringResource(R.string.action_close),
                    onClick = onDismiss,
                    tint = t.heroText.c(),
                    containerColor = t.heroButton.c(),
                )
            }

            // Compact Apple-grade Capture Mode + Execution Mode selector strip
            if (!phase.isRunning && recState != VoiceRecordingState.FINALIZING_TRANSCRIPT) {
                CompactModeSelector(
                    options = listOf(
                        VoiceCaptureMode.MANUAL to stringResource(R.string.voice_mode_manual),
                        VoiceCaptureMode.AUTO to stringResource(R.string.voice_mode_auto),
                        VoiceCaptureMode.PUSH_TO_TALK to stringResource(R.string.voice_mode_hold),
                    ),
                    selected = captureMode,
                    onSelect = { next ->
                        model.updateSettings(model.settings.copy(voiceCaptureMode = next))
                    },
                )
                CompactModeSelector(
                    options = listOf(
                        VoiceExecutionMode.ASK to stringResource(R.string.voice_exec_ask),
                        VoiceExecutionMode.ACTION to stringResource(R.string.voice_exec_action),
                        VoiceExecutionMode.AUTONOMOUS to stringResource(R.string.voice_exec_autonomous),
                    ),
                    selected = execMode,
                    onSelect = { next -> model.setVoiceExecutionMode(next) },
                )
            }

            // Acoustic waveform + live recording timer / segment badge
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                VoiceWaveform(phase = wavePhase, amplitude = model.voiceRms)
                if (recState.isActiveCapture || model.voiceRecordingElapsedMs > 0L) {
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            formatElapsedMs(model.voiceRecordingElapsedMs),
                            style = TypeScale.LABEL.style(t.heroText.c()).tnum(),
                        )
                        if (model.voiceSegmentCount > 0) {
                            Text(
                                "${model.voiceSegmentCount} segments",
                                style = TypeScale.LABEL.style(t.heroTextDim.c()).tnum(),
                            )
                        }
                    }
                }
            }

            // Capture error banner (honest message, keeps draft if any)
            model.voiceCaptureError?.let { err ->
                Text(
                    err,
                    style = TypeScale.SECONDARY.style(t.danger.c()),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            // Live partial transcript during Recording / Paused OR Review & Edit Composer
            when {
                recState.isActiveCapture || recState == VoiceRecordingState.FINALIZING_TRANSCRIPT -> {
                    val liveText = model.voicePartialText.ifBlank { model.voiceDraftTranscript }
                    if (liveText.isNotBlank()) {
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(Radii.CONTROL.dp))
                                .background(t.heroButton.c())
                                .border(0.8.dp, t.heroLine.c(), RoundedCornerShape(Radii.CONTROL.dp))
                                .padding(12.dp),
                        ) {
                            SelectionContainer {
                                Text(
                                    liveText,
                                    style = TypeScale.BODY.style(t.heroText.c()).copy(fontWeight = FontWeight.Medium),
                                )
                            }
                        }
                    }
                }
                recState == VoiceRecordingState.REVIEWING_TRANSCRIPT -> {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        CoucouTextField(
                            value = model.voiceDraftTranscript,
                            onValueChange = { model.updateVoiceDraft(it) },
                            placeholder = stringResource(R.string.voice_type_fallback),
                            singleLine = false,
                            maxLines = 6,
                            keyboardOptions = KeyboardOptions(
                                capitalization = KeyboardCapitalization.Sentences,
                                imeAction = ImeAction.Default,
                            ),
                            clearable = true,
                            onDark = true,
                        )
                        if (model.voiceHasAudioPreview) {
                            Row(
                                Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                PillButton(
                                    text = stringResource(
                                        if (model.voiceAudioPlaying) R.string.voice_stop_audio else R.string.voice_play_audio,
                                    ),
                                    onClick = { model.toggleVoiceAudioPreview() },
                                    kind = PillKind.SECONDARY,
                                    onDark = true,
                                    sidePadding = 12.dp,
                                    icon = {
                                        CoucouIcon(
                                            if (model.voiceAudioPlaying) IconKind.STOP else IconKind.PLAY,
                                            tint = t.heroText.c(),
                                            size = 15.dp,
                                        )
                                    },
                                )
                                PillButton(
                                    text = stringResource(R.string.voice_retranscribe),
                                    onClick = { model.retranscribeVoiceWithParakeet() },
                                    kind = PillKind.SECONDARY,
                                    enabled = !model.voiceTranscribingWav && model.linkState == LinkState.CONNECTED,
                                    onDark = true,
                                    sidePadding = 12.dp,
                                )
                            }
                        }
                    }
                }
                else -> {
                    // Display active or last executed command bubble
                    val displayCommand = task?.command.orEmpty()
                    if (displayCommand.isNotBlank()) {
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(Radii.CONTROL.dp))
                                .background(t.heroButton.c())
                                .padding(12.dp),
                        ) {
                            SelectionContainer {
                                Text(
                                    displayCommand,
                                    style = TypeScale.BODY.style(t.heroText.c()).copy(fontWeight = FontWeight.Medium),
                                )
                            }
                        }
                    }
                }
            }

            // Structured PlanSteps or flat execution steps
            val planSteps: List<PlanStepItem> = task?.planSteps.orEmpty()
            val flatSteps = task?.steps.orEmpty()
            if (planSteps.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(stringResource(R.string.voice_steps_heading), style = TypeScale.LABEL.style(t.heroTextDim.c()))
                    for (step in planSteps.take(6)) {
                        val dotColor = when (step.status) {
                            "completed" -> StatusColors.online
                            "failed" -> t.danger.c()
                            "in_progress" -> t.accent.c()
                            else -> t.heroTextDim.c()
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            StateDot(dotColor)
                            Text(
                                step.title,
                                style = TypeScale.SECONDARY.style(t.heroText.c()),
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            } else if (flatSteps.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stringResource(R.string.voice_steps_heading), style = TypeScale.LABEL.style(t.heroTextDim.c()))
                    for (step in flatSteps.takeLast(5)) {
                        Text("· $step", style = TypeScale.SECONDARY.style(t.heroText.c()), maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
            }

            // Files modified chips
            val files = task?.filesModified.orEmpty()
            if (files.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(stringResource(R.string.voice_files_modified), style = TypeScale.LABEL.style(t.heroTextDim.c()))
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        for (fileName in files.take(3)) {
                            Chip(fileName)
                        }
                    }
                }
            }

            // Verified reply or honest failure
            val reply = task?.errorText ?: task?.replyText.orEmpty()
            if (reply.isNotBlank() && !recState.isActiveCapture && recState != VoiceRecordingState.REVIEWING_TRANSCRIPT) {
                SelectionContainer {
                    Text(
                        reply,
                        style = TypeScale.BODY.style(if (task?.errorText != null) t.danger.c() else t.heroText.c()),
                    )
                }
            }

            // Copyable generated prompt block
            task?.generatedPrompt?.let { prompt ->
                Column(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Radii.CONTROL.dp))
                        .background(t.heroButton.c())
                        .border(0.8.dp, t.heroLine.c(), RoundedCornerShape(Radii.CONTROL.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(stringResource(R.string.voice_generated_prompt), style = TypeScale.LABEL.style(t.heroTextDim.c()))
                        Row(
                            Modifier
                                .heightIn(min = Spacing.MIN_TOUCH.dp)
                                .clip(CircleShape)
                                .clickable(role = Role.Button) {
                                    clipboard.setText(AnnotatedString(prompt))
                                    copiedPrompt = true
                                }
                                .padding(horizontal = 10.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            CoucouIcon(if (copiedPrompt) IconKind.CHECK else IconKind.COPY, tint = t.accent.c(), size = 15.dp)
                            Text(
                                stringResource(if (copiedPrompt) R.string.voice_copied else R.string.voice_copy_prompt),
                                style = TypeScale.LABEL.style(t.accent.c()),
                            )
                        }
                    }
                    SelectionContainer {
                        Text(prompt, style = TypeScale.MONO.style(t.heroText.c()).copy(fontFamily = FontFamily.Monospace))
                    }
                }
            }

            // Mic permission / fallback typed command row
            val hasMic = model.voiceMicPermitted()
            val canRecordAudio = hasMic && (
                model.voiceRecognizerAvailable() ||
                    model.settings.voiceAudioBackend == VoiceAudioBackend.PARAKEET_WAV ||
                    !model.voiceRecognizerAvailable()
                )
            if (!hasMic) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(Radii.CONTROL.dp))
                        .background(t.heroButton.c())
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        stringResource(R.string.voice_perm_needed),
                        Modifier.weight(1f),
                        style = TypeScale.SECONDARY.style(t.heroTextDim.c()),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    PillButton(
                        text = stringResource(R.string.voice_perm_grant),
                        onClick = onRequestMicPermission,
                        kind = PillKind.ACCENT,
                        sidePadding = 14.dp,
                    )
                }
            }

            if ((phase == VoicePhase.IDLE || phase.isTerminal) &&
                !recState.isActiveCapture &&
                recState != VoiceRecordingState.REVIEWING_TRANSCRIPT &&
                recState != VoiceRecordingState.FINALIZING_TRANSCRIPT
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    CoucouTextField(
                        value = typedCommand,
                        onValueChange = { typedCommand = it },
                        placeholder = stringResource(R.string.voice_type_fallback),
                        modifier = Modifier.weight(1f),
                        singleLine = false,
                        maxLines = 4,
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.Sentences,
                            imeAction = ImeAction.Send,
                        ),
                        keyboardActions = KeyboardActions(onSend = {
                            val txt = typedCommand
                            if (txt.isNotBlank()) {
                                typedCommand = ""
                                copiedPrompt = false
                                model.submitVoiceCommand(txt)
                            }
                        }),
                        clearable = true,
                        onDark = true,
                    )
                    if (typedCommand.isNotBlank()) {
                        PillButton(
                            text = stringResource(R.string.voice_run_command),
                            onClick = {
                                val txt = typedCommand
                                typedCommand = ""
                                copiedPrompt = false
                                model.submitVoiceCommand(txt)
                            },
                            kind = PillKind.ACCENT,
                            enabled = model.linkState == LinkState.CONNECTED,
                            sidePadding = 16.dp,
                        )
                    }
                }
            }

            // Primary Voice Transport & Desktop Task Control Bar
            Row(
                Modifier.fillMaxWidth().padding(top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                when {
                    model.voiceSpeaking -> {
                        PillButton(
                            text = stringResource(R.string.voice_stop_speaking),
                            onClick = { model.stopVoiceSpeaking() },
                            modifier = Modifier.weight(1f),
                            kind = PillKind.PRIMARY,
                            onDark = true,
                            icon = { CoucouIcon(IconKind.SPEAKER, tint = t.heroOnPrimary.c(), size = 18.dp) },
                        )
                    }
                    recState == VoiceRecordingState.RECORDING -> {
                        PillButton(
                            text = stringResource(R.string.voice_discard),
                            onClick = { model.discardVoiceCapture() },
                            kind = PillKind.SECONDARY,
                            onDark = true,
                            sidePadding = 12.dp,
                        )
                        PillButton(
                            text = stringResource(R.string.voice_pause),
                            onClick = { model.pauseVoiceRecording() },
                            kind = PillKind.SECONDARY,
                            onDark = true,
                            sidePadding = 12.dp,
                            icon = { CoucouIcon(IconKind.PAUSE, tint = t.heroText.c(), size = 16.dp) },
                        )
                        PillButton(
                            text = stringResource(R.string.voice_stop_listening),
                            onClick = { model.stopVoiceCapture() },
                            modifier = Modifier.weight(1f),
                            kind = PillKind.ACCENT,
                            icon = { CoucouIcon(IconKind.STOP, tint = t.onAccent.c(), size = 16.dp) },
                        )
                    }
                    recState == VoiceRecordingState.PAUSED -> {
                        PillButton(
                            text = stringResource(R.string.voice_discard),
                            onClick = { model.discardVoiceCapture() },
                            kind = PillKind.SECONDARY,
                            onDark = true,
                            sidePadding = 12.dp,
                        )
                        PillButton(
                            text = stringResource(R.string.voice_resume),
                            onClick = { model.resumeVoiceRecording() },
                            modifier = Modifier.weight(1f),
                            kind = PillKind.ACCENT,
                            icon = { CoucouIcon(IconKind.MIC, tint = t.onAccent.c(), size = 17.dp) },
                        )
                        PillButton(
                            text = stringResource(R.string.voice_stop_listening),
                            onClick = { model.stopVoiceCapture() },
                            kind = PillKind.PRIMARY,
                            onDark = true,
                            sidePadding = 14.dp,
                            icon = { CoucouIcon(IconKind.CHECK, tint = t.heroOnPrimary.c(), size = 17.dp) },
                        )
                    }
                    recState == VoiceRecordingState.REVIEWING_TRANSCRIPT -> {
                        PillButton(
                            text = stringResource(R.string.voice_discard),
                            onClick = { model.discardVoiceCapture() },
                            kind = PillKind.SECONDARY,
                            onDark = true,
                            icon = { CoucouIcon(IconKind.TRASH, tint = t.heroText.c(), size = 16.dp) },
                        )
                        PillButton(
                            text = stringResource(R.string.voice_send_command),
                            onClick = {
                                copiedPrompt = false
                                model.sendVoiceDraft()
                            },
                            modifier = Modifier.weight(1f),
                            kind = PillKind.ACCENT,
                            enabled = model.linkState == LinkState.CONNECTED && model.voiceDraftTranscript.isNotBlank(),
                            icon = { CoucouIcon(IconKind.SEND, tint = t.onAccent.c(), size = 17.dp) },
                        )
                    }
                    phase.isRunning -> {
                        PillButton(
                            text = stringResource(
                                if (phase == VoicePhase.PAUSED) R.string.voice_resume else R.string.voice_pause,
                            ),
                            onClick = {
                                if (phase == VoicePhase.PAUSED) model.resumeDesktopTask()
                                else model.pauseDesktopTask()
                            },
                            kind = PillKind.SECONDARY,
                            onDark = true,
                            icon = {
                                CoucouIcon(
                                    if (phase == VoicePhase.PAUSED) IconKind.PLAY else IconKind.PAUSE,
                                    tint = t.heroText.c(),
                                    size = 16.dp,
                                )
                            },
                        )
                        PillButton(
                            text = stringResource(R.string.voice_emergency_stop),
                            onClick = { model.emergencyStopDesktop() },
                            modifier = Modifier.weight(1f),
                            kind = PillKind.DANGER,
                            onDark = true,
                            icon = { CoucouIcon(IconKind.STOP, tint = t.danger.c(), size = 16.dp) },
                        )
                    }
                    captureMode == VoiceCaptureMode.PUSH_TO_TALK && hasMic -> {
                        val holdLabel = stringResource(R.string.voice_hold_to_speak)
                        Box(
                            Modifier
                                .weight(1f)
                                .heightIn(min = Spacing.MIN_TOUCH.dp)
                                .clip(CircleShape)
                                .background(
                                    if (model.linkState == LinkState.CONNECTED) t.accent.c() else t.heroButton.c(),
                                )
                                .semantics {
                                    role = Role.Button
                                    contentDescription = holdLabel
                                }
                                .pointerInput(model.linkState, hasMic) {
                                    if (model.linkState == LinkState.CONNECTED && hasMic) {
                                        detectTapGestures(
                                            onPress = {
                                                copiedPrompt = false
                                                model.startVoiceCapture()
                                                tryAwaitRelease()
                                                model.stopVoiceCapture()
                                            },
                                        )
                                    }
                                }
                                .padding(horizontal = 18.dp, vertical = 12.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                CoucouIcon(IconKind.MIC, tint = t.onAccent.c(), size = 18.dp)
                                Text(holdLabel, style = TypeScale.LABEL.style(t.onAccent.c()))
                            }
                        }
                        PillButton(
                            text = stringResource(R.string.voice_open_chat),
                            onClick = {
                                onDismiss()
                                onOpenChat()
                            },
                            kind = PillKind.SECONDARY,
                            onDark = true,
                        )
                    }
                    else -> {
                        val btnLabel = if (captureMode == VoiceCaptureMode.MANUAL) {
                            stringResource(R.string.voice_record)
                        } else {
                            stringResource(R.string.voice_tap_to_speak)
                        }
                        PillButton(
                            text = btnLabel,
                            onClick = {
                                copiedPrompt = false
                                if (hasMic) model.startVoiceCapture() else onRequestMicPermission()
                            },
                            modifier = Modifier.weight(1f),
                            kind = PillKind.ACCENT,
                            enabled = model.linkState == LinkState.CONNECTED && canRecordAudio,
                            icon = { CoucouIcon(IconKind.MIC, tint = t.onAccent.c(), size = 18.dp) },
                        )
                        PillButton(
                            text = stringResource(R.string.voice_open_chat),
                            onClick = {
                                onDismiss()
                                onOpenChat()
                            },
                            kind = PillKind.SECONDARY,
                            onDark = true,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun <T> CompactModeSelector(
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit,
) {
    val t = tokens()
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Radii.CONTROL.dp))
            .background(t.heroButton.c())
            .padding(4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        for ((value, label) in options) {
            val active = value == selected
            Box(
                Modifier
                    .weight(1f)
                    .heightIn(min = Spacing.MIN_TOUCH.dp)
                    .clip(RoundedCornerShape((Radii.CONTROL - 4).coerceAtLeast(8).dp))
                    .background(if (active) t.sheet.c() else t.heroButton.c())
                    .clickable(role = Role.RadioButton) { onSelect(value) }
                    .padding(horizontal = 8.dp, vertical = 10.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    style = TypeScale.LABEL.style(if (active) t.heroText.c() else t.heroTextDim.c()),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

private fun formatElapsedMs(ms: Long): String {
    val totalSecs = (ms / 1000L).coerceAtLeast(0L)
    val mins = totalSecs / 60L
    val secs = totalSecs % 60L
    return String.format(Locale.US, "%02d:%02d", mins, secs)
}
