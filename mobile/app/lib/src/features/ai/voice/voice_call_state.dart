/// What the call screen shows, as one immutable snapshot. Words come from the screen's translations or, for what the
/// server said, from the server's own Arabic text: this file holds codes and server text, never a sentence of ours.
library;

import 'package:smartspend_call_audio/smartspend_call_audio.dart';

import 'voice_protocol.dart';

enum VoiceCallStatus {
  idle,
  connecting,
  listening,
  thinking,
  speaking,
  awaitingConfirmation,
  reconnecting,
  ended,
}

/// Something the phone (not the server) wants the person to know during the call.
enum CallLocalNotice {
  /// The microphone is not allowed: the call goes on by text.
  microphoneDenied,

  /// The microphone or speaker could not start: the call goes on by text.
  audioUnavailable,

  /// A phone call or another app took the audio.
  audioInterrupted,

  /// The line dropped; the app is bringing it back.
  reconnecting,
}

/// A notice on the call: one of the phone's own, or the server's text (shown as it came).
final class CallNotice {
  const CallNotice.local(CallLocalNotice this.local)
    : serverKind = null,
      serverText = null;
  const CallNotice.server(
    VoiceNoticeKind this.serverKind,
    String this.serverText,
  ) : local = null;

  final CallLocalNotice? local;
  final VoiceNoticeKind? serverKind;
  final String? serverText;

  bool get isTimeWarning => serverKind == VoiceNoticeKind.timeWarning;
}

/// Why a call that never went live could not start.
enum CallLocalFailure { couldNotStart, couldNotReach }

final class CallFailure {
  const CallFailure({
    this.serverMessage,
    this.local,
    this.fallbackToChat = false,
  });

  /// The server's Arabic message, shown as it came.
  final String? serverMessage;
  final CallLocalFailure? local;

  /// The server says the chat can carry on instead.
  final bool fallbackToChat;
}

/// How a call that was live ended.
final class CallEnding {
  const CallEnding({required this.reason, this.summary, this.lost = false});

  final VoiceEndReason reason;
  final VoiceCallSummary? summary;

  /// The line was lost and could not be brought back: the server ended the call without the app.
  final bool lost;
}

/// A card on the screen with the key that lets a newer version of it replace it.
final class CallCardEntry {
  const CallCardEntry({required this.key, required this.card});

  final String key;
  final VoiceCard card;

  CallCardEntry withCard(VoiceCard next) => CallCardEntry(key: key, card: next);
}

final class VoiceCallState {
  const VoiceCallState({
    this.status = VoiceCallStatus.idle,
    this.callId,
    this.durationSeconds = 0,
    this.maxSeconds = 0,
    this.muted = false,
    this.micAvailable = true,
    this.userSpeaking = false,
    this.inputLevel = 0,
    this.route = CallAudioRoute.speaker,
    this.availableRoutes = const [CallAudioRoute.speaker],
    this.canChooseRoute = false,
    this.assistantCaption = '',
    this.userCaption = '',
    this.waitDetail,
    this.cards = const [],
    this.notice,
    this.failure,
    this.ending,
    this.minimized = false,
    this.bluetoothNeedsPermission = false,
    this.trial = false,
  });

  final VoiceCallStatus status;
  final String? callId;
  final int durationSeconds;
  final int maxSeconds;
  final bool muted;

  /// False when the microphone was refused or could not start: the call goes on by text.
  final bool micAvailable;
  final bool userSpeaking;

  /// The microphone's loudness, 0 to 1, for the orb.
  final double inputLevel;
  final CallAudioRoute route;
  final List<CallAudioRoute> availableRoutes;
  final bool canChooseRoute;
  final bool bluetoothNeedsPermission;

  /// What the assistant is saying, shown as captions. Never stored.
  final String assistantCaption;

  /// What the user just said, as the server heard it. Never stored.
  final String userCaption;

  /// What the assistant is fetching while it thinks; null when the server did not say.
  final VoiceWaitDetail? waitDetail;
  final List<CallCardEntry> cards;
  final CallNotice? notice;

  /// Set when the call never went live.
  final CallFailure? failure;

  /// Set when a live call ended.
  final CallEnding? ending;

  /// A trial call (decision 0087): the screen says so for as long as it lasts.
  final bool trial;

  /// The person went back in the app: the call goes on behind a bar.
  final bool minimized;

  /// A call that is connecting, live or reconnecting (not idle, ended or failed).
  bool get isActive =>
      failure == null &&
      status != VoiceCallStatus.idle &&
      status != VoiceCallStatus.ended;

  bool get isLive =>
      isActive &&
      status != VoiceCallStatus.connecting &&
      status != VoiceCallStatus.reconnecting;

  int get secondsLeft =>
      maxSeconds > 0 ? (maxSeconds - durationSeconds).clamp(0, maxSeconds) : 0;

  VoiceCallState copyWith({
    VoiceCallStatus? status,
    String? callId,
    int? durationSeconds,
    int? maxSeconds,
    bool? muted,
    bool? micAvailable,
    bool? userSpeaking,
    double? inputLevel,
    CallAudioRoute? route,
    List<CallAudioRoute>? availableRoutes,
    bool? canChooseRoute,
    bool? bluetoothNeedsPermission,
    String? assistantCaption,
    String? userCaption,
    VoiceWaitDetail? Function()? waitDetail,
    List<CallCardEntry>? cards,
    CallNotice? Function()? notice,
    CallFailure? failure,
    CallEnding? ending,
    bool? minimized,
  }) {
    return VoiceCallState(
      status: status ?? this.status,
      callId: callId ?? this.callId,
      durationSeconds: durationSeconds ?? this.durationSeconds,
      maxSeconds: maxSeconds ?? this.maxSeconds,
      muted: muted ?? this.muted,
      micAvailable: micAvailable ?? this.micAvailable,
      userSpeaking: userSpeaking ?? this.userSpeaking,
      inputLevel: inputLevel ?? this.inputLevel,
      route: route ?? this.route,
      availableRoutes: availableRoutes ?? this.availableRoutes,
      canChooseRoute: canChooseRoute ?? this.canChooseRoute,
      bluetoothNeedsPermission:
          bluetoothNeedsPermission ?? this.bluetoothNeedsPermission,
      assistantCaption: assistantCaption ?? this.assistantCaption,
      userCaption: userCaption ?? this.userCaption,
      waitDetail: waitDetail != null ? waitDetail() : this.waitDetail,
      cards: cards ?? this.cards,
      notice: notice != null ? notice() : this.notice,
      failure: failure ?? this.failure,
      ending: ending ?? this.ending,
      minimized: minimized ?? this.minimized,
      trial: trial,
    );
  }
}
