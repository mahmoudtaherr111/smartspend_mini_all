/// What `voice.eligibility`, `voice.startCall` and `voice.listCalls` return (api/voice-router.ts,
/// api/services/voice/gateway/start-call.ts). The field names are the server's; a call's id is a string (`vc_...`).
library;

/// What the server says a voice sounds like (`voices[].gender`). Anything else it may add later reads as neutral.
enum VoiceGender {
  female,
  male,
  neutral;

  static VoiceGender parse(Object? raw) => switch (raw) {
    'female' => VoiceGender.female,
    'male' => VoiceGender.male,
    _ => VoiceGender.neutral,
  };
}

/// One voice the person may pick, with the Arabic label the server gives it.
final class VoiceChoice {
  const VoiceChoice({
    required this.id,
    required this.label,
    this.gender = VoiceGender.neutral,
  });

  final String id;
  final String label;
  final VoiceGender gender;
}

/// The voice a call starts with: the one the person chose last when the admin still offers it, else the server's
/// default, else the first on the list. Null when no voice is offered, and the server then picks its own.
VoiceChoice? preselectedVoice(
  List<VoiceChoice> offered, {
  String? remembered,
  String? serverDefault,
}) {
  for (final wanted in [remembered, serverDefault]) {
    if (wanted == null) continue;
    for (final voice in offered) {
      if (voice.id == wanted) return voice;
    }
  }
  return offered.isEmpty ? null : offered.first;
}

/// `voice.eligibility`: whether the call shows at all, and what the plan allows.
final class VoiceEligibility {
  const VoiceEligibility({
    required this.available,
    this.enabled = false,
    this.blockedReason,
    this.minutesLeft = 0,
    this.maxCallSeconds = 0,
    this.voices = const [],
    this.defaultVoice,
    this.trialAgreed = false,
  });

  factory VoiceEligibility.fromJson(Map<String, Object?> json) {
    final voices = json['voices'];
    final trial = json['trial'];
    return VoiceEligibility(
      available: json['available'] == true,
      enabled: json['enabled'] == true,
      blockedReason: json['blockedReason'] as String?,
      minutesLeft: (json['minutesLeft'] as num?)?.toInt() ?? 0,
      maxCallSeconds: (json['maxCallSeconds'] as num?)?.toInt() ?? 0,
      voices: [
        if (voices is List<Object?>)
          for (final voice in voices)
            if (voice is Map<String, Object?> && voice['id'] is String)
              VoiceChoice(
                id: voice['id']! as String,
                label: (voice['label'] as String?) ?? '',
                gender: VoiceGender.parse(voice['gender']),
              ),
      ],
      defaultVoice: json['defaultVoice'] as String?,
      trialAgreed: trial is Map<String, Object?> && trial['agreed'] == true,
    );
  }

  /// The ways into the call show: the plan has calls and the admin has not stopped them for everyone. The server
  /// says no to a particular start (month used, daily limit) with its own message when the person taps.
  final bool available;
  final bool enabled;
  final String? blockedReason;
  final int minutesLeft;
  final int maxCallSeconds;
  final List<VoiceChoice> voices;
  final String? defaultVoice;

  /// Calls are in their trial and this person agreed to it (decision 0087); they may take it back.
  final bool trialAgreed;
}

/// `voice.startCall`: a ticket, or the server's reason with its Arabic message.
sealed class VoiceStartResult {
  const VoiceStartResult();

  factory VoiceStartResult.fromJson(Map<String, Object?> json) {
    final ticket = json['ticket'];
    final callId = json['callId'];
    if (json['kind'] == 'ok' && ticket is String && callId is String) {
      return VoiceStartOk(
        callId: callId,
        ticket: ticket,
        maxSeconds: (json['maxSeconds'] as num?)?.toInt() ?? 0,
        remainingSeconds: (json['remainingSeconds'] as num?)?.toInt() ?? 0,
        voice: json['voice'] as String?,
        trial: json['trial'] == true,
      );
    }
    return VoiceStartBlocked(
      reason: (json['reason'] as String?) ?? 'unavailable',
      message: json['message'] as String?,
      canNotify: json['canNotify'] == true,
    );
  }
}

final class VoiceStartOk extends VoiceStartResult {
  const VoiceStartOk({
    required this.callId,
    required this.ticket,
    required this.maxSeconds,
    required this.remainingSeconds,
    this.voice,
    this.trial = false,
  });

  final String callId;
  final String ticket;
  final int maxSeconds;
  final int remainingSeconds;
  final String? voice;

  /// The call is a trial call (decision 0087); its screen says so.
  final bool trial;
}

final class VoiceStartBlocked extends VoiceStartResult {
  const VoiceStartBlocked({
    required this.reason,
    required this.message,
    this.canNotify = false,
  });

  final String reason;

  /// Every line is busy: the server can tell the person once when one is free.
  final bool canNotify;

  /// The person has not agreed to trial calls yet (decision 0087).
  bool get needsTrialConsent => reason == 'trial_consent';

  /// The server's Arabic message, shown as it is.
  final String? message;
}

/// A past call: the facts only, never what was said.
final class VoiceCallItem {
  const VoiceCallItem({
    required this.id,
    required this.startedAt,
    required this.billedSeconds,
    this.endReason,
    this.memoryStatus,
  });

  static VoiceCallItem? tryParse(Map<String, Object?> json) {
    final id = json['id'];
    if (id is! String) return null;
    final raw = json['startedAt'];
    final startedAt = raw is String ? DateTime.tryParse(raw) : null;
    if (startedAt == null) return null;
    return VoiceCallItem(
      id: id,
      startedAt: startedAt.toLocal(),
      billedSeconds: (json['billedSeconds'] as num?)?.toInt() ?? 0,
      endReason: json['endReason'] as String?,
      memoryStatus: json['memoryStatus'] as String?,
    );
  }

  final String id;
  final DateTime startedAt;
  final int billedSeconds;

  /// How it ended (`user`, `time_limit`, ...), as the server wrote it.
  final String? endReason;
  final String? memoryStatus;
}
