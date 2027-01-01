package com.coucou.android.app

import android.content.Context
import com.coucou.android.core.YearRecapStorage

/** The year's running totals (counts only), in this app's private preferences. They stay on the phone: nothing sends them anywhere. */
class YearRecapStore(context: Context) : YearRecapStorage {
    private val prefs = context.getSharedPreferences("year_recap", Context.MODE_PRIVATE)

    override fun read(): String = prefs.getString(KEY, "") ?: ""

    override fun write(raw: String) {
        prefs.edit().putString(KEY, raw).apply()
    }

    private companion object {
        const val KEY = "state"
    }
}
