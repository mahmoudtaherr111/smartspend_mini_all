package com.smartspend.bank_capture

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Parcelable
import android.provider.Telephony
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Receives the phone's notifications once the user grants this app notification access, and keeps those of bank,
 * wallet and messaging apps (decision 0028). The component name stays `.BankNotificationListener`: renaming it would
 * take the access away from everyone who granted it.
 *
 * An app the server's catalog does not list is refused before its notification is read. A kept message goes through
 * the phone's filter ([CaptureGate]) and, from a messaging app, through who sent it ([SenderGate]), then into the
 * encrypted queue, and a send is scheduled. Never log a
 * notification's text (golden rule 10 in the root AGENTS.md).
 */
class BankNotificationListener : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        try {
            capture(sbn)
        } catch (_: Exception) {
            // A notification that cannot be read is skipped; the listener must never crash.
        }
    }

    /**
     * Bound: at the start, after the phone restarts, and after a system that saves power let the app go. What banks
     * posted meanwhile is still on the screen, so it is read now; each message is kept once ([Sighting]).
     */
    override fun onListenerConnected() {
        connected = true
        try {
            CaptureSettings(this).takeIf { it.connected }?.listenerSeenAt = System.currentTimeMillis()
            for (sbn in activeNotifications ?: return) onNotificationPosted(sbn)
        } catch (_: Exception) {
            // The system may take the access back between the two calls; the next notification is read as it comes.
        }
    }

    override fun onDestroy() {
        connected = false
        super.onDestroy()
    }

    override fun onListenerDisconnected() {
        connected = false
        // Some phones unbind the listener after an update or to save power; ask to be bound again.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            NotificationListenerService.requestRebind(ComponentName(this, BankNotificationListener::class.java))
        }
    }

    private fun capture(sbn: StatusBarNotification) {
        val settings = CaptureSettings(this)
        val owner = settings.ownerKey ?: return
        val token = settings.token ?: return
        if (!settings.connected) return
        val config = settings.config ?: return
        if (!config.keep) return

        val app = sbn.packageName ?: return
        if (app == packageName) return
        val defaultSms = Telephony.Sms.getDefaultSmsPackage(this)
        val messaging = app in config.messagingPackages || app == defaultSms
        if (!messaging && app !in config.appPackages) return
        // While SMS arrive directly, a messaging app's notification of the same SMS would only repeat it.
        if (messaging && SmsCapture.active(this)) return

        val notification = sbn.notification ?: return
        if (notification.flags and Notification.FLAG_GROUP_SUMMARY != 0) return
        if (sbn.isOngoing) return

        val now = System.currentTimeMillis()
        val moment = Sighting.moment(notification.`when`, sbn.postTime)
        val senders = if (messaging) settings.senderGate(config) else null
        for (read in NotificationText.read(notification.extras ?: return, messaging, moment)) {
            if (!config.gate.keeps(read.title, read.text)) continue
            if (!Sighting.isDue(read.postedAt, settings.connectedAt, now)) continue
            val verdict = senders?.judge(read.sender) ?: SenderVerdict.SEND
            if (verdict == SenderVerdict.DROP) continue
            synchronized(CaptureOwnerGuard.lock) {
                if (!CaptureOwnerGuard.matches(settings, owner, token)) return
                val queue = CaptureQueue(this)
                val fresh = try {
                    queue.firstSight(Sighting.identity(sbn.key, read.text, read.postedAt)).also { fresh ->
                        if (fresh) {
                            queue.add(
                                owner, if (messaging) "sms" else "notification", app, read.sender, read.title, read.text, read.postedAt,
                                held = verdict == SenderVerdict.ASK,
                            )
                        }
                    }
                } finally {
                    queue.close()
                }
                if (fresh && verdict == SenderVerdict.SEND) {
                    settings.lastCaptureAt = now
                    CaptureScheduler.sendSoon(this)
                }
                if (fresh && verdict == SenderVerdict.ASK) CaptureNotifier.askAboutSender(this, settings, read.sender.orEmpty(), now)
            }
        }
    }

    companion object {
        /** Whether the system has the listener bound in this process now. */
        @Volatile
        var connected = false
            private set

        /** Asks the system to bind the listener again when the access is there and it is not bound. */
        fun rebindIfNeeded(context: Context) {
            if (connected || !listenerGranted(context)) return
            runCatching { NotificationListenerService.requestRebind(ComponentName(context, BankNotificationListener::class.java)) }
        }
    }
}

/** When a message came and what makes two sightings of it one. Pure Kotlin, for the tests. */
internal object Sighting {
    private const val HOUR_MS = 3600L * 1000
    private const val DAY_MS = 24 * HOUR_MS

    /** A message this old is not read: the server refuses it, and the phone forgets by then that it saw it. */
    const val MAX_AGE_MS = 30 * DAY_MS

    /** The notification's own time, which stays when the app updates it, unless it is plainly not when it came. */
    fun moment(whenMs: Long, postTime: Long): Long = if (whenMs in (postTime - DAY_MS)..(postTime + 60_000) && whenMs > 0) whenMs else postTime

    /**
     * An SMS's time: when the network took it, which the phone gives as it arrives and the inbox keeps, so the live
     * message and an import of it are one. A time that cannot be right is replaced by when the phone received it.
     */
    fun smsMoment(sentMs: Long, receivedMs: Long): Long =
        if (sentMs > receivedMs - MAX_AGE_MS && sentMs <= receivedMs + HOUR_MS) sentMs else receivedMs

    /** The system hands over one notification again when it is updated and when the listener is bound: same identity. */
    fun identity(key: String, text: String, moment: Long): String = "$key|$moment|${text.hashCode()}"

    /** Not what stood on the screen before the person turned capture on, nor what is too old to be taken. */
    fun isDue(moment: Long, connectedAt: Long, now: Long): Boolean = moment >= connectedAt && now - moment < MAX_AGE_MS
}

/** What a notification says: its title, its text, and for a messaging app the sender. */
internal data class NotificationText(val title: String?, val text: String, val sender: String?, val postedAt: Long) {
    companion object {
        /** One entry, or for a messaging app every message its conversation still shows, each with its own time. */
        fun read(extras: Bundle, messaging: Boolean, moment: Long): List<NotificationText> {
            val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()
            val conversation = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()

            if (messaging) {
                @Suppress("DEPRECATION")
                val messages: Array<Parcelable>? = extras.getParcelableArray(Notification.EXTRA_MESSAGES)
                val read = messages.orEmpty().mapNotNull { item ->
                    val message = item as? Bundle ?: return@mapNotNull null
                    val text = message.getCharSequence("text")?.toString()?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                    NotificationText(
                        title = conversation ?: title,
                        text = text,
                        sender = message.getCharSequence("sender")?.toString() ?: conversation ?: title,
                        postedAt = message.getLong("time", 0L).takeIf { it > 0 } ?: moment,
                    )
                }
                if (read.isNotEmpty()) return read
            }

            // Otherwise the long text, then the lines of an inbox-style notification, then the short text.
            val big = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()
            val lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)?.lastOrNull()?.toString()
            val short = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()
            val text = listOf(big, lines, short).firstOrNull { !it.isNullOrBlank() } ?: return emptyList()
            return listOf(NotificationText(title = title, text = text, sender = if (messaging) conversation ?: title else null, postedAt = moment))
        }
    }
}
