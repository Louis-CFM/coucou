package com.coucou.android.link

import com.coucou.android.core.HomeText
import com.coucou.android.core.VoicePhase
import com.coucou.android.core.VoiceProviderId
import com.coucou.android.core.VoiceProviderStatus
import com.coucou.android.core.VoiceTaskItem
import com.coucou.android.core.VoiceTranscriptFilter
import com.coucou.android.mochi.BotState
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolVoiceTest {
    @Test fun encodesVoiceClientMessages() {
        assertEquals("voiceProviders", JSONObject(Wire.encode(ClientMsg.VoiceProviders)).getString("type"))

        val set = JSONObject(Wire.encode(ClientMsg.VoiceSetProvider("claude")))
        assertEquals("voiceSetProvider", set.getString("type"))
        assertEquals("claude", set.getString("provider"))

        val run = JSONObject(Wire.encode(ClientMsg.VoiceRun("v-1", "Open VS Code", "codex", true)))
        assertEquals("voiceRun", run.getString("type"))
        assertEquals("v-1", run.getString("id"))
        assertEquals("Open VS Code", run.getString("text"))
        assertEquals("codex", run.getString("provider"))
        assertTrue(run.getBoolean("speakReply"))

        val cancel = JSONObject(Wire.encode(ClientMsg.VoiceCancel("v-1")))
        assertEquals("voiceCancel", cancel.getString("type"))
        assertEquals("v-1", cancel.getString("id"))

        val mode = JSONObject(Wire.encode(ClientMsg.VoiceSetMode("autonomous")))
        assertEquals("voiceSetMode", mode.getString("type"))
        assertEquals("autonomous", mode.getString("mode"))

        val stop = JSONObject(Wire.encode(ClientMsg.VoiceEmergencyStop("v-1")))
        assertEquals("voiceEmergencyStop", stop.getString("type"))
        assertEquals("v-1", stop.getString("id"))

        assertEquals("voiceSync", JSONObject(Wire.encode(ClientMsg.VoiceSync)).getString("type"))
        assertEquals("voiceTranscribeStart", JSONObject(Wire.encode(ClientMsg.VoiceTranscribeStart("tr-1"))).getString("type"))
        val chunk = JSONObject(Wire.encode(ClientMsg.VoiceTranscribeChunk("tr-1", "UklGRg==")))
        assertEquals("voiceTranscribeChunk", chunk.getString("type"))
        assertEquals("UklGRg==", chunk.getString("data"))
    }

    @Test fun decodesVoiceProvidersAndSanitizesUnknownEntries() {
        val raw = """
            {
              "type": "voiceProviders",
              "active": "codex",
              "providers": [
                {"id": "local", "label": "Local AI", "ready": true, "state": "Ready · Ollama", "model": "qwen3:8b", "isCloud": false},
                {"id": "claude", "label": "Claude", "ready": true, "state": "Ready", "model": "claude-sonnet-4-5", "isCloud": true},
                {"id": "bogus", "label": "Ignored", "ready": true, "state": "x"}
              ]
            }
        """.trimIndent()
        val msg = Wire.decodeServer(raw) as ServerMsg.VoiceProviders
        assertEquals("codex", msg.active)
        assertEquals(2, msg.providers.size)
        assertEquals("local", msg.providers[0].id)
        assertEquals("qwen3:8b", msg.providers[0].model)
        assertFalse(msg.providers[0].isCloud)
        assertTrue(msg.providers[1].isCloud)
    }

    @Test fun decodesVoiceTaskUpdateAndSanitizesFileNames() {
        val raw = """
            {
              "type": "voiceTaskUpdate",
              "id": "v-42",
              "provider": "claude",
              "state": "completed",
              "stepText": "Verified component edit",
              "acted": true,
              "spokenText": "Updated App.tsx and verified build.",
              "displayText": "Updated App.tsx",
              "generatedPrompt": "Polish spacing and contrast across Home and Settings.",
              "filesModified": ["C:\\repo\\src\\App.tsx", "../secret.txt", "README.md"],
              "steps": ["Open editor", "Edit App.tsx"]
            }
        """.trimIndent()
        val update = Wire.decodeServer(raw) as ServerMsg.VoiceTaskUpdate
        assertEquals("v-42", update.id)
        assertEquals("claude", update.provider)
        assertEquals("completed", update.state)
        assertTrue(update.acted)
        assertEquals("Updated App.tsx and verified build.", update.spokenText)
        assertTrue(update.generatedPrompt!!.contains("Polish spacing"))
        assertTrue(update.filesModified.none { it.contains("..") })
        assertEquals(listOf("Open editor", "Edit App.tsx"), update.steps)
    }

    @Test fun rejectsInvalidVoiceProviderAndCleanTranscripts() {
        assertEquals(VoiceProviderId.LOCAL, VoiceProviderId.parse("unknown"))
        assertEquals(VoiceProviderId.CLAUDE, VoiceProviderId.parse("Claude"))
        assertEquals(VoiceProviderId.CODEX, VoiceProviderId.parse("codex"))

        assertNull(VoiceTranscriptFilter.clean("   \n\t "))
        assertEquals("Open Chrome and run tests", VoiceTranscriptFilter.clean("  Open Chrome \n  and   run tests "))
        assertEquals(VoiceTranscriptFilter.MAX_CHARS, VoiceTranscriptFilter.clean("a".repeat(6000))!!.length)

        assertEquals(VoicePhase.THINKING, VoicePhase.fromDesktopState("planning"))
        assertEquals(VoicePhase.EXECUTING, VoicePhase.fromDesktopState("executing"))
        assertEquals(VoicePhase.COMPLETED, VoicePhase.fromDesktopState("completed"))
        assertEquals(VoicePhase.CANCELLED, VoicePhase.fromDesktopState("cancelled"))
        assertEquals(VoicePhase.FAILED, VoicePhase.fromDesktopState("failed"))
    }

    @Test fun demoLinkSwitchesProviderAndSimulatesRemoteVoiceExecution() {
        val providersSeen = mutableListOf<Pair<String, List<VoiceProviderStatus>>>()
        val updates = mutableListOf<ServerMsg.VoiceTaskUpdate>()
        val demo = DemoLink(object : LinkListener {
            override fun onVoiceProviders(active: String, providers: List<VoiceProviderStatus>) {
                providersSeen.add(active to providers)
            }
            override fun onVoiceTaskUpdate(update: ServerMsg.VoiceTaskUpdate) {
                updates.add(update)
            }
        }, autoRun = false)
        demo.start()
        assertTrue(demo.voiceSetProvider("claude"))
        assertEquals("claude", providersSeen.last().first)
        assertTrue(demo.voiceRun("v-demo-1", "Write a prompt in Antigravity", "claude", false))
        assertTrue(updates.any { it.id == "v-demo-1" && it.state == "completed" && it.acted && !it.generatedPrompt.isNullOrBlank() })
        demo.stop()
    }

    @Test fun decodesPlanStepsAndTranscriptResultsCleanly() {
        val rawTask = """
            {
              "type": "voiceTaskUpdate",
              "id": "v-99",
              "provider": "local",
              "mode": "autonomous",
              "state": "executing",
              "planSteps": [
                {"id": "s1", "title": "Open Brave", "domain": "browser", "status": "completed"},
                {"id": "s2", "title": "Search React tutorials", "domain": "browser", "status": "in_progress"}
              ]
            }
        """.trimIndent()
        val parsed = Wire.decodeServer(rawTask) as ServerMsg.VoiceTaskUpdate
        assertEquals("autonomous", parsed.mode)
        assertEquals(2, parsed.planSteps.size)
        assertEquals("Open Brave", parsed.planSteps[0].title)
        assertEquals("in_progress", parsed.planSteps[1].status)
        assertEquals(VoicePhase.PAUSED, VoicePhase.fromDesktopState("paused"))

        val trJson = """{"type":"voiceTranscriptResult","id":"tr-1","ok":true,"text":"Open YouTube"}"""
        val tr = Wire.decodeServer(trJson) as ServerMsg.VoiceTranscriptResult
        assertTrue(tr.ok)
        assertEquals("Open YouTube", tr.text)

        assertEquals(VoicePhase.PARTIALLY_COMPLETED, VoicePhase.fromDesktopState("partially_completed"))
        assertTrue(VoicePhase.PARTIALLY_COMPLETED.isTerminal)
    }

    @Test fun fullPcAccessProtocolAndPhaseConsistencyWorkCleanly() {
        val req = JSONObject(Wire.encode(ClientMsg.VoiceSetFullPcAccess(true, "timed_15m")))
        assertEquals("voiceSetFullPcAccess", req.getString("type"))
        assertTrue(req.getBoolean("enabled"))
        assertEquals("timed_15m", req.getString("durationMode"))

        val rawProviders = """
            {
              "type": "voiceProviders",
              "active": "local",
              "executionMode": "action",
              "providers": [],
              "fullPcAccess": { "enabled": true, "durationMode": "timed_15m" }
            }
        """.trimIndent()
        val parsed = Wire.decodeServer(rawProviders) as ServerMsg.VoiceProviders
        assertTrue(parsed.fullPcEnabled)
        assertEquals("timed_15m", parsed.fullPcDuration)

        // Issue G regression guard: stale busy OK Coucou session must never keep HeroCard "Working" or inflate running count
        val failedVoice = VoiceTaskItem(
            id = "v-7",
            command = "open documents",
            provider = "local",
            phase = VoicePhase.FAILED,
            statusLine = "Stopped cleanly",
            atMs = 2_000L,
        )
        val staleSessions = listOf(
            SessionInfo("agent_coucou-voice", "OK Coucou", BotState.WORKING, "Working", 1, 1, 1_900L),
            SessionInfo("integration_claude", "Claude Code", BotState.WORKING, "Editing", 2, 4, 2_000L),
        )
        assertEquals(2, HomeText.running(staleSessions))
        val reconciled = HomeText.reconcileVoiceSession(staleSessions, failedVoice, maxSkewMs = 1_500L)
        assertEquals(BotState.ERROR, reconciled[0].state)
        assertEquals(BotState.WORKING, reconciled[1].state)
        assertEquals(1, HomeText.running(reconciled))

        // Long-running task completing after 26s refreshes terminal atMs so late working broadcasts stay suppressed
        val longFailed = failedVoice.copy(atMs = 28_000L)
        val lateDesktopBroadcast = listOf(
            SessionInfo("agent_coucou-voice", "OK Coucou", BotState.WORKING, "Working", 1, 1, 27_900L),
        )
        val reconciledLong = HomeText.reconcileVoiceSession(lateDesktopBroadcast, longFailed, maxSkewMs = 12_000L)
        assertEquals(BotState.ERROR, reconciledLong[0].state)
        assertEquals(0, HomeText.running(reconciledLong))
    }
}
