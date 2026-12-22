package com.coucou.android.voice

import com.coucou.android.core.VoiceTranscriptFilter
import com.coucou.android.link.Protocol
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceAccumulatorTest {
    @Test
    fun joins_distinct_segments_and_commits_partial() {
        val acc = VoiceTranscriptAccumulator()
        acc.onSegmentFinalized("check the failing tests")
        acc.onPartialResult("in the auth module")
        assertEquals("check the failing tests in the auth module", acc.fullText)
        assertEquals("check the failing tests in the auth module", acc.commitPartialIfPresent())
        assertEquals(2, acc.segmentCount)
    }

    @Test
    fun deduplicates_overlap_and_cumulative_replays() {
        val acc = VoiceTranscriptAccumulator()
        acc.onSegmentFinalized("run the unit tests in")
        acc.onSegmentFinalized("unit tests in the android project")
        assertEquals("run the unit tests in the android project", acc.fullText)

        acc.onSegmentFinalized("unit tests in the android project please")
        assertTrue(acc.fullText.endsWith("please"))
        assertEquals(1, Regex("android project").findAll(acc.fullText).count())
    }

    @Test
    fun strips_control_chars_and_caps_at_launch_max_text() {
        assertNull(VoiceTranscriptFilter.clean(" \u0000 \r\n\t "))
        assertEquals("hello world", VoiceTranscriptFilter.clean("  hello\u0000\nworld  "))
        val tooLong = "a".repeat(Protocol.LAUNCH_MAX_TEXT + 500)
        assertEquals(Protocol.LAUNCH_MAX_TEXT, VoiceTranscriptFilter.clean(tooLong)!!.length)
        // Flag-like dictated text remains literal text, never stripped into CLI flags by Android.
        assertEquals("--dangerously-skip-permissions", VoiceTranscriptFilter.clean("--dangerously-skip-permissions"))
    }
}
