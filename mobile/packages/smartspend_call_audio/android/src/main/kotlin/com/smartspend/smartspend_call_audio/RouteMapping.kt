package com.smartspend.smartspend_call_audio

import android.media.AudioDeviceInfo

/** Which of the call's four routes an Android audio device belongs to; null for devices a call never uses. */
object RouteMapping {
    // TYPE_BLE_HEADSET (26) and TYPE_BLE_BROADCAST are newer than minSdk; the numbers are compile-time constants.
    private const val TYPE_BLE_HEADSET = 26

    fun routeOf(deviceType: Int): CallAudioRoute? = when (deviceType) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> CallAudioRoute.SPEAKER
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> CallAudioRoute.EARPIECE
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO, TYPE_BLE_HEADSET -> CallAudioRoute.BLUETOOTH
        AudioDeviceInfo.TYPE_WIRED_HEADSET,
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
        AudioDeviceInfo.TYPE_USB_HEADSET -> CallAudioRoute.WIRED
        else -> null
    }

    /** The routes to offer from the devices the phone lists: the loudspeaker is always there. */
    fun available(deviceTypes: Collection<Int>): List<CallAudioRoute> {
        val found = deviceTypes.mapNotNull(::routeOf).toMutableSet()
        found.add(CallAudioRoute.SPEAKER)
        return CallAudioRoute.entries.filter { it in found }
    }
}
