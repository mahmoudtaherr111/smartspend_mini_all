# Mobile device capabilities

This guide describes the Flutter app in `mobile/`. Check the platform manifests and feature code when changing a
permission; a declaration alone does not establish that a feature works on a device.

| Capability | Current implementation | If unavailable |
| --- | --- | --- |
| Bank and wallet messages | Android's notification listener receives notifications from supported apps after the user enables access. The separate SMS build declares `RECEIVE_SMS` and `READ_SMS`; the store build does not. iOS capture is not implemented. | Enter the transaction manually. See [bank messages](../systems/bank-messages.md) for consent, filtering and server processing. |
| App lock | `mobile/packages/device_lock` uses native biometrics when available and enrolled. The app PIN uses a random salt and an HMAC key in the Keystore or Keychain (`mobile/app/lib/src/features/lock/lock_store.dart`). | Use the app PIN; the lock screen offers sign-out if the PIN is forgotten. |
| Receipt | `receipt_image_service.dart` opens the system camera or gallery picker; iOS declares camera and photo-library usage descriptions. | Choose an existing image or enter the transaction manually. |
| Voice recording | Android declares `RECORD_AUDIO`; iOS declares microphone usage. `audio_recorder_service.dart` records to a temporary file for speech-to-text. | Type the entry instead. |

The Flutter live call ([live voice assistant](../systems/voice-calls.md)) uses the native audio plugin
`mobile/packages/smartspend_call_audio`: Android declares `FOREGROUND_SERVICE_MICROPHONE`, `MODIFY_AUDIO_SETTINGS` and
`BLUETOOTH_CONNECT` and runs a microphone foreground service during a call; iOS declares background `audio`. It shows
only when `voice.eligibility` says `available`. Echo cancellation and Bluetooth routes still need checking on real phones
(the device checklist is in `mobile/README.md`).

For Android build variants and release artifacts, see [deployment](deploy.md#mobile) and
`.github/workflows/android-release.yml`. Device behaviour still needs testing on real hardware.
