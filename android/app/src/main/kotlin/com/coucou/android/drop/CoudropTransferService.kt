package com.coucou.android.drop

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import com.coucou.android.MainActivity
import com.coucou.android.R
import com.coucou.android.app.CoucouApp
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Dedicated foreground service (`dataSync`) that keeps long-running user-initiated
 * Coudrop transfers alive when the screen turns off or the user leaves the app,
 * while holding a low-latency Wi-Fi lock strictly for actively transferring bytes.
 */
class CoudropTransferService : Service() {
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val model = (application as? CoucouApp)?.model
        val liveActive = model?.coudropManager?.activeTransfers?.value?.size ?: 0
        val requestedActive = intent?.getIntExtra(EXTRA_ACTIVE_COUNT, liveActive) ?: liveActive
        val activeCount = maxOf(liveActive, requestedActive)
        val transferringCount = intent?.getIntExtra(EXTRA_TRANSFERRING_COUNT, liveActive) ?: liveActive
        val summary = intent?.getStringExtra(EXTRA_SUMMARY).orEmpty().ifBlank {
            if (activeCount <= 1) "Transferring file..." else "Transferring $activeCount files..."
        }

        if (activeCount <= 0) {
            releaseWifiLock()
            serviceRunning.set(false)
            runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
            stopSelf()
            return START_NOT_STICKY
        }

        val notif = buildNotification(this, summary)
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(ONGOING_NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(ONGOING_NOTIFICATION_ID, notif)
            }
            serviceRunning.set(true)
        }.onFailure {
            // If OS restricts FGS launch from deep background on API 31+, keep LinkService active and update WifiLock
            serviceRunning.set(false)
        }

        if (transferringCount > 0) {
            acquireWifiLock()
        } else {
            releaseWifiLock()
        }

        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        // Android 15 (API 35) dataSync foreground service limit reached: pause transfers cleanly rather than failing them
        val model = (application as? CoucouApp)?.model
        model?.coudropManager?.pauseAllActive()
        releaseWifiLock()
        serviceRunning.set(false)
        runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
        stopSelf()
    }

    override fun onDestroy() {
        releaseWifiLock()
        serviceRunning.set(false)
        super.onDestroy()
    }

    private fun acquireWifiLock() {
        val lock = wifiLock ?: run {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wm.createWifiLock(mode, "coucou:coudrop_transfer").apply {
                setReferenceCounted(false)
            }.also { wifiLock = it }
        }
        if (!lock.isHeld) {
            runCatching { lock.acquire() }
        }
    }

    private fun releaseWifiLock() {
        wifiLock?.let { lock ->
            if (lock.isHeld) {
                runCatching { lock.release() }
            }
        }
    }

    companion object {
        private const val CHANNEL_ID = "coucou_coudrop_fgs"
        private const val ONGOING_NOTIFICATION_ID = 4201
        private const val EXTRA_ACTIVE_COUNT = "activeCount"
        private const val EXTRA_TRANSFERRING_COUNT = "transferringCount"
        private const val EXTRA_SUMMARY = "summary"

        private val serviceRunning = AtomicBoolean(false)
        private val lastActiveCount = AtomicInteger(0)
        private val fallbackLock = Any()
        @Volatile
        private var fallbackWifiLock: WifiManager.WifiLock? = null
        @Volatile
        private var lastNotifUpdateMs: Long = 0L

        private fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
                if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                    val ch = NotificationChannel(
                        CHANNEL_ID,
                        "Active File Transfers",
                        NotificationManager.IMPORTANCE_LOW,
                    ).apply {
                        description = "Keeps peer-to-peer file transfers reliable while the screen is off"
                        setShowBadge(false)
                    }
                    nm.createNotificationChannel(ch)
                }
            }
        }

        private fun buildNotification(context: Context, summary: String): Notification {
            val intent = Intent(context, MainActivity::class.java)
                .putExtra("screen", "coudrop")
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            val pi = PendingIntent.getActivity(
                context,
                ONGOING_NOTIFICATION_ID,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(context, CHANNEL_ID)
            } else {
                @Suppress("DEPRECATION")
                Notification.Builder(context)
            }
            return builder
                .setContentTitle("Coudrop transfer active")
                .setContentText(summary)
                .setSmallIcon(R.drawable.ic_stat_mochi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(pi)
                .build()
        }

        fun syncState(
            context: Context,
            activeCount: Int,
            transferringCount: Int,
            summary: String,
        ) {
            val appCtx = context.applicationContext
            lastActiveCount.set(activeCount)

            if (activeCount <= 0) {
                syncFallbackWifiLock(appCtx, false)
                if (serviceRunning.getAndSet(false)) {
                    runCatching { appCtx.stopService(Intent(appCtx, CoudropTransferService::class.java)) }
                }
                val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                runCatching { nm?.cancel(ONGOING_NOTIFICATION_ID) }
                return
            }

            ensureChannel(appCtx)
            syncFallbackWifiLock(appCtx, transferringCount > 0)

            val shouldStart = !serviceRunning.get()
            val svcIntent = Intent(appCtx, CoudropTransferService::class.java)
                .putExtra(EXTRA_ACTIVE_COUNT, activeCount)
                .putExtra(EXTRA_TRANSFERRING_COUNT, transferringCount)
                .putExtra(EXTRA_SUMMARY, summary)

            if (shouldStart) {
                runCatching {
                    appCtx.startForegroundService(svcIntent)
                }
            } else {
                val now = System.currentTimeMillis()
                if (now - lastNotifUpdateMs >= 750L) {
                    lastNotifUpdateMs = now
                    val nm = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                    runCatching { nm?.notify(ONGOING_NOTIFICATION_ID, buildNotification(appCtx, summary)) }
                }
            }
        }

        private fun syncFallbackWifiLock(context: Context, hold: Boolean) {
            synchronized(fallbackLock) {
                if (hold) {
                    val lock = fallbackWifiLock ?: run {
                        val wm = context.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return
                        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                        } else {
                            @Suppress("DEPRECATION")
                            WifiManager.WIFI_MODE_FULL_HIGH_PERF
                        }
                        wm.createWifiLock(mode, "coucou:coudrop_transfer_fallback").apply {
                            setReferenceCounted(false)
                        }.also { fallbackWifiLock = it }
                    }
                    if (!lock.isHeld) runCatching { lock.acquire() }
                } else {
                    fallbackWifiLock?.let { lock ->
                        if (lock.isHeld) runCatching { lock.release() }
                    }
                }
            }
        }
    }
}
