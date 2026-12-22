package com.coucou.android.core

/**
 * The agents a task can be started with from the phone, as on the iPhone (`PhoneAgents.swift`): the wire ids, the names the user knows
 * and the pill each takes its colour from. Names are product names and are not translated. Claude Code is the default and is never
 * written on the wire: a `launch` with no `agent` starts Claude Code, as it always did.
 */
enum class PhoneAgent(val id: String, val displayName: String, val pillId: String) {
    CLAUDE("claude", "Claude Code", "integration_claude"),
    CODEX("codex", "Codex", "agent_codex"),
    CURSOR("cursor", "Cursor Agent", "agent_cursor"),
    ANTIGRAVITY("antigravity", "Antigravity", "agent_antigravity");

    companion object {
        fun byId(id: String?): PhoneAgent? = entries.firstOrNull { it.id == id }

        /** The ids a computer listed, kept in the app's order, unknown ones dropped, each once. */
        fun known(ids: List<String>): List<PhoneAgent> = entries.filter { it.id in ids }

        /**
         * The value of the `agent` field of a `launch`: null (field omitted) for Claude Code and whenever the computer did not offer the
         * picker; the agent's id otherwise. An agent the computer did not list is never sent: the answer is [Choice.Refused].
         */
        fun wire(offered: Boolean, available: List<PhoneAgent>, chosen: PhoneAgent): Choice = when {
            chosen == CLAUDE -> Choice.Send(null)
            !offered || chosen !in available -> Choice.Refused
            else -> Choice.Send(chosen.id)
        }
    }

    sealed interface Choice {
        data class Send(val agent: String?) : Choice
        data object Refused : Choice
    }
}
