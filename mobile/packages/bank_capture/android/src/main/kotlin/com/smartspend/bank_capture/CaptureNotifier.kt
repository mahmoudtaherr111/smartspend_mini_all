package com.smartspend.bank_capture

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build

/**
 * The notifications capture shows: one per captured transaction, asking whether to record it (the text comes from the
 * server, in the phone's language), and the quiet one Android needs while a send runs in the foreground on older
 * phones. A transaction's notification is private: the lock screen shows only that a bank transaction arrived, never
 * its amount or merchant.
 */
internal object CaptureNotifier {
    private const val REVIEW_CHANNEL = "smartspend_capture_review"
    private const val SYNC_CHANNEL = "smartspend_capture_sync"
    private const val CAPTURE_TAG = "smartspend.capture"
    const val CAPTURE_ROUTE = "/more/capture"
    const val CAPTURE_DEEP_LINK = "smartspend:///more/capture"
    const val EXTRA_ROUTE = "route"
    const val SYNC_NOTIFICATION_ID = 7_400_001
    private const val STOPPED_NOTIFICATION_ID = 7_400_002
    private const val SENDER_NOTIFICATION_ID = 7_400_003

    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

    fun canNotify(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        if (!manager(context).areNotificationsEnabled()) return false
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O || manager(context).getNotificationChannel(REVIEW_CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    private fun ensureChannels(context: Context, arabic: Boolean) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val review = NotificationChannel(
            REVIEW_CHANNEL,
            if (arabic) "عمليات البنك" else "Bank transactions",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply { lockscreenVisibility = Notification.VISIBILITY_PRIVATE }
        val sync = NotificationChannel(
            SYNC_CHANNEL,
            if (arabic) "إرسال رسايل البنك" else "Sending bank messages",
            NotificationManager.IMPORTANCE_MIN,
        )
        manager(context).createNotificationChannels(listOf(review, sync))
    }

    @Suppress("DEPRECATION")
    private fun builder(context: Context, channel: String): Notification.Builder =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(context, channel) else Notification.Builder(context)

    internal fun buildOpenAppIntent(context: Context): Intent? {
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
        return launch.apply {
            action = Intent.ACTION_VIEW
            data = Uri.parse(CAPTURE_DEEP_LINK)
            putExtra(EXTRA_ROUTE, CAPTURE_ROUTE)
            addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
    }

    private fun openApp(context: Context): PendingIntent? {
        val launch = buildOpenAppIntent(context) ?: return null
        return PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun smallIcon(): Int = R.drawable.ic_stat_smartspend

    /** Asks about one captured transaction. [actions] are the buttons the server allowed ("record", "dismiss"). */
    fun showReview(context: Context, eventId: Long, title: String, body: String, actions: List<String>, language: String): Boolean {
        if (!canNotify(context)) return false
        val arabic = language != "en"
        ensureChannels(context, arabic)
        val publicVersion = builder(context, REVIEW_CHANNEL)
            .setSmallIcon(smallIcon())
            .setContentTitle(if (arabic) "عملية جديدة من البنك" else "New bank transaction")
            .build()
        val notification = builder(context, REVIEW_CHANNEL)
            .setSmallIcon(smallIcon())
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(openApp(context))
        for (action in actions) {
            val label = when (action) {
                "record" -> if (arabic) "سجّل" else "Record"
                "dismiss" -> if (arabic) "مش مصروف" else "Not mine"
                "undo" -> if (arabic) "تراجع" else "Undo"
                else -> continue
            }
            notification.addAction(Notification.Action.Builder(null, label, CaptureActionReceiver.intent(context, eventId, action)).build())
        }
        return try { manager(context).notify(CAPTURE_TAG, notificationId(eventId), notification.build()); true } catch (_: SecurityException) { false }
    }

    fun cancelReview(context: Context, eventId: Long) {
        manager(context).cancel(CAPTURE_TAG, notificationId(eventId))
        manager(context).cancel(notificationId(eventId))
    }
    fun clearCapture(context: Context) {
        for (posted in manager(context).activeNotifications) {
            if (posted.tag == CAPTURE_TAG || posted.id == SYNC_NOTIFICATION_ID || posted.id == STOPPED_NOTIFICATION_ID || posted.id == SENDER_NOTIFICATION_ID ||
                (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && posted.notification.channelId in listOf(REVIEW_CHANNEL, SYNC_CHANNEL))) {
                manager(context).cancel(posted.tag, posted.id)
            }
        }
    }

    /**
     * Asks who a sender the phone does not know is: its messages wait on the phone, unrecorded, until the person says.
     * Opens the page with the answer's buttons. The lock screen does not show the name.
     */
    fun askAboutSender(context: Context, settings: CaptureSettings, sender: String, now: Long = System.currentTimeMillis()) {
        if (!SenderGate.asksNow(settings.askedAt(sender), now) || !canNotify(context)) return
        val arabic = settings.language != "en"
        ensureChannels(context, arabic)
        val name = SenderGate.clean(sender)
        val title = if (arabic) "«$name» بنك أو محفظة؟" else "Is “$name” a bank or wallet?"
        val body = if (arabic) {
            "جالك منه كلام عن فلوس، ورسايله مش بتتسجل لحد ما تقول. اضغط وجاوب."
        } else {
            "It wrote to you about money, and its messages are not recorded until you say. Tap to answer."
        }
        val publicVersion = builder(context, REVIEW_CHANNEL)
            .setSmallIcon(smallIcon())
            .setContentTitle(if (arabic) "مرسل جديد محتاج رأيك" else "A new sender needs your answer")
            .build()
        val notification = builder(context, REVIEW_CHANNEL)
            .setSmallIcon(smallIcon())
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
            .setAutoCancel(true)
            .setContentIntent(openApp(context))
        try {
            manager(context).notify(senderTag(sender), SENDER_NOTIFICATION_ID, notification.build())
            settings.noteAsked(sender, now)
        } catch (_: SecurityException) {
            // Not shown, so not noted: the next message asks.
        }
    }

    fun cancelSender(context: Context, sender: String) = manager(context).cancel(senderTag(sender), SENDER_NOTIFICATION_ID)

    private fun senderTag(sender: String) = "$CAPTURE_TAG.sender.${SenderGate.key(sender)}"

    /** Says capture stopped because the app may no longer read notifications; opening it leads back to the card. */
    fun showStopped(context: Context, language: String) {
        if (!canNotify(context)) return
        val arabic = language != "en"
        ensureChannels(context, arabic)
        val body = if (arabic) {
            "مش بنقدر نقرا إشعارات البنك. افتح التطبيق وهتلاقي الخطوات في كارت رسايل البنك."
        } else {
            "We can't read bank notifications anymore. Open the app: the steps are on the bank messages card."
        }
        val notification = builder(context, REVIEW_CHANNEL)
            .setSmallIcon(smallIcon())
            .setContentTitle(if (arabic) "تسجيل رسايل البنك واقف" else "Bank message capture stopped")
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(openApp(context))
        try {
            manager(context).notify(STOPPED_NOTIFICATION_ID, notification.build())
        } catch (_: SecurityException) {
            // Android 13+ may revoke POST_NOTIFICATIONS between canNotify() and notify().
        }
    }

    /** The quiet notification of a send running in the foreground (expedited work on Android 11 and older). */
    fun syncNotification(context: Context, language: String): Notification {
        val arabic = language != "en"
        ensureChannels(context, arabic)
        return builder(context, SYNC_CHANNEL)
            .setSmallIcon(smallIcon())
            .setContentTitle(if (arabic) "بنبعت رسايل البنك" else "Sending bank messages")
            .setOngoing(true)
            .build()
    }

    /** A payment's id keeps its notification one, so a repeated answer replaces it instead of adding one. */
    private fun notificationId(eventId: Long): Int = (eventId % Int.MAX_VALUE).toInt()
}
