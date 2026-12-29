# bank_capture

Flutter plugin for bank and wallet message capture (see `docs/systems/bank-messages.md`):

- **Android**: Kotlin `NotificationListenerService`, SMS receiver, sender filter, and native queue (`android/src/main/kotlin/com/smartspend/bank_capture/`).
- **iOS**: Swift bridge and sender/message rules (`ios/bank_capture/Sources/bank_capture/`) backing the Shortcuts automation intake.
- **Contract**: Pigeon schema in `pigeons/bank_capture_api.dart`. Regenerate after editing:
  `dart run pigeon --input pigeons/bank_capture_api.dart && dart format lib/src`.
- **Tests**: `flutter test` in this folder; Kotlin unit tests run via `./gradlew :bank_capture:testDebugUnitTest` from `mobile/app/android`.
