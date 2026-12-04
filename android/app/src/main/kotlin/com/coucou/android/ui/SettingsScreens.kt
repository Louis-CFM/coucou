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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.coucou.android.Attribution
import com.coucou.android.R
import com.coucou.android.app.AppLanguage
import com.coucou.android.app.AppModel
import com.coucou.android.app.Mode
import com.coucou.android.core.AgentMute
import com.coucou.android.core.AutoSilenceTimeout
import com.coucou.android.core.HistoryDays
import com.coucou.android.core.HistoryExport
import com.coucou.android.core.HomeText
import com.coucou.android.core.IconKind
import com.coucou.android.core.Languages
import com.coucou.android.core.MotionChoice
import com.coucou.android.core.QuietHours
import com.coucou.android.core.RelayLineKind
import com.coucou.android.core.RelayStatus
import com.coucou.android.core.Spacing
import com.coucou.android.core.TeamChoice
import com.coucou.android.core.ThemeChoice
import com.coucou.android.core.ThemePolicy
import com.coucou.android.core.TypeScale
import com.coucou.android.core.VibrationChoice
import com.coucou.android.core.VoiceAudioBackend
import com.coucou.android.core.VoiceCaptureMode
import com.coucou.android.core.VoiceExecutionMode
import com.coucou.android.core.VoiceProviderId
import com.coucou.android.link.LinkState
import com.coucou.android.sound.SoundVolume
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** Unified screen header delegated to [CoucouTopBar]. */
@Composable
fun ScreenTitle(title: String, onBack: (() -> Unit)?, trailing: @Composable (() -> Unit)? = null) {
    CoucouTopBar(title = title, onBack = onBack, trailing = trailing)
}

/** A small heading above a card, aligned with [SectionHeading]. */
@Composable
fun SectionTitle(text: String) {
    SectionHeading(text)
}

/** A setting with a switch at its end. */
@Composable
fun SettingSwitch(title: String, hint: String?, checked: Boolean, onChange: (Boolean) -> Unit) {
    ListRow(title, hint = hint, trailing = { CoucouSwitch(checked, onChange, label = title) })
}

/** A row that opens another page: its title and a chevron. */
@Composable
private fun LinkRow(title: String, onClick: () -> Unit, hint: String? = null) {
    ListRow(title, hint = hint, onClick = onClick, trailing = { CoucouIcon(IconKind.CHEVRON, tint = tokens().textFaint.c(), size = 18.dp) })
}

private fun clock(min: Int) = "%02d:%02d".format(QuietHours.wrap(min) / 60, QuietHours.wrap(min) % 60)

/** A round 48 dp "−" or "+" button for stepping a time. */
@Composable
private fun StepButton(text: String, description: String, enabled: Boolean, onClick: () -> Unit) {
    Box(
        Modifier.alpha(if (enabled) 1f else 0.4f).size(Spacing.MIN_TOUCH.dp).clip(CircleShape).background(tokens().secondaryButton.c())
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) { Text(text, style = TypeScale.HEADLINE.style(tokens().text.c())) }
}

@Composable
private fun TimeRow(label: String, minutes: Int, enabled: Boolean, onChange: (Int) -> Unit) {
    val t = tokens()
    Row(
        Modifier.fillMaxWidth().padding(horizontal = Spacing.INSIDE.dp, vertical = 4.dp).alpha(if (enabled) 1f else 0.5f),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, Modifier.weight(1f), style = TypeScale.BODY.style(t.text.c()))
        StepButton("−", "$label, ${QuietHours.STEP} minutes earlier", enabled) { onChange(minutes - QuietHours.STEP) }
        Text(clock(minutes), Modifier.widthIn(min = 56.dp), style = TypeScale.BODY.style(t.text.c()).tnum(), maxLines = 1)
        StepButton("+", "$label, ${QuietHours.STEP} minutes later", enabled) { onChange(minutes + QuietHours.STEP) }
    }
}

/** Apple-style segmented control row for options, maintaining 48 dp touch target per choice. */
@Composable
private fun <T> ChoiceRow(title: String, options: List<Pair<T, String>>, selected: T, onSelect: (T) -> Unit) {
    val t = tokens()
    Column(
        Modifier.padding(horizontal = Spacing.INSIDE.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(title, style = TypeScale.BODY.style(t.text.c()).copy(fontWeight = FontWeight.Medium))
        Row(
            Modifier
                .fillMaxWidth()
                .clip(CircleShape)
                .background(t.panel2.c())
                .padding(3.dp),
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            for ((value, label) in options) {
                val isSelected = value == selected
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = Spacing.MIN_TOUCH.dp)
                        .clip(CircleShape)
                        .background(if (isSelected) t.panel.c() else Color.Transparent)
                        .clickable(role = Role.RadioButton) { onSelect(value) }
                        .semantics { this.selected = value == selected; role = Role.RadioButton }
                        .padding(horizontal = 8.dp, vertical = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        label,
                        style = TypeScale.LABEL.style(if (isSelected) t.text.c() else t.textDim.c()).copy(
                            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                        ),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
private fun LanguagePickerSheet(onDismiss: () -> Unit) {
    val context = LocalContext.current
    val t = tokens()
    val current = AppLanguage.current(context)
    val system = stringResource(R.string.language_system)
    val options = listOf(Languages.SYSTEM to system) + Languages.ALL.map { it.tag to it.name }
    BottomSheetHost(onDismiss = onDismiss, announce = stringResource(R.string.settings_language)) {
        Column(Modifier.padding(horizontal = Spacing.INSIDE.dp, vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(stringResource(R.string.settings_language), style = TypeScale.TITLE.style(Color(t.heroText)))
            Text(stringResource(R.string.language_picker_hint), style = TypeScale.SECONDARY.style(Color(t.heroTextDim)))
            for ((tag, label) in options) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = Spacing.MIN_TOUCH.dp)
                        .selectable(selected = tag == current, role = Role.RadioButton) {
                            onDismiss()
                            AppLanguage.set(context, tag)
                        }
                        .padding(vertical = 8.dp, horizontal = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(label, Modifier.weight(1f), style = TypeScale.BODY.style(Color(t.heroText)))
                    if (tag == current) CoucouIcon(IconKind.CHECK, tint = t.accent.c(), size = 20.dp)
                }
            }
        }
    }
}

/** Room under lists for scrolling breathing room. */
val BarClearance = 24.dp

/**
 * Settings in authentic Apple iOS grouped inset list style.
 */
@Composable
fun SettingsScreen(
    model: AppModel,
    onHistory: () -> Unit,
    onGallery: () -> Unit,
    onWardrobe: () -> Unit,
    onOverlay: (Boolean) -> Unit,
    onDiagnostics: () -> Unit,
    onLicences: () -> Unit,
    onCoudrop: () -> Unit = {},
    onRoom: () -> Unit = {},
    listState: LazyListState = rememberLazyListState(),
) {
    val s = model.settings
    val uri = LocalUriHandler.current
    val t = tokens()
    val context = LocalContext.current
    var languageOpen by rememberSaveable { mutableStateOf(false) }
    val currentLang = AppLanguage.current(context)
    val langLabel = Languages.ALL.firstOrNull { it.tag == currentLang }?.name ?: stringResource(R.string.language_system)
    val appVersion = remember(context) {
        runCatching {
            val pi = context.packageManager.getPackageInfo(context.packageName, 0)
            val code = pi.longVersionCode
            "${pi.versionName ?: "?"} ($code)"
        }.getOrDefault("?")
    }

    Box(Modifier.fillMaxSize().background(t.bg.c())) {
        LazyColumn(
            Modifier.fillMaxSize().padding(horizontal = Gutter),
            state = listState,
            contentPadding = PaddingValues(top = 4.dp, bottom = BarClearance),
            verticalArrangement = Arrangement.spacedBy(Gap),
        ) {
            item { ScreenTitle(stringResource(R.string.settings_title), null) }

            item { SectionHeading(stringResource(R.string.settings_section_computer)) }
            item {
                Panel {
                    Row(Modifier.padding(Spacing.INSIDE.dp), horizontalArrangement = Arrangement.spacedBy(Spacing.GAP.dp), verticalAlignment = Alignment.CenterVertically) {
                        StateDot(linkDotColor(model))
                        Text(linkStatusText(model), Modifier.weight(1f), style = TypeScale.BODY.style(t.text.c()), maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    when (model.mode) {
                        Mode.PAIRED -> {
                            RowDivider(startIndent = 16.dp)
                            LinkRow(stringResource(R.string.coudrop_title), onCoudrop)
                            RowDivider(startIndent = 16.dp)
                            LinkRow(stringResource(R.string.diag_title), onDiagnostics)
                            RowDivider(startIndent = 16.dp)
                            PillButton(stringResource(R.string.action_unpair), { model.unpair() }, Modifier.fillMaxWidth().padding(Spacing.INSIDE.dp), PillKind.DANGER)
                        }
                        Mode.DEMO -> {
                            RowDivider(startIndent = 16.dp)
                            PillButton(stringResource(R.string.demo_leave), { model.stopDemo() }, Modifier.fillMaxWidth().padding(Spacing.INSIDE.dp))
                        }
                        Mode.NONE -> Text(
                            stringResource(R.string.settings_computer_none), Modifier.padding(start = Spacing.INSIDE.dp, end = Spacing.INSIDE.dp, bottom = Spacing.INSIDE.dp),
                            style = TypeScale.SECONDARY.style(t.textDim.c()),
                        )
                    }
                }
            }

            item { SectionHeading(stringResource(R.string.settings_section_voice)) }
            item {
                Panel {
                    if (model.mode == Mode.PAIRED) {
                        ChoiceRow(
                            stringResource(R.string.provider_title),
                            listOf(
                                VoiceProviderId.LOCAL.id to stringResource(R.string.provider_local),
                                VoiceProviderId.CLAUDE.id to stringResource(R.string.provider_claude),
                                VoiceProviderId.CODEX.id to stringResource(R.string.provider_codex),
                            ),
                            model.activeVoiceProvider,
                        ) { model.setVoiceProvider(it) }
                        RowDivider(startIndent = 16.dp)
                        ChoiceRow(
                            stringResource(R.string.voice_exec_mode_label),
                            listOf(
                                VoiceExecutionMode.ASK to stringResource(R.string.voice_exec_ask),
                                VoiceExecutionMode.ACTION to stringResource(R.string.voice_exec_action),
                                VoiceExecutionMode.AUTONOMOUS to stringResource(R.string.voice_exec_autonomous),
                            ),
                            VoiceExecutionMode.parse(model.activeExecutionMode),
                        ) { model.setVoiceExecutionMode(it) }
                        RowDivider(startIndent = 16.dp)
                        SettingSwitch(
                            stringResource(R.string.voice_full_pc_title),
                            if (model.desktopFullPcEnabled) {
                                stringResource(R.string.voice_full_pc_active, model.desktopFullPcDuration)
                            } else {
                                stringResource(R.string.voice_full_pc_hint)
                            },
                            model.desktopFullPcEnabled,
                        ) { model.setDesktopFullPcAccess(it) }
                        RowDivider(startIndent = 16.dp)
                    }
                    ChoiceRow(
                        stringResource(R.string.settings_voice_capture),
                        listOf(
                            VoiceCaptureMode.MANUAL to stringResource(R.string.voice_mode_manual),
                            VoiceCaptureMode.AUTO to stringResource(R.string.voice_mode_auto),
                            VoiceCaptureMode.PUSH_TO_TALK to stringResource(R.string.voice_mode_hold),
                        ),
                        s.voiceCaptureMode,
                    ) { model.updateSettings(s.copy(voiceCaptureMode = it)) }
                    RowDivider(startIndent = 16.dp)
                    ChoiceRow(
                        stringResource(R.string.settings_voice_silence),
                        listOf(
                            AutoSilenceTimeout.SHORT_1800.ms to "1.8s",
                            AutoSilenceTimeout.BALANCED_3000.ms to "3.0s",
                            AutoSilenceTimeout.LONG_5000.ms to "5.0s",
                        ),
                        s.voiceSilenceTimeoutMs,
                    ) { model.updateSettings(s.copy(voiceSilenceTimeoutMs = it)) }
                    RowDivider(startIndent = 16.dp)
                    ChoiceRow(
                        stringResource(R.string.settings_voice_audio_backend),
                        listOf(
                            VoiceAudioBackend.LIVE_STT to stringResource(R.string.voice_backend_live),
                            VoiceAudioBackend.PARAKEET_WAV to stringResource(R.string.voice_backend_parakeet),
                        ),
                        s.voiceAudioBackend,
                    ) { model.updateSettings(s.copy(voiceAudioBackend = it)) }
                    RowDivider(startIndent = 16.dp)
                    SettingSwitch(
                        stringResource(R.string.settings_voice_auto_submit),
                        stringResource(R.string.settings_voice_auto_submit_hint),
                        s.voiceAutoSubmit,
                    ) { model.updateSettings(s.copy(voiceAutoSubmit = it)) }
                    RowDivider(startIndent = 16.dp)
                    SettingSwitch(
                        stringResource(R.string.settings_speak_responses),
                        stringResource(R.string.settings_speak_responses_hint),
                        s.speakVoiceReplies,
                    ) { model.updateSettings(s.copy(speakVoiceReplies = it)) }
                }
            }

            if (RelayStatus.sectionVisible(model.mode == Mode.PAIRED, model.hasRelay)) {
                item { SectionHeading(stringResource(R.string.settings_section_away)) }
                item { RelayCard(model) }
            }

            if (model.batteryHintVisible) item { BatteryCard(model) }

            item { SectionHeading(stringResource(R.string.settings_section_display)) }
            item {
                Panel {
                    LinkRow(stringResource(R.string.settings_language), { languageOpen = true }, hint = langLabel)
                    RowDivider(startIndent = 16.dp)
                    ChoiceRow(
                        stringResource(R.string.settings_theme),
                        listOf(
                            ThemeChoice.SYSTEM to stringResource(R.string.theme_system),
                            ThemeChoice.LIGHT to stringResource(R.string.theme_light),
                            ThemeChoice.DARK to stringResource(R.string.theme_dark),
                        ),
                        s.theme,
                    ) { model.updateSettings(s.copy(theme = it)) }
                    if (ThemePolicy.dynamicAvailable(android.os.Build.VERSION.SDK_INT)) {
                        RowDivider(startIndent = 16.dp)
                        SettingSwitch(stringResource(R.string.settings_dynamic), stringResource(R.string.settings_dynamic_hint), s.dynamicColour) {
                            model.updateSettings(s.copy(dynamicColour = it))
                        }
                    }
                    RowDivider(startIndent = 16.dp)
                    SettingSwitch(stringResource(R.string.overlay_title), stringResource(R.string.overlay_hint), model.overlayOn, onOverlay)
                    RowDivider(startIndent = 16.dp)
                    SettingSwitch(stringResource(R.string.overlay_dnd_title), stringResource(R.string.overlay_dnd_hint), s.hideIslandInDnd) {
                        model.updateSettings(s.copy(hideIslandInDnd = it))
                    }
                    RowDivider(startIndent = 16.dp)
                    ChoiceRow(
                        stringResource(R.string.settings_motion),
                        listOf(
                            MotionChoice.SYSTEM to stringResource(R.string.motion_system),
                            MotionChoice.REDUCE to stringResource(R.string.motion_on),
                            MotionChoice.FULL to stringResource(R.string.motion_off),
                        ),
                        s.motion,
                    ) { model.updateSettings(s.copy(motion = it)) }
                    Text(
                        stringResource(R.string.settings_motion_hint),
                        Modifier.padding(horizontal = Spacing.INSIDE.dp).padding(bottom = 14.dp),
                        style = TypeScale.SECONDARY.style(t.textDim.c()),
                    )
                }
            }

            item { SectionHeading(stringResource(R.string.settings_section_sound)) }
            item {
                Panel {
                    SettingSwitch(stringResource(R.string.settings_sound), null, s.soundOn) { model.updateSettings(s.copy(soundOn = it)) }
                    RowDivider(startIndent = 16.dp)
                    Column(Modifier.padding(horizontal = Spacing.INSIDE.dp, vertical = 10.dp)) {
                        Row {
                            Text(stringResource(R.string.settings_volume), Modifier.weight(1f), style = TypeScale.BODY.style(t.text.c()))
                            Text("${(s.volume / SoundVolume.MAX * 100).toInt().coerceIn(0, 100)}%", style = TypeScale.SECONDARY.style(t.textDim.c()).tnum())
                        }
                        CoucouSlider(
                            value = s.volume, onChange = { model.updateSettings(s.copy(volume = SoundVolume.clamp(it))) },
                            valueRange = 0f..SoundVolume.MAX, enabled = s.soundOn, label = stringResource(R.string.settings_volume),
                        )
                    }
                    RowDivider(startIndent = 16.dp)
                    SettingSwitch(stringResource(R.string.spoken_title), stringResource(R.string.spoken_hint), s.spokenAlerts) {
                        model.updateSettings(s.copy(spokenAlerts = it))
                    }
                    if (s.spokenAlerts && model.spokenNoVoice) {
                        Text(
                            stringResource(R.string.spoken_no_voice),
                            Modifier.padding(horizontal = Spacing.INSIDE.dp).padding(bottom = 12.dp),
                            style = TypeScale.SECONDARY.style(t.textDim.c()),
                        )
                    }
                }
            }

            item { SectionHeading(stringResource(R.string.settings_section_requests)) }
            item {
                Panel {
                    SettingSwitch(stringResource(R.string.settings_no_wake), stringResource(R.string.settings_no_wake_hint), s.keepScreenOff) {
                        model.updateSettings(s.copy(keepScreenOff = it))
                    }
                    RowDivider(startIndent = 16.dp)
                    ChoiceRow(
                        stringResource(R.string.settings_vibration),
                        listOf(
                            VibrationChoice.STANDARD to stringResource(R.string.vibration_standard),
                            VibrationChoice.SHORT to stringResource(R.string.vibration_short),
                            VibrationChoice.OFF to stringResource(R.string.vibration_off),
                        ),
                        s.vibration,
                    ) { model.updateSettings(s.copy(vibration = it)) }
                    Text(
                        stringResource(R.string.settings_requests_note),
                        Modifier.padding(horizontal = Spacing.INSIDE.dp).padding(bottom = 14.dp),
                        style = TypeScale.SECONDARY.style(t.textDim.c()),
                    )
                }
            }

            item { SectionHeading(stringResource(R.string.settings_section_notices)) }
            item {
                Panel {
                    SettingSwitch(stringResource(R.string.notify_done), stringResource(R.string.notify_done_hint), s.notifyDone) {
                        model.updateSettings(s.copy(notifyDone = it))
                    }
                    RowDivider(startIndent = 16.dp)
                    SettingSwitch(stringResource(R.string.quiet_hours), stringResource(R.string.quiet_hint), s.quiet.enabled) {
                        model.updateSettings(s.copy(quiet = s.quiet.copy(enabled = it)))
                    }
                    TimeRow(stringResource(R.string.quiet_from), s.quiet.fromMin, s.quiet.enabled) {
                        model.updateSettings(s.copy(quiet = s.quiet.copy(fromMin = QuietHours.wrap(it))))
                    }
                    TimeRow(stringResource(R.string.quiet_to), s.quiet.toMin, s.quiet.enabled) {
                        model.updateSettings(s.copy(quiet = s.quiet.copy(toMin = QuietHours.wrap(it))))
                    }
                    RowDivider(startIndent = 16.dp)
                    MutedAgentsRows(s.mutedAgents) { id, mute -> model.updateSettings(s.copy(mutedAgents = AgentMute.with(s.mutedAgents, id, mute))) }
                }
            }

            item { SectionHeading(stringResource(R.string.settings_section_more)) }
            item {
                Panel {
                    LinkRow(stringResource(R.string.coudrop_title), onClick = onCoudrop)
                    RowDivider(startIndent = 16.dp)
                    LinkRow(stringResource(R.string.history_title), onClick = onHistory)
                    RowDivider(startIndent = 16.dp)
                    LinkRow(stringResource(R.string.room_title), onClick = onRoom)
                    RowDivider(startIndent = 16.dp)
                    LinkRow(stringResource(R.string.wardrobe_title), onClick = onWardrobe)
                    RowDivider(startIndent = 16.dp)
                    LinkRow(stringResource(R.string.gallery), onClick = onGallery)
                }
            }

            // Required by Louis Raillé's permission: visible, one tap from Home.
            item { SectionHeading(stringResource(R.string.settings_section_about)) }
            item {
                Panel {
                    Column(Modifier.padding(Spacing.INSIDE.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(stringResource(R.string.about_credit), style = TypeScale.BODY.style(t.text.c()))
                        Text(
                            stringResource(R.string.about_version, appVersion),
                            style = TypeScale.SECONDARY.style(t.textDim.c()),
                        )
                        Text(
                            stringResource(R.string.about_repo),
                            Modifier.heightIn(min = Spacing.MIN_TOUCH.dp).clickable(role = Role.Button) { runCatching { uri.openUri(Attribution.REPO_URL) } }.padding(vertical = 14.dp),
                            style = TypeScale.BODY.style(t.accent.c()),
                        )
                        Text(stringResource(R.string.about_assets), style = TypeScale.SECONDARY.style(t.textDim.c()))
                    }
                    RowDivider(startIndent = 16.dp)
                    LinkRow(stringResource(R.string.licences_title), onLicences)
                }
            }
            item { Spacer(Modifier.height(Gutter)) }
        }
        if (languageOpen) LanguagePickerSheet { languageOpen = false }
    }
}

/**
 * What you allowed or denied, in sentences (never the command or a path), grouped by day. Kept only on the
 * phone.
 */
@Composable
fun HistoryScreen(model: AppModel, onBack: () -> Unit) {
    val zone = remember { ZoneId.systemDefault() }
    val now = System.currentTimeMillis()
    var query by rememberSaveable { mutableStateOf("") }
    val shown = HistoryExport.filter(model.decisions, query)
    val groups = HistoryDays.group(shown, now, zone)
    val context = LocalContext.current
    val exportHeader = stringResource(R.string.history_export_header)
    val dateFormat = remember { DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM) }
    val timeFormat = remember { DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT) }
    val t = tokens()
    LazyColumn(Modifier.padding(horizontal = Gutter), verticalArrangement = Arrangement.spacedBy(Gap)) {
        item { ScreenTitle(stringResource(R.string.history_title), onBack) }
        item { Text(stringResource(R.string.history_note), Modifier.padding(horizontal = 4.dp), style = TypeScale.SECONDARY.style(t.textDim.c())) }
        if (model.decisions.isNotEmpty()) {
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
        if (model.decisions.isNotEmpty() && groups.isEmpty()) {
            item { Panel { Text(stringResource(R.string.history_no_match), Modifier.padding(Gutter), style = TypeScale.BODY.style(t.textDim.c())) } }
        }
        if (groups.isEmpty() && model.decisions.isEmpty()) {
            item { Panel { Text(stringResource(R.string.history_empty), Modifier.padding(Gutter), style = TypeScale.BODY.style(t.textDim.c())) } }
        }
        for ((key, list) in groups) {
            val (day, date) = key
            item {
                SectionHeading(
                    when (day) {
                        HistoryDays.Day.TODAY -> stringResource(R.string.history_today)
                        HistoryDays.Day.YESTERDAY -> stringResource(R.string.history_yesterday)
                        HistoryDays.Day.OTHER -> dateFormat.format(date)
                    },
                )
            }
            item {
                Panel {
                    list.forEachIndexed { i, d ->
                        if (i > 0) RowDivider(startIndent = 32.dp)
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = Spacing.INSIDE.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.spacedBy(Spacing.GAP.dp), verticalAlignment = Alignment.CenterVertically,
                        ) {
                            StateDot(if (d.allowed) StatusColors.online else t.danger.c())
                            Text(HomeText.decision(d.allowed, d.agent, d.tool), Modifier.weight(1f), style = TypeScale.BODY.style(t.text.c()), maxLines = 2, overflow = TextOverflow.Ellipsis)
                            Text(
                                timeFormat.format(Instant.ofEpochMilli(d.atMs).atZone(zone).toLocalTime()),
                                style = TypeScale.SECONDARY.style(t.textDim.c()).tnum(), maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
        if (groups.isNotEmpty()) {
            item {
                PillButton(
                    stringResource(R.string.history_export),
                    {
                        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, HistoryExport.text(shown, exportHeader, zone))
                        context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    },
                    Modifier.fillMaxWidth(),
                )
            }
        }
        if (groups.isNotEmpty() && query.isBlank()) {
            item { PillButton(stringResource(R.string.history_clear), { model.clearDecisions() }, Modifier.fillMaxWidth(), PillKind.DANGER) }
        }
        item { Spacer(Modifier.height(Gutter)) }
    }
}

/**
 * "Away from home Wi-Fi": whether this phone also reaches the computer through the relay, and which way it is connected
 * right now. The switch is shown only when the pairing includes a relay (the computer's switch was on when it was paired).
 */
@Composable
private fun RelayCard(model: AppModel) {
    val t = tokens()
    val s = model.settings
    val kind = RelayStatus.kind(model.hasRelay, s.useRelay, model.linkState == LinkState.CONNECTED, model.route, model.relayIssue)
    val line = when (kind) {
        RelayLineKind.NO_RELAY_IN_PAIRING -> stringResource(R.string.relay_line_none)
        RelayLineKind.SWITCHED_OFF -> stringResource(R.string.relay_line_off)
        RelayLineKind.DIRECT -> stringResource(R.string.relay_line_direct)
        RelayLineKind.VIA_RELAY -> stringResource(R.string.relay_line_via, model.relayHost.orEmpty())
        RelayLineKind.WAITING -> stringResource(R.string.relay_line_waiting)
        RelayLineKind.ACCESS_REFUSED -> stringResource(R.string.relay_line_access)
        RelayLineKind.ROOM_TAKEN -> stringResource(R.string.relay_line_taken)
        RelayLineKind.RATE_LIMITED -> stringResource(R.string.relay_line_rate)
        RelayLineKind.UNREACHABLE -> stringResource(R.string.relay_line_unreachable)
        RelayLineKind.COMPUTER_AWAY -> stringResource(R.string.relay_line_away)
    }
    Panel {
        if (model.hasRelay) {
            SettingSwitch(stringResource(R.string.relay_use), stringResource(R.string.relay_use_hint), s.useRelay) {
                model.updateSettings(s.copy(useRelay = it))
            }
            RowDivider(startIndent = 16.dp)
        }
        Text(line, Modifier.padding(Spacing.INSIDE.dp), style = TypeScale.SECONDARY.style(t.textDim.c()))
    }
}

/**
 * "Mute an agent's notices": a row that opens the list of agents, each with a switch. Only the finished / failed / limit notices of the agent
 * go quiet; its requests and questions always come through (said under the list).
 */
@Composable
private fun MutedAgentsRows(muted: Set<String>, onChange: (String, Boolean) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    ListRow(
        stringResource(R.string.mute_agents), hint = stringResource(R.string.mute_agents_hint), onClick = { open = !open },
        trailing = { if (muted.isNotEmpty()) Text(muted.size.toString(), style = TypeScale.SECONDARY.style(tokens().textDim.c())) },
    )
    if (open) {
        for (pill in AgentMute.candidates) {
            RowDivider(startIndent = 16.dp)
            SettingSwitch(TeamChoice.nameOf(pill.id), null, pill.id in muted) { onChange(pill.id, it) }
        }
    }
}
