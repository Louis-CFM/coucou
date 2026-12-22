package com.coucou.android

import com.coucou.android.core.KeyValueStore
import com.coucou.android.core.RoomLayout
import com.coucou.android.core.RoomLogic
import com.coucou.android.core.RoomPalette
import com.coucou.android.core.RoomSpot
import com.coucou.android.core.RoomWalk
import com.coucou.android.core.UserSettings
import com.coucou.android.link.SessionInfo
import com.coucou.android.mochi.BotState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class RoomLogicTest {
    private fun s(st: BotState) = SessionInfo("a", "", st, "", 0, 0, 0L)

    @Test fun mochiNapsWhenNothingRunsWorksAtTheDeskAndRunsToTheDoor() {
        assertEquals(RoomSpot.BED, RoomLogic.spot(waiting = false, busy = false))
        assertEquals(RoomSpot.DESK, RoomLogic.spot(waiting = false, busy = true))
        assertEquals(RoomSpot.DOOR, RoomLogic.spot(waiting = true, busy = true))
        assertEquals(RoomSpot.DOOR, RoomLogic.spot(waiting = true, busy = false))
    }

    @Test fun withoutTheDoorWaitingStillMeansTheDesk() {
        assertEquals(RoomSpot.DESK, RoomLogic.spot(waiting = true, busy = false, useDoor = false))
    }

    @Test fun busyMeansWorkingThinkingOrSearchingOnly() {
        for (st in listOf(BotState.WORKING, BotState.THINKING, BotState.SEARCHING)) assertTrue("$st", RoomLogic.busy(listOf(s(st))))
        for (st in listOf(BotState.IDLE, BotState.FINISHED, BotState.ERROR, BotState.SLEEPING, BotState.RATELIMIT, BotState.APPROVAL)) assertFalse("$st", RoomLogic.busy(listOf(s(st))))
        assertFalse(RoomLogic.busy(emptyList()))
    }

    @Test fun waitingIsARequestAQuestionOrAnAgentThatSaysSo() {
        assertFalse(RoomLogic.waiting(listOf(s(BotState.WORKING)), 0, 0))
        assertTrue(RoomLogic.waiting(emptyList(), 1, 0))
        assertTrue(RoomLogic.waiting(emptyList(), 0, 1))
        assertTrue(RoomLogic.waiting(listOf(s(BotState.APPROVAL)), 0, 0))
        assertTrue(RoomLogic.waiting(listOf(s(BotState.QUESTION)), 0, 0))
    }

    @Test fun aRequestComesBeforeAQuestion() {
        assertFalse(RoomLogic.isQuestion(listOf(s(BotState.QUESTION)), approvals = 1, questions = 1))
        assertTrue(RoomLogic.isQuestion(listOf(s(BotState.QUESTION)), approvals = 0, questions = 0))
        assertTrue(RoomLogic.isQuestion(emptyList(), approvals = 0, questions = 1))
    }

    @Test fun faceFollowsWhereHeStands() {
        assertEquals(BotState.SLEEPING, RoomLogic.face(RoomSpot.BED, BotState.WORKING, false))
        assertEquals(BotState.APPROVAL, RoomLogic.face(RoomSpot.DOOR, null, false))
        assertEquals(BotState.QUESTION, RoomLogic.face(RoomSpot.DOOR, null, true))
        assertEquals(BotState.THINKING, RoomLogic.face(RoomSpot.DESK, BotState.THINKING, false))
        // At the desk with an agent that is not at work (just finished, say): he still works.
        assertEquals(BotState.WORKING, RoomLogic.face(RoomSpot.DESK, BotState.FINISHED, false))
        assertEquals(BotState.WORKING, RoomLogic.face(RoomSpot.DESK, null, false))
    }

    @Test fun nightRunsFrom2000To0659() {
        assertFalse(RoomLogic.isNight(19))
        assertTrue(RoomLogic.isNight(20))
        assertTrue(RoomLogic.isNight(0))
        assertTrue(RoomLogic.isNight(6))
        assertFalse(RoomLogic.isNight(7))
    }

    @Test fun theSpotsAreLeftToRightAndInsideTheRoom() {
        val xs = listOf(RoomSpot.BED, RoomSpot.DESK, RoomSpot.DOOR).map { RoomLayout.feetX(it) }
        assertEquals(xs.sorted(), xs)
        for (x in xs) assertTrue(x - RoomLayout.MOCHI / 2 >= 0f && x + RoomLayout.MOCHI / 2 <= 1f)
    }

    @Test fun hisFeetStayOnAStraightWalkBetweenTheSpots() {
        assertEquals(0.64f, RoomLayout.feetY(RoomLayout.feetX(RoomSpot.BED)), 1e-5f)
        assertEquals(0.85f, RoomLayout.feetY(RoomLayout.feetX(RoomSpot.DOOR)), 1e-5f)
        // Before the bed and past the door he stays at their height.
        assertEquals(0.64f, RoomLayout.feetY(0f), 1e-5f)
        assertEquals(0.85f, RoomLayout.feetY(1f), 1e-5f)
        var last = RoomLayout.feetY(0.17f)
        var x = 0.17f
        while (x < 0.82f) { x += 0.01f; val y = RoomLayout.feetY(x); assertTrue("y never goes up on the way to the door", y >= last - 1e-5f); last = y }
    }

    @Test fun heWalksAtASteadyPaceAndStopsOnTheSpot() {
        var x = RoomLayout.feetX(RoomSpot.BED)
        val target = RoomLayout.feetX(RoomSpot.DESK)
        var steps = 0
        while (!RoomWalk.arrived(x, target)) { x = RoomWalk.step(x, target, 1.0 / 60, RoomWalk.speed(RoomSpot.DESK)); steps++; assertTrue(steps < 600) }
        assertEquals(target, x, 0.002f)
        assertEquals("a step towards where he is does nothing", target, RoomWalk.step(target, target, 1.0, RoomWalk.WALK), 0f)
        // He walks back too, and never overshoots even with a long frame.
        assertEquals(0.3f, RoomWalk.step(0.5f, 0.3f, 10.0, RoomWalk.WALK), 0f)
    }

    @Test fun heRunsToTheDoor() {
        assertTrue(RoomWalk.speed(RoomSpot.DOOR) > RoomWalk.speed(RoomSpot.DESK))
        assertEquals(RoomWalk.WALK, RoomWalk.speed(RoomSpot.BED), 0f)
    }

    @Test fun nightIsDarkerThanDayAndDayIsUnchanged() {
        fun lum(c: Long) = ((c shr 16) and 0xFF) + ((c shr 8) and 0xFF) + (c and 0xFF)
        for (c in listOf(RoomPalette.WALL_TOP, RoomPalette.FLOOR, RoomPalette.DOOR, RoomPalette.BLANKET, RoomPalette.DESK)) {
            assertEquals(c, RoomPalette.shade(c, night = false))
            assertTrue(lum(RoomPalette.shade(c, true)) < lum(c))
            assertEquals("alpha is kept", 0xFFL, (RoomPalette.shade(c, true) shr 24) and 0xFF)
        }
    }

    @Test fun theRoomIsOffByDefaultAndTheSwitchIsSaved() {
        val m = HashMap<String, Any>()
        val store = object : KeyValueStore {
            override fun getBoolean(key: String, default: Boolean) = m[key] as? Boolean ?: default
            override fun getInt(key: String, default: Int) = m[key] as? Int ?: default
            override fun getFloat(key: String, default: Float) = m[key] as? Float ?: default
            override fun getString(key: String, default: String) = m[key] as? String ?: default
            override fun put(key: String, value: Any) { m[key] = value }
        }
        assertFalse(UserSettings().room)
        UserSettings.save(store, UserSettings(room = true))
        assertTrue(UserSettings.load(store).room)
    }

    @Test fun theRoomIsDrawnInCodeWithNoPicturesAndNoNetwork() {
        val dir = File("src/main/kotlin/com/coucou/android")
        for (name in listOf("core/RoomLogic.kt", "ui/RoomPanel.kt", "ui/RoomHome.kt")) {
            val src = File(dir, name).readText()
            assertFalse("$name uses a picture", Regex("""painterResource|imageResource|ImageBitmap|BitmapFactory|drawable""").containsMatchIn(src))
            assertFalse("$name opens a connection", Regex("""java\.net|okhttp|HttpURLConnection|WebSocket""").containsMatchIn(src))
        }
        val panel = File(dir, "ui/RoomPanel.kt").readText()
        assertTrue("the walk runs only while the app is on screen", panel.contains("repeatOnLifecycle(Lifecycle.State.STARTED)"))
        assertTrue("and not at all when motion is reduced", panel.contains("reducedMotion()") && panel.contains("if (reduced)"))
    }

    @Test fun homeShowsTheRoomOnlyWhenTheSwitchIsOn() {
        val main = File("src/main/kotlin/com/coucou/android/MainActivity.kt").readText()
        assertTrue(main.contains("if (model.settings.room) item"))
    }
}
