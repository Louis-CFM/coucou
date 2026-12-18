package com.coucou.android.room

import com.coucou.android.app.Mode
import com.coucou.android.core.Decision
import com.coucou.android.core.KeyValueStore
import com.coucou.android.core.UserSettings
import com.coucou.android.link.ApprovalRequest
import com.coucou.android.link.LinkState
import com.coucou.android.link.RoomFrameMsg
import com.coucou.android.link.RoomSnapshotMsg
import com.coucou.android.link.ServiceCard
import com.coucou.android.link.ServiceLine
import com.coucou.android.link.SessionInfo
import com.coucou.android.mochi.BotState
import java.time.LocalDateTime
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomLogicTest {
    @Test fun spotPrioritizesDoorThenDeskThenBed() {
        assertEquals(RoomSpot.DOOR, RoomLogic.spot(waiting = true, busy = false, useDoor = true))
        assertEquals(RoomSpot.DESK, RoomLogic.spot(waiting = true, busy = false, useDoor = false))
        assertEquals(RoomSpot.DESK, RoomLogic.spot(waiting = false, busy = true, useDoor = true))
        assertEquals(RoomSpot.BED, RoomLogic.spot(waiting = false, busy = false, useDoor = true))
    }

    @Test fun mochiExpressionFollowsSpot() {
        assertEquals(BotState.QUESTION, RoomLogic.mochiState(RoomSpot.DOOR, BotState.WORKING, isQuestion = true))
        assertEquals(BotState.APPROVAL, RoomLogic.mochiState(RoomSpot.DOOR, BotState.WORKING, isQuestion = false))
        assertEquals(BotState.SLEEPING, RoomLogic.mochiState(RoomSpot.BED, BotState.WORKING, isQuestion = false))
        assertEquals(BotState.SEARCHING, RoomLogic.mochiState(RoomSpot.DESK, BotState.SEARCHING, isQuestion = false))
        assertEquals(BotState.WORKING, RoomLogic.mochiState(RoomSpot.DESK, BotState.FINISHED, isQuestion = false))
    }

    @Test fun weatherWorstNewsWinsAndNightSpansEightPmToSevenAm() {
        assertEquals(RoomWeather.STORM, RoomLogic.weather(ciFailure = true, ciPending = false, ciSuccess = true, lastDeploy = "ERROR"))
        assertEquals(RoomWeather.RAIN, RoomLogic.weather(ciFailure = true, ciPending = false, ciSuccess = true, lastDeploy = "READY"))
        assertEquals(RoomWeather.CLOUDY, RoomLogic.weather(ciFailure = false, ciPending = true, ciSuccess = false, lastDeploy = "READY"))
        assertEquals(RoomWeather.CLOUDY, RoomLogic.weather(ciFailure = false, ciPending = false, ciSuccess = true, lastDeploy = "BUILDING"))
        assertEquals(RoomWeather.SUN, RoomLogic.weather(ciFailure = false, ciPending = false, ciSuccess = true, lastDeploy = null))
        assertEquals(RoomWeather.CLEAR, RoomLogic.weather(ciFailure = false, ciPending = false, ciSuccess = false, lastDeploy = null))

        assertTrue(RoomLogic.isNight(20))
        assertTrue(RoomLogic.isNight(23))
        assertTrue(RoomLogic.isNight(0))
        assertTrue(RoomLogic.isNight(6))
        assertFalse(RoomLogic.isNight(7))
        assertFalse(RoomLogic.isNight(19))
    }

    @Test fun plantStagesAndCodedClockTextMatchDesktop() {
        assertEquals(PlantStage.SEED, RoomLogic.plantStage(0))
        assertEquals(PlantStage.SPROUT, RoomLogic.plantStage(1))
        assertEquals(PlantStage.SPROUT, RoomLogic.plantStage(2))
        assertEquals(PlantStage.LEAFY, RoomLogic.plantStage(3))
        assertEquals(PlantStage.BLOOM, RoomLogic.plantStage(7))

        assertEquals("–", RoomLogic.codedClockText(null))
        assertEquals("0 min", RoomLogic.codedClockText(0))
        assertEquals("38 min", RoomLogic.codedClockText(38))
        assertEquals("2 h 04", RoomLogic.codedClockText(124))
    }

    @Test fun disconnectedOrUnpairedBuildShowsNoFabricatedNumbers() {
        val now = LocalDateTime.of(2026, 12, 4, 21, 0)
        val view = RoomLogic.build(
            mode = Mode.NONE,
            linkState = LinkState.DISCONNECTED,
            sessions = emptyList(),
            approvals = emptyList(),
            questions = emptyList(),
            services = emptyList(),
            decisions = emptyList(),
            telemetry = null,
            settings = UserSettings(roomEnabled = true),
            agentNameOf = { it },
            now = now,
        )
        assertFalse(view.connected)
        assertEquals(RoomSpot.BED, view.spot)
        assertEquals(BotState.SLEEPING, view.mochiState)
        assertTrue(view.night)
        assertEquals(RoomWeather.CLEAR, view.weather)
        assertNull(view.codedMinutes)
        assertNull(view.streakDays)
        assertEquals("–", view.deploysToday)
        assertTrue(view.frames.all { it == null })
        assertNull(view.doorRequest)
    }

    @Test fun connectedTelemetryAndHiddenToolSwitchesControlFramesAndDoorCard() {
        val now = LocalDateTime.of(2026, 12, 4, 14, 0)
        val ts = now.toInstant(ZoneOffset.UTC).toEpochMilli()
        val telemetry = RoomSnapshotMsg(
            minutes = 134,
            allowed = 4,
            denied = 1,
            streak = 7,
            weather = "rain",
            deploysToday = "2 / 2",
            connectedTools = setOf("stripe", "github"),
            frames = listOf(
                RoomFrameMsg("stripe", "$50", "Today", null),
                RoomFrameMsg("github", "★ 1.2k", "Stars", null),
            ),
        )
        val approval = ApprovalRequest("integration_claude", "a".repeat(64), "Bash", "npm test", ts)
        val settings = UserSettings(
            roomEnabled = true,
            roomHiddenTools = setOf("stripe"),
        )
        val view = RoomLogic.build(
            mode = Mode.PAIRED,
            linkState = LinkState.CONNECTED,
            sessions = listOf(SessionInfo("integration_claude", "Claude Code", BotState.APPROVAL, "Running", 1, 2, ts)),
            approvals = listOf(approval),
            questions = emptyList(),
            services = emptyList(),
            decisions = listOf(Decision("Claude Code", "Bash", "run", true, ts)),
            telemetry = telemetry,
            settings = settings,
            agentNameOf = { "Claude Code" },
            now = now,
            zone = ZoneOffset.UTC,
        )
        assertTrue(view.connected)
        assertEquals(RoomSpot.DOOR, view.spot)
        assertTrue(view.doorLit)
        assertEquals(PlantStage.BLOOM, view.plant)
        assertEquals(RoomWeather.RAIN, view.weather)
        assertEquals(134, view.codedMinutes)
        assertNotNull(view.doorRequest)
        assertEquals("Claude Code", view.doorRequest!!.asker)
        assertNull(view.frames[0]) // stripe hidden
        assertNotNull(view.frames[1]) // github visible
        assertEquals("★ 1.2k", view.frames[1]!!.value)
    }

    @Test fun fallbackServicesPopulateWallFramesEvenWithoutRoomTelemetry() {
        val now = LocalDateTime.of(2026, 12, 4, 12, 0)
        val services = listOf(
            ServiceCard("integration_vercel", "Vercel", "Failed", "Deployments", listOf(ServiceLine("web", "Failed · 2m"))),
        )
        val view = RoomLogic.build(
            mode = Mode.PAIRED,
            linkState = LinkState.CONNECTED,
            sessions = emptyList(),
            approvals = emptyList(),
            questions = emptyList(),
            services = services,
            decisions = emptyList(),
            telemetry = null,
            settings = UserSettings(roomEnabled = true),
            agentNameOf = { it },
            now = now,
        )
        assertEquals(RoomWeather.STORM, view.weather)
        assertNotNull(view.frames[2]) // Vercel frame
        assertEquals(FrameDot.RED, view.frames[2]!!.dot)
    }

    @Test fun roomPreferencesPersistCleanlyAcrossStoreLoad() {
        val map = HashMap<String, Any>()
        val store = object : KeyValueStore {
            override fun getBoolean(key: String, default: Boolean) = map[key] as? Boolean ?: default
            override fun getInt(key: String, default: Int) = map[key] as? Int ?: default
            override fun getFloat(key: String, default: Float) = map[key] as? Float ?: default
            override fun getString(key: String, default: String) = map[key] as? String ?: default
            override fun put(key: String, value: Any) { map[key] = value }
        }
        val d = UserSettings.load(store)
        assertFalse(d.roomEnabled)
        assertTrue(d.roomDoor)
        assertTrue(d.roomWeather)
        assertTrue(d.roomDayNight)
        assertTrue(d.roomHiddenTools.isEmpty())

        val next = d.copy(
            roomEnabled = true,
            roomDoor = false,
            roomWeather = false,
            roomDayNight = false,
            roomHiddenTools = setOf("stripe", "calcom"),
        )
        UserSettings.save(store, next)
        val reloaded = UserSettings.load(store)
        assertTrue(reloaded.roomEnabled)
        assertFalse(reloaded.roomDoor)
        assertFalse(reloaded.roomWeather)
        assertFalse(reloaded.roomDayNight)
        assertEquals(setOf("stripe", "calcom"), reloaded.roomHiddenTools)
    }
}
