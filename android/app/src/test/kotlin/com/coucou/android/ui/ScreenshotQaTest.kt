package com.coucou.android.ui

import android.app.Application
import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import com.coucou.android.Home
import com.coucou.android.app.AppModel
import com.coucou.android.app.CoucouApp
import com.coucou.android.core.Nav
import com.coucou.android.core.Screen
import com.coucou.android.core.Tab
import com.coucou.android.core.ThemeChoice
import com.coucou.android.core.VoicePhase
import com.coucou.android.core.VoiceProviderId
import com.coucou.android.core.VoiceTaskItem
import com.coucou.android.ui.coudrop.CoudropScreen
import java.io.File
import java.io.FileOutputStream
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = CoucouApp::class, sdk = [34], qualifiers = "w390dp-h844dp-xxhdpi")
class ScreenshotQaTest {
    private val rule = createAndroidComposeRule<ComponentActivity>()

    @get:Rule
    val ruleChain: RuleChain = RuleChain
        .outerRule(
            object : ExternalResource() {
                override fun before() {
                    val app = ApplicationProvider.getApplicationContext<Application>()
                    Shadows.shadowOf(app.packageManager).addActivityIfNotPresent(
                        ComponentName(app.packageName, ComponentActivity::class.java.name),
                    )
                }
            },
        )
        .around(rule)

    private val outDir = File("build/screenshots/after").apply { mkdirs() }

    private fun appModel(demo: Boolean = true): AppModel {
        val app = ApplicationProvider.getApplicationContext<Application>() as CoucouApp
        val m = app.model
        if (demo) m.startDemo() else m.stopDemo()
        m.currentVoiceTask = null
        m.voicePhase = VoicePhase.IDLE
        m.voicePartialText = ""
        m.voiceDraftTranscript = ""
        m.voiceRecordingState = com.coucou.android.core.VoiceRecordingState.IDLE
        m.voiceRecordingElapsedMs = 0L
        m.voiceHasAudioPreview = false
        m.voiceHistory = emptyList()
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        return m
    }

    private fun sampleVoiceTask(): VoiceTaskItem = VoiceTaskItem(
        id = "qa-voice-1",
        command = "Open Visual Studio Code and write a prompt in Antigravity",
        provider = VoiceProviderId.CLAUDE.id,
        mode = com.coucou.android.core.VoiceExecutionMode.AUTONOMOUS.id,
        phase = VoicePhase.COMPLETED,
        statusLine = "Verified workspace edits",
        steps = listOf(
            "Provider: Claude",
            "open_app · Visual Studio Code",
            "fs_write · VoiceSheet.kt",
        ),
        planSteps = listOf(
            com.coucou.android.core.PlanStepItem("s1", "Open Visual Studio Code", "desktop", "completed"),
            com.coucou.android.core.PlanStepItem("s2", "Write prompt in Antigravity", "desktop", "completed"),
        ),
        filesModified = listOf("VoiceSheet.kt", "HomePanel.kt"),
        replyText = "Opened Visual Studio Code and prepared your detailed prompt.",
        generatedPrompt = "Refactor the authentication middleware to enforce strict token rotation, add structured error taxonomy, and cover edge cases with deterministic unit tests.",
        acted = true,
        atMs = System.currentTimeMillis() - 60_000L,
    )

    private fun capture(
        name: String,
        theme: ThemeChoice,
        demo: Boolean = true,
        widthDp: Int? = null,
        fontScale: Float = 1f,
        seedVoice: Boolean = false,
        content: @Composable (AppModel) -> Unit,
    ) {
        val m = appModel(demo)
        if (seedVoice) {
            val task = sampleVoiceTask()
            m.currentVoiceTask = task
            m.voicePhase = VoicePhase.COMPLETED
            m.voiceHistory = listOf(
                task,
                VoiceTaskItem(
                    id = "qa-voice-2",
                    command = "Run desktop unit tests using Codex",
                    provider = VoiceProviderId.CODEX.id,
                    phase = VoicePhase.COMPLETED,
                    steps = listOf("Provider: Codex", "run_command · cargo test"),
                    replyText = "All 219 phone link unit tests passed.",
                    acted = true,
                    atMs = System.currentTimeMillis() - 300_000L,
                ),
            )
            m.voiceRms = 0.42f
        }
        rule.mainClock.autoAdvance = false
        rule.setContent {
            val cur = LocalDensity.current
            CompositionLocalProvider(
                LocalDensity provides Density(cur.density, cur.fontScale * fontScale),
            ) {
                CoucouTheme(theme = theme, dynamic = false) {
                    val mod = if (widthDp != null) {
                        Modifier.width(widthDp.dp).fillMaxSize().background(tokens().bg.c())
                    } else {
                        Modifier.fillMaxSize().background(tokens().bg.c())
                    }
                    Box(mod) {
                        content(m)
                    }
                }
            }
        }
        rule.mainClock.advanceTimeBy(100L)
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        rule.mainClock.advanceTimeBy(600L)
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        val decor = rule.activity.window.decorView
        val dm = rule.activity.resources.displayMetrics
        val wPx = if (widthDp != null) (widthDp * dm.density).toInt() else dm.widthPixels
        if (decor.width == 0 || decor.height == 0 || decor.width != wPx) {
            decor.measure(
                View.MeasureSpec.makeMeasureSpec(wPx, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(dm.heightPixels, View.MeasureSpec.EXACTLY),
            )
            decor.layout(0, 0, wPx, dm.heightPixels)
        }
        val w = decor.width.coerceAtLeast(wPx)
        val h = decor.height.coerceAtLeast(dm.heightPixels)
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        decor.draw(canvas)
        val file = File(outDir, "$name.png")
        FileOutputStream(file).use { out -> bmp.compress(Bitmap.CompressFormat.PNG, 100, out) }
        assertTrue("Screenshot missing or empty: ${file.absolutePath}", file.length() > 1000L)
        m.stopDemo()
        Shadows.shadowOf(Looper.getMainLooper()).idle()
    }

    @Composable
    private fun TabShell(selected: Tab, body: @Composable () -> Unit) {
        Column(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f).fillMaxWidth()) { body() }
            BottomBar(Nav.tabs(), selected, onSelect = {}, alert = true)
        }
    }

    @Composable
    private fun RenderHome(m: AppModel) {
        TabShell(Tab.HOME) {
            Home(
                model = m,
                onApprove = {},
                onOverlay = {},
                onSession = {},
                onScan = {},
                onHistory = {},
                onReview = {},
                onQuestion = {},
                onDiagnostics = {},
                onChat = {},
                onVoice = {},
                onLaunch = {},
            )
        }
    }

    @Test fun afterHomeDark() = capture("after_home_dark", ThemeChoice.DARK) { m ->
        RenderHome(m)
    }

    @Test fun afterHomeLight() = capture("after_home_light", ThemeChoice.LIGHT) { m ->
        RenderHome(m)
    }

    @Test fun afterHomeNarrowLargeFont() = capture(
        name = "after_home_360_largefont",
        theme = ThemeChoice.DARK,
        widthDp = 360,
        fontScale = 1.3f,
    ) { m ->
        RenderHome(m)
    }

    @Test fun afterVoiceSheetDark() = capture("after_voicesheet_dark", ThemeChoice.DARK, seedVoice = true) { m ->
        RenderHome(m)
        VoiceSheet(model = m, onDismiss = {}, onRequestMicPermission = {}, onOpenChat = {})
    }

    @Test fun afterVoiceSheetLight() = capture("after_voicesheet_light", ThemeChoice.LIGHT, seedVoice = true) { m ->
        RenderHome(m)
        VoiceSheet(model = m, onDismiss = {}, onRequestMicPermission = {}, onOpenChat = {})
    }

    @Test fun afterVoiceReviewDark() = capture("after_voicereview_dark", ThemeChoice.DARK) { m ->
        m.voiceRecordingState = com.coucou.android.core.VoiceRecordingState.REVIEWING_TRANSCRIPT
        m.voiceDraftTranscript = "Open Brave browser, open YouTube, search for React tutorials, and play a video."
        m.voiceRecordingElapsedMs = 14_000L
        m.voiceSegmentCount = 2
        m.voiceHasAudioPreview = true
        RenderHome(m)
        VoiceSheet(model = m, onDismiss = {}, onRequestMicPermission = {}, onOpenChat = {})
    }

    @Test fun afterActivityDark() = capture("after_activity_dark", ThemeChoice.DARK, seedVoice = true) { m ->
        TabShell(Tab.ACTIVITY) {
            ActivityScreen(model = m)
        }
    }

    @Test fun afterCoudropLight() = capture("after_coudrop_light", ThemeChoice.LIGHT) { m ->
        TabShell(Tab.COUDROP) {
            CoudropScreen(m, onBack = null)
        }
    }

    @Test fun afterSettingsLight() = capture("after_settings_light", ThemeChoice.LIGHT) { m ->
        TabShell(Tab.SETTINGS) {
            SettingsScreen(m, onHistory = {}, onGallery = {}, onWardrobe = {}, onOverlay = {}, onDiagnostics = {}, onLicences = {}, onCoudrop = {}, onRoom = {})
        }
    }

    @Test fun afterWardrobeDark() = capture("after_wardrobe_dark", ThemeChoice.DARK) { m ->
        m.updateSettings(m.settings.copy(outfit = "skin:alien"))
        WardrobeScreen(m, onBack = {})
    }

    @Test fun afterWardrobeNarrowLargeFont() = capture(
        name = "after_wardrobe_360_largefont",
        theme = ThemeChoice.LIGHT,
        widthDp = 360,
        fontScale = 1.3f,
    ) { m ->
        WardrobeScreen(m, onBack = {})
    }

    @Test fun afterRoomDark() = capture("after_room_dark", ThemeChoice.DARK) { m ->
        m.updateSettings(m.settings.copy(roomEnabled = true))
        RoomScreen(m, onBack = {}, onApprove = {}, onDeny = {}, onAnswerQuestion = {})
    }

    @Test fun afterRoomNarrowLargeFont() = capture(
        name = "after_room_360_largefont",
        theme = ThemeChoice.LIGHT,
        widthDp = 360,
        fontScale = 1.3f,
    ) { m ->
        m.updateSettings(m.settings.copy(roomEnabled = true))
        RoomScreen(m, onBack = {}, onApprove = {}, onDeny = {}, onAnswerQuestion = {})
    }

    @Test fun afterChatDark() = capture("after_chat_dark", ThemeChoice.DARK) { m ->
        ChatScreen(m, onHome = {}, onSettings = {}, onOpenVoice = {})
    }

    @Test fun afterPairingLight() = capture("after_pairing_light", ThemeChoice.LIGHT, demo = false) { m ->
        PairingScreen(m, onScan = {}, onAbout = {})
    }
}
