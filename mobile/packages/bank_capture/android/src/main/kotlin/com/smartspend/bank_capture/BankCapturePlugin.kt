package com.smartspend.bank_capture

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.embedding.engine.plugins.activity.ActivityAware
import io.flutter.embedding.engine.plugins.activity.ActivityPluginBinding
import io.flutter.plugin.common.PluginRegistry
import kotlin.coroutines.resume
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * Answers the Dart side of bank_capture (pigeons/bank_capture_api.dart) on Android: whether the listener may read
 * notifications, connecting it to the signed-in account with a device token, and disconnecting it when the user signs
 * out. The capture itself runs without Flutter (BankNotificationListener, CaptureWork.kt).
 */
class BankCapturePlugin : FlutterPlugin, ActivityAware, BankCaptureHostApi, PluginRegistry.RequestPermissionsResultListener {
    private var context: Context? = null
    private var activity: ActivityPluginBinding? = null
    private var permissionWaiter: CancellableContinuation<Boolean>? = null

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        context = binding.applicationContext
        BankCaptureHostApi.setUp(binding.binaryMessenger, this)
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        BankCaptureHostApi.setUp(binding.binaryMessenger, null)
        context = null
    }

    override fun onAttachedToActivity(binding: ActivityPluginBinding) {
        activity = binding
        binding.addRequestPermissionsResultListener(this)
    }

    override fun onDetachedFromActivityForConfigChanges() = onDetachedFromActivity()

    override fun onReattachedToActivityForConfigChanges(binding: ActivityPluginBinding) = onAttachedToActivity(binding)

    override fun onDetachedFromActivity() {
        activity?.removeRequestPermissionsResultListener(this)
        activity = null
    }

    override fun getStatus(): CaptureStatus {
        val context = requireContext()
        val settings = CaptureSettings(context)
        val queue = CaptureQueue(context)
        val owner = settings.ownerKey
        val (waiting, held) = try {
            queue.count() to (if (owner == null) emptyList() else queue.heldSenders(owner))
        } finally {
            queue.close()
        }
        if (settings.connected && BankNotificationListener.connected) settings.listenerSeenAt = System.currentTimeMillis()
        val maker = BackgroundLimits.maker()
        return CaptureStatus(
            method = CaptureMethod.NOTIFICATION_LISTENER,
            access = if (listenerGranted(context)) CaptureAccess.GRANTED else CaptureAccess.NOT_GRANTED,
            connected = settings.connected,
            ownerKey = settings.ownerKey,
            notificationsAllowed = CaptureNotifier.canNotify(context),
            waiting = waiting,
            lastCaptureAt = settings.lastCaptureAt,
            lastUploadAt = settings.lastUploadAt,
            lastError = settings.lastError,
            smsSupported = SmsCapture.supported(context),
            smsAccess = when {
                !SmsCapture.supported(context) -> CaptureAccess.UNKNOWN
                SmsCapture.active(context) -> CaptureAccess.GRANTED
                else -> CaptureAccess.NOT_GRANTED
            },
            newSenders = held.map { (name, messages) -> CaptureSender(name, messages.toLong()) },
            pickedSenders = settings.pickedSenders.sorted(),
            refusedSenders = settings.refusedSenders.sorted(),
            listenerSeenAt = settings.listenerSeenAt.takeIf { it > 0 },
            batteryUnrestricted = BackgroundLimits.batteryUnrestricted(context),
            maker = maker,
            autostartOpened = if (maker == "other") null else settings.autostartOpened,
        )
    }

    override fun decideSender(name: String, send: Boolean) {
        val context = requireContext()
        synchronized(CaptureOwnerGuard.lock) {
            val settings = CaptureSettings(context)
            val owner = settings.ownerKey ?: return
            settings.decideSender(name, send)
            CaptureNotifier.cancelSender(context, name)
            val config = settings.config ?: return
            val queue = CaptureQueue(context)
            val freed = try {
                queue.settleHeld(owner, settings.senderGate(config))
            } finally {
                queue.close()
            }
            if (freed > 0) CaptureScheduler.sendSoon(context)
        }
    }

    override fun openBatterySettings() = BackgroundLimits.openBattery(requireContext())

    override fun openAutostartSettings() {
        val context = requireContext()
        BackgroundLimits.openAutostart(context)
        CaptureSettings(context).autostartOpened = true
    }

    override fun openAccessSettings() {
        val context = requireContext()
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // Android 11 and newer open this app's own switch instead of the list of every listener.
            Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS).putExtra(
                Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                listenerComponent(context).flattenToString(),
            )
        } else {
            Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
        }
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    override fun connect(setup: CaptureSetup) {
        synchronized(CaptureOwnerGuard.lock) {
            val context = requireContext()
            val settings = CaptureSettings(context)
            if (settings.ownerKey != null && settings.ownerKey != setup.ownerKey) {
                // Another account signed in on this phone: nothing of the previous one is sent with the new token.
                val queue = CaptureQueue(context)
                try {
                    queue.clear()
                } finally {
                    queue.close()
                }
                CaptureNotifier.clearCapture(context)
                settings.clear()
            }
            // Connecting again keeps the day capture began: what arrived since is still the person's to record.
            if (settings.token == null) settings.connectedAt = System.currentTimeMillis()
            settings.baseUrl = setup.baseUrl
            settings.ownerKey = setup.ownerKey
            settings.language = setup.language
            settings.token = setup.deviceToken
            settings.lastError = null
            // Read the server's config at the next send, then keep sending every six hours as a safety net.
            settings.config = null
            CaptureScheduler.sendSoon(context)
            CaptureScheduler.keepAlive(context)
        }
    }

    override fun disconnect() {
        synchronized(CaptureOwnerGuard.lock) {
            val context = requireContext()
            CaptureNotifier.clearCapture(context)
            CaptureScheduler.stop(context)
            val queue = CaptureQueue(context)
            try {
                queue.clear()
            } finally {
                queue.close()
            }
            CaptureSettings(context).clear()
        }
    }

    override fun setLanguage(language: String) {
        CaptureSettings(requireContext()).language = language
    }

    override fun updateBaseUrl(baseUrl: String) {
        val settings = CaptureSettings(requireContext())
        val trimmed = baseUrl.trim()
        // Only a connected phone follows the app to its server; a new host takes effect at the next send.
        if (settings.connected && trimmed.isNotEmpty() && settings.baseUrl != trimmed) {
            settings.baseUrl = trimmed
            settings.config = null
        }
    }

    override fun sendNow() {
        val context = requireContext()
        CaptureScheduler.sendSoon(context, opened = true)
        // The app was opened: a result the phone has not shown yet (a slow reading, a message put back for a while)
        // is fetched now instead of waiting for the next message.
        if (CaptureSettings(context).connected) CaptureScheduler.fetchNotices(context)
    }

    override suspend fun requestNotificationPermission(): Boolean {
        val context = requireContext()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return CaptureNotifier.canNotify(context)
        if (context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            return CaptureNotifier.canNotify(context)
        }
        val current: Activity = activity?.activity ?: return false
        return suspendCancellableCoroutine { waiter ->
            permissionWaiter?.resume(false)
            permissionWaiter = waiter
            current.requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), PERMISSION_REQUEST)
        }
    }

    override suspend fun requestSmsPermission(): Boolean {
        val context = requireContext()
        if (!SmsCapture.supported(context)) return false
        val wanted = arrayOf(android.Manifest.permission.RECEIVE_SMS, android.Manifest.permission.READ_SMS)
        if (wanted.all { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }) return true
        val current: Activity = activity?.activity ?: return false
        return suspendCancellableCoroutine { waiter ->
            permissionWaiter?.resume(false)
            permissionWaiter = waiter
            current.requestPermissions(wanted, PERMISSION_REQUEST)
        }
    }

    override fun importSmsInbox(days: Long, max: Long): Long =
        SmsInbox.import(requireContext(), days.coerceIn(1, 366).toInt(), max.coerceIn(1, 5_000).toInt()).toLong()

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray): Boolean {
        if (requestCode != PERMISSION_REQUEST) return false
        // Every permission asked for at once must be granted (SMS asks for receive and read together).
        val granted = grantResults.isNotEmpty() && grantResults.all { it == PackageManager.PERMISSION_GRANTED }
        permissionWaiter?.resume(granted)
        permissionWaiter = null
        return true
    }

    private fun requireContext(): Context =
        context ?: throw FlutterError("detached", "bank_capture is not attached to an engine", null)

    private fun listenerComponent(context: Context) =
        ComponentName(context, BankNotificationListener::class.java)

    private companion object {
        const val PERMISSION_REQUEST = 7_401
    }
}
