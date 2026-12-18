package com.coucou.android.drop

import com.coucou.android.link.PinnedTrustManager
import com.coucou.android.link.Wire
import java.io.IOException
import java.net.InetAddress
import java.net.Socket
import java.net.URL
import java.security.SecureRandom
import java.security.cert.CertificateException
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/** Terminal security failure thrown when CouDrop cannot establish pinned HTTPS to the paired computer. */
class CoudropTlsException(message: String, cause: Throwable? = null) : IOException(message, cause)

/**
 * Enforces HTTPS-only CouDrop V2 connections pinned with [PinnedTrustManager] against the paired computer's SHA-256 certificate.
 * Cleartext HTTP fallback and cross-host redirects are strictly prohibited.
 */
internal object CoudropTls {
    private val ALLOWED_TLS_PROTOCOLS = arrayOf("TLSv1.3", "TLSv1.2")

    fun normalizeHost(raw: String): String =
        raw.trim().removePrefix("[").removeSuffix("]")

    fun formatUrlHost(raw: String): String {
        val host = normalizeHost(raw)
        return if (host.contains(":")) "[$host]" else host
    }

    fun normalizePin(certSha256: String): String = certSha256.trim().lowercase()

    /** Builds an HTTPS-only CouDrop V2 endpoint URL after verifying host, port, and 64-hex SHA-256 fingerprint pin. */
    fun requirePinnedHttpsUrl(host: String, port: Int, certSha256: String, path: String): URL {
        val cleanHost = normalizeHost(host)
        if (cleanHost.isBlank()) {
            throw CoudropTlsException("missing_desktop_host")
        }
        if (port !in 1..65535) {
            throw CoudropTlsException("invalid_data_port")
        }
        val pin = normalizePin(certSha256)
        if (!Wire.isFingerprint(pin)) {
            throw CoudropTlsException("missing_or_invalid_cert_fingerprint")
        }
        if (!path.startsWith("/")) {
            throw CoudropTlsException("invalid_transfer_path")
        }
        return URL("https", formatUrlHost(cleanHost), port, path)
    }

    /** Opens a non-redirecting HTTPS connection pinned with [PinnedTrustManager] and TLS 1.2/1.3 only. */
    fun openPinnedHttps(
        host: String,
        port: Int,
        certSha256: String,
        path: String,
        token: String,
        connectTimeoutMs: Int,
        readTimeoutMs: Int,
        method: String,
        configure: HttpsURLConnection.() -> Unit = {},
    ): HttpsURLConnection {
        val url = requirePinnedHttpsUrl(host, port, certSha256, path)
        if (!url.protocol.equals("https", ignoreCase = true)) {
            throw CoudropTlsException("cleartext_http_prohibited")
        }
        val rawConn = url.openConnection()
        val conn = rawConn as? HttpsURLConnection
            ?: throw CoudropTlsException("cleartext_http_prohibited")

        val expectedHost = normalizeHost(host)
        val pin = normalizePin(certSha256)
        val sslCtx = SSLContext.getInstance("TLS").apply {
            init(null, arrayOf(PinnedTrustManager(pin)), SecureRandom())
        }

        return try {
            conn.apply {
                requestMethod = method
                instanceFollowRedirects = false
                useCaches = false
                connectTimeout = connectTimeoutMs
                readTimeout = readTimeoutMs
                sslSocketFactory = restrictProtocols(sslCtx.socketFactory)
                hostnameVerifier = HostnameVerifier { sessionHost, _ ->
                    normalizeHost(sessionHost).equals(expectedHost, ignoreCase = true)
                }
                setRequestProperty("X-Coudrop-Token", token)
                setRequestProperty("Connection", "close")
                configure()
            }
        } catch (t: Throwable) {
            runCatching { conn.disconnect() }
            if (t is CoudropTlsException) throw t
            throw CoudropTlsException(t.message ?: "tls_setup_failed", t)
        }
    }

    /** Fails closed on any HTTP 3xx redirect so an attacker or peer cannot redirect transfers to cleartext HTTP or another host. */
    fun rejectIfRedirect(responseCode: Int) {
        if (responseCode in 300..399) {
            throw CoudropTlsException("http_redirect_rejected_$responseCode")
        }
    }

    fun isNonRetryableSecurityFailure(t: Throwable?): Boolean {
        var cur: Throwable? = t
        var depth = 0
        while (cur != null && depth < 8) {
            if (cur is CoudropTlsException || cur is SSLException || cur is CertificateException) {
                return true
            }
            cur = cur.cause
            depth++
        }
        return false
    }

    private fun restrictProtocols(delegate: SSLSocketFactory): SSLSocketFactory =
        object : SSLSocketFactory() {
            override fun getDefaultCipherSuites(): Array<String> = delegate.defaultCipherSuites
            override fun getSupportedCipherSuites(): Array<String> = delegate.supportedCipherSuites

            private fun configure(s: Socket): Socket {
                if (s is SSLSocket) {
                    val supported = s.supportedProtocols.filter { it in ALLOWED_TLS_PROTOCOLS }.toTypedArray()
                    if (supported.isNotEmpty()) {
                        s.enabledProtocols = supported
                    }
                }
                return s
            }

            override fun createSocket(s: Socket, host: String, port: Int, autoClose: Boolean): Socket =
                configure(delegate.createSocket(s, host, port, autoClose))

            override fun createSocket(host: String, port: Int): Socket =
                configure(delegate.createSocket(host, port))

            override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket =
                configure(delegate.createSocket(host, port, localHost, localPort))

            override fun createSocket(host: InetAddress, port: Int): Socket =
                configure(delegate.createSocket(host, port))

            override fun createSocket(address: InetAddress, port: Int, localAddress: InetAddress, localPort: Int): Socket =
                configure(delegate.createSocket(address, port, localAddress, localPort))
        }
}
