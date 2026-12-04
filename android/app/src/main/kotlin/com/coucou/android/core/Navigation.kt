package com.coucou.android.core

/** The four flagship destinations of Coucou Mobile's Apple-style bottom bar. */
enum class Tab { HOME, ACTIVITY, COUDROP, SETTINGS }

/** Every screen of the app. Tabs are roots; sub-pages push above them with Back chevron. */
enum class Screen { HOME, ACTIVITY, COUDROP, SETTINGS, CHAT, HISTORY, SESSION, GALLERY, WARDROBE, ROOM, DIAGNOSTICS, LICENCES, SCAN }

/**
 * Navigation state machine. Pure, deterministic, and unit-tested:
 * - Bottom bar presents Home, Activity, CouDrop, and Settings on all primary screens (hides when keyboard opens or inside sub-pages).
 * - Back always ascends cleanly one level up, or exits from Home.
 */
object Nav {
    fun tabs(): List<Tab> = listOf(Tab.HOME, Tab.ACTIVITY, Tab.COUDROP, Tab.SETTINGS)

    fun screenOf(tab: Tab): Screen = when (tab) {
        Tab.HOME -> Screen.HOME
        Tab.ACTIVITY -> Screen.ACTIVITY
        Tab.COUDROP -> Screen.COUDROP
        Tab.SETTINGS -> Screen.SETTINGS
    }

    /** The tab a screen belongs to, so the bar highlights it cleanly. */
    fun tabOf(screen: Screen): Tab? = when (screen) {
        Screen.HOME -> Tab.HOME
        Screen.ACTIVITY, Screen.HISTORY -> Tab.ACTIVITY
        Screen.COUDROP -> Tab.COUDROP
        Screen.SETTINGS, Screen.ROOM, Screen.GALLERY, Screen.WARDROBE, Screen.DIAGNOSTICS, Screen.LICENCES -> Tab.SETTINGS
        Screen.CHAT, Screen.SESSION, Screen.SCAN -> null
    }

    fun barVisible(screen: Screen, keyboardOpen: Boolean): Boolean =
        !keyboardOpen && screen in setOf(Screen.HOME, Screen.ACTIVITY, Screen.COUDROP, Screen.SETTINGS)

    /** One level up, or null when Back should leave the app. */
    fun back(screen: Screen): Screen? = when (screen) {
        Screen.HOME -> null
        Screen.ACTIVITY, Screen.COUDROP, Screen.SETTINGS, Screen.CHAT, Screen.SESSION, Screen.SCAN -> Screen.HOME
        Screen.HISTORY -> Screen.ACTIVITY
        Screen.ROOM, Screen.GALLERY, Screen.WARDROBE, Screen.DIAGNOSTICS, Screen.LICENCES -> Screen.SETTINGS
    }
}
