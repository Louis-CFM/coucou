package com.coucou.android.voice

import com.coucou.android.core.LaunchFlow
import com.coucou.android.core.PhoneAgent
import com.coucou.android.link.ApprovalBook
import com.coucou.android.link.ClientMsg
import com.coucou.android.link.LaunchProject
import com.coucou.android.link.Protocol
import com.coucou.android.link.ServerMsg
import com.coucou.android.link.Wire
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceSecurityAndDocsTest {
    private val fp = "a".repeat(64)

    @Test
    fun manifest_and_readme_document_contextual_mic_and_no_full_pc_access() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertTrue(manifest.contains("android.permission.RECORD_AUDIO"))
        assertTrue(manifest.contains("android.speech.RecognitionService"))

        val readme = File("../README.md").readText()
        assertTrue(readme.contains("RECORD_AUDIO"))
        assertTrue(readme.contains("Full PC Access"))
        assertTrue(readme.contains("approvalDesktopOnly"))
    }

    @Test
    fun removed_full_pc_access_and_autonomy_surfaces_are_absent() {
        val paths = listOf(
            "src/main/kotlin/com/coucou/android/link/Protocol.kt",
            "src/main/kotlin/com/coucou/android/link/LinkClient.kt",
            "src/main/kotlin/com/coucou/android/app/AppModel.kt",
            "src/main/kotlin/com/coucou/android/ui/LaunchSheet.kt",
            "src/main/kotlin/com/coucou/android/core/VoiceCapture.kt",
        )
        val forbidden = listOf(
            "voiceSetFullPcAccess",
            "VoiceSetFullPcAccess",
            "fullPcEnabled",
            "setDesktopFullPcAccess",
            "voiceSetMode",
            "VoiceSetMode",
            "VoiceExecutionMode",
            "AUTONOMOUS",
            "CAP_VOICE",
            "voiceRun",
        )
        for (p in paths) {
            val text = File(p).readText()
            for (token in forbidden) {
                assertFalse("$p must not contain $token", text.contains(token))
            }
        }
        assertFalse(Protocol.CAPABILITIES.contains("voice"))
    }

    @Test
    fun approval_desktop_only_decodes_read_only_and_never_enters_approval_book() {
        val line = JSONObject()
            .put("type", "approvalDesktopOnly")
            .put("pillId", "coucou-voice")
            .put("fingerprint", fp)
            .put("tool", "full_pc_access")
            .put("createdAt", 1700000000000L)
            .toString()
        val msg = Wire.decodeServer(line)
        assertTrue(msg is ServerMsg.ApprovalDesktopOnly)
        msg as ServerMsg.ApprovalDesktopOnly
        assertEquals(fp, msg.fingerprint)
        assertEquals("coucou-voice", msg.pillId)
        assertEquals("full_pc_access", msg.tool)

        // Malformed fingerprint is rejected.
        val bad = JSONObject().put("type", "approvalDesktopOnly").put("pillId", "coucou-voice").put("fingerprint", "not-hex").put("createdAt", 1L).toString()
        assertNull(Wire.decodeServer(bad))

        // LinkClient never adds desktop-only notices to ApprovalBook, so no remote decision can be sent for them.
        val linkClient = File("src/main/kotlin/com/coucou/android/link/LinkClient.kt").readText()
        val handlerLine = linkClient.lineSequence().firstOrNull { it.contains("is ServerMsg.ApprovalDesktopOnly ->") }.orEmpty()
        assertTrue(handlerLine.isNotEmpty())
        assertFalse("ApprovalDesktopOnly must never enter ApprovalBook: $handlerLine", handlerLine.contains("approvals.add"))
        val book = ApprovalBook { 0L }
        assertNull(book.claim(fp))
    }

    @Test
    fun launch_encodes_voice_source_only_when_dictated_and_validates_provider_and_project() {
        val manualJson = JSONObject(Wire.encode(ClientMsg.Launch("id1", "proj1", "run tests", null, null)))
        assertFalse(manualJson.has("source"))
        assertFalse(manualJson.has("agent"))

        val voiceJson = JSONObject(Wire.encode(ClientMsg.Launch("id2", "proj1", "fix bug", "codex", "voice")))
        assertEquals("voice", voiceJson.getString("source"))
        assertEquals("codex", voiceJson.getString("agent"))

        val coercedJson = JSONObject(Wire.encode(ClientMsg.Launch("id3", "proj1", "fix bug", null, "full_pc")))
        assertFalse(coercedJson.has("source"))

        // Provider selection refuses unoffered or unsupported agents.
        assertEquals(PhoneAgent.Choice.Refused, PhoneAgent.wire(offered = false, available = listOf(PhoneAgent.CLAUDE), chosen = PhoneAgent.CODEX))
        assertEquals(PhoneAgent.Choice.Refused, PhoneAgent.wire(offered = true, available = listOf(PhoneAgent.CLAUDE), chosen = PhoneAgent.CURSOR))
        assertNull(PhoneAgent.byId("shell"))

        // Voice text still passes LaunchFlow project allowlist and max-length checks.
        val projects = listOf(LaunchProject("proj1", "coucou"))
        assertNotNull(LaunchFlow.request(projects, "proj1", "run tests"))
        assertNull(LaunchFlow.request(projects, "/etc", "run tests"))
        assertNull(LaunchFlow.request(projects, "proj1", "x".repeat(Protocol.LAUNCH_MAX_TEXT + 1)))
    }
}
