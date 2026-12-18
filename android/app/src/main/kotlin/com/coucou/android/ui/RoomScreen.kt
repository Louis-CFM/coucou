package com.coucou.android.ui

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
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.coucou.android.R
import com.coucou.android.app.AppModel
import com.coucou.android.app.Mode
import com.coucou.android.core.IconKind
import com.coucou.android.core.SafeText
import com.coucou.android.core.Spacing
import com.coucou.android.core.TypeScale
import com.coucou.android.link.ApprovalRequest
import com.coucou.android.room.RoomDoorRequest
import com.coucou.android.room.RoomLogic
import com.coucou.android.room.RoomSceneView
import com.coucou.android.room.RoomSpot
import com.coucou.android.room.RoomToolId
import com.coucou.android.room.RoomToolStatus
import com.coucou.android.room.RoomViewState
import com.coucou.android.room.RoomWeather
import java.time.LocalDateTime

/**
 * Settings > Mochi's room: Mochi and your agents in a cozy room driven by live desktop & phone state.
 * Keeps landscape room art cleanly scaled in portrait with accessible controls, stats, and wall tool switches below.
 */
@Composable
fun RoomScreen(
    model: AppModel,
    onBack: () -> Unit,
    onApprove: (ApprovalRequest) -> Unit,
    onDeny: (String) -> Unit,
    onAnswerQuestion: (String) -> Unit,
) {
    val t = tokens()
    val s = model.settings
    var minuteTick by remember { mutableLongStateOf(0L) }
    LaunchedEffect(s.roomEnabled) {
        if (!s.roomEnabled) return@LaunchedEffect
        while (true) {
            kotlinx.coroutines.delay(30_000L)
            minuteTick++
        }
    }
    minuteTick

    val state = RoomLogic.build(
        mode = model.mode,
        linkState = model.linkState,
        sessions = model.sessions,
        approvals = model.approvals,
        questions = model.questions,
        services = model.services,
        decisions = model.decisions,
        telemetry = model.roomSnapshot,
        settings = s,
        agentNameOf = model::agentName,
        now = LocalDateTime.now(),
    )

    val outfitSelection = model.dressSelection()
    val reducedMotion = reducedMotion()
    val clockTag = RoomLogic.codedClockText(state.codedMinutes)
    val streakTag = state.streakDays?.let { stringResource(R.string.room_streak_badge, it) } ?: ""
    val spotText = stringResource(
        when (state.spot) {
            RoomSpot.DOOR -> R.string.room_spot_door
            RoomSpot.DESK -> R.string.room_spot_desk
            RoomSpot.BED -> R.string.room_spot_bed
        },
    )
    val weatherText = stringResource(
        when (state.weather) {
            RoomWeather.SUN -> R.string.room_weather_sun
            RoomWeather.CLOUDY -> R.string.room_weather_cloudy
            RoomWeather.RAIN -> R.string.room_weather_rain
            RoomWeather.STORM -> R.string.room_weather_storm
            RoomWeather.CLEAR -> R.string.room_weather_clear
        },
    )

    LazyColumn(
        Modifier.fillMaxSize().padding(horizontal = Gutter),
        contentPadding = PaddingValues(top = 4.dp, bottom = BarClearance),
        verticalArrangement = Arrangement.spacedBy(Gap),
    ) {
        item {
            ScreenTitle(
                stringResource(R.string.room_title),
                onBack,
                trailing = if (s.roomEnabled) {
                    {
                        CoucouSwitch(
                            checked = true,
                            onChange = { on -> model.updateSettings(s.copy(roomEnabled = on)) },
                            label = stringResource(R.string.room_show),
                        )
                    }
                } else {
                    null
                },
            )
        }
        item {
            Text(
                stringResource(R.string.room_note),
                Modifier.padding(horizontal = 4.dp),
                style = TypeScale.SECONDARY.style(t.textDim.c()),
            )
        }

        if (!s.roomEnabled) {
            item {
                RoomIntroCard {
                    model.updateSettings(s.copy(roomEnabled = true))
                }
            }
        } else {
            item {
                RoomSceneCard(
                    state = state,
                    outfitSelection = outfitSelection,
                    reducedMotion = reducedMotion,
                    soundSink = model.sounds,
                    clockTag = clockTag,
                    streakTag = streakTag,
                    spotText = spotText,
                    weatherText = weatherText,
                    model = model,
                )
            }

            state.doorRequest?.let { req ->
                item {
                    RoomDoorCard(
                        req = req,
                        onApprove = { req.approval?.let(onApprove) },
                        onDeny = { onDeny(req.fingerprint) },
                        onAnswer = { onAnswerQuestion(req.pillId) },
                    )
                }
            }

            item { RoomStatsGrid(state, clockTag) }
        }

        item { SectionHeading(stringResource(R.string.room_section_settings)) }
        item {
            Panel {
                SettingSwitch(
                    stringResource(R.string.room_show),
                    stringResource(R.string.room_show_hint),
                    s.roomEnabled,
                ) { model.updateSettings(s.copy(roomEnabled = it)) }
                RowDivider(startIndent = 16.dp)
                SettingSwitch(
                    stringResource(R.string.room_door),
                    stringResource(R.string.room_door_hint),
                    s.roomDoor,
                ) { model.updateSettings(s.copy(roomDoor = it)) }
                RowDivider(startIndent = 16.dp)
                SettingSwitch(
                    stringResource(R.string.room_weather),
                    stringResource(R.string.room_weather_hint),
                    s.roomWeather,
                ) { model.updateSettings(s.copy(roomWeather = it)) }
                RowDivider(startIndent = 16.dp)
                SettingSwitch(
                    stringResource(R.string.room_day_night),
                    stringResource(R.string.room_day_night_hint),
                    s.roomDayNight,
                ) { model.updateSettings(s.copy(roomDayNight = it)) }
            }
        }

        item { SectionHeading(stringResource(R.string.room_section_tools)) }
        item {
            Panel {
                state.tools.forEachIndexed { idx, tool ->
                    if (idx > 0) RowDivider(startIndent = 16.dp)
                    RoomToolRow(tool) { showOnWall ->
                        model.updateSettings(
                            s.copy(
                                roomHiddenTools = RoomLogic.toggleHiddenTool(
                                    s.roomHiddenTools,
                                    tool.tool.id,
                                    showOnWall,
                                ),
                            ),
                        )
                    }
                }
            }
        }

        item { Spacer(Modifier.height(Gutter)) }
    }
}

@Composable
private fun RoomIntroCard(onTurnOn: () -> Unit) {
    val t = tokens()
    Panel {
        Column(
            Modifier.fillMaxWidth().padding(Spacing.INSIDE.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(stringResource(R.string.room_intro_title), style = TypeScale.HEADLINE.style(t.text.c()))
            val bullets = listOf(
                R.string.room_intro_desk,
                R.string.room_intro_door,
                R.string.room_intro_window,
                R.string.room_intro_frames,
                R.string.room_intro_plant,
            )
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                for (id in bullets) {
                    Text("• ${stringResource(id)}", style = TypeScale.SECONDARY.style(t.textDim.c()))
                }
            }
            Spacer(Modifier.height(2.dp))
            PillButton(
                stringResource(R.string.room_turn_on),
                onTurnOn,
                Modifier.fillMaxWidth(),
                PillKind.PRIMARY,
            )
        }
    }
}

@Composable
private fun RoomSceneCard(
    state: RoomViewState,
    outfitSelection: String,
    reducedMotion: Boolean,
    soundSink: com.coucou.android.mochi.SoundSink,
    clockTag: String,
    streakTag: String,
    spotText: String,
    weatherText: String,
    model: AppModel,
) {
    val t = tokens()
    Panel {
        RoomSceneView(
            state = state,
            outfitSelection = outfitSelection,
            reducedMotion = reducedMotion,
            soundSink = soundSink,
            clockTag = clockTag,
            streakTag = streakTag,
            accessibilitySummary = "$spotText. $weatherText.",
        )
        RowDivider()
        Column(
            Modifier.fillMaxWidth().padding(Spacing.INSIDE.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                StateDot(
                    when {
                        state.connected -> StatusColors.online
                        state.paired -> StatusColors.busy
                        else -> StatusColors.offline
                    },
                )
                Text(
                    spotText,
                    Modifier.weight(1f),
                    style = TypeScale.BODY.style(t.text.c()),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Text(
                when {
                    model.mode == Mode.NONE -> stringResource(R.string.room_status_unpaired)
                    model.mode == Mode.DEMO -> "${stringResource(R.string.room_status_demo)} · $weatherText"
                    !state.connected -> "${stringResource(R.string.room_status_offline)} · $weatherText"
                    else -> weatherText
                },
                style = TypeScale.SECONDARY.style(t.textDim.c()),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun RoomDoorCard(
    req: RoomDoorRequest,
    onApprove: () -> Unit,
    onDeny: () -> Unit,
    onAnswer: () -> Unit,
) {
    val t = tokens()
    val shownAt = remember(req.fingerprint) { android.os.SystemClock.elapsedRealtime() }
    var lastTapMs by remember(req.fingerprint) { mutableLongStateOf(0L) }

    fun guarded(block: () -> Unit) {
        val now = android.os.SystemClock.elapsedRealtime()
        if (now - shownAt < 600L || now - lastTapMs < 800L) return
        lastTapMs = now
        block()
    }

    Panel {
        Column(
            Modifier.fillMaxWidth().padding(Spacing.INSIDE.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                StateDot(StatusColors.busy)
                Text(
                    if (req.isQuestion) stringResource(R.string.room_door_has_question, req.asker)
                    else stringResource(R.string.room_door_needs_permission, req.asker),
                    Modifier.weight(1f),
                    style = TypeScale.HEADLINE.style(t.text.c()),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (req.queuedCount > 0) {
                    Text(
                        "1/${req.queuedCount + 1}",
                        style = TypeScale.SECONDARY.style(t.textDim.c()).tnum(),
                    )
                }
            }
            if (req.isQuestion) {
                if (req.command.isNotBlank()) {
                    Text(req.command, style = TypeScale.BODY.style(t.textDim.c()), maxLines = 3, overflow = TextOverflow.Ellipsis)
                }
                PillButton(
                    stringResource(R.string.room_door_answer),
                    onAnswer,
                    Modifier.fillMaxWidth(),
                    PillKind.PRIMARY,
                    icon = { CoucouIcon(IconKind.LOCK, tint = t.onPrimaryButton.c(), size = 18.dp) },
                )
            } else {
                Text(
                    SafeText.requestLabel(req.tool, req.command),
                    style = TypeScale.BODY.style(t.textDim.c()),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PillButton(
                        stringResource(R.string.action_deny),
                        { guarded(onDeny) },
                        Modifier.weight(1f),
                    )
                    PillButton(
                        stringResource(R.string.action_allow),
                        { guarded(onApprove) },
                        Modifier.weight(1f),
                        PillKind.PRIMARY,
                        icon = { CoucouIcon(IconKind.LOCK, tint = t.onPrimaryButton.c(), size = 18.dp) },
                    )
                }
            }
        }
    }
}

@Composable
private fun RoomStatsGrid(state: RoomViewState, clockTag: String) {
    Column(verticalArrangement = Arrangement.spacedBy(Gap)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Gap)) {
            RoomStatCard(
                title = stringResource(R.string.room_stat_coded),
                value = clockTag,
                sub = null,
                modifier = Modifier.weight(1f),
            )
            RoomStatCard(
                title = stringResource(R.string.room_stat_approvals),
                value = state.allowedToday?.toString() ?: "–",
                sub = state.deniedToday?.let { stringResource(R.string.room_stat_denied, it.toString()) },
                modifier = Modifier.weight(1f),
            )
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(Gap)) {
            RoomStatCard(
                title = stringResource(R.string.room_stat_deploys),
                value = state.deploysToday,
                sub = null,
                modifier = Modifier.weight(1f),
            )
            RoomStatCard(
                title = stringResource(R.string.room_stat_streak),
                value = state.streakDays?.toString() ?: "–",
                sub = if (state.streakDays != null) stringResource(R.string.room_stat_days_in_a_row) else null,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
private fun RoomStatCard(
    title: String,
    value: String,
    sub: String?,
    modifier: Modifier = Modifier,
) {
    val t = tokens()
    Panel(modifier) {
        Column(
            Modifier.fillMaxWidth().padding(Spacing.INSIDE.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(title, style = TypeScale.SECONDARY.style(t.textDim.c()), maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(value, style = TypeScale.TITLE.style(t.text.c()).copy(fontWeight = FontWeight.Bold).tnum(), maxLines = 1)
            Text(sub ?: " ", style = TypeScale.LABEL.style(t.textDim.c()), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun RoomToolRow(status: RoomToolStatus, onToggle: (Boolean) -> Unit) {
    val t = tokens()
    val iconId = when (status.tool) {
        RoomToolId.STRIPE -> R.drawable.room_logo_stripe
        RoomToolId.GITHUB -> R.drawable.room_logo_github
        RoomToolId.VERCEL -> R.drawable.room_logo_vercel
        RoomToolId.N8N -> R.drawable.room_logo_n8n
        RoomToolId.CALCOM -> R.drawable.room_logo_calcom
    }
    Row(
        Modifier.fillMaxWidth().heightIn(min = Spacing.MIN_TOUCH.dp).padding(horizontal = Spacing.INSIDE.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(Spacing.GAP.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) {
            Icon(
                painter = painterResource(iconId),
                contentDescription = null,
                tint = t.text.c(),
                modifier = Modifier.size(20.dp),
            )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(status.tool.displayName, style = TypeScale.BODY.style(t.text.c()), maxLines = 1, overflow = TextOverflow.Ellipsis)
            val detail = when {
                status.connected && !status.detailLine.isNullOrBlank() -> "${stringResource(R.string.room_tool_connected)} · ${status.detailLine}"
                status.connected -> stringResource(R.string.room_tool_connected)
                else -> stringResource(R.string.room_tool_not_connected)
            }
            Text(detail, style = TypeScale.SECONDARY.style(t.textDim.c()), maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (status.connected) {
            CoucouSwitch(
                checked = status.visible,
                onChange = onToggle,
                label = status.tool.displayName,
            )
        }
    }
}
