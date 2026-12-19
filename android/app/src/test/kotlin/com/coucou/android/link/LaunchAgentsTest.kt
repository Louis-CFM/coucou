package com.coucou.android.link

import com.coucou.android.core.LaunchFlow
import com.coucou.android.core.LaunchOutcome
import com.coucou.android.core.PhoneAgent
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Starting a task with another agent: the wire format (the iPhone's four ids), the optional field, and what the phone refuses. */
class LaunchAgentsTest {
    private val id = "3f9a00112233aabb"

    @Test fun theFourAgentsHaveTheIphonesIdsAndNames() {
        assertEquals(listOf("claude", "codex", "cursor", "antigravity"), PhoneAgent.entries.map { it.id })
        assertEquals(listOf("Claude Code", "Codex", "Cursor Agent", "Antigravity"), PhoneAgent.entries.map { it.displayName })
        assertEquals(listOf("integration_claude", "agent_codex", "agent_cursor", "agent_antigravity"), PhoneAgent.entries.map { it.pillId })
    }

    @Test fun theAgentFieldIsOmittedForClaudeAndWhenNull() {
        for (agent in listOf(null, "", "claude")) {
            val o = JSONObject(Wire.encode(ClientMsg.Launch("a1", id, "do it", agent)))
            assertEquals(setOf("type", "id", "project", "prompt"), o.keySet())
        }
    }

    @Test fun anotherAgentIsWrittenAsItsId() {
        for (a in listOf("codex", "cursor", "antigravity")) {
            val o = JSONObject(Wire.encode(ClientMsg.Launch("a1", id, "do it", a)))
            assertEquals(a, o.getString("agent"))
            assertEquals(setOf("type", "id", "project", "prompt", "agent"), o.keySet())
        }
    }

    @Test fun theHelloAdvertisesThePickerAndTheListIsNeverRequired() {
        assertTrue("launchAgents" in Protocol.CAPABILITIES)
        assertEquals("launchAgents", Protocol.CAP_LAUNCH_AGENTS)
        val m = Wire.decodeServer("""{"type":"projects","projects":[{"id":"$id","name":"coucou"}]}""") as ServerMsg.Projects
        assertNull("no list means all four", m.agents)
    }

    @Test fun theComputersAgentListKeepsKnownIdsInTheAppsOrder() {
        val m = Wire.decodeServer("""{"type":"projects","projects":[],"agents":["cursor","claude","bogus","codex","codex",42]}""") as ServerMsg.Projects
        assertEquals(listOf("claude", "codex", "cursor"), m.agents)
        val none = Wire.decodeServer("""{"type":"projects","projects":[],"agents":[]}""") as ServerMsg.Projects
        assertEquals(emptyList<String>(), none.agents)
        val odd = Wire.decodeServer("""{"type":"projects","projects":[],"agents":"codex"}""") as ServerMsg.Projects
        assertEquals("a field of the wrong type is an empty list, never a crash", emptyList<String>(), odd.agents)
    }

    @Test fun claudeIsAlwaysSendableAsNoField() {
        assertEquals(PhoneAgent.Choice.Send(null), PhoneAgent.wire(offered = false, available = emptyList(), chosen = PhoneAgent.CLAUDE))
        assertEquals(PhoneAgent.Choice.Send(null), PhoneAgent.wire(offered = true, available = PhoneAgent.entries, chosen = PhoneAgent.CLAUDE))
    }

    @Test fun anotherAgentNeedsTheOfferAndAPlaceInTheComputersList() {
        assertEquals(PhoneAgent.Choice.Send("codex"), PhoneAgent.wire(true, PhoneAgent.entries, PhoneAgent.CODEX))
        assertEquals(PhoneAgent.Choice.Refused, PhoneAgent.wire(false, PhoneAgent.entries, PhoneAgent.CODEX))
        assertEquals(PhoneAgent.Choice.Refused, PhoneAgent.wire(true, listOf(PhoneAgent.CLAUDE, PhoneAgent.CURSOR), PhoneAgent.CODEX))
    }

    @Test fun theLockPromptNamesTheAgentUnlessItIsClaude() {
        val p = LaunchProject(id, "coucou")
        assertEquals("coucou: fix it", LaunchFlow.summary(p, "fix it"))
        assertEquals("coucou: fix it", LaunchFlow.summary(p, "fix it", PhoneAgent.CLAUDE))
        assertEquals("Codex · coucou: fix it", LaunchFlow.summary(p, "fix it", PhoneAgent.CODEX))
    }

    @Test fun theAnswerKeepsTheAgentForTheSentence() {
        val sending = LaunchOutcome.Sending("a1", "coucou", PhoneAgent.CURSOR)
        assertEquals(LaunchOutcome.Sent("coucou", PhoneAgent.CURSOR), LaunchFlow.onResult(sending, "a1", true, ""))
        assertFalse(LaunchFlow.onResult(sending, "other", true, "") is LaunchOutcome.Sent)
    }
}
