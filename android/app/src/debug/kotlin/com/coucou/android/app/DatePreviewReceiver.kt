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
 * A date from 29 December to 5 January also shows the year's recap, with made-up numbers.
 *
 * A date alone means 12:00. "off" (or anything that is not a date) goes back to the phone's clock. Nothing is saved: a restart of the app
 * is back on the real clock. It is here, and not in MainActivity, because the exported activity must never read an intent's extras.
 */
class DatePreviewReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val v = intent.getStringExtra("date")?.trim().orEmpty()
        val at = runCatching { if ("T" in v) java.time.LocalDateTime.parse(v) else java.time.LocalDate.parse(v).atTime(12, 0) }.getOrNull()
        (context.applicationContext as CoucouApp).model.preview(at, at?.let { sampleRecap(it.toLocalDate()) })
    }

    /** The recap as it could look on [date], or null outside its days. The numbers are invented and are never saved. */
    private fun sampleRecap(date: java.time.LocalDate): com.coucou.android.core.YearTotals? {
        val year = when {
            date.monthValue == 12 && date.dayOfMonth >= 29 -> date.year
            date.monthValue == 1 && date.dayOfMonth <= 5 -> date.year - 1
            else -> return null
        }
        val agents = mapOf("integration_claude" to 812, "agent_codex" to 271, "agent_gemini" to 164)
        return com.coucou.android.core.YearTotals(year, java.time.LocalDate.of(year, 1, 1), 1247, 3480, 96, agents)
    }
}
