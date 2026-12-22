package com.coucou.android.core

import com.coucou.android.link.SessionInfo
import com.coucou.android.mochi.BotState
import kotlin.math.abs
import kotlin.math.sign

/** Where Mochi is in his room. */
enum class RoomSpot { DOOR, DESK, BED }

/**
 * Mochi's room (Windows and Linux 0.7.0, Mac 0.6.2), the part the phone can know: he naps on the bed when nothing runs, sits at the
 * desk while an agent works, and runs to the door when one asks something. The rules are the computers' (`windows/src/core/room.ts`);
 * the phone has no CI, deploy or tool data, so it has no weather and no frames on the wall. Pure, so every rule is a unit test.
 */
object RoomLogic {
    private val BUSY = setOf(BotState.WORKING, BotState.THINKING, BotState.SEARCHING)

    /** An agent is at work. */
    fun busy(sessions: List<SessionInfo>): Boolean = sessions.any { it.state in BUSY }

    /** Something waits for the user: a request, a question, or an agent that says so. */
    fun waiting(sessions: List<SessionInfo>, approvals: Int, questions: Int): Boolean =
        approvals > 0 || questions > 0 || sessions.any { it.state == BotState.APPROVAL || it.state == BotState.QUESTION }

    /** A question rather than a permission waits (a permission request comes first, as on the computers' door). */
    fun isQuestion(sessions: List<SessionInfo>, approvals: Int, questions: Int): Boolean =
        approvals == 0 && (questions > 0 || sessions.any { it.state == BotState.QUESTION })

    /** The door first (someone waits for you), then the desk, then the bed. */
    fun spot(waiting: Boolean, busy: Boolean, useDoor: Boolean = true): RoomSpot = when {
        waiting && useDoor -> RoomSpot.DOOR
        waiting || busy -> RoomSpot.DESK
        else -> RoomSpot.BED
    }

    /** The face Mochi makes where he stands. [focus] is the state of the agent on Home's hero. */
    fun face(spot: RoomSpot, focus: BotState?, question: Boolean): BotState = when (spot) {
        RoomSpot.DOOR -> if (question) BotState.QUESTION else BotState.APPROVAL
        RoomSpot.BED -> BotState.SLEEPING
        RoomSpot.DESK -> when (focus) {
            BotState.WORKING, BotState.THINKING, BotState.SEARCHING, BotState.APPROVAL, BotState.QUESTION -> focus
            else -> BotState.WORKING
        }
    }

    /** Night from 20:00 to 6:59, as on the computers. */
    fun isNight(hour: Int): Boolean = hour >= 20 || hour < 7
}

/** Where things stand in the room, as fractions of its width (x) and of its height (y). The room is [ASPECT] wide for its height. */
object RoomLayout {
    /** Width over height. */
    const val ASPECT = 1.62f

    /** Mochi's width, as a fraction of the room's width. */
    const val MOCHI = 0.2f

    fun feetX(spot: RoomSpot): Float = when (spot) {
        RoomSpot.BED -> 0.17f
        RoomSpot.DESK -> 0.655f
        RoomSpot.DOOR -> 0.82f
    }

    private fun feetY(spot: RoomSpot): Float = when (spot) {
        RoomSpot.BED -> 0.64f
        RoomSpot.DESK -> 0.66f
        RoomSpot.DOOR -> 0.85f
    }

    /** Where his feet are when he is at [x]: a straight walk between the three spots, so he never floats or sinks on the way. */
    fun feetY(x: Float): Float {
        val spots = listOf(RoomSpot.BED, RoomSpot.DESK, RoomSpot.DOOR)
        if (x <= feetX(spots.first())) return feetY(spots.first())
        for (i in 0 until spots.size - 1) {
            val a = spots[i]
            val b = spots[i + 1]
            if (x <= feetX(b)) {
                val t = (x - feetX(a)) / (feetX(b) - feetX(a))
                return feetY(a) + (feetY(b) - feetY(a)) * t
            }
        }
        return feetY(spots.last())
    }
}

/** How Mochi walks from one spot to the next: a straight line at a steady pace, quicker to the door (he runs). */
object RoomWalk {
    /** Room widths per second. */
    const val WALK = 0.35f
    const val RUN = 0.8f
    private const val ARRIVED = 0.002f

    fun speed(to: RoomSpot): Float = if (to == RoomSpot.DOOR) RUN else WALK

    fun arrived(x: Float, target: Float): Boolean = abs(target - x) <= ARRIVED

    /** One step of [dtS] seconds towards [target]; it stops on the spot and never overshoots. */
    fun step(x: Float, target: Float, dtS: Double, speed: Float): Float {
        val move = speed * dtS.toFloat()
        val gap = target - x
        return if (abs(gap) <= move) target else x + gap.sign * move
    }
}

/** The room's colours, as plain 0xAARRGGBB numbers (the scene draws with them; a test checks night is darker). Night shades every one. */
object RoomPalette {
    const val WALL_TOP = 0xFFEFE9F7
    const val WALL_BOTTOM = 0xFFDDD5EE
    const val FLOOR = 0xFFC9A57E
    const val BASEBOARD = 0xFFB08A63
    const val WINDOW_FRAME = 0xFFF7F5FB
    const val SKY_DAY_TOP = 0xFF8EC9FF
    const val SKY_DAY_BOTTOM = 0xFFD6EEFF
    const val SKY_NIGHT_TOP = 0xFF121A44
    const val SKY_NIGHT_BOTTOM = 0xFF2E3B7A
    const val SUN = 0xFFFFD66B
    const val MOON = 0xFFF3F0D2
    const val STAR = 0xFFFFFFFF
    const val CLOUD = 0xFFFFFFFF
    const val BED_FRAME = 0xFF8B5E3C
    const val MATTRESS = 0xFFF4F1FA
    const val PILLOW = 0xFFFFFFFF
    const val BLANKET = 0xFF7C8CF2
    const val DESK = 0xFFA9784F
    const val DESK_DARK = 0xFF8A5E3B
    const val MONITOR = 0xFF2B2D36
    const val SCREEN_OFF = 0xFF1B1D24
    const val DOOR = 0xFF6F4E37
    const val DOOR_FRAME = 0xFF4F3626
    const val KNOB = 0xFFE4C06A
    const val POT = 0xFFC1664A
    const val LEAF = 0xFF4FAE6B
    const val LAMP = 0xFFFFD98A

    private const val NIGHT = 0xFF101028
    private const val NIGHT_MIX = 0.55

    /** The colour as seen at night: mixed toward a deep blue, alpha kept. Day colours come back unchanged. */
    fun shade(argb: Long, night: Boolean): Long {
        if (!night) return argb
        fun mix(shift: Int): Long {
            val a = ((argb shr shift) and 0xFF).toDouble()
            val b = ((NIGHT shr shift) and 0xFF).toDouble()
            return Math.round(a + (b - a) * NIGHT_MIX)
        }
        return (argb and 0xFF000000) or (mix(16) shl 16) or (mix(8) shl 8) or mix(0)
    }
}
