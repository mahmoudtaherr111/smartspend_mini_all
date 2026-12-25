import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../auth/session_controller.dart';
import '../budgets/budget_providers.dart';
import '../goals/goals_providers.dart';
import 'business_api.dart';
import 'business_models.dart';

final businessApiProvider = Provider<BusinessApi>(
  (ref) => BusinessApi(ref.watch(trpcClientProvider)),
);

/// The current user's business state and categories (BIZ-01).
final businessDashboardProvider = FutureProvider<BusinessState>((ref) async {
  final session = ref.watch(sessionProvider);
  if (session is! SignedIn) {
    return const BusinessState();
  }
  return ref.watch(businessApiProvider).get();
});

/// Available preset business types (BIZ-01).
final businessTypesProvider = FutureProvider<List<BusinessTypeOption>>((
  ref,
) async {
  // The server writes these in the interface language, so a change of language asks again.
  ref.watch(languageProvider);
  return ref.watch(businessApiProvider).types();
});

/// Whether the user is currently working in business scope (BIZ-03). It stays as the person left it when the app is
/// closed, for their account alone.
class BusinessModeActiveNotifier extends Notifier<bool> {
  WorkModeRecord? _kept;
  bool _read = false;

  /// The business the mode was turned on for, for as long as the server has not named it in this session.
  WorkModeRecord? get kept => _kept;

  @override
  bool build() {
    if (!_read) {
      _read = true;
      _kept = ref.read(initialPreferencesProvider).workMode;
    }
    final kept = _kept;
    if (kept == null) return false;
    return switch (ref.watch(sessionProvider)) {
      SignedIn(:final user?) => accountKeyOf(user) == kept.accountKey,
      // Opened on a stored token without a network: a sign-out, and another account's
      // sign-in, would have forgotten the mode.
      SignedIn() => true,
      _ => false,
    };
  }

  void set(bool value) {
    if (state == value) return;
    state = value;
    _keep(value);
    _refreshWorkspaceData();
  }

  void toggle() => set(!state);

  void _keep(bool value) {
    final business = ref.read(businessDashboardProvider).value?.business;
    final account = switch (ref.read(sessionProvider)) {
      SignedIn(:final user?) => accountKeyOf(user),
      _ => null,
    };
    _kept = value && account != null
        ? WorkModeRecord(
            accountKey: account,
            businessId: business?.id,
            businessName: business?.name,
          )
        : null;
    final store = ref.read(preferencesStoreProvider);
    unawaited(
      store
          .read()
          .then((saved) => store.write(saved.withWorkMode(_kept)))
          .catchError((Object _) {}),
    );
  }

  void _refreshWorkspaceData() {
    // Ledger, stats and calendar providers watch [activeBusinessIdProvider] directly,
    // so Riverpod recomputes them automatically when this notifier changes; invalidating
    // them from here would form a circular dependency.
    ref
      ..invalidate(budgetsProvider)
      ..invalidate(goalsProvider);
  }
}

final isBusinessModeActiveProvider =
    NotifierProvider<BusinessModeActiveNotifier, bool>(
      BusinessModeActiveNotifier.new,
    );

/// The business that work mode records to and shows, or null in personal mode: the server's answer, and until it comes
/// the one the mode was turned on for. Null too when the account has no active business or its plan has none.
final activeBusinessProvider = Provider<({int id, String name})?>((ref) {
  if (!ref.watch(isBusinessModeActiveProvider)) return null;
  final dashboard = ref.watch(businessDashboardProvider);
  if (dashboard.value case final BusinessState state) {
    final business = state.business;
    return business != null && business.isActive
        ? (id: business.id, name: business.name)
        : null;
  }
  if (dashboard.error case ApiException(code: 'FORBIDDEN')) return null;
  final kept = ref.read(isBusinessModeActiveProvider.notifier).kept;
  return kept?.businessId == null
      ? null
      : (id: kept!.businessId!, name: kept.businessName ?? '');
});

/// The id of [activeBusinessProvider].
final activeBusinessIdProvider = Provider<int?>(
  (ref) => ref.watch(activeBusinessProvider)?.id,
);
