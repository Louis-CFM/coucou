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
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.core.content.ContextCompat
import com.coucou.android.app.AppLanguage
import com.coucou.android.core.AutoSilenceTimeout
import com.coucou.android.core.VoiceCaptureMode
import com.coucou.android.core.VoiceTranscriptFilter
import java.util.Locale

/**
 * Multi-segment continuous speech capture controller for Coucou Mobile.
 * Prevents Android's single-shot SpeechRecognizer pause cutoff by accumulating partial and
 * finalized segments seamlessly across pauses, auto-chaining listening windows in Manual and
 * Push-to-Talk modes, and honoring configurable silence thresholds in Automatic mode.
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
    private var receivedAnySpeechInSession = false

    fun isAvailable(): Boolean = SpeechRecognizer.isRecognitionAvailable(context)

    fun hasMicPermission(): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    fun configure(captureMode: VoiceCaptureMode, autoSilenceMs: Long) {
        mode = captureMode
        silenceTimeoutMs = autoSilenceMs
    }

    fun start(captureMode: VoiceCaptureMode = mode, autoSilenceMs: Long = silenceTimeoutMs) {
        configure(captureMode, autoSilenceMs)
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
            receivedAnySpeechInSession = false
            startSegmentLocked()
        }
    }

    fun pause() {
        main.post {
            if (!sessionActive || paused) return@post
            paused = true
            finishRequested = false
            runCatching { recognizer?.stopListening() }
            main.postDelayed({
                if (paused) destroyInternal()
            }, 180L)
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
            // Guarantee bounded transition to Review if OS doesn't emit onResults rapidly
            main.postDelayed({
                if (finishRequested) {
                    finishSessionLocked()
                }
            }, 650L)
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
            override fun onReadyForSpeech(params: Bundle?) {
                onRms(0.15f)
            }

            override fun onBeginningOfSpeech() {
                receivedAnySpeechInSession = true
            }

            override fun onRmsChanged(rmsdB: Float) {
                val norm = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f)
                onRms(norm)
            }

            override fun onBufferReceived(buffer: ByteArray?) {}

            override fun onEndOfSpeech() {
                onRms(0f)
            }

            override fun onError(error: Int) {
                if (!sessionActive) return
                onRms(0f)
                if (finishRequested) {
                    finishSessionLocked()
                    return
                }
                if (paused) {
                    destroyInternal()
                    return
                }
                val recoverableTimeout = error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ||
                    error == SpeechRecognizer.ERROR_NO_MATCH
                if (recoverableTimeout && (mode == VoiceCaptureMode.MANUAL || mode == VoiceCaptureMode.PUSH_TO_TALK)) {
                    // User hasn't hit Stop/Pause yet — seamlessly continue multi-clause listening
                    main.postDelayed({ startSegmentLocked() }, 120L)
                    return
                }
                if (mode == VoiceCaptureMode.AUTO && recoverableTimeout && receivedAnySpeechInSession) {
                    finishSessionLocked()
                    return
                }
                val msg = when (error) {
                    SpeechRecognizer.ERROR_AUDIO -> "Microphone audio error."
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Microphone permission is missing."
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                        "Speech recognition network unavailable. Use HD Parakeet WAV or type instead."
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                        "No speech heard. Tap Record again and speak clearly."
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
                val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                if (!text.isNullOrBlank()) {
                    receivedAnySpeechInSession = true
                    onSegmentFinal(text)
                }
                onRms(0f)
                if (finishRequested || mode == VoiceCaptureMode.AUTO) {
                    finishSessionLocked()
                } else if (!paused) {
                    // Continuous Manual / Push-to-Talk: keep appending subsequent clauses cleanly
                    main.postDelayed({ startSegmentLocked() }, 110L)
                } else {
                    destroyInternal()
                }
            }

            override fun onPartialResults(partialResults: Bundle?) {
                if (!sessionActive || paused) return
                val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                if (!text.isNullOrBlank()) {
                    receivedAnySpeechInSession = true
                    onPartial(text)
                }
            }

            override fun onEvent(eventType: Int, params: Bundle?) {}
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
            if (lang.isNotBlank() && lang != "system") {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
            } else {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
            }
        }
        sr.startListening(intent)
    }

    private fun destroyInternal() {
        runCatching { recognizer?.destroy() }
        recognizer = null
    }
}

/**
 * Clean Android TTS reader for verified remote desktop voice outcomes.
 */
class RemoteVoiceSpeaker(
    private val context: Context,
    private val onSpeakingChanged: (Boolean) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private var tts: TextToSpeech? = null
    private var ready = false
    private var pendingLine: String? = null
    private var utteranceCounter = 0

    fun speak(text: String) {
        val cleaned = VoiceTranscriptFilter.clean(text) ?: return
        main.post {
            val engine = tts
            if (engine == null) {
                pendingLine = cleaned
                tts = TextToSpeech(context.applicationContext) { status ->
                    main.post {
                        ready = status == TextToSpeech.SUCCESS
                        if (ready) {
                            configureListener()
                            pendingLine?.let { line ->
                                pendingLine = null
                                speakNow(line)
                            }
                        } else {
                            onSpeakingChanged(false)
                        }
                    }
                }
            } else if (ready) {
                speakNow(cleaned)
            } else {
                pendingLine = cleaned
            }
        }
    }

    private fun configureListener() {
        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                main.post { onSpeakingChanged(true) }
            }

            override fun onDone(utteranceId: String?) {
                main.post { onSpeakingChanged(false) }
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                main.post { onSpeakingChanged(false) }
            }

            override fun onError(utteranceId: String?, errorCode: Int) {
                main.post { onSpeakingChanged(false) }
            }
        })
    }

    private fun speakNow(text: String) {
        val engine = tts ?: return
        val lang = AppLanguage.current(context)
        val locale = if (lang.isBlank() || lang == "system") Locale.getDefault() else Locale.forLanguageTag(lang)
        runCatching { engine.language = locale }
        val id = "coucou_voice_${++utteranceCounter}"
        onSpeakingChanged(true)
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, id)
    }

    fun stop() {
        main.post {
            pendingLine = null
            runCatching { tts?.stop() }
            onSpeakingChanged(false)
        }
    }

    fun destroy() {
        main.post {
            pendingLine = null
            runCatching { tts?.stop() }
            runCatching { tts?.shutdown() }
            tts = null
            ready = false
        }
    }
}
