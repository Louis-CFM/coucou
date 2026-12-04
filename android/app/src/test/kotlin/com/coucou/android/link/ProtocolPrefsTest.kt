package com.coucou.android.link

import com.coucou.android.mochi.outfit.Wardrobe
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolPrefsTest {
    @Test fun everyWardrobeValueIsRead() {
        for (v in Wardrobe.SELECTIONS + listOf("skin:alien", "skin:watermelon", "skin:topHat")) {
            assertEquals(ServerMsg.Prefs(v), Wire.decodeServer("""{"type":"prefs","outfit":"$v"}"""))
        }
    }

    @Test fun aValueThisBuildDoesNotKnowIsDroppedNotGuessed() {
        for (bad in listOf("topHat", "", "Beanie", "beanie ", "../x", "skin:", "skin:../bad")) {
            assertNull(bad, Wire.decodeServer("""{"type":"prefs","outfit":"$bad"}"""))
        }
        assertNull(Wire.decodeServer("""{"type":"prefs"}"""))
        assertNull(Wire.decodeServer("""{"type":"prefs","outfit":5}"""))
        assertNull(Wire.decodeServer("""{"type":"prefs","outfit":null}"""))
    }

    @Test fun theHelloAsksForPrefs() {
        assertTrue(Protocol.CAP_PREFS in Protocol.CAPABILITIES)
        val o = JSONObject(Wire.encode(ClientMsg.Hello(1, "T".repeat(20), "Phone", Protocol.CAPABILITIES)))
        assertTrue(o.getJSONArray("caps").toString().contains("prefs"))
    }

    @Test fun setPrefsEncodesCleanly() {
        val json = JSONObject(Wire.encode(ClientMsg.SetPrefs("skin:alien")))
        assertEquals("setPrefs", json.getString("type"))
        assertEquals("skin:alien", json.getString("outfit"))
    }
}
