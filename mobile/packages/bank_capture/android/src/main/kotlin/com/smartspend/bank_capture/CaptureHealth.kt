package com.smartspend.bank_capture

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.provider.Settings
import org.json.JSONObject

/** Whether the person still lets this app read notifications (the system's notification access screen). */
internal fun listenerGranted(context: Context): Boolean {
    val component = ComponentName(context, BankNotificationListener::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
        val manager = context.getSystemService(NotificationManager::class.java)
        return manager.isNotificationListenerAccessGranted(component)
    }
    val enabled = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners") ?: return false
    return enabled.split(':').any { ComponentName.unflattenFromString(it) == component }
}

/**
 * The phone's health (decision 0034): every twelve hours the sending work reports to the server whether access is
 * still granted, when the listener was last bound, whether the system may put the app to sleep, whether notifications may be shown and what waits to be sent; and once a day, while access is gone,
 * the phone itself says capture stopped, because the server cannot reach it.
 */
internal object CaptureHealth {
    private const val REPORT_EVERY_MS = 12L * 3600 * 1000
    private const val TELL_EVERY_MS = 24L * 3600 * 1000
    private const val ASLEEP_AFTER_MS = 24L * 3600 * 1000

    fun reportIfDue(context: Context, api: CaptureApi, settings: CaptureSettings, waiting: Long, owner: String, token: String) {
        val now = System.currentTimeMillis()
        val report = synchronized(CaptureOwnerGuard.lock) {
            if (!CaptureOwnerGuard.matches(settings, owner, token)) return
            val access = listenerGranted(context)
            if (BankNotificationListener.connected) settings.listenerSeenAt = now
            // Granted, yet the system has kept the listener away for a day: nothing is read, as if it were refused.
            val asleep = access && settings.listenerSeenAt > 0 && now - settings.listenerSeenAt > ASLEEP_AFTER_MS
            if ((!access || asleep) && now - settings.stoppedNoticeAt > TELL_EVERY_MS) {
                CaptureNotifier.showStopped(context, settings.language)
                settings.stoppedNoticeAt = now
            }
            if (now - settings.heartbeatAt < REPORT_EVERY_MS) return
            JSONObject().put("access", access)
                .put("listenerSeenAt", settings.listenerSeenAt.takeIf { it > 0 }?.let { isoInstant(it) } ?: JSONObject.NULL)
                .put("batteryUnrestricted", BackgroundLimits.batteryUnrestricted(context))
                .put("notifications", CaptureNotifier.canNotify(context))
                .put("waiting", waiting)
                .put("lastCaptureAt", settings.lastCaptureAt?.let { isoInstant(it) } ?: JSONObject.NULL)
                .also { body -> appVersion(context)?.let { body.put("appVersion", it.take(32)) } }
        }
        val response = api.heartbeat(report)
        synchronized(CaptureOwnerGuard.lock) {
            if (response.code in 200..299 && CaptureOwnerGuard.matches(settings, owner, token)) settings.heartbeatAt = now
        }
    }

}
