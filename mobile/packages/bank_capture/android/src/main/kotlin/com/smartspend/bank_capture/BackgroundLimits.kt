package com.smartspend.bank_capture

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings

/**
 * What a phone does to an app it thinks is idle. Android's own battery limit can be read; the lists some makers add
 * (apps allowed to start on their own) can only be opened, and each maker has its own screen.
 */
internal object BackgroundLimits {
    /** The maker's own list of apps that may start by themselves, the first one that opens. */
    private val autostartScreens = mapOf(
        "xiaomi" to listOf("com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity"),
        "oppo" to listOf(
            "com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity",
            "com.coloros.safecenter" to "com.coloros.safecenter.startupapp.StartupAppListActivity",
            "com.oppo.safe" to "com.oppo.safe.permission.startup.StartupAppListActivity",
        ),
        "vivo" to listOf(
            "com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
            "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity",
        ),
        "huawei" to listOf(
            "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
            "com.huawei.systemmanager" to "com.huawei.systemmanager.optimize.process.ProtectActivity",
        ),
        "samsung" to listOf("com.samsung.android.lool" to "com.samsung.android.sm.battery.ui.BatteryActivity"),
    )

    /** The maker whose steps apply here, brands of one maker together; "other" when it adds none we know. */
    fun maker(name: String = Build.MANUFACTURER.orEmpty()): String = when (name.lowercase()) {
        "xiaomi", "redmi", "poco" -> "xiaomi"
        "oppo", "realme", "oneplus" -> "oppo"
        "vivo", "iqoo" -> "vivo"
        "huawei", "honor" -> "huawei"
        "samsung" -> "samsung"
        else -> "other"
    }

    fun batteryUnrestricted(context: Context): Boolean =
        context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) ?: false

    /** The app's own page in Settings, where its battery use is chosen. */
    fun openBattery(context: Context) = context.startActivity(
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    )

    /** Opens the maker's list, or the app's page when this version of its system moved it. */
    fun openAutostart(context: Context) {
        for ((app, screen) in autostartScreens[maker()].orEmpty()) {
            val opened = runCatching {
                context.startActivity(Intent().setComponent(ComponentName(app, screen)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }.isSuccess
            if (opened) return
        }
        openBattery(context)
    }
}
