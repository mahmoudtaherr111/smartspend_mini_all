import 'package:flutter/foundation.dart';

/// One row of `ai.getAllowances`: how much is left of a limit that can refuse the person.
@immutable
class PlanAllowance {
  const PlanAllowance({
    required this.key,
    required this.unit,
    required this.limit,
    required this.remaining,
  });

  factory PlanAllowance.fromJson(Map<String, Object?> json) => PlanAllowance(
    key: json['key'] as String? ?? '',
    unit: json['unit'] as String? ?? 'count',
    limit: (json['limit'] as num?)?.toInt(),
    remaining: (json['remaining'] as num?)?.toInt(),
  );

  final String key;

  /// `count`, `seconds` or `percent`.
  final String unit;

  /// Null when the plan sets no limit.
  final int? limit;
  final int? remaining;

  bool get isExhausted => remaining != null && remaining! <= 0;

  /// The last fifth.
  bool get isLow =>
      !isExhausted &&
      remaining != null &&
      limit != null &&
      remaining! * 5 <= limit!;

  double get usedFraction {
    final (limit, remaining) = (this.limit, this.remaining);
    if (limit == null || remaining == null) return 0;
    return limit <= 0 ? 1 : (1 - remaining / limit).clamp(0.0, 1.0);
  }
}

@immutable
class VoiceLimitInfo {
  const VoiceLimitInfo({
    required this.limit,
    required this.used,
    required this.remaining,
    required this.maxPerRequest,
    this.resetDate,
  });

  final int limit;
  final int used;
  final int remaining;
  final int maxPerRequest;
  final String? resetDate;

  bool get isUnlimited => limit <= 0;
  bool get isLow => !isUnlimited && remaining <= 60; // 1 minute left
  bool get isExhausted => !isUnlimited && remaining <= 0;

  double get fraction =>
      isUnlimited ? 0.0 : (limit > 0 ? (used / limit).clamp(0.0, 1.0) : 1.0);

  factory VoiceLimitInfo.fromJson(Map<String, Object?> json) => VoiceLimitInfo(
    limit: (json['limit'] as num?)?.toInt() ?? 0,
    used: (json['used'] as num?)?.toInt() ?? 0,
    remaining: (json['remaining'] as num?)?.toInt() ?? 0,
    maxPerRequest: (json['maxPerRequest'] as num?)?.toInt() ?? 60,
    resetDate: json['resetDate'] as String?,
  );
}

@immutable
class RecordingLimitInfo {
  const RecordingLimitInfo({
    required this.dailyUsed,
    required this.dailyLimit,
    required this.monthlyUsed,
    required this.monthlyLimit,
    required this.tokensUsed,
    required this.tokensLimit,
    this.resetDate,
  });

  final int dailyUsed;
  final int dailyLimit;
  final int monthlyUsed;
  final int monthlyLimit;
  final int tokensUsed;
  final int tokensLimit;
  final String? resetDate;

  bool get dailyExhausted => dailyLimit > 0 && dailyUsed >= dailyLimit;
  bool get monthlyExhausted => monthlyLimit > 0 && monthlyUsed >= monthlyLimit;
  bool get tokensExhausted => tokensLimit > 0 && tokensUsed >= tokensLimit;
  bool get isExhausted => dailyExhausted || monthlyExhausted || tokensExhausted;

  factory RecordingLimitInfo.fromJson(Map<String, Object?> json) {
    final limits = json['limits'] as Map<String, Object?>? ?? const {};
    final charged = (json['chargedTokens'] as num?)?.toInt() ?? 0;
    final reserved = (json['reservedTokens'] as num?)?.toInt() ?? 0;
    return RecordingLimitInfo(
      dailyUsed: (json['daily'] as num?)?.toInt() ?? 0,
      dailyLimit: (limits['daily'] as num?)?.toInt() ?? 0,
      monthlyUsed: (json['requests'] as num?)?.toInt() ?? 0,
      monthlyLimit: (limits['monthly'] as num?)?.toInt() ?? 0,
      tokensUsed: charged + reserved,
      tokensLimit: (limits['tokens'] as num?)?.toInt() ?? 0,
      resetDate: json['resetDate'] as String?,
    );
  }
}

@immutable
class UserLimits {
  const UserLimits({
    required this.voice,
    required this.offlineLimit,
    this.recording,
  });

  final VoiceLimitInfo voice;
  final int offlineLimit;
  final RecordingLimitInfo? recording;

  /// Whether the server would refuse a voice note now.
  bool get stopsVoiceNotes =>
      voice.isExhausted || (recording?.isExhausted ?? false);

  factory UserLimits.fromJson(Map<String, Object?> json) {
    final voiceJson = json['voice'] as Map<String, Object?>? ?? const {};
    final offlineJson = json['offline'] as Map<String, Object?>? ?? const {};
    final recordingJson = json['recording'];
    return UserLimits(
      voice: VoiceLimitInfo.fromJson(voiceJson),
      offlineLimit: (offlineJson['limit'] as num?)?.toInt() ?? 50,
      recording: recordingJson is Map<String, Object?>
          ? RecordingLimitInfo.fromJson(recordingJson)
          : null,
    );
  }
}
