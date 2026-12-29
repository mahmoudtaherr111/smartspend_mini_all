import 'dart:math';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../core/providers.dart';
import '../auth/session_controller.dart';
import '../calendar/calendar_providers.dart';
import '../contacts/contacts_providers.dart';
import '../stats/stats_providers.dart';
import 'commitment_models.dart';

/// A key for one save, sent on every try of it: when the answer is lost and the person taps again, the server
/// returns what the first try made instead of making it twice. [prefix] names the kind of save ("cm", "pay").
String newCommitmentRequestKey(String prefix) {
  final random = Random.secure();
  final noise = List.generate(
    4,
    (_) => random.nextInt(1 << 32).toRadixString(36),
  ).join();
  return '$prefix-${DateTime.now().microsecondsSinceEpoch.toRadixString(36)}-$noise';
}

Map<String, Object?> _object(Object? value) =>
    value is Map<String, Object?> ? value : const {};

/// The `commitments.*` procedures (api/commitments-router.ts), sent exactly as their schemas take them.
final class CommitmentApi {
  const CommitmentApi(this._client);

  final TrpcClient _client;

  Future<CommitmentsOverview> overview() async => CommitmentsOverview.fromJson(
    requirePayloadObject(
      await _client.query(Procedures.commitments.overview),
      type: 'CommitmentsOverviewDto',
    ),
  );

  Future<CommitmentDetail> detail(int id) async => CommitmentDetail.fromJson(
    requirePayloadObject(
      await _client.query(Procedures.commitments.detail, input: {'id': id}),
      type: 'CommitmentDetailDto',
    ),
  );

  /// The dates of [month] ("2026-11") for the calendar.
  Future<List<DueDate>> month(String month) async {
    final data = await _client.query(
      Procedures.commitments.month,
      input: {'month': month},
    );
    return [
      for (final raw in requirePayloadList(data, type: 'DueDateDto'))
        requireDto(raw, DueDate.fromJson, type: 'DueDateDto', field: '<item>'),
    ];
  }

  Future<List<CatalogBrand>> subscriptions() async {
    final data = await _client.query(Procedures.commitments.subscriptions);
    return [
      for (final raw in requirePayloadList(data, type: 'CatalogBrandDto'))
        requireDto(
          raw,
          CatalogBrand.fromJson,
          type: 'CatalogBrandDto',
          field: '<item>',
        ),
    ];
  }

  /// The companies of [kinds] a commitment is paid to, with their logos: phone and internet lines, installment
  /// companies, clubs, insurers (decision 0066).
  Future<List<CatalogBrand>> companies(List<String> kinds) async {
    final data = await _client.query(
      Procedures.commitments.subscriptions,
      input: {'kinds': kinds},
    );
    return [
      for (final raw in requirePayloadList(data, type: 'CatalogBrandDto'))
        requireDto(
          raw,
          CatalogBrand.fromJson,
          type: 'CatalogBrandDto',
          field: '<item>',
        ),
    ];
  }

  /// The admin's default reminder: how many days before and at what hour.
  Future<({int days, int hour})> defaults() async {
    final dto = CommitmentsDefaultsDto.fromJson(
      requirePayloadObject(
        await _client.query(Procedures.commitments.defaults),
        type: 'CommitmentsDefaultsDto',
      ),
    );
    return (days: dto.remindDaysBefore, hour: dto.remindHour);
  }

  /// Creates a commitment from its shape's fixed fields; returns its id and the dates that had already passed, for the
  /// person to say which of them were paid ([settlePast]).
  Future<({int id, List<DueDate> past})> create(
    Map<String, Object?> fields,
  ) async {
    final data = _object(
      await _client.mutate(Procedures.commitments.create, input: fields),
    );
    return (
      id: (data['id'] as num?)?.toInt() ?? 0,
      past: [
        for (final raw in data['past'] as List<Object?>? ?? const [])
          if (raw is Map<String, Object?>) DueDate.fromJson(raw),
      ],
    );
  }

  /// Which past dates of a commitment just added were paid; the rest stay unpaid and are not asked about again.
  Future<void> settlePast(int id, List<DueDate> paid) async {
    await _client.mutate(
      Procedures.commitments.settlePast,
      input: {
        'id': id,
        'paid': [
          for (final due in paid)
            {'cashflowId': due.cashflowId, 'dueDay': due.dueDay},
        ],
      },
    );
  }

  Future<void> update(int id, Map<String, Object?> patch) async {
    await _client.mutate(
      Procedures.commitments.update,
      input: {'id': id, ...patch},
    );
  }

  Future<void> replaceItems(int id, List<Map<String, Object?>> items) async {
    await _client.mutate(
      Procedures.commitments.replaceItems,
      input: {'id': id, 'items': items},
    );
  }

  /// 'active' | 'paused' | 'ended'. Resuming an installment plan, a debt or a gam3eya returns the unpaid dates behind,
  /// for the person to say which of them were paid ([settlePast]).
  Future<List<DueDate>> setStatus(int id, String status) async {
    final data = _object(
      await _client.mutate(
        Procedures.commitments.setStatus,
        input: {'id': id, 'status': status},
      ),
    );
    return [
      for (final raw in data['past'] as List<Object?>? ?? const [])
        if (raw is Map<String, Object?>) DueDate.fromJson(raw),
    ];
  }

  /// One date: 'skip', 'move' to [newDay], 'amount' this time; null [action] clears the change.
  Future<void> setOverride(
    int id,
    String dueDay,
    String? action, {
    String? newDay,
    num? amount,
  }) async {
    await _client.mutate(
      Procedures.commitments.setOverride,
      input: {
        'id': id,
        'dueDay': dueDay,
        'action': action,
        'newDay': ?newDay,
        'amount': ?amount,
      },
    );
  }

  /// The payments already recorded that may be this date's: shown before one is recorded again.
  Future<List<PossiblePayment>> paymentsFor(
    int cashflowId,
    String dueDay,
  ) async {
    final data = await _client.query(
      Procedures.commitments.paymentsFor,
      input: {'cashflowId': cashflowId, 'dueDay': dueDay},
    );
    return [
      for (final raw in requirePayloadList(data, type: 'PossiblePaymentDto'))
        requireDto(
          raw,
          PossiblePayment.fromJson,
          type: 'PossiblePaymentDto',
          field: '<item>',
        ),
    ];
  }

  /// Links a recorded payment to a date: it pays it, and nothing new is recorded.
  Future<void> link(int expenseId, int cashflowId, String dueDay) async {
    await _client.mutate(
      Procedures.commitments.link,
      input: {
        'expenseId': expenseId,
        'cashflowId': cashflowId,
        'dueDay': dueDay,
      },
    );
  }

  /// "دفعته": records the payment on [date], from [walletId], and links it; [record] false says it was paid off the
  /// records. [acceptMore] is the person's word that it came to more than the date asks.
  Future<({int? expenseId, int settlementId})> pay(
    int cashflowId,
    String dueDay, {
    num? amount,
    bool record = true,
    String? date,
    int? walletId,
    bool acceptMore = false,
    String? clientRequestId,
  }) async {
    final data = _object(
      await _client.mutate(
        Procedures.commitments.pay,
        input: {
          'cashflowId': cashflowId,
          'dueDay': dueDay,
          'amount': ?amount,
          'record': record,
          'date': ?date,
          'walletId': ?walletId,
          if (acceptMore) 'acceptMore': true,
          'clientRequestId': ?clientRequestId,
        },
      ),
    );
    return (
      expenseId: (data['expenseId'] as num?)?.toInt(),
      settlementId: (data['settlementId'] as num?)?.toInt() ?? 0,
    );
  }

  Future<void> unlink(int settlementId) async {
    await _client.mutate(
      Procedures.commitments.unlink,
      input: {'settlementId': settlementId},
    );
  }

  Future<CommitmentQuestions> questions() async => CommitmentQuestions.fromJson(
    requirePayloadObject(
      await _client.query(Procedures.commitments.questions),
      type: 'CommitmentQuestionsDto',
    ),
  );

  /// Answers a question: a due check ('paid_off_records', 'not_yet', 'skip'; "I paid it" goes through [pay] or [link]) or a link
  /// (a candidate, or 'none').
  Future<void> answer(String key, String answer) async {
    await _client.mutate(
      Procedures.commitments.answer,
      input: {'key': key, 'answer': answer},
    );
  }

  Future<List<CommitmentLink>> linksFor(List<int> expenseIds) async {
    final data = await _client.query(
      Procedures.commitments.linksFor,
      input: {'expenseIds': expenseIds},
    );
    return [
      for (final raw in requirePayloadList(data, type: 'CommitmentLinkDto'))
        requireDto(
          raw,
          CommitmentLink.fromJson,
          type: 'CommitmentLinkDto',
          field: '<item>',
        ),
    ];
  }

  Future<SentenceCommitment?> forSentence(String text) async {
    final data = await _client.query(
      Procedures.commitments.forSentence,
      input: {'text': text},
    );
    return data is Map<String, Object?>
        ? SentenceCommitment.fromJson(data)
        : null;
  }
}

final commitmentApiProvider = Provider<CommitmentApi>(
  (ref) => CommitmentApi(ref.watch(trpcClientProvider)),
);

final commitmentsOverviewProvider = FutureProvider<CommitmentsOverview>((ref) {
  if (ref.watch(sessionProvider) is! SignedIn) {
    return const CommitmentsOverview(today: '');
  }
  return ref.watch(commitmentApiProvider).overview();
});

final commitmentDetailProvider = FutureProvider.family<CommitmentDetail, int>(
  (ref, id) => ref.watch(commitmentApiProvider).detail(id),
);

/// The commitments' dates in a calendar month; empty when they cannot be read, so the calendar still draws.
final commitmentsMonthProvider = FutureProvider.family<List<DueDate>, String>((
  ref,
  month,
) async {
  if (ref.watch(sessionProvider) is! SignedIn) return const [];
  try {
    return await ref.watch(commitmentApiProvider).month(month);
  } on Object {
    return const [];
  }
});

/// The catalog, read when the picker opens: a read that failed or came back before the catalog was filled is not
/// kept for the rest of the session.
final subscriptionChoicesProvider =
    FutureProvider.autoDispose<List<CatalogBrand>>(
      (ref) => ref.watch(commitmentApiProvider).subscriptions(),
    );

/// The companies of one or more kinds ("telecom", "installment", "club,insurance"), for the form's logo chips. An
/// empty list (an older server, or none added) leaves the form's plain suggestions.
final companyChoicesProvider = FutureProvider.autoDispose
    .family<List<CatalogBrand>, String>((ref, kinds) async {
      try {
        return await ref
            .watch(commitmentApiProvider)
            .companies(kinds.split(','));
      } on Object {
        return const [];
      }
    });

/// Forgets what the screens hold about commitments after a change, including the calendar's cash position and due list
/// and the people's balances, which count the debts kept as commitments.
void refreshCommitments(WidgetRef ref) {
  ref.invalidate(commitmentsOverviewProvider);
  ref.invalidate(commitmentDetailProvider);
  ref.invalidate(commitmentsMonthProvider);
  ref.invalidate(coachOverviewProvider);
  ref.invalidate(peopleDebtsDataProvider);
  ref.invalidate(debtsSummaryProvider);
  ref.invalidate(debtsOverviewProvider);
}
