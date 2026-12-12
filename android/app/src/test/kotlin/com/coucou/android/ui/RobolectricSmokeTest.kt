package com.coucou.android.ui

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import com.coucou.android.core.Tab
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

/** Verifies Robolectric + Compose UI test infrastructure renders upstream components in both debug and release unit test variants. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RobolectricSmokeTest {
    @get:Rule
    val composeRule = createEmptyComposeRule()

    @Test
    fun bottomBarRendersTabsAndDispatchesSelection() {
        val appContext = ApplicationProvider.getApplicationContext<Context>()
        val component = ComponentName(appContext, ComponentActivity::class.java)
        Shadows.shadowOf(appContext.packageManager).addOrUpdateActivity(
            ActivityInfo().apply {
                name = component.className
                packageName = component.packageName
            },
        )

        var selected: Tab? = null
        ActivityScenario.launch<ComponentActivity>(Intent.makeMainActivity(component)).use { scenario ->
            scenario.onActivity { activity ->
                activity.setContent {
                    CoucouTheme {
                        BottomBar(
                            tabs = listOf(Tab.HOME, Tab.CHAT, Tab.SETTINGS),
                            selected = Tab.HOME,
                            onSelect = { selected = it },
                            alert = false,
                        )
                    }
                }
            }

            composeRule.onNodeWithText("Home").assertIsDisplayed()
            composeRule.onNodeWithText("Chat").assertIsDisplayed()
            composeRule.onNodeWithText("Settings").assertIsDisplayed()
            composeRule.onNodeWithText("Settings").performClick()
        }

        assertEquals(Tab.SETTINGS, selected)
    }
}
