package com.coucou.android.core

/**
 * How often Mochi is redrawn. On a 120 Hz phone a frame loop that draws on every frame draws 120 times a second, for every Mochi on
 * screen, which the eye cannot tell from 60 and the battery can (the Mac had the same problem: Mac 0.6.1). Frames closer together than
 * [MIN_STEP_S] are skipped: nothing is updated and nothing is redrawn, and the time since the last drawn frame is kept, so the motion
 * runs at the same speed. A 60 Hz and a 90 Hz screen are left as they are; 120 Hz and above are brought to 60 to 72 fps.
 */
object FramePolicy {
    /** About 95 Hz: below this gap (a 120 Hz screen's 8.3 ms) a frame is skipped. */
    const val MIN_STEP_S = 0.0105

    /** [sinceLastDrawnS] is the time since the last frame that was drawn (0 or less: none yet, so draw). */
    fun shouldDraw(sinceLastDrawnS: Double): Boolean = sinceLastDrawnS <= 0.0 || sinceLastDrawnS >= MIN_STEP_S
}
