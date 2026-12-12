package com.coucou.android.drop

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import com.coucou.android.MainActivity
import com.coucou.android.R
import java.util.concurrent.ConcurrentHashMap

/**
 * Manages notifications for CouDrop file transfers.
 */
class TransferNotificationManager(private val context: Context) {
    private val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    private val lastProgressPostMs = ConcurrentHashMap<String, Long>()
    private val lastProgressPct = ConcurrentHashMap<String, Int>()

    init {
        createChannel()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val completeChannel = NotificationChannel(
                CHANNEL_ID,
                "CouDrop",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = "Completed file transfers with your computer"
                setShowBadge(true)
            }
            val progressChannel = NotificationChannel(
                CHANNEL_PROGRESS_ID,
                "Active File Transfers",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Silent progress updates during active transfers"
                setShowBadge(false)
            }
            nm.createNotificationChannel(completeChannel)
            nm.createNotificationChannel(progressChannel)
        }
    }

    private fun formatBytes(bytes: Long): String {
        return when {
            bytes < 1024 -> "$bytes B"
            bytes < 1024 * 1024 -> "${bytes / 1024} KB"
            else -> "%.1f MB".format(bytes / (1024.0 * 1024.0))
        }
    }

    fun showProgress(
        transferId: String,
        fileName: String,
        bytesTransferred: Long,
        totalBytes: Long,
        isSending: Boolean = false,
    ) {
        val pct = if (totalBytes > 0) ((bytesTransferred * 100) / totalBytes).toInt().coerceIn(0, 100) else 0
        val now = System.currentTimeMillis()
        val prevMs = lastProgressPostMs[transferId] ?: 0L
        val prevPct = lastProgressPct[transferId] ?: -1
        if (prevMs != 0L && now - prevMs < PROGRESS_THROTTLE_MS && pct - prevPct < 2) {
            return
        }
        lastProgressPostMs[transferId] = now
        lastProgressPct[transferId] = pct

        val notifId = transferId.hashCode()
        val contentIntent = PendingIntent.getActivity(
            context,
            notifId,
            Intent(context, MainActivity::class.java).apply {
                putExtra("screen", "coudrop")
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, CHANNEL_PROGRESS_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }

        val title = if (isSending) "Sending $fileName" else "Receiving $fileName"
        val sizeText = if (totalBytes > 0L) {
            "$pct% (${formatBytes(bytesTransferred)} / ${formatBytes(totalBytes)})"
        } else {
            formatBytes(bytesTransferred)
        }

        builder.setContentTitle(title)
            .setContentText(sizeText)
            .setSmallIcon(R.drawable.ic_stat_mochi)
            .setProgress(100, pct, totalBytes <= 0L)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setAutoCancel(false)
            .setContentIntent(contentIntent)

        runCatching { nm.notify(notifId, builder.build()) }
    }

    fun showComplete(
        transferId: String,
        fileName: String,
        totalBytes: Long,
        fileUri: Uri?,
        mimeType: String = "*/*",
        isSending: Boolean = false,
    ) {
        lastProgressPostMs.remove(transferId)
        lastProgressPct.remove(transferId)
        val notifId = transferId.hashCode()

        val clickIntent = if (!isSending && fileUri != null) {
            Intent(Intent.ACTION_VIEW).apply {
                val resolvedMime = if (mimeType.isNotBlank() && mimeType != "application/octet-stream") mimeType else "*/*"
                setDataAndType(fileUri, resolvedMime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        } else {
            Intent(context, MainActivity::class.java).apply {
                putExtra("screen", "coudrop")
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
        }

        val contentIntent = PendingIntent.getActivity(
            context,
            notifId,
            clickIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }

        builder.setContentTitle(if (isSending) "File sent" else "File received")
            .setContentText("$fileName (${formatBytes(totalBytes)})")
            .setSmallIcon(R.drawable.ic_stat_mochi)
            .setProgress(0, 0, false)
            .setOngoing(false)
            .setOnlyAlertOnce(false)
            .setAutoCancel(true)
            .setContentIntent(contentIntent)

        runCatching {
            nm.cancel(notifId)
            nm.notify(notifId, builder.build())
        }
    }

    fun dismiss(transferId: String) {
        lastProgressPostMs.remove(transferId)
        lastProgressPct.remove(transferId)
        runCatching { nm.cancel(transferId.hashCode()) }
    }

    fun showError(
        transferId: String,
        fileName: String,
        message: String,
        isUnconfirmed: Boolean = false,
        isInterrupted: Boolean = false,
    ) {
        lastProgressPostMs.remove(transferId)
        lastProgressPct.remove(transferId)
        val notifId = transferId.ifBlank { "coudrop_error" }.hashCode()
        val contentIntent = PendingIntent.getActivity(
            context,
            notifId,
            Intent(context, MainActivity::class.java).apply {
                putExtra("screen", "coudrop")
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }
        val title = when {
            isUnconfirmed -> context.getString(R.string.coudrop_unconfirmed_meta)
            isInterrupted -> context.getString(R.string.coudrop_interrupted_meta)
            else -> context.getString(R.string.coudrop_failed_meta)
        }
        val summary = if (fileName.isNotBlank()) "$fileName · $message" else message
        builder.setContentTitle(title)
            .setContentText(summary)
            .setSmallIcon(R.drawable.ic_stat_mochi)
            .setProgress(0, 0, false)
            .setOngoing(false)
            .setAutoCancel(true)
            .setContentIntent(contentIntent)

        runCatching {
            nm.cancel(notifId)
            nm.notify(notifId, builder.build())
        }
    }

    companion object {
        const val CHANNEL_ID = "coucou_vayli_drop"
        const val CHANNEL_PROGRESS_ID = "coucou_vayli_drop_progress"
        private const val PROGRESS_THROTTLE_MS = 500L
    }
}
