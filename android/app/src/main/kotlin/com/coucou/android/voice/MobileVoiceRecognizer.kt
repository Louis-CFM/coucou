package com.coucou.android.voice

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.content.ContextCompat
import com.coucou.android.app.AppLanguage
import com.coucou.android.core.AutoSilenceTimeout
import com.coucou.android.core.VoiceCaptureMode
import java.util.Locale

/**
 * Contextual, foreground-only speech capture using Android's OS [SpeechRecognizer].
 * Captured speech only fills the editable prompt inside the new-session sheet; it never auto-sends
 * and never records in the background.
 */
class MobileVoiceRecognizer(
    private val context: Context,
    private val onPartial: (String) -> Unit,
    private val onSegmentFinal: (String) -> Unit,
    private val onFinished: () -> Unit,
    private val onRms: (Float) -> Unit,
    private val onError: (String) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var sessionActive = false
    private var paused = false
    private var finishRequested = false
    private var mode: VoiceCaptureMode = VoiceCaptureMode.MANUAL
    private var silenceTimeoutMs: Long = AutoSilenceTimeout.BALANCED_3000.ms
    private var receivedAnySpeech = false

    fun isAvailable(): Boolean = SpeechRecognizer.isRecognitionAvailable(context)

    fun hasMicPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun start(captureMode: VoiceCaptureMode = mode, autoSilenceMs: Long = silenceTimeoutMs) {
        mode = captureMode
        silenceTimeoutMs = autoSilenceMs
        main.post {
            if (!hasMicPermission()) {
                onError("Microphone permission is required.")
                return@post
            }
            if (!isAvailable()) {
                onError("Speech recognition service is not available on this device.")
                return@post
            }
            destroyInternal()
            sessionActive = true
            paused = false
            finishRequested = false
            receivedAnySpeech = false
            startSegmentLocked()
        }
    }

    fun pause() {
        main.post {
            if (!sessionActive || paused) return@post
            paused = true
            finishRequested = false
            runCatching { recognizer?.stopListening() }
            main.postDelayed({ if (paused) destroyInternal() }, 180L)
        }
    }

    fun resume() {
        main.post {
            if (!sessionActive || !paused) return@post
            if (!hasMicPermission() || !isAvailable()) {
                onError("Unable to resume voice recognition.")
                return@post
            }
            paused = false
            finishRequested = false
            startSegmentLocked()
        }
    }

    fun stop() {
        main.post {
            if (!sessionActive) {
                onFinished()
                return@post
            }
            paused = false
            finishRequested = true
            runCatching { recognizer?.stopListening() }
            main.postDelayed({ if (finishRequested) finishSessionLocked() }, 650L)
        }
    }

    fun cancel() {
        main.post {
            sessionActive = false
            paused = false
            finishRequested = false
            destroyInternal()
        }
    }

    fun release() = cancel()

    private fun finishSessionLocked() {
        sessionActive = false
        paused = false
        finishRequested = false
        destroyInternal()
        onFinished()
    }

    private fun startSegmentLocked() {
        if (!sessionActive || paused || finishRequested) return
        destroyInternal()
        val sr = SpeechRecognizer.createSpeechRecognizer(context.applicationContext)
        recognizer = sr
        sr.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) = onRms(0.15f)
            override fun onBeginningOfSpeech() { receivedAnySpeech = true }
            override fun onRmsChanged(rmsdB: Float) = onRms(((rmsdB + 2f) / 12f).coerceIn(0f, 1f))
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() = onRms(0f)
            override fun onEvent(eventType: Int, params: Bundle?) {}

            override fun onError(error: Int) {
                if (!sessionActive) return
                onRms(0f)
                if (finishRequested) { finishSessionLocked(); return }
                if (paused) { destroyInternal(); return }
                val recoverable = error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || error == SpeechRecognizer.ERROR_NO_MATCH
                if (recoverable && (mode == VoiceCaptureMode.MANUAL || mode == VoiceCaptureMode.PUSH_TO_TALK)) {
                    main.postDelayed({ startSegmentLocked() }, 120L)
                    return
                }
                if (mode == VoiceCaptureMode.AUTO && recoverable && receivedAnySpeech) {
                    finishSessionLocked()
                    return
                }
                val msg = when (error) {
                    SpeechRecognizer.ERROR_AUDIO -> "Microphone audio error."
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Microphone permission is missing."
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                        "Speech recognition network unavailable. Type your instruction instead."
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                        "No speech heard. Try again or type your instruction."
                    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "Speech recognizer is busy; please retry."
                    else -> "Voice recognition interrupted (code $error)."
                }
                sessionActive = false
                paused = false
                finishRequested = false
                destroyInternal()
                onError(msg)
            }

            override fun onResults(results: Bundle?) {
                if (!sessionActive) return
                onRms(0f)
                val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                if (!text.isNullOrBlank()) {
                    receivedAnySpeech = true
                    onSegmentFinal(text)
                }
                when {
                    finishRequested || mode == VoiceCaptureMode.AUTO -> finishSessionLocked()
                    !paused -> main.postDelayed({ startSegmentLocked() }, 110L)
                    else -> destroyInternal()
                }
            }

            override fun onPartialResults(partialResults: Bundle?) {
                if (!sessionActive || paused) return
                val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                if (!text.isNullOrBlank()) {
                    receivedAnySpeech = true
                    onPartial(text)
                }
            }
        })

        val lang = AppLanguage.current(context)
        val silenceExtra = when (mode) {
            VoiceCaptureMode.MANUAL, VoiceCaptureMode.PUSH_TO_TALK -> 15_000L
            VoiceCaptureMode.AUTO -> silenceTimeoutMs.coerceIn(1500L, 10_000L)
        }
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, silenceExtra)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, silenceExtra)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 60_000L)
            putExtra(
                RecognizerIntent.EXTRA_LANGUAGE,
                if (lang.isNotBlank() && lang != "system") lang else Locale.getDefault().toLanguageTag(),
            )
        }
        sr.startListening(intent)
    }

    private fun destroyInternal() {
        runCatching { recognizer?.destroy() }
        recognizer = null
    }
}
