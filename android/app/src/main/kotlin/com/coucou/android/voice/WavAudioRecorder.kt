package com.coucou.android.voice

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlin.math.sqrt

/**
 * 16 kHz Mono 16-bit PCM -> WAV voice-note capture with pause/resume segment appending,
 * normalized RMS metering, local playback preview, and safe cache file cleanup.
 */
class WavAudioRecorder(
    private val context: Context,
    private val onRmsChanged: (Float) -> Unit,
    private val onDurationChanged: (Long) -> Unit,
    private val onError: (String) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val recordingFlag = AtomicBoolean(false)
    private val pcmBuffer = ByteArrayOutputStream()
    private var captureThread: Thread? = null
    private var player: MediaPlayer? = null
    private var wavFile: File? = null

    val hasWavFile: Boolean
        get() = wavFile?.isFile == true && (wavFile?.length() ?: 0L) > 44L

    val recordedDurationMs: Long
        get() = synchronized(pcmBuffer) {
            (pcmBuffer.size().toLong() * 1000L) / (SAMPLE_RATE * 2L)
        }

    fun startFresh() {
        stopPlayback()
        stopCaptureThread()
        synchronized(pcmBuffer) { pcmBuffer.reset() }
        wavFile?.delete()
        wavFile = null
        main.post { onDurationChanged(0L) }
        resumeCapture()
    }

    @SuppressLint("MissingPermission")
    fun resumeCapture() {
        if (recordingFlag.get()) return
        val permitted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED
        if (!permitted) {
            main.post { onError("Microphone permission is required.") }
            return
        }

        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minBuf <= 0) {
            main.post { onError("Audio hardware cannot initialize microphone input.") }
            return
        }
        val bufSize = maxOf(minBuf * 2, SAMPLE_RATE / 5 * 2)
        val record = runCatching {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufSize,
            )
        }.getOrNull() ?: runCatching {
            AudioRecord(
                MediaRecorder.AudioSource.MIC,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufSize,
            )
        }.getOrNull()

        if (record == null || record.state != AudioRecord.STATE_INITIALIZED) {
            runCatching { record?.release() }
            main.post { onError("Could not start audio recorder.") }
            return
        }

        recordingFlag.set(true)
        captureThread = thread(name = "coucou-wav-cap", isDaemon = true) {
            val shortBuf = ShortArray(FRAME_SAMPLES)
            val byteBuf = ByteArray(FRAME_SAMPLES * 2)
            var lastUiMs = 0L
            try {
                record.startRecording()
                while (recordingFlag.get()) {
                    val read = record.read(shortBuf, 0, FRAME_SAMPLES)
                    if (read <= 0) continue
                    var sumSq = 0.0
                    var accepted = false
                    synchronized(pcmBuffer) {
                        if (pcmBuffer.size() + read * 2 <= MAX_PCM_BYTES) {
                            for (i in 0 until read) {
                                val s = shortBuf[i]
                                sumSq += (s / 32768.0) * (s / 32768.0)
                                byteBuf[i * 2] = (s.toInt() and 0xFF).toByte()
                                byteBuf[i * 2 + 1] = ((s.toInt() ushr 8) and 0xFF).toByte()
                            }
                            pcmBuffer.write(byteBuf, 0, read * 2)
                            accepted = true
                        }
                    }
                    if (!accepted) {
                        recordingFlag.set(false)
                        break
                    }
                    val rms = (sqrt(sumSq / read) * 3.2).toFloat().coerceIn(0.04f, 1f)
                    val now = System.currentTimeMillis()
                    if (now - lastUiMs >= 65L) {
                        lastUiMs = now
                        val dur = recordedDurationMs
                        main.post {
                            onRmsChanged(rms)
                            onDurationChanged(dur)
                        }
                    }
                }
            } catch (_: Throwable) {
                main.post { onError("Audio recording interrupted.") }
            } finally {
                runCatching { record.stop() }
                runCatching { record.release() }
            }
        }
    }

    fun pauseCapture() {
        stopCaptureThread()
        val dur = recordedDurationMs
        main.post {
            onRmsChanged(0f)
            onDurationChanged(dur)
        }
    }

    fun finalizeWav(): File? {
        stopCaptureThread()
        val raw = synchronized(pcmBuffer) { pcmBuffer.toByteArray() }
        if (raw.size < SAMPLE_RATE / 4 * 2) {
            return null
        }
        val dir = File(context.cacheDir, "voice_notes").apply { mkdirs() }
        val file = File(dir, "capture_${System.currentTimeMillis()}.wav")
        wavFile?.delete()
        FileOutputStream(file).use { out ->
            out.write(buildWavHeader(raw.size))
            out.write(raw)
        }
        wavFile = file
        main.post { onRmsChanged(0f) }
        return file
    }

    fun readWavBytes(): ByteArray? {
        val f = wavFile ?: finalizeWav() ?: return null
        if (!f.isFile || f.length() <= 44L) return null
        return runCatching { f.readBytes() }.getOrNull()
    }

    fun readBase64Chunks(chunkRawBytes: Int = 20_000): List<String>? {
        val bytes = readWavBytes() ?: return null
        val out = mutableListOf<String>()
        var offset = 0
        while (offset < bytes.size) {
            val end = minOf(offset + chunkRawBytes, bytes.size)
            out.add(Base64.encodeToString(bytes, offset, end - offset, Base64.NO_WRAP))
            offset = end
        }
        return out
    }

    fun playRecording(onPlayingChanged: (Boolean) -> Unit) {
        stopPlayback()
        val file = wavFile ?: finalizeWav()
        if (file == null || !file.isFile) {
            onPlayingChanged(false)
            return
        }
        runCatching {
            val mp = MediaPlayer()
            mp.setDataSource(file.absolutePath)
            mp.setOnCompletionListener {
                stopPlayback()
                onPlayingChanged(false)
            }
            mp.setOnErrorListener { _, _, _ ->
                stopPlayback()
                onPlayingChanged(false)
                true
            }
            mp.prepare()
            mp.start()
            player = mp
            onPlayingChanged(true)
        }.onFailure {
            stopPlayback()
            onPlayingChanged(false)
        }
    }

    fun stopPlayback() {
        runCatching { player?.stop() }
        runCatching { player?.release() }
        player = null
    }

    fun discard() {
        stopPlayback()
        stopCaptureThread()
        synchronized(pcmBuffer) { pcmBuffer.reset() }
        wavFile?.delete()
        wavFile = null
        main.post {
            onRmsChanged(0f)
            onDurationChanged(0L)
        }
    }

    private fun stopCaptureThread() {
        recordingFlag.set(false)
        captureThread?.join(350L)
        captureThread = null
    }

    companion object {
        const val SAMPLE_RATE = 16_000
        private const val FRAME_SAMPLES = 480
        private const val MAX_PCM_BYTES = 4_500_000 // ~140s mono 16kHz 16-bit

        fun buildWavHeader(pcmBytes: Int, sampleRate: Int = SAMPLE_RATE, channels: Int = 1): ByteArray {
            val totalDataLen = pcmBytes + 36
            val byteRate = sampleRate * channels * 2
            val blockAlign = channels * 2
            val h = ByteArray(44)
            h[0] = 'R'.code.toByte(); h[1] = 'I'.code.toByte(); h[2] = 'F'.code.toByte(); h[3] = 'F'.code.toByte()
            writeIntLe(h, 4, totalDataLen)
            h[8] = 'W'.code.toByte(); h[9] = 'A'.code.toByte(); h[10] = 'V'.code.toByte(); h[11] = 'E'.code.toByte()
            h[12] = 'f'.code.toByte(); h[13] = 'm'.code.toByte(); h[14] = 't'.code.toByte(); h[15] = ' '.code.toByte()
            writeIntLe(h, 16, 16)
            writeShortLe(h, 20, 1)
            writeShortLe(h, 22, channels)
            writeIntLe(h, 24, sampleRate)
            writeIntLe(h, 28, byteRate)
            writeShortLe(h, 32, blockAlign)
            writeShortLe(h, 34, 16)
            h[36] = 'd'.code.toByte(); h[37] = 'a'.code.toByte(); h[38] = 't'.code.toByte(); h[39] = 'a'.code.toByte()
            writeIntLe(h, 40, pcmBytes)
            return h
        }

        private fun writeIntLe(buf: ByteArray, off: Int, v: Int) {
            buf[off] = (v and 0xFF).toByte()
            buf[off + 1] = ((v ushr 8) and 0xFF).toByte()
            buf[off + 2] = ((v ushr 16) and 0xFF).toByte()
            buf[off + 3] = ((v ushr 24) and 0xFF).toByte()
        }

        private fun writeShortLe(buf: ByteArray, off: Int, v: Int) {
            buf[off] = (v and 0xFF).toByte()
            buf[off + 1] = ((v ushr 8) and 0xFF).toByte()
        }
    }
}
