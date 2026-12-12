package com.coucou.android.voice

import com.coucou.android.core.AutoSilenceTimeout
import com.coucou.android.core.UserSettings
import com.coucou.android.core.VoiceAudioBackend
import com.coucou.android.core.VoiceCaptureMode
import com.coucou.android.core.VoiceExecutionMode
import com.coucou.android.core.VoiceTranscriptFilter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceAccumulatorTest {
    @Test fun manualMultiSegmentAccumulationNeverTruncatesOrDuplicatesOverlap() {
        val acc = VoiceTranscriptAccumulator()
        acc.onPartialResult("Open Brave")
        assertEquals("Open Brave", acc.fullText)

        acc.onSegmentFinalized("Open Brave browser,")
        acc.onPartialResult("open YouTube")
        acc.commitPartialIfPresent() // Simulates user tapping Pause mid-speech
        assertEquals("Open Brave browser, open YouTube", acc.committedText)

        // Simulates recognizer replaying trailing overlap on resume
        acc.onSegmentFinalized("open YouTube search for React tutorials and play a video")
        assertEquals(
            "Open Brave browser, open YouTube search for React tutorials and play a video",
            acc.fullText,
        )
        assertEquals(3, acc.segmentCount)
    }

    @Test fun manualEditsAndResetReplaceOrClearCleanly() {
        val acc = VoiceTranscriptAccumulator()
        acc.onSegmentFinalized("Analyze this project")
        acc.replaceWithUserEdit("Analyze auth.rs\nFix bug\nRun cargo test")
        assertTrue(acc.fullText.contains("\nFix bug"))
        assertEquals("Analyze auth.rs\nFix bug\nRun cargo test", acc.fullText)

        acc.reset()
        assertTrue(acc.isEmpty)
        assertEquals("", acc.fullText)
    }

    @Test fun wavHeaderEncodesStandard44BytePcmRiffHeader() {
        val hdr = WavAudioRecorder.buildWavHeader(pcmBytes = 32_000, sampleRate = 16_000, channels = 1)
        assertEquals(44, hdr.size)
        assertEquals('R'.code.toByte(), hdr[0])
        assertEquals('I'.code.toByte(), hdr[1])
        assertEquals('F'.code.toByte(), hdr[2])
        assertEquals('F'.code.toByte(), hdr[3])
        assertEquals('W'.code.toByte(), hdr[8])
        assertEquals('A'.code.toByte(), hdr[9])
        assertEquals('V'.code.toByte(), hdr[10])
        assertEquals('E'.code.toByte(), hdr[11])
    }

    @Test fun userSettingsRoundTripPreservesCaptureAndExecutionModes() {
        val map = HashMap<String, Any>()
        val store = object : com.coucou.android.core.KeyValueStore {
            override fun getBoolean(key: String, default: Boolean) = map[key] as? Boolean ?: default
            override fun getInt(key: String, default: Int) = map[key] as? Int ?: default
            override fun getFloat(key: String, default: Float) = map[key] as? Float ?: default
            override fun getString(key: String, default: String) = map[key] as? String ?: default
            override fun put(key: String, value: Any) { map[key] = value }
        }
        val saved = UserSettings(
            voiceCaptureMode = VoiceCaptureMode.MANUAL,
            voiceAutoSubmit = false,
            voiceSilenceTimeoutMs = AutoSilenceTimeout.LONG_5000.ms,
            voiceAudioBackend = VoiceAudioBackend.PARAKEET_WAV,
            voiceExecutionMode = VoiceExecutionMode.AUTONOMOUS,
        )
        UserSettings.save(store, saved)
        val loaded = UserSettings.load(store)
        assertEquals(VoiceCaptureMode.MANUAL, loaded.voiceCaptureMode)
        assertFalse(loaded.voiceAutoSubmit)
        assertEquals(5000L, loaded.voiceSilenceTimeoutMs)
        assertEquals(VoiceAudioBackend.PARAKEET_WAV, loaded.voiceAudioBackend)
        assertEquals(VoiceExecutionMode.AUTONOMOUS, loaded.voiceExecutionMode)
        assertEquals("Line one\nLine two", VoiceTranscriptFilter.cleanMultiline("  Line   one  \r\n Line  two  "))
    }
}
