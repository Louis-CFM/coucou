package com.coucou.android.link

import com.coucou.android.core.MemoryFlow
import com.coucou.android.core.MemoryProblem
import com.coucou.android.core.MemoryState
import com.coucou.android.core.Nav
import com.coucou.android.core.Screen
import com.coucou.android.core.SecureScreens
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Searching the computer's memory: the wire format, defensive parsing, the flow's rules, and that nothing is kept. */
class ProtocolMemoryTest {
    private fun results(json: String) = Wire.decodeServer(json) as ServerMsg.MemoryResults

    @Test fun theCapabilityIsAdvertisedByThePhone() {
        assertEquals("memory", Protocol.CAP_MEMORY)
        assertTrue("memory" in Protocol.CAPABILITIES)
    }

    @Test fun theSearchIsEncodedWithItsIdAndQueryOnly() {
        val o = JSONObject(Wire.encode(ClientMsg.MemorySearch("a1", "invoice march")))
        assertEquals(setOf("type", "id", "query"), o.keySet())
        assertEquals("memorySearch", o.getString("type"))
        assertEquals("a1", o.getString("id"))
        assertEquals("invoice march", o.getString("query"))
    }

    @Test fun aQueryLongerThan200CharactersIsCutOnTheWire() {
        val o = JSONObject(Wire.encode(ClientMsg.MemorySearch("a1", "x".repeat(500))))
        assertEquals(200, o.getString("query").length)
    }

    @Test fun aGoodAnswerIsRead() {
        val m = results("""{"type":"memoryResults","id":"a1","ok":true,"items":[{"title":"Plan","snippet":"The launch plan","date":"2026-12-01","source":"notes"}]}""")
        assertEquals("a1", m.id)
        assertTrue(m.ok)
        assertEquals(listOf(MemoryItem("Plan", "The launch plan", "2026-12-01", "notes")), m.items)
        assertNull(m.error)
    }

    @Test fun anErrorAnswerCarriesItsShortReason() {
        val m = results("""{"type":"memoryResults","id":"a1","ok":false,"items":[],"error":"memory is off"}""")
        assertFalse(m.ok)
        assertEquals("memory is off", m.error)
        assertTrue(m.items.isEmpty())
        assertNull(results("""{"type":"memoryResults","id":"a1","ok":false}""").error)
    }

    @Test fun atMost20ItemsEachCutAndFreeOfControlCharacters() {
        val items = (1..30).joinToString(",") { """{"title":"t$it","snippet":"s"}""" }
        assertEquals(20, results("""{"type":"memoryResults","id":"a1","ok":true,"items":[$items]}""").items.size)
        val long = results("""{"type":"memoryResults","id":"a1","ok":true,"items":[{"title":"${"T".repeat(500)}","snippet":"${"S".repeat(500)}","date":"${"D".repeat(100)}","source":"${"O".repeat(100)}"}]}""").items[0]
        assertEquals(Protocol.MAX_MEMORY_TITLE, long.title.length)
        assertEquals(240, long.snippet.length)
        assertEquals(Protocol.MAX_MEMORY_META, long.date.length)
        assertEquals(Protocol.MAX_MEMORY_META, long.source.length)
        val dirty = results("""{"type":"memoryResults","id":"a1","ok":true,"items":[{"title":"a\u0007b","snippet":"line1\nline2\u0000end"}]}""").items[0]
        assertFalse(dirty.title.any { it.isISOControl() })
        assertFalse(dirty.snippet.any { it.isISOControl() })
    }

    @Test fun unknownFieldsAndOddItemsAreIgnored() {
        val m = results("""{"type":"memoryResults","id":"a1","ok":true,"extra":1,"items":[7,null,"x",{"title":"","snippet":""},{"title":"Real","path":"/secret","score":0.9}]}""")
        assertEquals(listOf(MemoryItem("Real", "", "", "")), m.items)
    }

    @Test fun aMalformedAnswerIsNullNeverACrash() {
        assertNull(Wire.decodeServer("""{"type":"memoryResults","ok":true,"items":[]}"""))
        assertNull(Wire.decodeServer("""{"type":"memoryResults","id":"has space","ok":true}"""))
        assertNull(Wire.decodeServer("""{"type":"memoryResults","id":"a1"}"""))
        assertTrue(results("""{"type":"memoryResults","id":"a1","ok":true,"items":"nope"}""").items.isEmpty())
    }

    @Test fun theQueryIsCleanedAndCut() {
        assertEquals("a b c", MemoryFlow.clean("  a\n\tb\u0000  c "))
        assertEquals("", MemoryFlow.clean(" \n "))
        assertEquals(200, MemoryFlow.clean("é".repeat(300)).length)
    }

    @Test fun searchNeedsAConnectionTheOfferWordsAndNoSearchOnItsWay() {
        val idle = MemoryState.Idle
        assertTrue(MemoryFlow.canSearch(true, true, "x", idle))
        assertFalse(MemoryFlow.canSearch(false, true, "x", idle))
        assertFalse(MemoryFlow.canSearch(true, false, "x", idle))
        assertFalse(MemoryFlow.canSearch(true, true, "  ", idle))
        assertFalse(MemoryFlow.canSearch(true, true, "x", MemoryState.Searching("a1")))
    }

    @Test fun onlyTheAnswerToTheWaitingSearchCounts() {
        val item = MemoryItem("t", "s", "", "")
        val s = MemoryState.Searching("a1")
        assertEquals(MemoryState.Results(listOf(item)), MemoryFlow.onResults(s, "a1", true, listOf(item), null))
        assertEquals("an old answer changes nothing", s, MemoryFlow.onResults(s, "zz", true, listOf(item), null))
        assertEquals(MemoryState.Idle, MemoryFlow.onResults(MemoryState.Idle, "a1", true, listOf(item), null))
        assertEquals(MemoryState.Failed(MemoryProblem.COMPUTER_ERROR, "off"), MemoryFlow.onResults(s, "a1", false, emptyList(), "off"))
        assertEquals(MemoryState.Results(emptyList()), MemoryFlow.onResults(s, "a1", true, emptyList(), null))
    }

    @Test fun silenceAfterTheWaitIsNoAnswer() {
        assertEquals(MemoryState.Failed(MemoryProblem.NO_ANSWER), MemoryFlow.onSilence(MemoryState.Searching("a1")))
        assertEquals(MemoryState.Idle, MemoryFlow.onSilence(MemoryState.Idle))
    }

    @Test fun theScreenIsReachedFromHomeOnlyAndHiddenFromScreenshots() {
        assertEquals(Screen.HOME, Nav.back(Screen.MEMORY))
        assertFalse(Nav.barVisible(Screen.MEMORY, false))
        assertTrue(SecureScreens.needed(Screen.MEMORY, pairing = false, approvalSheetShown = false, questionSheetShown = false, pairConfirmShown = false))
    }

    @Test fun nothingOfASearchIsKeptOrLogged() {
        val dir = File("src/main/kotlin/com/coucou/android")
        for (name in listOf("core/MemoryFlow.kt", "ui/MemoryScreen.kt")) {
            val src = File(dir, name).readText()
            assertFalse("$name logs", Regex("""\bLog\.|println\(|Timber""").containsMatchIn(src))
            assertFalse("$name stores", Regex("""SharedPreferences|getSharedPreferences|kv\.put|prefs\.edit|File\(|rememberSaveable""").containsMatchIn(src))
        }
        val model = File(dir, "app/AppModel.kt").readText()
        val part = model.substringAfter("fun memorySearch(").substringBefore("override fun onLaunchResult")
        assertFalse(Regex("""Log\.|kv\.put|prefs\.edit|File\(|recordDecision""").containsMatchIn(part))
        assertTrue("the screen forgets on close", File(dir, "ui/MemoryScreen.kt").readText().contains("onDispose { model.memoryClear() }"))
    }
}
