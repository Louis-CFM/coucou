package com.coucou.android.drop

import android.content.Context
import com.coucou.android.R
import java.io.EOFException
import java.io.FileNotFoundException
import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import javax.net.ssl.SSLException

/**
 * Classifies and sanitizes CouDrop transport, acknowledgement, permission, and storage errors
 * so technical details remain in logs while users see consistent, actionable feedback.
 */
enum class CoudropFailureCategory {
    OFFLINE,
    INTERRUPTED,
    TIMEOUT,
    UNCONFIRMED,
    REJECTED,
    INVALID_FILE,
    PERMISSION_DENIED,
    INSUFFICIENT_STORAGE,
    CERTIFICATE,
    CHECKSUM,
    IO_ERROR,
}

object CoudropErrors {
    private val ipv4OrHostPortRegex = Regex("""/?\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b""")
    private val internalPathRegex = Regex("""(?:/data/(?:user|data)/[^\s]+|[A-Za-z]:\\[^\s]+)""")

    fun sanitizeProtocolReason(error: Throwable): String {
        val msg = (error.message ?: "").lowercase()
        val fullType = error.javaClass.name.lowercase()
        return when {
            isCertificateError(error) || msg.contains("tls") || msg.contains("pin") || msg.contains("certificate") ->
                "certificate_validation_failed"
            msg.contains("unconfirmed_delivery") || msg.contains("waiting for computer completion confirmation") ->
                "unconfirmed_delivery"
            msg.contains("checksum_mismatch") ->
                "checksum_mismatch"
            msg.contains("insufficient_storage") || msg.contains("enospc") || msg.contains("no space") ->
                "insufficient_storage"
            error is SecurityException || msg.contains("permission") || msg.contains("eacces") ->
                "permission_denied"
            error is FileNotFoundException || msg.contains("invalid_file") || msg.contains("no valid files") ->
                "invalid_file"
            error is SocketTimeoutException || msg.contains("timed out") || msg.contains("timeout") ->
                "connection_timeout"
            error is ConnectException ||
                error is SocketException ||
                error is EOFException ||
                error is NoRouteToHostException ||
                error is UnknownHostException ||
                msg.contains("incomplete_stream") ||
                msg.contains("connection interrupted") ||
                msg.contains("connection reset") ||
                msg.contains("no active connection") ||
                msg.contains("state: 2") ||
                fullType.contains("socket") ->
                "connection_interrupted"
            msg.contains("save_error") || msg.contains("io_error") || msg.contains("write_error") ->
                "io_error"
            error is IOException -> "connection_interrupted"
            else -> "transfer_failed"
        }
    }

    private fun isCertificateError(error: Throwable): Boolean {
        var cur: Throwable? = error
        while (cur != null) {
            if (cur is SSLException || cur is CertificateException) return true
            cur = cur.cause
        }
        return false
    }

    fun classifyReason(rawReason: String): CoudropFailureCategory {
        val lower = rawReason.lowercase().trim()
        return when {
            lower.isBlank() -> CoudropFailureCategory.INTERRUPTED
            lower.contains("unconfirmed") ||
                lower.contains("awaiting_confirmation") ||
                lower.contains("waiting for acknowledgement") ||
                lower.contains("completion confirmation") -> CoudropFailureCategory.UNCONFIRMED
            lower.contains("peer_offline") ||
                lower.contains("offline") ||
                lower.contains("no active connection") ||
                lower.contains("not connected") -> CoudropFailureCategory.OFFLINE
            lower.contains("certificate") ||
                lower.contains("tls") ||
                lower.contains("pin") ||
                lower.contains("ssl") -> CoudropFailureCategory.CERTIFICATE
            lower.contains("checksum") -> CoudropFailureCategory.CHECKSUM
            lower.contains("insufficient_storage") ||
                lower.contains("no space") ||
                lower.contains("enospc") -> CoudropFailureCategory.INSUFFICIENT_STORAGE
            lower.contains("permission") ||
                lower.contains("eacces") ||
                lower.contains("securityexception") -> CoudropFailureCategory.PERMISSION_DENIED
            lower.contains("invalid_file") ||
                lower.contains("file not found") ||
                lower.contains("invalid_offer") ||
                lower.contains("does not exist") -> CoudropFailureCategory.INVALID_FILE
            lower.contains("timeout") || lower.contains("timed out") -> CoudropFailureCategory.TIMEOUT
            lower.contains("connection_interrupted") ||
                lower.contains("network_error") ||
                lower.contains("incomplete_stream") ||
                lower.contains("reset") ||
                lower.contains("abort") ||
                lower.contains("disconnected") ||
                lower.contains("failed to connect") ||
                lower.contains("state: 2") -> CoudropFailureCategory.INTERRUPTED
            lower.contains("rejected") || lower.contains("declined") -> CoudropFailureCategory.REJECTED
            else -> CoudropFailureCategory.IO_ERROR
        }
    }

    fun toHistoryStatus(rawReason: String): TransferStatus = when (classifyReason(rawReason)) {
        CoudropFailureCategory.UNCONFIRMED -> TransferStatus.AWAITING_CONFIRMATION
        CoudropFailureCategory.OFFLINE,
        CoudropFailureCategory.INTERRUPTED,
        CoudropFailureCategory.TIMEOUT,
        -> TransferStatus.INTERRUPTED
        else -> TransferStatus.FAILED
    }

    fun userMessage(rawReason: String, context: Context? = null): String {
        val cat = classifyReason(rawReason)
        if (context != null) {
            return when (cat) {
                CoudropFailureCategory.OFFLINE -> context.getString(R.string.coudrop_err_offline)
                CoudropFailureCategory.INTERRUPTED -> context.getString(R.string.coudrop_err_interrupted)
                CoudropFailureCategory.TIMEOUT -> context.getString(R.string.coudrop_err_timeout)
                CoudropFailureCategory.UNCONFIRMED -> context.getString(R.string.coudrop_err_unconfirmed)
                CoudropFailureCategory.REJECTED -> context.getString(R.string.coudrop_err_rejected)
                CoudropFailureCategory.INVALID_FILE -> context.getString(R.string.coudrop_err_invalid_file)
                CoudropFailureCategory.PERMISSION_DENIED -> context.getString(R.string.coudrop_err_permission)
                CoudropFailureCategory.INSUFFICIENT_STORAGE -> context.getString(R.string.coudrop_err_storage)
                CoudropFailureCategory.CERTIFICATE -> context.getString(R.string.coudrop_err_certificate)
                CoudropFailureCategory.CHECKSUM -> context.getString(R.string.coudrop_err_checksum)
                CoudropFailureCategory.IO_ERROR -> context.getString(R.string.coudrop_err_generic)
            }
        }
        return when (cat) {
            CoudropFailureCategory.OFFLINE -> "Computer is offline. Open Coucou on your computer."
            CoudropFailureCategory.INTERRUPTED -> "Connection interrupted. Check Wi-Fi and try again."
            CoudropFailureCategory.TIMEOUT -> "Transfer timed out on Wi-Fi."
            CoudropFailureCategory.UNCONFIRMED -> "Delivery unconfirmed. Check your computer to verify receipt."
            CoudropFailureCategory.REJECTED -> "Transfer declined by your computer."
            CoudropFailureCategory.INVALID_FILE -> "Selected file could not be opened."
            CoudropFailureCategory.PERMISSION_DENIED -> "Permission denied accessing the selected file."
            CoudropFailureCategory.INSUFFICIENT_STORAGE -> "Not enough storage space to save this file."
            CoudropFailureCategory.CERTIFICATE -> "Security verification failed. Re-pair your computer."
            CoudropFailureCategory.CHECKSUM -> "File verification failed. Please send again."
            CoudropFailureCategory.IO_ERROR -> "Could not complete transfer."
        }
    }

    /** Scrubs LAN IPs, ports, and filesystem paths from diagnostic strings before any external propagation. */
    fun redactSensitiveText(text: String): String =
        text.replace(ipv4OrHostPortRegex, "[redacted]")
            .replace(internalPathRegex, "[path]")
            .take(120)
}
