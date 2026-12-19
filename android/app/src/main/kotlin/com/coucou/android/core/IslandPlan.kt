package com.coucou.android.core

import com.coucou.android.link.ApprovalRequest
import com.coucou.android.link.SessionInfo
import com.coucou.android.mochi.BotState

/**
 * Which session the island is about, and whether it may show at all. Pure: the same inputs always
 * give the same answer, so every rule is unit-tested.
 */
object IslandPlan {
    /** The switch, the system permission and Coucou not being on screen. */
    fun allowed(overlayOn: Boolean, permitted: Boolean, appInForeground: Boolean) =
        OverlayPolicy.shouldShow(overlayOn, permitted, appInForeground)

    /** What stays in the notification shade when the user swipes the island up: it goes there instead of vanishing. */
    enum class Shade { STATUS_NOTE, REQUEST_NOTE, ONGOING, NONE }

    /**
     * A finished, failed, rate-limited or asked-a-question island becomes a quiet notice; a request keeps its
     * (quiet) request notification, with Deny and Allow; an agent at work is already in the ongoing notification.
     */
    fun shadeFor(kind: IslandSpec.Kind): Shade = when (kind) {
        IslandSpec.Kind.FINISHED, IslandSpec.Kind.ERROR, IslandSpec.Kind.RATELIMIT, IslandSpec.Kind.QUESTION -> Shade.STATUS_NOTE
        IslandSpec.Kind.APPROVAL -> Shade.REQUEST_NOTE
        IslandSpec.Kind.WORKING -> Shade.ONGOING
        // The year's recap leaves nothing behind: closing it is the point (it is shown once).
        IslandSpec.Kind.RECAP -> Shade.NONE
    }

    private val WORKING = setOf(BotState.WORKING, BotState.THINKING, BotState.SEARCHING)

    /**
     * What is going on right now: a permission request (its text is the kind of action, never the command), a question, or an agent at work. Null when
     * the island may not show or nothing needs it. [approvals] come first; [name] gives the agent's name.
     */
    fun active(
        sessions: List<SessionInfo>,
        approvals: List<ApprovalRequest>,
        allowed: Boolean,
        name: (String) -> String,
        /** The year's recap, shown only when nothing else needs the island. */
        recap: IslandSpec? = null,
    ): IslandSpec? {
        if (!allowed) return null
        approvals.firstOrNull()?.let {
            return IslandSpec(IslandSpec.Kind.APPROVAL, it.pillId, name(it.pillId), BotState.APPROVAL, ToolLabels.action(it.tool), it.fingerprint, ApprovalSheetPlan.canAllowHere(it))
        }
        val question = sessions.firstOrNull { it.state == BotState.QUESTION }
        if (question != null) return spec(IslandSpec.Kind.QUESTION, question, name)
        val working = sessions.firstOrNull { it.state in WORKING }
        if (working != null) return spec(IslandSpec.Kind.WORKING, working, name)
        return recap
    }

    /**
     * A finished, failed or rate-limited agent: only on a change into that state (never the first
     * picture after connecting), only if the user wants those notices, and not during quiet hours.
     * The same rule as [StatusPolicy.announce]: the pill part.
     */
    fun flash(
        previous: BotState?,
        session: SessionInfo,
        settings: UserSettings,
        minuteOfDay: Int,
        allowed: Boolean,
        name: (String) -> String,
    ): IslandSpec? {
        if (!allowed) return null
        val kind = when (session.state) {
            BotState.FINISHED -> IslandSpec.Kind.FINISHED
            BotState.ERROR -> IslandSpec.Kind.ERROR
            BotState.RATELIMIT -> IslandSpec.Kind.RATELIMIT
            else -> return null
        }
        val a = StatusPolicy.announce(previous, session.state, settings, minuteOfDay, appInForeground = false, pillId = session.pillId)
        if (!a.pill) return null
        return spec(kind, session, name)
    }

    private fun spec(kind: IslandSpec.Kind, s: SessionInfo, name: (String) -> String) =
        IslandSpec(kind, s.pillId, name(s.pillId), s.state, ToolLabels.label(s.statusText))
}
