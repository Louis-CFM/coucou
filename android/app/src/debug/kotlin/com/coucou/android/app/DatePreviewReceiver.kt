package com.coucou.android.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * DEBUG BUILDS ONLY (this file lives in src/debug): pretend it is another day, to look at the winter and party screens outside their days.
 * From a computer with the phone connected (the app id is `com.coucou.android`, plus any suffix the build has):
 *
 *   adb shell am broadcast -n com.coucou.android/.app.DatePreviewReceiver -a com.coucou.android.debug.PREVIEW_DATE --es date 2026-12-25
 *   adb shell am broadcast -n com.coucou.android/.app.DatePreviewReceiver -a com.coucou.android.debug.PREVIEW_DATE --es date 2026-12-31T19:00
 *   adb shell am broadcast -n com.coucou.android/.app.DatePreviewReceiver -a com.coucou.android.debug.PREVIEW_DATE --es date off
 *
 * A date alone means 12:00. "off" (or anything that is not a date) goes back to the phone's clock. Nothing is saved: a restart of the app
 * is back on the real clock. It is here, and not in MainActivity, because the exported activity must never read an intent's extras.
 */
class DatePreviewReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val v = intent.getStringExtra("date")?.trim().orEmpty()
        val at = runCatching { if ("T" in v) java.time.LocalDateTime.parse(v) else java.time.LocalDate.parse(v).atTime(12, 0) }.getOrNull()
        (context.applicationContext as CoucouApp).model.preview(at)
    }
}
