import 'dart:async';
import 'dart:math';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart' show UpgradeLimitReason;

import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../auth/session_controller.dart';
import '../ledger/ledger_providers.dart';
import 'plan_models.dart';

/// How long after a failed answer the plan is asked for again, spread out so phones do not all return at once.
final planRetryDelayProvider = Provider<Duration>(
  (ref) => Duration(seconds: 20 + Random().nextInt(20)),
);

/// The user's active plan, subscription, and feature gates: `pro.myPlan`.
///
/// When the server does not answer, this is the last plan it gave this account on this phone
/// ([UserPlanInfo.confirmed] is then false), or an error when it never gave one: a plan is never made up. Either way
/// the server is asked again shortly, and as soon as another call reaches it.
final userPlanProvider = FutureProvider<UserPlanInfo>((ref) async {
  // The server writes these in the interface language, so a change of language asks again.
  ref.watch(languageProvider);
  final client = ref.watch(trpcClientProvider);
  final local = ref.watch(localLedgerProvider);
  final account = switch (ref.read(sessionProvider)) {
    SignedIn(:final user?) => accountKeyOf(user),
    _ => null,
  };
  bool mine(String? owner) =>
      owner == null || account == null || owner == account;
  try {
    final data = await client.query(Procedures.pro.myPlan);
    if (data is! Map<String, Object?>) {
      throw const FormatException('pro.myPlan answered no plan');
    }
    unawaited(
      local.update(
        (stored) =>
            mine(stored.accountKey) ? stored.copyWith(plan: data) : stored,
      ),
    );
    return UserPlanInfo.fromJson(data);
  } on Object {
    if (!ref.mounted) rethrow;
    final again = Timer(ref.read(planRetryDelayProvider), ref.invalidateSelf);
    ref.onDispose(again.cancel);
    ref.listen(networkStatusProvider, (before, reached) {
      if (before == false && reached) ref.invalidateSelf();
    });
    final stored = await local.snapshot();
    final kept = stored.plan;
    if (kept == null || !mine(stored.accountKey)) rethrow;
    return UserPlanInfo.fromJson(kept, confirmed: false);
  }
});

/// Whether the signed-in person has Pro entitlements (Pro subscriber or Admin).
final isProUserProvider = Provider<bool>(
  (ref) => ref.watch(userPlanProvider).value?.isPro ?? false,
);

/// Whether to offer Pro: never to a person whose plan is not known, who may be paying for it.
final offersProProvider = Provider<bool>((ref) {
  final plan = ref.watch(userPlanProvider).value;
  return plan != null && !plan.isPro;
});

/// Plan catalog describing limits and features: `pro.planCatalog`.
final planCatalogProvider = FutureProvider<Map<String, List<PlanCatalogItem>>>((
  ref,
) async {
  ref.watch(languageProvider);
  final data = await ref
      .watch(trpcClientProvider)
      .query(Procedures.pro.planCatalog);
  return {
    if (data is Map<String, Object?>)
      for (final MapEntry(:key, :value) in data.entries)
        if (value is List<Object?>)
          key: [
            for (final row in value)
              if (row is Map<String, Object?>) PlanCatalogItem.fromJson(row),
          ],
  };
});

/// What Pro includes for a person who met a limit: the line about that limit first, then the ones people ask about,
/// all as the server words them from the limits it applies.
List<String> proHighlights(
  Map<String, List<PlanCatalogItem>> catalog,
  UpgradeLimitReason reason,
) {
  final first = switch (reason) {
    UpgradeLimitReason.voiceSeconds => 'voice',
    UpgradeLimitReason.receipts => 'receipts',
    UpgradeLimitReason.goals => 'goals',
    UpgradeLimitReason.aiTokens => 'chat',
    UpgradeLimitReason.export => 'pro_report',
    UpgradeLimitReason.dailyEntries ||
    UpgradeLimitReason.general => 'daily_entries',
  };
  final lines = {
    for (final item in catalog['pro'] ?? const <PlanCatalogItem>[])
      item.key: ?item.line,
  };
  return {
    first,
    'daily_entries',
    'voice',
    'receipts',
    'chat',
    'no_ads',
  }.map((key) => lines[key]).nonNulls.take(4).toList();
}
