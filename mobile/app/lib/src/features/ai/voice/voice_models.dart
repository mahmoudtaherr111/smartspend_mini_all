/// What `voice.eligibility`, `voice.startCall` and `voice.listCalls` return (api/voice-router.ts,
/// api/services/voice/gateway/start-call.ts). The field names are the server's; a call's id is a string (`vc_...`).
library;

/// One voice the person may pick, with the Arabic label the server gives it.
final class VoiceChoice {
  const VoiceChoice({required this.id, required this.label});

  final String id;
  final String label;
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
  });

  factory VoiceEligibility.fromJson(Map<String, Object?> json) {
    final voices = json['voices'];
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
              ),
      ],
      defaultVoice: json['defaultVoice'] as String?,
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
      );
    }
    return VoiceStartBlocked(
      reason: (json['reason'] as String?) ?? 'unavailable',
      message: json['message'] as String?,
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
  });

  final String callId;
  final String ticket;
  final int maxSeconds;
  final int remainingSeconds;
  final String? voice;
}

final class VoiceStartBlocked extends VoiceStartResult {
  const VoiceStartBlocked({required this.reason, required this.message});

  final String reason;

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
