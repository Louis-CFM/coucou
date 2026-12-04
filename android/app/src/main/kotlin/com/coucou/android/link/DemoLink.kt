package com.coucou.android.link

import com.coucou.android.mochi.BotState

/**
 * Offline demo of the desktop link: a few fake sessions and one approval, so the app can be
 * tried (and tested) without a desktop. It never opens a socket, and a "decision" made here
 * only changes the demo; nothing is sent anywhere.
 */
class DemoLink(
    private val listener: LinkListener,
    private val clockMs: () -> Long = System::currentTimeMillis,
    /** Pause between script steps; tests pass 0 and call [step] themselves. */
    private val stepDelayMs: Long = 2_500,
    private val autoRun: Boolean = true,
) : DesktopLink {
    override val approvals = ApprovalBook(clockMs)

    @Volatile private var running = false
    @Volatile private var thread: Thread? = null
    private var cursor = 0

    companion object {
        const val SESSION_ID = "demo_session"
        const val TOOL = "Bash"
        const val COMMAND = "npm run build"
        val FINGERPRINT: String = Fingerprint.of("integration_claude", SESSION_ID, TOOL, COMMAND, "demo")
        const val STEPS = 8
    }

    private fun session(pill: String, agent: String, state: BotState, text: String, i: Int, n: Int) =
        SessionInfo(pill, agent, state, text, i, n, clockMs())

    @Synchronized override fun start() {
        if (running) return
        running = true
        listener.onState(LinkState.CONNECTED)
        listener.onWelcome("Demo", "demo")
        listener.onCaps(setOf(Protocol.CAP_VOICE, Protocol.CAP_DETAILS, Protocol.CAP_CHAT, Protocol.CAP_PREFS, Protocol.CAP_ROOM))
        listener.onPrefs(demoOutfit)
        pushDemoRoom(0)
        listener.onVoiceProviders(
            active = "claude",
            providers = listOf(
                com.coucou.android.core.VoiceProviderStatus("local", "Local AI", true, "ready", "qwen3:8b", false),
                com.coucou.android.core.VoiceProviderStatus("claude", "Claude", true, "ready", "claude-sonnet-4-5", true),
                com.coucou.android.core.VoiceProviderStatus("codex", "Codex", true, "ready", "codex-cli", true),
            ),
            executionMode = demoMode,
            fullPcEnabled = demoFullPcEnabled,
            fullPcDuration = "session",
        )
        if (autoRun) thread = Thread({
            try {
                while (running) { step(); Thread.sleep(stepDelayMs) }
            } catch (_: InterruptedException) { }
        }, "coucou-demo").apply { isDaemon = true; start() }
    }

    @Synchronized override fun stop() {
        running = false
        thread?.interrupt()
        thread = null
        approvals.clear()
        listener.onState(LinkState.DISCONNECTED)
    }

    /** Advances the script by one step; loops forever. Public so tests can drive it. */
    @Synchronized fun step() {
        when (cursor % STEPS) {
            0 -> listener.onSessions(listOf(session("integration_claude", "Claude Code", BotState.THINKING, "Reading the project", 1, 6)))
            1 -> listener.onSessions(listOf(
                session("integration_claude", "Claude Code", BotState.WORKING, "Editing files", 2, 6),
                session("agent_codex", "Codex", BotState.SEARCHING, "Searching the code", 1, 4),
            ))
            2 -> {
                val r = ApprovalRequest("integration_claude", FINGERPRINT, TOOL, COMMAND, clockMs())
                approvals.add(r)
                listener.onSessions(listOf(
                    session("integration_claude", "Claude Code", BotState.APPROVAL, "Waiting for your approval", 3, 6),
                    session("agent_codex", "Codex", BotState.WORKING, "Running tests", 2, 4),
                ))
                listener.onApproval(r)
            }
            3 -> listener.onSessions(listOf(
                session("integration_claude", "Claude Code", BotState.WORKING, "Building", 4, 6),
                session("agent_codex", "Codex", BotState.QUESTION, "Which branch?", 3, 4),
            ))
            4 -> listener.onSessions(listOf(
                session("integration_claude", "Claude Code", BotState.FINISHED, "Done", 6, 6),
                session("agent_codex", "Codex", BotState.ERROR, "Tests failed", 3, 4),
            ))
            5 -> listener.onSessions(listOf(session("agent_codex", "Codex", BotState.RATELIMIT, "Rate limited", 3, 4)))
            6 -> listener.onSessions(listOf(session("agent_gemini", "Gemini CLI", BotState.SLEEPING, "Idle", 0, 0)))
            else -> {
                if (approvals.resolve(FINGERPRINT) != null) listener.onApprovalResolved(FINGERPRINT)
                listener.onSessions(emptyList())
            }
        }
        cursor++
        pushDemoRoom(cursor % STEPS)
    }

    private var demoOutfit = "auto"

    override fun setOutfit(outfit: String): Boolean {
        if (!com.coucou.android.mochi.outfit.Wardrobe.isProtocolValid(outfit)) return false
        demoOutfit = outfit
        listener.onPrefs(outfit)
        return true
    }

    private fun pushDemoRoom(stepIdx: Int) {
        val weather = when (stepIdx) {
            4, 5 -> "rain"
            2 -> "cloudy"
            else -> "sun"
        }
        listener.onRoom(
            RoomSnapshotMsg(
                minutes = 84,
                allowed = 5,
                denied = 1,
                streak = 4,
                weather = weather,
                deploysToday = "2 / 2",
                connectedTools = setOf("stripe", "github", "vercel"),
                frames = listOf(
                    RoomFrameMsg("stripe", "\$140", "Today", null),
                    RoomFrameMsg("github", "★ 1.2k", "Stars", null),
                    RoomFrameMsg("vercel", if (stepIdx == 5) "Failed" else "Ready", "coucou-web", if (stepIdx == 5) "red" else "green"),
                ),
            ),
        )
    }

    override fun decide(fingerprint: String, allow: Boolean): Boolean {
        val r = approvals.claim(fingerprint) ?: return false
        listener.onApprovalResolved(r.fingerprint)
        return true
    }

    private var demoProvider = "claude"
    private var demoMode = "action"
    private var demoFullPcEnabled = false

    override fun voiceProviders(): Boolean {
        listener.onVoiceProviders(
            active = demoProvider,
            providers = listOf(
                com.coucou.android.core.VoiceProviderStatus("local", "Local AI", true, "ready", "qwen3:8b", false),
                com.coucou.android.core.VoiceProviderStatus("claude", "Claude", true, "ready", "claude-sonnet-4-5", true),
                com.coucou.android.core.VoiceProviderStatus("codex", "Codex", true, "ready", "codex-cli", true),
            ),
            executionMode = demoMode,
            fullPcEnabled = demoFullPcEnabled,
            fullPcDuration = "session",
        )
        return true
    }

    override fun voiceSetProvider(provider: String): Boolean {
        demoProvider = provider
        return voiceProviders()
    }

    override fun voiceSetMode(mode: String): Boolean {
        demoMode = mode
        return voiceProviders()
    }

    override fun voiceSetFullPcAccess(enabled: Boolean, durationMode: String): Boolean {
        demoFullPcEnabled = enabled
        return voiceProviders()
    }

    override fun voiceRun(id: String, text: String, provider: String?, speakReply: Boolean, mode: String?): Boolean {
        val active = provider ?: demoProvider
        val activeMode = mode ?: demoMode
        val promptPreview = if (text.contains("prompt", ignoreCase = true) || text.contains("antigravity", ignoreCase = true)) {
            "Implement the requested changes with modular helpers, strict types, and passing unit tests."
        } else {
            null
        }
        listener.onVoiceTaskUpdate(
            ServerMsg.VoiceTaskUpdate(
                id = id,
                provider = active,
                mode = activeMode,
                state = "completed",
                acted = true,
                spokenText = "Demo mode: verified execution preview for your request.",
                displayText = "Executed in Demo preview using $active ($activeMode).",
                generatedPrompt = promptPreview,
                steps = listOf("completed · Analyzed instruction", "completed · Verified target outcome"),
                planSteps = listOf(
                    com.coucou.android.core.PlanStepItem("s1", "Analyze instruction", "core", "completed"),
                    com.coucou.android.core.PlanStepItem("s2", "Verify target outcome", "core", "completed"),
                ),
            ),
        )
        return true
    }
}
