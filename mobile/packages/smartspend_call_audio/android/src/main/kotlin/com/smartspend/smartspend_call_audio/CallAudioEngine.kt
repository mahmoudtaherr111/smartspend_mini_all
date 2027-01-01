package com.smartspend.smartspend_call_audio

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * One call's audio on Android: the microphone and the assistant's voice on the same audio session, in
 * communication mode, so the platform's echo canceller hears what the speaker plays.
 *
 * - Capture: `AudioRecord` from `VOICE_COMMUNICATION` at 16 kHz mono, cut into 20 ms frames on its own thread.
 * - Playback: `AudioTrack` (`USAGE_VOICE_COMMUNICATION`, speech) at 24 kHz mono, fed by a queue on its own thread
 *   that holds back the first sound until the jitter cushion is full.
 * - Echo canceller, noise suppressor and automatic gain on the record session, when the phone ships them.
 * - `MODE_IN_COMMUNICATION` and audio focus for voice communication, both given back on [stop].
 *
 * All calls come from the main thread; [emit] is called from any thread and must hop to the main thread itself.
 */
class CallAudioEngine(
    private val context: Context,
    private val emit: (CallAudioEvent) -> Unit,
) {
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val main = Handler(Looper.getMainLooper())

    private var record: AudioRecord? = null
    private var track: AudioTrack? = null
    private var echo: AcousticEchoCanceler? = null
    private var noise: NoiseSuppressor? = null
    private var gain: AutomaticGainControl? = null
    private var focusRequest: AudioFocusRequest? = null
    private var focusListener: AudioManager.OnAudioFocusChangeListener? = null
    private var previousMode = AudioManager.MODE_NORMAL
    private var previousSpeaker = false

    private var captureThread: Thread? = null
    private var playbackThread: Thread? = null

    @Volatile private var running = false
    @Volatile private var muted = false
    @Volatile private var interrupted = false
    @Volatile private var epoch = 0

    private val queue = LinkedBlockingQueue<ByteArray>()
    private val aligner = SampleAligner()
    private var config: CallAudioConfig? = null
    private var desiredRoute = CallAudioRoute.SPEAKER

    val isRunning: Boolean get() = running

    private val deviceCallback = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
            val added = addedDevices.mapNotNull { RouteMapping.routeOf(it.type) }
            val cfg = config
            when {
                CallAudioRoute.WIRED in added -> applyRoute(CallAudioRoute.WIRED)
                CallAudioRoute.BLUETOOTH in added && cfg?.allowBluetooth == true ->
                    applyRoute(CallAudioRoute.BLUETOOTH)
            }
            emitRoute()
        }

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
            if (currentRoute() !in availableRoutes()) applyRoute(desiredRoute)
            emitRoute()
        }
    }

    /** Starts capturing and playing. Throws [IllegalStateException] with a short code when the audio cannot start. */
    fun start(config: CallAudioConfig) {
        if (running) stop()
        this.config = config
        desiredRoute = if (config.startOnSpeaker) CallAudioRoute.SPEAKER else CallAudioRoute.EARPIECE
        muted = false
        interrupted = false

        previousMode = audioManager.mode
        @Suppress("DEPRECATION")
        previousSpeaker = audioManager.isSpeakerphoneOn
        audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
        requestFocus()

        try {
            // Without the microphone (refused) only the assistant's voice plays, on a session of its own.
            val recorder = if (config.captureMicrophone) buildRecord() else null
            val sessionId = recorder?.audioSessionId ?: audioManager.generateAudioSessionId()
            if (recorder != null) attachEffects(sessionId)
            val player = buildTrack(sessionId, config.playbackCushionMillis.toInt())
            record = recorder
            track = player
            running = true
            epoch++
            queue.clear()
            aligner.reset()
            recorder?.startRecording()
            if (recorder != null && recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                throw IllegalStateException("microphone-busy")
            }
        } catch (error: Throwable) {
            teardown()
            throw if (error is IllegalStateException) error else IllegalStateException("audio-start-failed", error)
        }

        applyRoute(desiredRoute)
        audioManager.registerAudioDeviceCallback(deviceCallback, main)
        if (record != null) {
            captureThread = Thread({ captureLoop() }, "call-audio-capture").also {
                it.priority = Thread.MAX_PRIORITY
                it.start()
            }
        }
        playbackThread = Thread({ playbackLoop(config.playbackCushionMillis.toInt()) }, "call-audio-playback").also {
            it.start()
        }
        emitRoute()
    }

    fun stop() {
        if (!running && record == null && track == null) return
        running = false
        epoch++
        queue.clear()
        captureThread?.join(300)
        playbackThread?.join(300)
        captureThread = null
        playbackThread = null
        teardown()
    }

    fun setMuted(value: Boolean) {
        muted = value
    }

    fun play(pcm16: ByteArray) {
        if (!running) return
        val whole = aligner.align(pcm16)
        if (whole.isNotEmpty()) queue.offer(whole)
    }

    fun flushPlayback() {
        epoch++
        queue.clear()
        aligner.reset()
        val player = track ?: return
        try {
            player.pause()
            player.flush()
        } catch (_: IllegalStateException) {
            // The track was released by a stop that raced this call: nothing is left to flush.
        }
    }

    /** Reclaims audio focus after a permanent or transient loss (e.g. another app played media). */
    fun resumeAudio(): Boolean {
        if (!running) return false
        if (!interrupted) return true
        if (!requestFocus()) return false
        audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
        interrupted = false
        applyRoute(preferredActiveRoute())
        emitRoute()
        emit(InterruptionEvent(began = false))
        return true
    }

    fun setRoute(route: CallAudioRoute) {
        desiredRoute = if (route == CallAudioRoute.SPEAKER || route == CallAudioRoute.EARPIECE) route else desiredRoute
        applyRoute(route)
        emitRoute()
    }

    fun availableRoutes(): List<CallAudioRoute> {
        val types = try {
            devices().map { it.type }
        } catch (_: SecurityException) {
            emptyList()
        }
        return RouteMapping.available(types)
    }

    fun currentRoute(): CallAudioRoute {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val device = audioManager.communicationDevice
            val route = device?.let { RouteMapping.routeOf(it.type) }
            if (route != null) return route
        } else {
            @Suppress("DEPRECATION")
            if (audioManager.isBluetoothScoOn) return CallAudioRoute.BLUETOOTH
            if (hasWired()) return CallAudioRoute.WIRED
            @Suppress("DEPRECATION")
            return if (audioManager.isSpeakerphoneOn) CallAudioRoute.SPEAKER else CallAudioRoute.EARPIECE
        }
        return desiredRoute
    }

    // --- set up ---

    private fun buildRecord(): AudioRecord {
        val minimum = AudioRecord.getMinBufferSize(
            PcmFormat.INPUT_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minimum <= 0) throw IllegalStateException("microphone-unsupported")
        val size = maxOf(minimum * 2, PcmFormat.FRAME_BYTES * 8)
        val recorder = AudioRecord.Builder()
            .setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION)
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(PcmFormat.INPUT_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                    .build(),
            )
            .setBufferSizeInBytes(size)
            .build()
        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder.release()
            throw IllegalStateException("microphone-busy")
        }
        return recorder
    }

    private fun buildTrack(sessionId: Int, cushionMillis: Int): AudioTrack {
        val minimum = AudioTrack.getMinBufferSize(
            PcmFormat.OUTPUT_RATE,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minimum <= 0) throw IllegalStateException("speaker-unsupported")
        // Room for the cushion and a second of speech: the writer blocks when it is full, which paces the queue.
        val size = maxOf(minimum, PcmFormat.bytesFor(cushionMillis + 1000, PcmFormat.OUTPUT_RATE))
        return AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(PcmFormat.OUTPUT_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build(),
            )
            .setTransferMode(AudioTrack.MODE_STREAM)
            .setBufferSizeInBytes(size)
            .setSessionId(sessionId)
            .build()
    }

    private fun attachEffects(sessionId: Int) {
        if (AcousticEchoCanceler.isAvailable()) {
            echo = AcousticEchoCanceler.create(sessionId)?.also { it.enabled = true }
        }
        if (NoiseSuppressor.isAvailable()) {
            noise = NoiseSuppressor.create(sessionId)?.also { it.enabled = true }
        }
        if (AutomaticGainControl.isAvailable()) {
            gain = AutomaticGainControl.create(sessionId)?.also { it.enabled = true }
        }
    }

    private fun requestFocus(): Boolean {
        val listener = focusListener ?: AudioManager.OnAudioFocusChangeListener { change ->
            if (!running) return@OnAudioFocusChangeListener
            when (change) {
                AudioManager.AUDIOFOCUS_GAIN -> {
                    interrupted = false
                    audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
                    applyRoute(preferredActiveRoute())
                    emitRoute()
                    emit(InterruptionEvent(began = false))
                }
                AudioManager.AUDIOFOCUS_LOSS,
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                    interrupted = true
                    flushPlayback()
                    emit(InterruptionEvent(began = true))
                }
                // Ducking by another app: a call is speech, so it keeps going.
                else -> Unit
            }
        }.also { focusListener = it }
        val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val request = focusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build(),
                )
                .setOnAudioFocusChangeListener(listener, main)
                .build()
                .also { focusRequest = it }
            audioManager.requestAudioFocus(request)
        } else {
            @Suppress("DEPRECATION")
            audioManager.requestAudioFocus(
                listener,
                AudioManager.STREAM_VOICE_CALL,
                AudioManager.AUDIOFOCUS_GAIN_TRANSIENT,
            )
        }
        return result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }

    private fun teardown() {
        try {
            audioManager.unregisterAudioDeviceCallback(deviceCallback)
        } catch (_: IllegalArgumentException) {
            // It was never registered: start failed before it.
        }
        record?.let {
            try {
                it.stop()
            } catch (_: IllegalStateException) {
            }
            it.release()
        }
        track?.let {
            try {
                it.pause()
                it.flush()
            } catch (_: IllegalStateException) {
            }
            it.release()
        }
        record = null
        track = null
        echo?.release()
        noise?.release()
        gain?.release()
        echo = null
        noise = null
        gain = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
        } else {
            @Suppress("DEPRECATION")
            focusListener?.let { audioManager.abandonAudioFocus(it) }
        }
        focusRequest = null
        focusListener = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audioManager.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            audioManager.stopBluetoothSco()
            @Suppress("DEPRECATION")
            audioManager.isBluetoothScoOn = false
        }
        @Suppress("DEPRECATION")
        audioManager.isSpeakerphoneOn = previousSpeaker
        audioManager.mode = previousMode
    }

    // --- threads ---

    private fun captureLoop() {
        val recorder = record ?: return
        val buffer = ByteArray(PcmFormat.FRAME_BYTES)
        val slicer = FrameSlicer()
        while (running) {
            val read = recorder.read(buffer, 0, buffer.size)
            if (read <= 0) {
                if (running) {
                    emit(CallAudioErrorEvent(code = "capture-failed"))
                }
                return
            }
            if (muted || interrupted) {
                slicer.reset()
                continue
            }
            slicer.push(buffer, read) { frame -> emit(MicFrameEvent(pcm16 = frame)) }
        }
    }

    private fun playbackLoop(cushionMillis: Int) {
        val player = track ?: return
        val gate = CushionGate(PcmFormat.bytesFor(cushionMillis, PcmFormat.OUTPUT_RATE), MAX_CUSHION_WAIT_MILLIS)
        var seen = epoch
        var writtenBytes = 0L
        while (running) {
            if (seen != epoch) {
                seen = epoch
                gate.reset()
                writtenBytes = 0
            }
            val chunk = queue.poll(25, TimeUnit.MILLISECONDS)
            val now = System.nanoTime() / 1_000_000
            if (chunk == null) {
                if (!gate.started && gate.onIdle(now)) startTrack(player)
                if (gate.started && writtenBytes > 0 && drained(player, writtenBytes)) {
                    emit(PlaybackDrainedEvent())
                    finishUtterance(player)
                    gate.reset()
                    writtenBytes = 0
                }
                continue
            }
            if (!gate.started && gate.onData(chunk.size, now)) {
                // The cushion is full: what is queued so far goes out first.
                startTrack(player)
            }
            var offset = 0
            while (offset < chunk.size && running && seen == epoch) {
                val wrote = player.write(chunk, offset, minOf(chunk.size - offset, SLICE_BYTES))
                if (wrote <= 0) break
                offset += wrote
                writtenBytes += wrote
            }
        }
    }

    private fun startTrack(player: AudioTrack) {
        try {
            if (player.playState != AudioTrack.PLAYSTATE_PLAYING) player.play()
        } catch (_: IllegalStateException) {
            emit(CallAudioErrorEvent(code = "playback-failed"))
        }
    }

    private fun drained(player: AudioTrack, writtenBytes: Long): Boolean =
        player.playbackHeadPosition.toLong() >= writtenBytes / 2

    private fun finishUtterance(player: AudioTrack) {
        try {
            player.pause()
            player.flush()
        } catch (_: IllegalStateException) {
        }
    }

    // --- routes ---

    private fun devices(): List<AudioDeviceInfo> =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            audioManager.availableCommunicationDevices
        } else {
            audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList()
        }

    private fun hasWired(): Boolean =
        audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
            .any { RouteMapping.routeOf(it.type) == CallAudioRoute.WIRED }

    private fun applyRoute(route: CallAudioRoute) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val device = devices().firstOrNull { RouteMapping.routeOf(it.type) == route }
                if (device != null) audioManager.setCommunicationDevice(device)
            } else {
                @Suppress("DEPRECATION")
                when (route) {
                    CallAudioRoute.SPEAKER -> {
                        audioManager.stopBluetoothSco()
                        audioManager.isBluetoothScoOn = false
                        audioManager.isSpeakerphoneOn = true
                    }
                    CallAudioRoute.BLUETOOTH -> {
                        audioManager.isSpeakerphoneOn = false
                        audioManager.startBluetoothSco()
                        audioManager.isBluetoothScoOn = true
                    }
                    CallAudioRoute.EARPIECE, CallAudioRoute.WIRED -> {
                        audioManager.stopBluetoothSco()
                        audioManager.isBluetoothScoOn = false
                        audioManager.isSpeakerphoneOn = false
                    }
                }
            }
        } catch (_: SecurityException) {
            // Bluetooth is listed only after the person allowed it; the route stays as it was.
        }
    }

    private fun preferredActiveRoute(): CallAudioRoute {
        val available = availableRoutes()
        return when {
            CallAudioRoute.WIRED in available -> CallAudioRoute.WIRED
            CallAudioRoute.BLUETOOTH in available && config?.allowBluetooth == true -> CallAudioRoute.BLUETOOTH
            else -> desiredRoute
        }
    }

    private fun emitRoute() {
        emit(RouteChangedEvent(route = currentRoute(), available = availableRoutes()))
    }

    private companion object {
        /** A write is at most this long (20 ms of speech), so a flush never waits for a long blocked write. */
        const val SLICE_BYTES = 960

        /** An answer shorter than the cushion starts after this long. */
        const val MAX_CUSHION_WAIT_MILLIS = 150L
    }
}
