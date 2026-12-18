package com.coucou.android.voice

import com.coucou.android.core.HomeText
import com.coucou.android.core.VoicePhase
import com.coucou.android.core.VoiceTaskItem
import com.coucou.android.core.VoiceTranscriptFilter
import com.coucou.android.link.SessionInfo
import com.coucou.android.mochi.BotState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Guards microphone permission scoping, manifest comments, docs, and voice state safety. */
class VoicePermissionAndDocsTest {
    @Test
    fun manifestRequestsRecordAudioWithAccurateCommentAndNoCleartext() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertTrue(manifest.contains("""android:name="android.permission.RECORD_AUDIO""""))
        assertTrue(manifest.contains("""android:name="android.speech.RecognitionService""""))
        assertTrue(manifest.contains("Asked contextually only when the user activates Voice Control"))
        assertFalse(manifest.contains("""usesCleartextTraffic="true""""))

        val mainActivity = File("src/main/kotlin/com/coucou/android/MainActivity.kt").readText()
        // RECORD_AUDIO must never be requested during MainActivity.onCreate startup.
        val onCreateBody = mainActivity.substringAfter("override fun onCreate").substringBefore("setContent {")
        assertFalse("RECORD_AUDIO must not be requested in onCreate", onCreateBody.contains("RECORD_AUDIO"))
        assertTrue("Contextual permission request belongs in VoiceSheet callback", mainActivity.contains("micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)"))
        assertTrue("onDestroy must release voice resources on exit", mainActivity.contains("releaseVoiceResources()"))
    }

    @Test
    fun appModelGuardsCaptureMethodsAgainstMissingOrRevokedMicPermission() {
        val model = File("src/main/kotlin/com/coucou/android/app/AppModel.kt").readText()
        val startBody = model.substringAfter("fun startVoiceCapture()").substringBefore("fun pauseVoiceRecording()")
        val resumeBody = model.substringAfter("fun resumeVoiceRecording()").substringBefore("fun stopVoiceCapture()")
        assertTrue("startVoiceCapture must check mic permission before starting capture", startBody.contains("if (!voiceMicPermitted())"))
        assertTrue("resumeVoiceRecording must check mic permission before resuming capture", resumeBody.contains("if (!voiceMicPermitted())"))
    }

    @Test
    fun readmeDocumentsRecordAudioWhenRequestedAudioCaptureAndDestinations() {
        val readme = File("../README.md").readText()
        assertTrue(readme.contains("RECORD_AUDIO"))
        assertTrue(readme.contains("LIVE_STT"))
        assertTrue(readme.contains("PARAKEET_WAV"))
        assertTrue(readme.contains("voice_notes"))
        assertTrue(readme.contains("pinned TLS") || readme.contains("pinned-TLS"))
    }

    @Test
    fun transcriptFilterCleansControlCharsAndReconcilesTerminalSessions() {
        assertNull(VoiceTranscriptFilter.cleanMultiline("   \u0000\u0007   "))
        assertEquals("open project\nrun tests", VoiceTranscriptFilter.cleanMultiline("  open project\r\nrun tests\u0001  "))

        val sessions = listOf(SessionInfo("agent_coucou-voice", "OK Coucou", BotState.WORKING, "Working", 1, 2, 1_000L))
        val done = VoiceTaskItem("t1", "open", "local", "action", VoicePhase.COMPLETED, statusLine = "Done", atMs = 2_000L)
        val reconciled = HomeText.reconcileVoiceSession(sessions, done, maxSkewMs = 2_000L)
        assertEquals(BotState.FINISHED, reconciled.single().state)
        assertEquals("Done", reconciled.single().statusText)
    }
}
