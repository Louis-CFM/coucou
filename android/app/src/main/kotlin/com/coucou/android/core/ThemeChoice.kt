package com.coucou.android.core

/** Settings > Theme: follow the phone (the default), or always light, or always dark. */
enum class ThemeChoice(val key: String) {
    SYSTEM("system"), LIGHT("light"), DARK("dark"),

    /** The imported theme file (see [CustomTheme]); with no usable file it behaves like SYSTEM. */
    CUSTOM("custom");

    companion object {
        /** An unknown or missing key follows the system. */
        fun parse(key: String?): ThemeChoice = values().firstOrNull { it.key == key } ?: SYSTEM
    }
}

object ThemePolicy {
    /** Whether the dark set is in force, given the choice and whether the phone is in dark mode. */
    fun dark(choice: ThemeChoice, systemDark: Boolean): Boolean = when (choice) {
        ThemeChoice.LIGHT -> false
        ThemeChoice.DARK -> true
        ThemeChoice.SYSTEM -> systemDark
        // A custom theme sets its own lightness (CustomTheme.Parsed.tokens.isDark); this is the fallback when the file is gone or unreadable.
        ThemeChoice.CUSTOM -> systemDark
    }

    /** The imported theme, when [choice] is CUSTOM and [json] still parses; null otherwise (the system / light / dark sets apply). */
    fun custom(choice: ThemeChoice, json: String): CustomTheme.Parsed? = if (choice == ThemeChoice.CUSTOM) CustomTheme.parse(json) else null

    fun tokens(choice: ThemeChoice, systemDark: Boolean): Tokens = if (dark(choice, systemDark)) Tokens.DARK else Tokens.LIGHT

    /** The Material You colours need Android 12 (API 31); before that the switch has nothing to follow. */
    fun dynamicAvailable(sdk: Int): Boolean = sdk >= 31
}
