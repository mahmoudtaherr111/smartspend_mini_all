import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/providers.dart';
import '../auth/session_controller.dart';
import '../ledger/ledger_providers.dart' show networkStatusProvider;

/// The person's profile as the server keeps it (`profile.getSmartProfile`), asked for once: the payday, the streak and
/// the statistics all read this answer. What changes the profile here invalidates this; what may have changed it
/// elsewhere, or is about to edit it, calls [SmartProfile.ask].
final smartProfileProvider =
    AsyncNotifierProvider<SmartProfile, Map<String, Object?>>(
      SmartProfile.new,
      retry: (_, _) => null,
    );

class SmartProfile extends AsyncNotifier<Map<String, Object?>> {
  /// The month on the screen waits for it, so without a network it fails at once instead of trying again, and is asked
  /// for when another call reaches the server.
  @override
  Future<Map<String, Object?>> build() async {
    final ref = this.ref;
    if (!ref.watch(sessionProvider.select((session) => session is SignedIn))) {
      return const {};
    }
    try {
      return await _asked(ref.watch(trpcClientProvider));
    } on ApiNetworkException {
      if (ref.mounted) {
        ref.listen(networkStatusProvider, (before, reached) {
          if (before == false && reached) ref.invalidateSelf();
        });
      }
      rethrow;
    }
  }

  /// The profile as it is now: the assistant, WhatsApp or another phone may have changed it since. What reads it follows
  /// only when it differs, and a failure leaves the last answer as it is.
  Future<Map<String, Object?>> ask() async {
    final ref = this.ref;
    if (state.isLoading) return future;
    final data = await _asked(ref.read(trpcClientProvider));
    if (ref.mounted && jsonEncode(data) != jsonEncode(state.value)) {
      state = AsyncData(data);
    }
    return data;
  }

  static Future<Map<String, Object?>> _asked(TrpcClient client) async {
    final data = await client.query(Procedures.profile.getSmartProfile);
    final map = requirePayloadObject(data, type: 'SmartProfileDto');
    SmartProfileDto.fromJson(map);
    return map;
  }
}

/// The payday of [profile] when the person's month starts on it, 1 to 31; null when it does not.
int? paydayOf(Map<String, Object?> profile) {
  final info = profile['financialInfo'];
  if (info is! Map<String, Object?> || info['hasFixedSalary'] != true) {
    return null;
  }
  final day = switch (info['salaryDay']) {
    final num value => value.toInt(),
    final String value => int.tryParse(value),
    _ => null,
  };
  return day != null && day >= 1 && day <= 31 ? day : null;
}
