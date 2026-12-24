package com.smartspend.bank_capture

import android.content.Context
import android.content.SharedPreferences
import android.util.Base64
import org.json.JSONObject

/**
 * What capture keeps outside the queue: the device token (encrypted), the API's origin, whose token it is, the
 * interface language, the server's `/config`, and the moments and error the app's status shows. Never the text of a
 * message.
 */
internal class CaptureSettings(context: Context) {
    private val prefs: SharedPreferences = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    var token: String?
        get() = prefs.getString(KEY_TOKEN, null)?.let { CaptureCipher.decrypt(Base64.decode(it, Base64.NO_WRAP)) }
        set(value) = prefs.edit().apply {
            if (value == null) remove(KEY_TOKEN) else putString(KEY_TOKEN, Base64.encodeToString(CaptureCipher.encrypt(value), Base64.NO_WRAP))
        }.apply()

    var baseUrl: String?
        get() = prefs.getString(KEY_BASE_URL, null)
        set(value) = prefs.edit().putString(KEY_BASE_URL, value).apply()

    var ownerKey: String?
        get() = prefs.getString(KEY_OWNER, null)
        set(value) = prefs.edit().putString(KEY_OWNER, value).apply()

    var language: String
        get() = prefs.getString(KEY_LANGUAGE, "ar") ?: "ar"
        set(value) = prefs.edit().putString(KEY_LANGUAGE, value).apply()

    /** The server's `/config` as it came, and when. */
    var config: CaptureConfig?
        get() = prefs.getString(KEY_CONFIG, null)?.let { runCatching { CaptureConfig.parse(JSONObject(it)) }.getOrNull() }
        set(value) = prefs.edit().putString(KEY_CONFIG, value?.raw).putLong(KEY_CONFIG_AT, System.currentTimeMillis()).apply()

    val configAt: Long get() = prefs.getLong(KEY_CONFIG_AT, 0)

    /** Reads the config again at the next send; the one here goes on until then. */
    fun readConfigAgain() = prefs.edit().putLong(KEY_CONFIG_AT, 0).apply()

    var lastCaptureAt: Long?
        get() = prefs.getLong(KEY_LAST_CAPTURE, 0).takeIf { it > 0 }
        set(value) = prefs.edit().putLong(KEY_LAST_CAPTURE, value ?: 0).apply()

    var lastUploadAt: Long?
        get() = prefs.getLong(KEY_LAST_UPLOAD, 0).takeIf { it > 0 }
        set(value) = prefs.edit().putLong(KEY_LAST_UPLOAD, value ?: 0).apply()

    var lastError: String?
        get() = prefs.getString(KEY_LAST_ERROR, null)
        set(value) = prefs.edit().putString(KEY_LAST_ERROR, value).apply()

    /** When the phone last reported its health, and last said capture stopped. */
    var heartbeatAt: Long
        get() = prefs.getLong(KEY_HEARTBEAT_AT, 0)
        set(value) = prefs.edit().putLong(KEY_HEARTBEAT_AT, value).apply()

    var stoppedNoticeAt: Long
        get() = prefs.getLong(KEY_STOPPED_NOTICE_AT, 0)
        set(value) = prefs.edit().putLong(KEY_STOPPED_NOTICE_AT, value).apply()

    /** When the person turned capture on here: what the phone showed before that is not read. */
    var connectedAt: Long
        get() = prefs.getLong(KEY_CONNECTED_AT, 0)
        set(value) = prefs.edit().putLong(KEY_CONNECTED_AT, value).apply()

    /** When the system last had the notification listener bound, as far as the app has seen; 0 when never. */
    var listenerSeenAt: Long
        get() = prefs.getLong(KEY_LISTENER_SEEN_AT, 0)
        set(value) = prefs.edit().putLong(KEY_LISTENER_SEEN_AT, value).apply()

    /** The person opened the maker's list of apps allowed to start on their own: no app can read what it says. */
    var autostartOpened: Boolean
        get() = prefs.getBoolean(KEY_AUTOSTART_OPENED, false)
        set(value) = prefs.edit().putBoolean(KEY_AUTOSTART_OPENED, value).apply()

    /** The senders the person picked, and those they said no to ([SenderGate]). */
    val pickedSenders: Set<String> get() = prefs.getStringSet(KEY_PICKED, null).orEmpty().toSet()
    val refusedSenders: Set<String> get() = prefs.getStringSet(KEY_REFUSED, null).orEmpty().toSet()

    fun decideSender(name: String, send: Boolean) {
        val key = SenderGate.key(name)
        fun without(names: Set<String>) = names.filterNot { SenderGate.key(it) == key }.toSet()
        val picked = without(pickedSenders)
        val refused = without(refusedSenders)
        prefs.edit()
            .putStringSet(KEY_PICKED, if (send) picked + name else picked)
            .putStringSet(KEY_REFUSED, if (send) refused else refused + name)
            .remove(KEY_ASKED + key)
            .apply()
    }

    /** When the person was last asked in a notification who this sender is; null when never, or since they answered. */
    fun askedAt(sender: String): Long? = prefs.getLong(KEY_ASKED + SenderGate.key(sender), 0).takeIf { it > 0 }

    fun noteAsked(sender: String, at: Long) = prefs.edit().putLong(KEY_ASKED + SenderGate.key(sender), at).apply()

    fun senderGate(config: CaptureConfig) = SenderGate(config.senderNames, pickedSenders, refusedSenders)

    val connected: Boolean get() = token != null && baseUrl != null && ownerKey != null

    fun clear() = prefs.edit().clear().apply()

    private companion object {
        const val FILE = "smartspend_capture"
        const val KEY_TOKEN = "token"
        const val KEY_BASE_URL = "base_url"
        const val KEY_OWNER = "owner"
        const val KEY_LANGUAGE = "language"
        const val KEY_CONFIG = "config"
        const val KEY_CONFIG_AT = "config_at"
        const val KEY_LAST_CAPTURE = "last_capture_at"
        const val KEY_LAST_UPLOAD = "last_upload_at"
        const val KEY_LAST_ERROR = "last_error"
        const val KEY_HEARTBEAT_AT = "heartbeat_at"
        const val KEY_STOPPED_NOTICE_AT = "stopped_notice_at"
        const val KEY_CONNECTED_AT = "connected_at"
        const val KEY_LISTENER_SEEN_AT = "listener_seen_at"
        const val KEY_AUTOSTART_OPENED = "autostart_opened"
        const val KEY_PICKED = "picked_senders"
        const val KEY_REFUSED = "refused_senders"
        const val KEY_ASKED = "asked_sender_"
    }
}

/** The parts of the server's `/config` (`contracts/capture-intake.ts#CaptureConfig`) the phone uses. */
internal class CaptureConfig(
    val raw: String,
    /** Messages are kept to be sent: the person agreed, whether or not the server takes them right now. */
    val keep: Boolean,
    /** Bank, wallet and fintech apps whose notifications are read as they are. */
    val appPackages: Set<String>,
    /** Messaging apps: their notifications are SMS, judged by the sender. */
    val messagingPackages: Set<String>,
    /** Every name a listed bank or wallet sends messages under. */
    val senderNames: Set<String>,
    /** The words that send a message (decision 0049); empty means this build's own list. */
    val keywords: List<String>,
    val batchMax: Int,
) {
    val gate: CaptureGate by lazy { CaptureGate(keywords) }

    companion object {
        fun parse(json: JSONObject): CaptureConfig {
            val apps = mutableSetOf<String>()
            val messaging = mutableSetOf<String>()
            val senders = mutableSetOf<String>()
            val sources = json.optJSONArray("sources")
            for (i in 0 until (sources?.length() ?: 0)) {
                val source = sources!!.getJSONObject(i)
                val packages = source.optJSONArray("androidPackages")
                val target = if (source.optString("kind") == "sms_app") messaging else apps
                for (j in 0 until (packages?.length() ?: 0)) target.add(packages!!.getString(j))
                val names = source.optJSONArray("senderNames")
                for (j in 0 until (names?.length() ?: 0)) senders.add(names!!.getString(j))
            }
            val gate = json.optJSONObject("gate")
            fun words(name: String): List<String> {
                val list = gate?.optJSONArray(name) ?: return emptyList()
                return (0 until list.length()).map { list.getString(it) }
            }
            return CaptureConfig(
                raw = json.toString(),
                keep = json.optBoolean("keep", false),
                appPackages = apps,
                messagingPackages = messaging,
                senderNames = senders,
                keywords = words("keywords"),
                batchMax = json.optInt("batchMax", 20).coerceIn(1, 20),
            )
        }
    }
}
