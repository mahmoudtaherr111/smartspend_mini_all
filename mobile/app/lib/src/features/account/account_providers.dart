import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/providers.dart';

/// Active device session metadata returned by the server.
final class UserSession {
  const UserSession({
    required this.id,
    required this.userId,
    required this.userType,
    this.ipAddress,
    this.userAgent,
    this.expiresAt,
    this.createdAt,
    this.isCurrent = false,
  });

  factory UserSession.fromJson(Map<String, Object?> json) {
    return UserSession(
      id: json['id'] as int? ?? 0,
      userId: json['userId'] as int? ?? 0,
      userType: json['userType'] as String? ?? 'local',
      ipAddress: json['ipAddress'] as String?,
      userAgent: json['userAgent'] as String?,
      expiresAt: json['expiresAt'] != null
          ? DateTime.tryParse(json['expiresAt'].toString())
          : null,
      createdAt: json['createdAt'] != null
          ? DateTime.tryParse(json['createdAt'].toString())
          : null,
      isCurrent: json['isCurrent'] as bool? ?? false,
    );
  }

  final int id;
  final int userId;
  final String userType;
  final String? ipAddress;
  final String? userAgent;
  final DateTime? expiresAt;
  final DateTime? createdAt;
  final bool isCurrent;
}

/// Profile information from the server (`api/profile-router.ts`).
final class UserProfile {
  const UserProfile({
    this.userId = 0,
    this.userType = 'local',
    this.monthlyIncome,
    this.financialGoal,
    this.hasFixedSalary = false,
    this.salaryDay = 1,
    this.currency = 'EGP',
    this.decimalPlaces = 2,
    this.profession,
    this.profileCompleted = false,
    this.rawPreferences = const {},
  });

  factory UserProfile.fromJson(Map<String, Object?> json) {
    final prefs = json['preferences'] is Map<String, Object?>
        ? json['preferences']! as Map<String, Object?>
        : const <String, Object?>{};
    final financialInfo = json['financialInfo'] is Map<String, Object?>
        ? json['financialInfo']! as Map<String, Object?>
        : const <String, Object?>{};
    final basicInfo = json['basicInfo'] is Map<String, Object?>
        ? json['basicInfo']! as Map<String, Object?>
        : const <String, Object?>{};
    final legacy = json['legacy'] is Map<String, Object?>
        ? json['legacy']! as Map<String, Object?>
        : const <String, Object?>{};

    int? readInt(Object? raw) => switch (raw) {
      final num value => value.toInt(),
      final String value => int.tryParse(value),
      _ => null,
    };

    double? readDouble(Object? raw) => switch (raw) {
      final num value => value.toDouble(),
      final String value => double.tryParse(value),
      _ => null,
    };

    final rawFinancialDay = readInt(financialInfo['salaryDay']);
    final rawPrefDay =
        readInt(prefs['salaryDay']) ?? readInt(json['salaryDay']);
    final explicitFixed = financialInfo['hasFixedSalary'];
    final hasFixedSalary = explicitFixed is bool
        ? explicitFixed
        : (rawFinancialDay != null && rawFinancialDay >= 1) ||
              (rawPrefDay != null && rawPrefDay > 1);
    final resolvedDay = hasFixedSalary
        ? (rawFinancialDay ?? rawPrefDay ?? 1).clamp(1, 31)
        : 1;

    final rawProfession = basicInfo['profession'] as String?;
    final profession = rawProfession != null && rawProfession.trim().isNotEmpty
        ? rawProfession.trim()
        : null;

    return UserProfile(
      userId: json['userId'] as int? ?? 0,
      userType: json['userType'] as String? ?? 'local',
      monthlyIncome:
          readDouble(financialInfo['averageMonthlyIncome']) ??
          readDouble(legacy['monthlyIncome']) ??
          readDouble(json['monthlyIncome']),
      financialGoal:
          financialInfo['primaryGoal'] as String? ??
          legacy['financialGoal'] as String? ??
          json['financialGoal'] as String?,
      hasFixedSalary: hasFixedSalary,
      salaryDay: resolvedDay,
      currency:
          prefs['currency'] as String? ??
          (json['currency'] as String? ?? 'EGP'),
      decimalPlaces: readInt(prefs['decimalPlaces']) ?? 2,
      profession: profession,
      profileCompleted: json['profileCompleted'] as bool? ?? false,
      rawPreferences: prefs,
    );
  }

  final int userId;
  final String userType;
  final double? monthlyIncome;
  final String? financialGoal;
  final bool hasFixedSalary;
  final int salaryDay;
  final String currency;
  final int decimalPlaces;
  final String? profession;
  final bool profileCompleted;
  final Map<String, Object?> rawPreferences;
}

final class AccountRepository {
  const AccountRepository(this._client);

  final TrpcClient _client;

  Future<UserProfile> getMyProfile() async {
    final data = await _client.query(Procedures.profile.getSmartProfile);
    if (data is Map<String, Object?>) {
      return UserProfile.fromJson(data);
    }
    return const UserProfile();
  }

  Future<void> updateUserInfo({String? name, String? avatar}) async {
    await _client.mutate(
      Procedures.profile.updateUserInfo,
      input: {'name': ?name, 'avatar': ?avatar},
    );
  }

  Future<void> updateProfession(String? profession) async {
    final cleaned = profession?.trim();
    await _client.mutate(
      Procedures.profile.updateSmartProfile,
      input: {
        'basicInfo': {
          'profession': cleaned != null && cleaned.isNotEmpty ? cleaned : null,
        },
      },
    );
  }

  Future<void> updateMoneyPreferences({
    required bool hasFixedSalary,
    int? salaryDay,
    double? monthlyIncome,
    String? currency,
    int? decimalPlaces,
  }) async {
    final normalizedDay = hasFixedSalary && salaryDay != null
        ? salaryDay.clamp(1, 31)
        : null;
    await _client.mutate(
      Procedures.profile.updateSmartProfile,
      input: {
        'financialInfo': {
          'hasFixedSalary': hasFixedSalary,
          'salaryDay': normalizedDay,
          'averageMonthlyIncome': monthlyIncome,
        },
        'preferences': {
          'salaryDay': normalizedDay,
          'currency': ?currency,
          'decimalPlaces': ?decimalPlaces,
        },
      },
    );
  }

  Future<void> updateProfile({
    double? monthlyIncome,
    String? financialGoal,
  }) async {
    await _client.mutate(
      Procedures.profile.updateProfile,
      input: {'monthlyIncome': ?monthlyIncome, 'financialGoal': ?financialGoal},
    );
  }

  Future<Map<String, Object?>> requestPhoneChange(
    String newPhone, {
    String? turnstileToken,
  }) async {
    final res = await _client.mutate(
      Procedures.profile.requestPhoneChange,
      input: {'newPhone': newPhone, 'turnstileToken': ?turnstileToken},
    );
    return res is Map<String, Object?> ? res : const {};
  }

  Future<Map<String, Object?>> confirmPhoneChange({
    required String code,
    required String verificationTicket,
    bool takeNumber = false,
  }) async {
    final res = await _client.mutate(
      Procedures.profile.confirmPhoneChange,
      input: {
        'code': code,
        'verificationTicket': verificationTicket,
        if (takeNumber) 'takeNumber': true,
      },
    );
    return res is Map<String, Object?> ? res : const {};
  }

  Future<List<UserSession>> listSessions() async {
    final data = await _client.query(Procedures.session.listMine);
    if (data is List<Object?>) {
      return [
        for (final item in data)
          if (item is Map<String, Object?>) UserSession.fromJson(item),
      ];
    }
    return const [];
  }

  Future<void> revokeSession(int sessionId) async {
    await _client.mutate(
      Procedures.session.revokeMine,
      input: {'sessionId': sessionId},
    );
  }

  Future<void> revokeOtherSessions() async {
    await _client.mutate(Procedures.session.revokeOthers);
  }

  /// Whether someone asked for a new password by code and waits for this account's answer.
  Future<bool> passwordResetWaiting() async =>
      await _client.query(Procedures.localAuth.waitingPasswordReset) != null;

  Future<void> answerPasswordReset({required bool mine}) async {
    await _client.mutate(
      Procedures.localAuth.answerPasswordReset,
      input: {'mine': mine},
    );
  }

  Future<void> deleteMyAccount({
    required String confirmation,
    String? password,
  }) async {
    await _client.mutate(
      Procedures.profile.deleteMyAccount,
      input: {
        'confirmation': confirmation,
        if (password != null && password.isNotEmpty) 'password': password,
      },
    );
  }

  Future<Map<String, Object?>?> getNextOnboardingQuestion() async {
    final data = await _client.query(
      Procedures.profile.getNextOnboardingQuestion,
    );
    if (data is! Map<String, Object?>) return null;
    if (data['profileCompleted'] == true) return null;
    final question = data['question'];
    if (question is Map<String, Object?>) return question;
    if (data.containsKey('question') && question == null) return null;
    if (data['key'] is String || data['id'] is String) return data;
    return null;
  }

  Future<void> submitOnboardingAnswer({
    String? key,
    String? questionId,
    Object? value,
    Object? answer,
    bool skipped = false,
  }) async {
    final resolvedKey = key ?? questionId ?? '';
    final resolvedValue = value ?? answer;
    await _client.mutate(
      Procedures.profile.submitOnboardingAnswer,
      input: {
        'key': resolvedKey,
        'value': ?resolvedValue,
        if (skipped) 'skipped': true,
      },
    );
  }

  Future<void> dismissOnboarding() async {
    await _client.mutate(Procedures.profile.dismissOnboarding);
  }
}

final accountRepositoryProvider = Provider<AccountRepository>((ref) {
  return AccountRepository(ref.watch(trpcClientProvider));
});

/// The next question that helps the assistant, or null when none is waiting.
final nextPersonalQuestionProvider =
    FutureProvider.autoDispose<Map<String, Object?>?>(
      (ref) => ref.watch(accountRepositoryProvider).getNextOnboardingQuestion(),
    );

final userProfileProvider = FutureProvider.autoDispose<UserProfile>((
  ref,
) async {
  return ref.watch(accountRepositoryProvider).getMyProfile();
});

final passwordResetWaitingProvider = FutureProvider.autoDispose<bool>(
  (ref) => ref.watch(accountRepositoryProvider).passwordResetWaiting(),
);

final userSessionsProvider = FutureProvider.autoDispose<List<UserSession>>((
  ref,
) async {
  return ref.watch(accountRepositoryProvider).listSessions();
});
