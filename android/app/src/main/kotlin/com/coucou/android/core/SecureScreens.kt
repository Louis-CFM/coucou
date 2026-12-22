package com.coucou.android.core

/**
 * Which screens hide from screenshots, screen recording and the recent-apps card (FLAG_SECURE): the ones that show the
 * pairing code or link, the chat with the user's AI, the search of the computer's memory, and a request for permission or a question from an agent.
 * Pure, so the list is a unit test; MainActivity sets or clears the flag from it as the screen changes.
 */
object SecureScreens {
    fun needed(
        screen: Screen,
        /** Not paired yet: Home is the pairing screen (link, scan, paste). */
        pairing: Boolean,
        approvalSheetShown: Boolean,
        questionSheetShown: Boolean,
        /** "Pair with this computer?" after a scan or a link. */
        pairConfirmShown: Boolean,
        /** "New Claude Code session": the project names and what the user is writing for Claude. */
        launchSheetShown: Boolean = false,
    ): Boolean = screen == Screen.CHAT || screen == Screen.SCAN || screen == Screen.MEMORY || (screen == Screen.HOME && pairing) ||
        approvalSheetShown || questionSheetShown || pairConfirmShown || launchSheetShown
}
