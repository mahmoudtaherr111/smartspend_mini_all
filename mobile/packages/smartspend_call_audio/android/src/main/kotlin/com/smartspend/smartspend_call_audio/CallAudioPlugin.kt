package com.smartspend.smartspend_call_audio

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.embedding.engine.plugins.activity.ActivityAware
import io.flutter.embedding.engine.plugins.activity.ActivityPluginBinding
import io.flutter.plugin.common.PluginRegistry
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * Answers the Dart side of smartspend_call_audio (pigeons/call_audio_api.dart) on Android: permissions, the one
 * [CallAudioEngine] of the call, the foreground service that keeps it alive, and the stream of events to Dart.
 */
class CallAudioPlugin :
    FlutterPlugin,
    ActivityAware,
    PluginRegistry.RequestPermissionsResultListener,
    CallAudioHostApi {
    private var context: Context? = null
    private var activity: Activity? = null
    private var binding: ActivityPluginBinding? = null
    private var engine: CallAudioEngine? = null
    private var sink: PigeonEventSink<CallAudioEvent>? = null
    private val main = Handler(Looper.getMainLooper())

    private var pendingMicrophone: ((MicrophonePermission) -> Unit)? = null
    private var pendingBluetooth: ((Boolean) -> Unit)? = null

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        context = binding.applicationContext
        instance = this
        CallAudioHostApi.setUp(binding.binaryMessenger, this)
        CallEventsStreamHandler.register(
            binding.binaryMessenger,
            object : CallEventsStreamHandler() {
                override fun onListen(p0: Any?, sink: PigeonEventSink<CallAudioEvent>) {
                    this@CallAudioPlugin.sink = sink
                }

                override fun onCancel(p0: Any?) {
                    this@CallAudioPlugin.sink = null
                }
            },
        )
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        CallAudioHostApi.setUp(binding.binaryMessenger, null)
        shutdown()
        sink = null
        if (instance === this) instance = null
        context = null
    }

    override fun onAttachedToActivity(binding: ActivityPluginBinding) {
        activity = binding.activity
        this.binding = binding
        binding.addRequestPermissionsResultListener(this)
    }

    override fun onDetachedFromActivityForConfigChanges() = onDetachedFromActivity()

    override fun onReattachedToActivityForConfigChanges(binding: ActivityPluginBinding) = onAttachedToActivity(binding)

    override fun onDetachedFromActivity() {
        binding?.removeRequestPermissionsResultListener(this)
        binding = null
        activity = null
    }

    // --- CallAudioHostApi ---

    override fun capabilities(): CallAudioCapabilities {
        val bluetoothNeedsPermission = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            !granted(Manifest.permission.BLUETOOTH_CONNECT)
        return CallAudioCapabilities(
            echoCancellation = AcousticEchoCanceler.isAvailable(),
            noiseSuppression = NoiseSuppressor.isAvailable(),
            automaticGain = AutomaticGainControl.isAvailable(),
            keepsRunningInBackground = true,
            canChooseRoute = true,
            bluetoothNeedsPermission = bluetoothNeedsPermission,
            platformVersion = Build.VERSION.SDK_INT.toLong(),
        )
    }

    override fun microphonePermission(): MicrophonePermission = when {
        granted(Manifest.permission.RECORD_AUDIO) -> MicrophonePermission.GRANTED
        askedBefore() -> MicrophonePermission.DENIED
        else -> MicrophonePermission.NOT_DETERMINED
    }

    override suspend fun requestMicrophonePermission(): MicrophonePermission {
        val current = microphonePermission()
        // After a refusal Android shows the prompt once more, and never again after a second one.
        val host = activity ?: return current
        if (current == MicrophonePermission.GRANTED) return current
        return suspendCancellableCoroutine { continuation ->
            pendingMicrophone = { continuation.resume(it) }
            host.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_MICROPHONE)
        }
    }

    override suspend fun requestBluetoothPermission(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
        if (granted(Manifest.permission.BLUETOOTH_CONNECT)) return true
        val host = activity ?: return false
        return suspendCancellableCoroutine { continuation ->
            pendingBluetooth = { continuation.resume(it) }
            host.requestPermissions(arrayOf(Manifest.permission.BLUETOOTH_CONNECT), REQUEST_BLUETOOTH)
        }
    }

    override suspend fun start(config: CallAudioConfig) {
        val app = context ?: throw FlutterError("audio-unavailable", "No context", null)
        if (config.captureMicrophone && !granted(Manifest.permission.RECORD_AUDIO)) {
            throw FlutterError("microphone-denied", "The microphone is not allowed", null)
        }
        stopEngine()
        if (config.captureMicrophone) {
            try {
                CallAudioService.start(app, config)
            } catch (_: RuntimeException) {
                // Android refused the service (the app is not in the foreground): the call still works while it is.
            }
        }
        val created = CallAudioEngine(app) { event -> main.post { sink?.success(event) } }
        try {
            created.start(config)
        } catch (error: IllegalStateException) {
            CallAudioService.stop(app)
            throw FlutterError(error.message ?: "audio-start-failed", error.message, null)
        }
        engine = created
    }

    override fun stop() {
        stopEngine()
        context?.let { CallAudioService.stop(it) }
    }

    override fun setMuted(muted: Boolean) {
        engine?.setMuted(muted)
    }

    override fun setRoute(route: CallAudioRoute) {
        engine?.setRoute(route)
    }

    override fun play(pcm16: ByteArray) {
        engine?.play(pcm16)
    }

    override fun flushPlayback() {
        engine?.flushPlayback()
    }

    override fun resumeAudio(): Boolean = engine?.resumeAudio() ?: false

    // --- permissions ---

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ): Boolean {
        val allowed = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
        when (requestCode) {
            REQUEST_MICROPHONE -> {
                markAsked()
                pendingMicrophone?.invoke(if (allowed) MicrophonePermission.GRANTED else MicrophonePermission.DENIED)
                pendingMicrophone = null
            }
            REQUEST_BLUETOOTH -> {
                pendingBluetooth?.invoke(allowed)
                pendingBluetooth = null
            }
            else -> return false
        }
        return true
    }

    private fun granted(permission: String): Boolean =
        context?.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private fun preferences() = context?.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

    private fun askedBefore(): Boolean = preferences()?.getBoolean(KEY_ASKED_MICROPHONE, false) == true

    private fun markAsked() {
        preferences()?.edit()?.putBoolean(KEY_ASKED_MICROPHONE, true)?.apply()
    }

    private fun stopEngine() {
        engine?.stop()
        engine = null
    }

    companion object {
        private const val REQUEST_MICROPHONE = 7301
        private const val REQUEST_BLUETOOTH = 7302
        private const val PREFERENCES = "smartspend_call_audio"
        private const val KEY_ASKED_MICROPHONE = "asked_microphone"

        private var instance: CallAudioPlugin? = null

        /** The notification's «إنهاء» button: Dart ends the call the same way as its own button. */
        fun requestEnd() {
            val plugin = instance ?: return
            plugin.main.post { plugin.sink?.success(EndRequestedEvent()) }
        }

        /** The app was swiped away or the engine detached: the call stops and the audio goes back to the phone. */
        fun shutdown() {
            val plugin = instance ?: return
            plugin.stopEngine()
        }
    }
}
