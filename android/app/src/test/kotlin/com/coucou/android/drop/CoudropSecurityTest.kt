package com.coucou.android.drop

import com.coucou.android.link.Discovery
import com.coucou.android.link.Found
import com.coucou.android.link.PairingPayload
import com.coucou.android.link.Route
import com.coucou.android.link.Wire
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.net.ServerSocket
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSession

class CoudropSecurityTest {
    private class PinnedHttpsTestServer : AutoCloseable {
        val server: SSLServerSocket
        val certSha256: String
        @Volatile var connectionsAccepted = 0
        @Volatile var lastPath = ""

        init {
            val ks = KeyStore.getInstance("PKCS12")
            CoudropSecurityTest::class.java.getResourceAsStream("/test-desktop.p12")!!
                .use { ks.load(it, "changeit".toCharArray()) }
            certSha256 = MessageDigest.getInstance("SHA-256")
                .digest(ks.getCertificate("desktop").encoded)
                .joinToString("") { "%02x".format(it) }
            val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply {
                init(ks, "changeit".toCharArray())
            }
            val ctx = SSLContext.getInstance("TLS").apply { init(kmf.keyManagers, null, null) }
            server = ctx.serverSocketFactory.createServerSocket(0) as SSLServerSocket
        }

        val port get() = server.localPort

        fun startResponding(statusLine: String, headers: Map<String, String> = emptyMap(), body: ByteArray = ByteArray(0)): Thread {
            return Thread {
                try {
                    while (!server.isClosed) {
                        val s = server.accept()
                        connectionsAccepted++
                        Thread {
                            try {
                                val r = BufferedReader(InputStreamReader(s.getInputStream()))
                                val reqLine = r.readLine().orEmpty()
                                lastPath = reqLine.split(" ").getOrNull(1).orEmpty()
                                var contentLen = 0
                                while (true) {
                                    val line = r.readLine() ?: break
                                    if (line.isEmpty()) break
                                    if (line.lowercase().startsWith("content-length:")) {
                                        contentLen = line.substringAfter(":").trim().toIntOrNull() ?: 0
                                    }
                                }
                                if (contentLen > 0) {
                                    val buf = ByteArray(contentLen)
                                    var off = 0
                                    val ins = s.getInputStream()
                                    while (off < contentLen) {
                                        val n = ins.read(buf, off, contentLen - off)
                                        if (n <= 0) break
                                        off += n
                                    }
                                }
                                val out = s.getOutputStream()
                                val sb = StringBuilder("$statusLine\r\nContent-Length: ${body.size}\r\nConnection: close\r\n")
                                for ((k, v) in headers) sb.append("$k: $v\r\n")
                                sb.append("\r\n")
                                out.write(sb.toString().toByteArray(Charsets.US_ASCII))
                                if (body.isNotEmpty()) out.write(body)
                                out.flush()
                            } catch (_: Exception) {
                            } finally {
                                runCatching { s.close() }
                            }
                        }.apply { isDaemon = true; start() }
                    }
                } catch (_: Exception) {
                }
            }.apply { isDaemon = true; start() }
        }

        override fun close() {
            runCatching { server.close() }
        }
    }

    @Test
    fun pinnedHttpsRequestSucceedsWithMatchingCertificateFingerprint() {
        PinnedHttpsTestServer().use { srv ->
            srv.startResponding("HTTP/1.1 200 OK", body = """{"status":"ready","offset":0}""".toByteArray())
            val conn = CoudropTls.openPinnedHttps(
                host = "127.0.0.1",
                port = srv.port,
                certSha256 = srv.certSha256,
                path = "/coudrop/v2/status/tx-ok",
                token = "tok-123",
                connectTimeoutMs = 3_000,
                readTimeoutMs = 3_000,
                method = "GET",
            )
            try {
                assertEquals(200, conn.responseCode)
                assertFalse("redirects must stay disabled", conn.instanceFollowRedirects)
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                assertTrue(body.contains("ready"))
                assertEquals("/coudrop/v2/status/tx-ok", srv.lastPath)
            } finally {
                conn.disconnect()
            }
        }
    }

    @Test
    fun missingOrBlankFingerprintFailsClosedWithoutContactingPlaintextServer() {
        ServerSocket(0).use { plainServer ->
            val contacted = AtomicBoolean(false)
            Thread {
                runCatching {
                    plainServer.accept().close()
                    contacted.set(true)
                }
            }.apply { isDaemon = true; start() }

            for (badPin in listOf("", "   ")) {
                try {
                    CoudropTls.openPinnedHttps(
                        host = "127.0.0.1",
                        port = plainServer.localPort,
                        certSha256 = badPin,
                        path = "/coudrop/v2/upload/tx-1",
                        token = "tok",
                        connectTimeoutMs = 2_000,
                        readTimeoutMs = 2_000,
                        method = "POST",
                    )
                    fail("Blank certSha256 must fail closed before opening any socket")
                } catch (e: CoudropTlsException) {
                    assertTrue(CoudropTls.isNonRetryableSecurityFailure(e))
                }
            }
            assertFalse("Plaintext TCP socket must never be contacted", contacted.get())
        }
    }

    @Test
    fun malformedFingerprintFailsClosedImmediately() {
        val invalidPins = listOf(
            "abc",
            "0".repeat(63),
            "g".repeat(64),
            "0".repeat(65),
        )
        for (pin in invalidPins) {
            try {
                CoudropTls.requirePinnedHttpsUrl("127.0.0.1", 47822, pin, "/coudrop/v2/download/tx-1")
                fail("Malformed fingerprint '$pin' must be rejected")
            } catch (e: CoudropTlsException) {
                assertEquals("missing_or_invalid_cert_fingerprint", e.message)
            }
        }
    }

    @Test
    fun plainHttpEndpointEvenWithValidPinIsRejectedFailClosed() {
        val validDummyPin = "a".repeat(64)
        ServerSocket(0).use { plainServer ->
            Thread {
                try {
                    val s = plainServer.accept()
                    val buf = ByteArray(256)
                    s.getInputStream().read(buf)
                    s.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nOK".toByteArray())
                    s.getOutputStream().flush()
                    Thread.sleep(100)
                    s.close()
                } catch (_: Exception) {
                }
            }.apply { isDaemon = true; start() }

            val conn = CoudropTls.openPinnedHttps(
                host = "127.0.0.1",
                port = plainServer.localPort,
                certSha256 = validDummyPin,
                path = "/coudrop/v2/download/tx-plain",
                token = "tok",
                connectTimeoutMs = 2_000,
                readTimeoutMs = 2_000,
                method = "GET",
            )
            try {
                conn.responseCode
                fail("Plaintext HTTP response must fail TLS handshake")
            } catch (e: Exception) {
                assertTrue("Expected non-retryable TLS failure, got ${e.javaClass.name}: ${e.message}", CoudropTls.isNonRetryableSecurityFailure(e))
            } finally {
                conn.disconnect()
            }
        }
    }

    @Test
    fun wrongCertificateFingerprintIsRejectedByPinnedTrustManager() {
        PinnedHttpsTestServer().use { srv ->
            srv.startResponding("HTTP/1.1 200 OK")
            val wrongPin = "f".repeat(64)
            assertFalse(wrongPin.equals(srv.certSha256, ignoreCase = true))

            val conn = CoudropTls.openPinnedHttps(
                host = "127.0.0.1",
                port = srv.port,
                certSha256 = wrongPin,
                path = "/coudrop/v2/download/tx-mitm",
                token = "tok",
                connectTimeoutMs = 3_000,
                readTimeoutMs = 3_000,
                method = "GET",
            )
            try {
                conn.responseCode
                fail("Wrong certificate pin must be rejected by PinnedTrustManager")
            } catch (e: Exception) {
                assertTrue("Expected non-retryable TLS failure, got ${e.javaClass.name}", CoudropTls.isNonRetryableSecurityFailure(e))
            } finally {
                conn.disconnect()
            }
        }
    }

    @Test
    fun httpRedirectsIncludingHttpsToHttpDowngradesAreBlocked() {
        PinnedHttpsTestServer().use { srv ->
            srv.startResponding(
                "HTTP/1.1 302 Found",
                headers = mapOf("Location" to "http://127.0.0.1:47822/evil"),
            )
            val conn = CoudropTls.openPinnedHttps(
                host = "127.0.0.1",
                port = srv.port,
                certSha256 = srv.certSha256,
                path = "/coudrop/v2/download/tx-redir",
                token = "tok",
                connectTimeoutMs = 3_000,
                readTimeoutMs = 3_000,
                method = "GET",
            )
            try {
                val code = conn.responseCode
                assertEquals(302, code)
                try {
                    CoudropTls.rejectIfRedirect(code)
                    fail("Redirect status 302 must be rejected")
                } catch (e: CoudropTlsException) {
                    assertTrue(CoudropTls.isNonRetryableSecurityFailure(e))
                }
            } finally {
                conn.disconnect()
            }
        }
    }

    @Test
    fun hostVerifierDoesNotAllowHardcodedLocalhostBypassForDifferentExpectedHost() {
        PinnedHttpsTestServer().use { srv ->
            val conn = CoudropTls.openPinnedHttps(
                host = "192.0.2.10",
                port = srv.port,
                certSha256 = srv.certSha256,
                path = "/coudrop/v2/status/tx-host",
                token = "tok",
                connectTimeoutMs = 1_000,
                readTimeoutMs = 1_000,
                method = "GET",
            )
            try {
                val session: SSLSession = object : SSLSession {
                    override fun getId() = ByteArray(0)
                    override fun getSessionContext() = null
                    override fun getCreationTime() = 0L
                    override fun getLastAccessedTime() = 0L
                    override fun invalidate() {}
                    override fun isValid() = false
                    override fun putValue(name: String?, value: Any?) {}
                    override fun getValue(name: String?) = null
                    override fun removeValue(name: String?) {}
                    override fun getValueNames() = emptyArray<String>()
                    override fun getPeerCertificates() = emptyArray<java.security.cert.Certificate>()
                    override fun getLocalCertificates() = null
                    override fun getPeerCertificateChain() = emptyArray<javax.security.cert.X509Certificate>()
                    override fun getPeerPrincipal() = null
                    override fun getLocalPrincipal() = null
                    override fun getCipherSuite() = ""
                    override fun getProtocol() = "TLSv1.3"
                    override fun getPeerHost() = "127.0.0.1"
                    override fun getPeerPort() = srv.port
                    override fun getPacketBufferSize() = 0
                    override fun getApplicationBufferSize() = 0
                }
                assertFalse(
                    "Expected host 192.0.2.10 must NOT accept hardcoded 127.0.0.1 or localhost",
                    conn.hostnameVerifier.verify("127.0.0.1", session) ||
                        conn.hostnameVerifier.verify("localhost", session),
                )
                assertTrue(conn.hostnameVerifier.verify("192.0.2.10", session))
            } finally {
                conn.disconnect()
            }
        }
    }

    @Test
    fun retryUrlConstructionAlwaysRemainsHttps() {
        val pin = "0123456789abcdef".repeat(4)
        repeat(5) {
            val url = CoudropTls.requirePinnedHttpsUrl("::1", 47822, pin.uppercase(), "/coudrop/v2/upload/tx-retry")
            assertEquals("https", url.protocol)
            assertEquals("[::1]", url.host)
        }
    }

    @Test
    fun discoveryNeverReplacesPinnedCertOrToken() {
        val original = PairingPayload("192.168.1.10", 47822, "a".repeat(64), "secret-token", "Desktop")
        val updated = Discovery.withAddress(original, "192.168.1.99", 50000)
        assertEquals("192.168.1.99", updated.host)
        assertEquals(50000, updated.port)
        assertEquals(original.certSha256, updated.certSha256)
        assertEquals(original.token, updated.token)
        assertEquals(original.desktopName, updated.desktopName)
    }

    @Test
    fun wireFileNameSanitizerStripsPathTraversalAndControlChars() {
        assertEquals("evil.apk", Wire.fileNameOf("../../../evil.apk"))
        assertEquals("secret.txt", Wire.fileNameOf("..\\..\\Windows\\System32\\secret.txt"))
        assertEquals(null, Wire.fileNameOf(".."))
        assertEquals(null, Wire.fileNameOf("."))
        assertEquals("clean.pdf", Wire.fileNameOf("folder/clean\u0000.pdf"))
    }

    @Test
    fun manifestAndNetworkSecurityConfigDisableCleartextAppWide() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertTrue(manifest.contains("""android:usesCleartextTraffic="false""""))
        assertFalse(manifest.contains("""android:usesCleartextTraffic="true""""))
        assertTrue(manifest.contains("""android:networkSecurityConfig="@xml/network_security_config""""))

        val nsc = File("src/main/res/xml/network_security_config.xml").readText()
        assertTrue(nsc.contains("""<base-config cleartextTrafficPermitted="false">"""))
        assertFalse(nsc.contains("""cleartextTrafficPermitted="true""""))

        val dropSources = File("src/main/kotlin/com/coucou/android/drop").walkTopDown()
            .filter { it.extension == "kt" }
            .joinToString("\n") { it.readText() }
        assertFalse("drop sources must never contain http:// scheme", dropSources.contains("http://"))
        assertFalse("drop sources must not reference legacy cleartext config rationale", dropSources.contains("LocalSend"))
        assertFalse("sender must not silently fall back to localhost on blank desktopHost", dropSources.contains("""ifBlank { "127.0.0.1" }"""))
    }

    @Test
    fun transferIdValidatorRejectsTraversalAndInjectionChars() {
        assertTrue(Wire.isValidTransferId("tx-123e4567_89ab.cdef"))
        assertFalse(Wire.isValidTransferId(""))
        assertFalse(Wire.isValidTransferId("../escape"))
        assertFalse(Wire.isValidTransferId("a\\b"))
        assertFalse(Wire.isValidTransferId("a/b"))
        assertFalse(Wire.isValidTransferId("id?token=leak"))
        assertFalse(Wire.isValidTransferId("x".repeat(129)))
    }
}
