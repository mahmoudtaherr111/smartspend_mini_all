import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/providers.dart';
import '../auth/session_controller.dart';
import '../ledger/ledger_providers.dart' show networkStatusProvider;

/// The person's profile as the server keeps it (`profile.getSmartProfile`), asked for once: the payday, the streak,
/// the account pages and the statistics all read this answer. What changes the profile invalidates this.
///
/// The month on the screen waits for it, so without a network it fails at once instead of trying again, and is asked for
/// when another call reaches the server.
final smartProfileProvider = FutureProvider<Map<String, Object?>>((ref) async {
  if (!ref.watch(sessionProvider.select((session) => session is SignedIn))) {
    return const {};
  }
  try {
    final data = await ref
        .watch(trpcClientProvider)
        .query(Procedures.profile.getSmartProfile);
    return data is Map<String, Object?> ? data : const {};
  } on ApiNetworkException {
    if (ref.mounted) {
      ref.listen(networkStatusProvider, (before, reached) {
        if (before == false && reached) ref.invalidateSelf();
      });
    }
    rethrow;
  }
}, retry: (_, _) => null);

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
