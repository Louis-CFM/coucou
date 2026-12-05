package com.coucou.android.room

import com.coucou.android.app.Mode
import com.coucou.android.core.Decision
import com.coucou.android.core.UserSettings
import com.coucou.android.link.ApprovalRequest
import com.coucou.android.link.LinkState
import com.coucou.android.link.QuestionRequest
import com.coucou.android.link.RoomFrameMsg
import com.coucou.android.link.RoomSnapshotMsg
import com.coucou.android.link.ServiceCard
import com.coucou.android.link.SessionInfo
import com.coucou.android.mochi.BotState
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId

enum class RoomSpot { DOOR, DESK, BED }

enum class RoomWeather(val key: String) {
    SUN("sun"),
    CLOUDY("cloudy"),
    RAIN("rain"),
    STORM("storm"),
    CLEAR("clear"),
    ;

    companion object {
        fun parse(raw: String?): RoomWeather = entries.firstOrNull { it.key == raw } ?: CLEAR
    }
}

enum class PlantStage { SEED, SPROUT, LEAFY, BLOOM }

enum class FrameDot { GREEN, RED }

enum class RoomToolId(
    val id: String,
    val displayName: String,
    val serviceCardId: String,
    val colorArgb: Long,
) {
    STRIPE("stripe", "Stripe", "integration_stripe", 0xFF635BFFL),
    GITHUB("github", "GitHub", "integration_github", 0xFFF5F6F8L),
    VERCEL("vercel", "Vercel", "integration_vercel", 0xFFF5F6F8L),
    N8N("n8n", "n8n", "integration_n8n", 0xFFEA4B71L),
    CALCOM("calcom", "Cal.com", "integration_calcom", 0xFFF5F6F8L),
    ;

    companion object {
        fun byId(id: String): RoomToolId? = entries.firstOrNull { it.id == id }
    }
}

data class RoomFrameData(
    val tool: RoomToolId,
    val value: String,
    val label: String,
    val dot: FrameDot? = null,
)

data class RoomToolStatus(
    val tool: RoomToolId,
    val connected: Boolean,
    val visible: Boolean,
    val frame: RoomFrameData?,
    val detailLine: String?,
)

data class RoomDoorRequest(
    val fingerprint: String,
    val asker: String,
    val tool: String,
    val command: String,
    val isQuestion: Boolean,
    val pillId: String,
    val approval: ApprovalRequest?,
    val question: QuestionRequest?,
    val queuedCount: Int,
)

data class RoomViewState(
    val paired: Boolean,
    val demo: Boolean,
    val connected: Boolean,
    val spot: RoomSpot,
    val mochiState: BotState,
    val doorLit: Boolean,
    val night: Boolean,
    val weather: RoomWeather,
    val plant: PlantStage,
    val codedMinutes: Int?,
    val allowedToday: Int?,
    val deniedToday: Int?,
    val deploysToday: String,
    val streakDays: Int?,
    val frames: List<RoomFrameData?>,
    val tools: List<RoomToolStatus>,
    val doorRequest: RoomDoorRequest?,
)

/**
 * Pure Mochi's Room rules ported from `windows/src/core/room.ts`.
 * No Compose/Android dependencies so every transition can be unit tested in the JVM.
 */
object RoomLogic {
    private val BUSY_STATES = setOf(BotState.WORKING, BotState.THINKING, BotState.SEARCHING)

    fun isBusy(state: BotState): Boolean = state in BUSY_STATES

    /** Where Mochi stands: door first (if enabled and waiting), then desk, otherwise bed. */
    fun spot(waiting: Boolean, busy: Boolean, useDoor: Boolean = true): RoomSpot = when {
        waiting && useDoor -> RoomSpot.DOOR
        waiting || busy -> RoomSpot.DESK
        else -> RoomSpot.BED
    }

    /** Expression Mochi takes at [spot]. */
    fun mochiState(spot: RoomSpot, focusState: BotState?, isQuestion: Boolean): BotState = when (spot) {
        RoomSpot.DOOR -> if (isQuestion) BotState.QUESTION else BotState.APPROVAL
        RoomSpot.BED -> BotState.SLEEPING
        RoomSpot.DESK -> when (focusState) {
            BotState.WORKING, BotState.THINKING, BotState.SEARCHING, BotState.APPROVAL, BotState.QUESTION -> focusState
            else -> BotState.WORKING
        }
    }

    /** Night spans 20:00 through 06:59 local time. */
    fun isNight(hour: Int): Boolean = hour >= 20 || hour < 7

    /** Grows with consecutive day streak: seed (0), sprout (1–2), leafy (3–6), bloom (7+). */
    fun plantStage(days: Int): PlantStage = when {
        days < 1 -> PlantStage.SEED
        days < 3 -> PlantStage.SPROUT
        days < 7 -> PlantStage.LEAFY
        else -> PlantStage.BLOOM
    }

    fun weather(ciFailure: Boolean, ciPending: Boolean, ciSuccess: Boolean, lastDeploy: String?): RoomWeather {
        val dep = lastDeploy?.uppercase()
        if (dep == "ERROR") return RoomWeather.STORM
        if (ciFailure) return RoomWeather.RAIN
        val building = dep == "BUILDING" || dep == "QUEUED" || dep == "INITIALIZING"
        if (ciPending || building) return RoomWeather.CLOUDY
        if (ciSuccess || dep == "READY") return RoomWeather.SUN
        return RoomWeather.CLEAR
    }

    fun codedClockText(minutes: Int?): String {
        if (minutes == null) return "–"
        val m = minutes.coerceAtLeast(0)
        return if (m >= 60) "${m / 60} h ${(m % 60).toString().padStart(2, '0')}" else "$m min"
    }

    fun toggleHiddenTool(current: Set<String>, toolId: String, showOnWall: Boolean): Set<String> =
        if (showOnWall) current - toolId else current + toolId

    fun build(
        mode: Mode,
        linkState: LinkState,
        sessions: List<SessionInfo>,
        approvals: List<ApprovalRequest>,
        questions: List<QuestionRequest>,
        services: List<ServiceCard>,
        decisions: List<Decision>,
        telemetry: RoomSnapshotMsg?,
        settings: UserSettings,
        agentNameOf: (String) -> String,
        now: LocalDateTime = LocalDateTime.now(),
        zone: ZoneId = ZoneId.systemDefault(),
    ): RoomViewState {
        val connected = mode == Mode.DEMO || (mode == Mode.PAIRED && linkState == LinkState.CONNECTED)
        val pendingApproval = if (connected) approvals.firstOrNull() else null
        val pendingQuestion = if (connected) questions.firstOrNull() else null
        val waiting = pendingApproval != null || pendingQuestion != null

        val useQuestion = pendingQuestion != null &&
            (pendingApproval == null || pendingQuestion.createdAtMs >= pendingApproval.createdAtMs)
        val doorReq = if (waiting && settings.roomDoor) {
            if (useQuestion) {
                val q = pendingQuestion!!
                RoomDoorRequest(
                    fingerprint = q.fingerprint,
                    asker = agentNameOf(q.pillId),
                    tool = "",
                    command = q.questions.firstOrNull()?.question.orEmpty(),
                    isQuestion = true,
                    pillId = q.pillId,
                    approval = null,
                    question = q,
                    queuedCount = (approvals.size + questions.size - 1).coerceAtLeast(0),
                )
            } else {
                val a = pendingApproval!!
                RoomDoorRequest(
                    fingerprint = a.fingerprint,
                    asker = agentNameOf(a.pillId),
                    tool = a.tool,
                    command = a.command,
                    isQuestion = false,
                    pillId = a.pillId,
                    approval = a,
                    question = null,
                    queuedCount = (approvals.size + questions.size - 1).coerceAtLeast(0),
                )
            }
        } else {
            null
        }

        val busy = connected && sessions.any { isBusy(it.state) }
        val focusSession = if (connected) {
            sessions.firstOrNull { isBusy(it.state) }
                ?: sessions.firstOrNull { it.state == BotState.APPROVAL || it.state == BotState.QUESTION }
                ?: sessions.firstOrNull()
        } else {
            null
        }

        val where = spot(waiting, busy, settings.roomDoor)
        val expression = mochiState(where, focusSession?.state, useQuestion)
        val night = settings.roomDayNight && isNight(now.hour)

        val todayDate = now.toLocalDate()
        val (localAllowed, localDenied) = countLocalToday(decisions, todayDate, zone)

        val fallbackFrames = framesFromServices(services)
        val roomWeather = when {
            !settings.roomWeather -> RoomWeather.CLEAR
            !connected -> RoomWeather.CLEAR
            telemetry != null -> RoomWeather.parse(telemetry.weather)
            else -> weatherFromServices(services)
        }

        val telemetryFramesById = telemetry?.frames?.associateBy { it.id }.orEmpty()
        val fallbackIds = fallbackFrames.keys.mapTo(HashSet()) { it.id }
        val connectedSet = if (!connected) {
            emptySet()
        } else if (telemetry != null) {
            telemetry.connectedTools + fallbackIds
        } else {
            fallbackIds
        }

        val toolStatuses = RoomToolId.entries.map { tool ->
            val isToolConnected = tool.id in connectedSet
            val visible = !settings.roomHiddenTools.contains(tool.id)
            val frameData = if (isToolConnected && visible) {
                telemetryFramesById[tool.id]?.toFrame(tool) ?: fallbackFrames[tool] ?: RoomFrameData(tool, "–", tool.displayName)
            } else {
                null
            }
            val summary = if (isToolConnected) {
                val live = telemetryFramesById[tool.id]?.toFrame(tool) ?: fallbackFrames[tool]
                live?.let { if (it.label.isNotBlank() && it.label != tool.displayName) "${it.label}: ${it.value}" else it.value }
            } else {
                null
            }
            RoomToolStatus(
                tool = tool,
                connected = isToolConnected,
                visible = visible,
                frame = frameData,
                detailLine = summary,
            )
        }

        val streakDays = if (connected && telemetry != null) telemetry.streak else null
        return RoomViewState(
            paired = mode == Mode.PAIRED,
            demo = mode == Mode.DEMO,
            connected = connected,
            spot = where,
            mochiState = expression,
            doorLit = connected && waiting && settings.roomDoor,
            night = night,
            weather = roomWeather,
            plant = plantStage(streakDays ?: 0),
            codedMinutes = if (connected && telemetry != null) telemetry.minutes else null,
            allowedToday = when {
                !connected && mode == Mode.NONE -> null
                connected && telemetry != null -> telemetry.allowed
                mode == Mode.PAIRED -> localAllowed
                else -> null
            },
            deniedToday = when {
                !connected && mode == Mode.NONE -> null
                connected && telemetry != null -> telemetry.denied
                mode == Mode.PAIRED -> localDenied
                else -> null
            },
            deploysToday = if (connected && telemetry != null) telemetry.deploysToday else "–",
            streakDays = streakDays,
            frames = toolStatuses.map { it.frame },
            tools = toolStatuses,
            doorRequest = doorReq,
        )
    }

    private fun RoomFrameMsg.toFrame(tool: RoomToolId): RoomFrameData = RoomFrameData(
        tool = tool,
        value = value,
        label = label.ifBlank { tool.displayName },
        dot = when (dot) {
            "green" -> FrameDot.GREEN
            "red" -> FrameDot.RED
            else -> null
        },
    )

    private fun countLocalToday(decisions: List<Decision>, today: LocalDate, zone: ZoneId): Pair<Int, Int> {
        var allow = 0
        var deny = 0
        for (d in decisions) {
            val day = Instant.ofEpochMilli(d.atMs).atZone(zone).toLocalDate()
            if (day == today) {
                if (d.allowed) allow++ else deny++
            }
        }
        return allow to deny
    }

    private fun weatherFromServices(services: List<ServiceCard>): RoomWeather {
        val vercel = services.firstOrNull { it.id == "integration_vercel" }
        val vHead = vercel?.headline?.lowercase().orEmpty()
        val lastDeploy = when {
            "fail" in vHead || "error" in vHead -> "ERROR"
            "build" in vHead || "queue" in vHead -> "BUILDING"
            "ready" in vHead -> "READY"
            else -> null
        }
        val github = services.firstOrNull { it.id == "integration_github" }
        val gText = (listOfNotNull(github?.headline, github?.reason) + github?.items.orEmpty().map { "${it.label} ${it.detail}" })
            .joinToString(" ").lowercase()
        val ciFailure = "fail" in gText || "error" in gText
        val ciPending = "pending" in gText || "running" in gText
        val ciSuccess = github != null && !ciFailure && !ciPending && ("pass" in gText || "star" in gText)
        return weather(ciFailure, ciPending, ciSuccess, lastDeploy)
    }

    private fun framesFromServices(services: List<ServiceCard>): Map<RoomToolId, RoomFrameData> {
        val out = LinkedHashMap<RoomToolId, RoomFrameData>()
        for (card in services) {
            val tool = RoomToolId.entries.firstOrNull { it.serviceCardId == card.id } ?: continue
            val frame = when (tool) {
                RoomToolId.STRIPE -> RoomFrameData(tool, card.headline.ifBlank { "–" }, tool.displayName)
                RoomToolId.GITHUB -> {
                    val valShort = card.headline.substringBefore(' ').takeIf { it.isNotBlank() } ?: "–"
                    RoomFrameData(tool, "★ $valShort", "Stars")
                }
                RoomToolId.VERCEL -> {
                    val h = card.headline.ifBlank { "–" }
                    val lower = h.lowercase()
                    val dot = when {
                        "ready" in lower -> FrameDot.GREEN
                        "fail" in lower || "error" in lower -> FrameDot.RED
                        else -> null
                    }
                    val sub = card.items.firstOrNull()?.label?.ifBlank { null } ?: "Vercel"
                    RoomFrameData(tool, h, sub, dot)
                }
                RoomToolId.N8N -> {
                    val wf = card.items.firstOrNull()?.label?.ifBlank { null } ?: card.headline.ifBlank { "–" }
                    val lower = card.headline.lowercase()
                    val dot = when {
                        "success" in lower || "ok" in lower -> FrameDot.GREEN
                        "fail" in lower || "error" in lower -> FrameDot.RED
                        else -> null
                    }
                    RoomFrameData(tool, wf, "Last run", dot)
                }
                RoomToolId.CALCOM -> {
                    val next = card.items.firstOrNull()?.detail?.ifBlank { null } ?: card.headline.ifBlank { "–" }
                    RoomFrameData(tool, next, "Next call")
                }
            }
            out[tool] = frame
        }
        return out
    }
}
