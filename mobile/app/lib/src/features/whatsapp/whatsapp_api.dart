/// Models and API client for the account's WhatsApp link and message consents (`api/whatsapp-router.ts`).
library;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/providers.dart';
import '../auth/session_controller.dart';

final class WhatsAppStatus {
  const WhatsAppStatus({
    required this.available,
    required this.linked,
    required this.reachableByPhone,
    this.number,
    this.linkedAt,
    required this.reportsConsent,
    required this.remindersConsent,
    required this.marketingConsent,
  });

  factory WhatsAppStatus.fromJson(Map<String, Object?> json) {
    final consents = json['consents'] as Map<String, Object?>? ?? const {};
    final linkedAtRaw = json['linkedAt'] as String?;
    return WhatsAppStatus(
      available: json['available'] == true,
      linked: json['linked'] == true,
      reachableByPhone: json['reachableByPhone'] == true,
      number: json['number'] as String?,
      linkedAt: linkedAtRaw != null ? DateTime.tryParse(linkedAtRaw) : null,
      reportsConsent: consents['reports'] == true,
      remindersConsent: consents['reminders'] == true,
      marketingConsent: consents['marketing'] == true,
    );
  }

  final bool available;
  final bool linked;
  final bool reachableByPhone;
  final String? number;
  final DateTime? linkedAt;
  final bool reportsConsent;
  final bool remindersConsent;
  final bool marketingConsent;
}

final class WhatsAppLinkCode {
  const WhatsAppLinkCode({
    required this.code,
    required this.expiresInSeconds,
    required this.link,
  });

  factory WhatsAppLinkCode.fromJson(Map<String, Object?> json) {
    return WhatsAppLinkCode(
      code: (json['code'] as String?) ?? '',
      expiresInSeconds: (json['expiresInSeconds'] as num?)?.toInt() ?? 600,
      link: (json['link'] as String?) ?? '',
    );
  }

  final String code;
  final int expiresInSeconds;
  final String link;
}

final class WhatsAppApi {
  const WhatsAppApi(this._client);

  final TrpcClient _client;

  Future<WhatsAppStatus> status() async {
    final res = await _client.query(Procedures.whatsapp.status);
    if (res is Map<String, Object?>) {
      return WhatsAppStatus.fromJson(res);
    }
    return const WhatsAppStatus(
      available: false,
      linked: false,
      reachableByPhone: false,
      reportsConsent: false,
      remindersConsent: false,
      marketingConsent: false,
    );
  }

  Future<WhatsAppLinkCode> linkCode() async {
    final res = await _client.mutate(Procedures.whatsapp.linkCode);
    if (res is Map<String, Object?>) {
      return WhatsAppLinkCode.fromJson(res);
    }
    return const WhatsAppLinkCode(code: '', expiresInSeconds: 600, link: '');
  }

  Future<void> unlink() async {
    await _client.mutate(Procedures.whatsapp.unlink);
  }

  Future<void> setConsents({
    bool? reports,
    bool? reminders,
    bool? marketing,
  }) async {
    await _client.mutate(
      Procedures.whatsapp.setConsents,
      input: {
        'reports': ?reports,
        'reminders': ?reminders,
        'marketing': ?marketing,
      },
    );
  }
}

final whatsappApiProvider = Provider<WhatsAppApi>(
  (ref) => WhatsAppApi(ref.watch(trpcClientProvider)),
);

final whatsappStatusProvider = FutureProvider<WhatsAppStatus>((ref) async {
  ref.watch(sessionProvider);
  return ref.watch(whatsappApiProvider).status();
});
