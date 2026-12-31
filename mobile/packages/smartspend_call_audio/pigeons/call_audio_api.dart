// The contract between Dart and the native side of smartspend_call_audio. Pigeon turns it into
// lib/src/call_audio_api.g.dart, Kotlin and Swift; after editing it, run from this package:
//   dart run pigeon --input pigeons/call_audio_api.dart && dart format lib/src
import 'package:pigeon/pigeon.dart';

@ConfigurePigeon(
  PigeonOptions(
    dartOut: 'lib/src/call_audio_api.g.dart',
    dartPackageName: 'smartspend_call_audio',
    kotlinOut: 'android/src/main/kotlin/com/smartspend/smartspend_call_audio/CallAudioApi.g.kt',
    kotlinOptions: KotlinOptions(
      package: 'com.smartspend.smartspend_call_audio',
    ),
    swiftOut: 'ios/smartspend_call_audio/Sources/smartspend_call_audio/CallAudioApi.g.swift',
  ),
)
/// Where the call's sound comes out and goes in.
enum CallAudioRoute {
  /// The loudspeaker.
  speaker,

  /// The small speaker at the top of the phone, held to the ear.
  earpiece,

  /// A Bluetooth headset or car kit.
  bluetooth,

  /// Headphones or a headset on a cable (or USB).
  wired,
}

/// Whether the person let the app use the microphone.
enum MicrophonePermission {
  /// Never asked: the system prompt can still be shown.
  notDetermined,
  granted,

  /// Refused. On iOS and on Android after two refusals the system prompt no longer appears; only the phone's
  /// settings can change it.
  denied,
}

/// What this phone's call audio can do, so the app offers only that (mobile rule 4).
class CallAudioCapabilities {
  CallAudioCapabilities({
    required this.echoCancellation,
    required this.noiseSuppression,
    required this.automaticGain,
    required this.keepsRunningInBackground,
    required this.canChooseRoute,
    required this.bluetoothNeedsPermission,
    required this.platformVersion,
  });

  /// The phone removes the assistant's own voice from the microphone (voice processing on iOS; the platform's
  /// echo canceller on Android when the phone ships one). Without it the app must be stricter about interruptions.
  bool echoCancellation;
  bool noiseSuppression;
  bool automaticGain;

  /// The call survives a locked screen and the app in the background (iOS audio background mode; Android
  /// foreground service of type microphone).
  bool keepsRunningInBackground;

  /// The person can switch between speaker, earpiece and a headset.
  bool canChooseRoute;

  /// Android 12 and newer: listing a Bluetooth headset needs a permission the person has not given yet.
  bool bluetoothNeedsPermission;

  /// Android API level; the iOS major version.
  int platformVersion;
}

/// How one call's audio is set up. The texts are the app's, in the app's language.
class CallAudioConfig {
  CallAudioConfig({
    required this.captureMicrophone,
    required this.startOnSpeaker,
    required this.allowBluetooth,
    required this.playbackCushionMillis,
    required this.notificationTitle,
    required this.notificationText,
    required this.notificationChannelName,
    required this.notificationEndLabel,
  });

  /// False when the microphone was refused: the engine only plays the assistant's voice and sends no frames, and
  /// the call (and its Android service) never touches the microphone.
  bool captureMicrophone;

  /// The route the call starts on: the loudspeaker, or the earpiece when false. A headset connected at the start
  /// wins either way.
  bool startOnSpeaker;
  bool allowBluetooth;

  /// How much assistant speech is queued before playing starts, to ride out network jitter.
  int playbackCushionMillis;

  /// Android: the ongoing notification that keeps the call alive in the background.
  String notificationTitle;
  String notificationText;
  String notificationChannelName;

  /// The notification's button that ends the call.
  String notificationEndLabel;
}

sealed class CallAudioEvent {}

/// 20 ms of the microphone: 320 samples of 16 kHz mono PCM, 16-bit little endian (640 bytes). Not sent while muted.
class MicFrameEvent extends CallAudioEvent {
  MicFrameEvent({required this.pcm16});

  Uint8List pcm16;
}

/// The route changed (a headset was plugged in or lost, the person chose another), with the routes now possible.
class RouteChangedEvent extends CallAudioEvent {
  RouteChangedEvent({required this.route, required this.available});

  CallAudioRoute route;
  List<CallAudioRoute> available;
}

/// The system took the audio (a phone call, an alarm, another app) or gave it back.
class InterruptionEvent extends CallAudioEvent {
  InterruptionEvent({required this.began});

  bool began;
}

/// Everything queued by `play` has been heard.
class PlaybackDrainedEvent extends CallAudioEvent {}

/// The audio system was rebuilt under the call (iOS media services reset or configuration change); frames may have
/// been missed.
class EngineRestartedEvent extends CallAudioEvent {}

/// The person pressed «إنهاء» in the call's notification.
class EndRequestedEvent extends CallAudioEvent {}

/// Something stopped working: the call can go on by text.
class CallAudioErrorEvent extends CallAudioEvent {
  CallAudioErrorEvent({required this.code});

  /// A short code for logs and decisions; never a sentence for the person.
  String code;
}

@HostApi()
abstract class CallAudioHostApi {
  CallAudioCapabilities capabilities();

  MicrophonePermission microphonePermission();

  /// Shows the system prompt when it can still be shown.
  @async
  MicrophonePermission requestMicrophonePermission();

  /// Android 12 and newer: asks to list Bluetooth headsets. True when granted (always true elsewhere).
  @async
  bool requestBluetoothPermission();

  /// Makes the one audio engine of the call and starts listening. Fails when the microphone is refused, taken by
  /// another call, or the audio system cannot start.
  @async
  void start(CallAudioConfig config);

  /// Stops the engine and gives the audio back to the phone. Safe to call twice.
  void stop();

  /// A muted call sends no frames; playback goes on.
  void setMuted(bool muted);

  void setRoute(CallAudioRoute route);

  /// Queues 24 kHz mono PCM16 little endian of the assistant's voice. Playing starts once the cushion is full.
  void play(Uint8List pcm16);

  /// Drops everything queued and stops at once (the person interrupted).
  void flushPlayback();

  /// Reclaims audio focus or reactivates the audio session after an interruption (for example when another app took
  /// permanent focus on Android). True when the microphone can continue.
  bool resumeAudio();
}

/// What the native engine tells Dart while the call runs.
@EventChannelApi()
abstract class CallAudioEventsApi {
  CallAudioEvent callEvents();
}
