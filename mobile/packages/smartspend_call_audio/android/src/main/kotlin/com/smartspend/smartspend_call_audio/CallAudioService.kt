package com.smartspend.smartspend_call_audio

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/**
 * The foreground service of type `microphone` that keeps the call alive with the screen locked or the app in the
 * background. It holds no audio itself (the engine lives in the plugin); it is the ongoing notification, with its
 * «إنهاء» button, that tells Android a call is in progress. The texts come from the app, in the app's language.
 */
class CallAudioService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_END) {
            CallAudioPlugin.requestEnd()
            return START_NOT_STICKY
        }
        val title = intent?.getStringExtra(EXTRA_TITLE) ?: ""
        val text = intent?.getStringExtra(EXTRA_TEXT) ?: ""
        val channelName = intent?.getStringExtra(EXTRA_CHANNEL) ?: ""
        val endLabel = intent?.getStringExtra(EXTRA_END_LABEL) ?: ""
        val notification = buildNotification(title, text, channelName, endLabel)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        return START_NOT_STICKY
    }

    /** The person swiped the app away: the call goes with it. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        CallAudioPlugin.shutdown()
        stopSelf()
    }

    private fun buildNotification(title: String, text: String, channelName: String, endLabel: String): Notification {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, channelName, NotificationManager.IMPORTANCE_LOW),
            )
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        builder
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(smallIcon())
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_CALL)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
        launchIntent()?.let { builder.setContentIntent(it) }
        val end = PendingIntent.getService(
            this,
            0,
            Intent(this, CallAudioService::class.java).setAction(ACTION_END),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        @Suppress("DEPRECATION")
        builder.addAction(Notification.Action.Builder(0, endLabel, end).build())
        return builder.build()
    }

    /** The app's own notification icon when it has one (the one Firebase uses), else its launcher icon. */
    private fun smallIcon(): Int {
        val named = resources.getIdentifier("ic_stat_smartspend", "drawable", packageName)
        if (named != 0) return named
        return applicationInfo.icon.takeIf { it != 0 } ?: android.R.drawable.ic_btn_speak_now
    }

    private fun launchIntent(): PendingIntent? {
        val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return null
        launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        return PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    companion object {
        const val ACTION_END = "com.smartspend.smartspend_call_audio.END"
        const val EXTRA_TITLE = "title"
        const val EXTRA_TEXT = "text"
        const val EXTRA_CHANNEL = "channel"
        const val EXTRA_END_LABEL = "endLabel"
        private const val CHANNEL_ID = "smartspend_live_call"
        private const val NOTIFICATION_ID = 7301

        fun start(context: Context, config: CallAudioConfig) {
            val intent = Intent(context, CallAudioService::class.java)
                .putExtra(EXTRA_TITLE, config.notificationTitle)
                .putExtra(EXTRA_TEXT, config.notificationText)
                .putExtra(EXTRA_CHANNEL, config.notificationChannelName)
                .putExtra(EXTRA_END_LABEL, config.notificationEndLabel)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, CallAudioService::class.java))
        }
    }
}
