package com.coucou.android.ui

import android.os.SystemClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.res.stringResource
import com.coucou.android.R
import com.coucou.android.app.AppModel
import com.coucou.android.core.HomePanel
import com.coucou.android.core.RoomLogic
import com.coucou.android.core.RoomSpot
import java.time.LocalTime

/**
 * Home's room card (Settings > Display > Mochi's room, off by default): reads what the phone already knows (the sessions, the requests and
 * the questions waiting) and hands the room the spot, the face and the night. A tap on the room answers what waits at the door: a
 * request opens its sheet, an answerable question opens its sheet. It asks nothing of the computer and sends nothing.
 */
@Composable
internal fun RoomHome(model: AppModel, onApprove: () -> Unit, onQuestion: (String) -> Unit) {
    val clock = remember { { SystemClock.elapsedRealtimeNanos() / 1e6 } }
    val sessions = model.sessions
    val approvals = model.approvals.size
    val questions = model.questions.size
    val waiting = RoomLogic.waiting(sessions, approvals, questions)
    val spot = RoomLogic.spot(waiting, RoomLogic.busy(sessions))
    val question = RoomLogic.isQuestion(sessions, approvals, questions)
    val focus = HomePanel.focus(sessions, null)?.state
    val face = RoomLogic.face(spot, focus, question)
    val description = stringResource(
        when (spot) {
            RoomSpot.BED -> R.string.room_bed
            RoomSpot.DESK -> R.string.room_desk
            RoomSpot.DOOR -> R.string.room_door
        },
    )
    val answerable: (() -> Unit)? = when {
        spot != RoomSpot.DOOR -> null
        approvals > 0 -> onApprove
        questions > 0 -> ({ model.questions.firstOrNull()?.let { onQuestion(it.pillId) }; Unit })
        else -> null
    }
    RoomPanel(
        spot = spot, face = face, night = RoomLogic.isNight(LocalTime.now().hour), worn = model.wear(), clock = clock, sound = model.sounds,
        description = description, onDoor = answerable, onDoorLabel = stringResource(R.string.room_open_request),
    )
}
