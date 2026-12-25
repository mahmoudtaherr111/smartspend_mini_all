import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../lock/app_lock.dart';
import 'commitment_api.dart';
import 'commitment_models.dart';
import 'commitment_ui.dart';

/// Asks, when the app opens and when it comes back after a while, about dates that passed without a payment
/// («اتدفع؟», with a skip that leaves them open) and payments waiting for "which commitment is it?".
class CommitmentPromptHost extends ConsumerStatefulWidget {
  const CommitmentPromptHost({super.key, required this.child});

  final Widget child;

  /// How long the app must have been away before it asks again.
  static const quiet = Duration(hours: 6);

  @override
  ConsumerState<CommitmentPromptHost> createState() =>
      _CommitmentPromptHostState();
}

class _CommitmentPromptHostState extends ConsumerState<CommitmentPromptHost>
    with WidgetsBindingObserver {
  DateTime? _asked;
  bool _asking = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) => unawaited(_ask()));
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final asked = _asked;
    if (state == AppLifecycleState.resumed &&
        (asked == null ||
            clock.now().difference(asked) > CommitmentPromptHost.quiet)) {
      unawaited(_ask());
    }
  }

  Future<void> _ask() async {
    if (_asking || !mounted) return;
    final lock = ref.read(appLockProvider);
    if (!lock.ready || lock.locked) return;
    _asking = true;
    _asked = clock.now();
    try {
      final questions = await ref.read(commitmentApiProvider).questions();
      if (!mounted || questions.isEmpty) return;
      final lockNow = ref.read(appLockProvider);
      if (!lockNow.ready || lockNow.locked) {
        _asked = null;
        return;
      }
      if (questions.dueChecks.isNotEmpty) {
        await DueChecksSheet.show(context, questions.dueChecks);
      }
      if (mounted && questions.links.isNotEmpty) {
        await LinkQuestionSheet.show(context, questions.links.first);
      }
    } on Object {
      // No commitments in the plan, or no network: nothing to ask now.
    } finally {
      _asking = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(appLockProvider, (previous, next) {
      if (next.ready &&
          !next.locked &&
          (_asked == null ||
              clock.now().difference(_asked!) > CommitmentPromptHost.quiet)) {
        WidgetsBinding.instance.addPostFrameCallback((_) => unawaited(_ask()));
      }
    });
    return widget.child;
  }
}

/// «المواعيد دي عدّت: اتدفعت؟» — each with «دفعته», «اتدفع بره التسجيل» and «لسه»; «تخطي» leaves them all open.
class DueChecksSheet extends ConsumerStatefulWidget {
  const DueChecksSheet({super.key, required this.checks});

  final List<DueDate> checks;

  static Future<void> show(BuildContext context, List<DueDate> checks) =>
      showSmartSpendSheet<void>(
        context: context,
        builder: (_) => DueChecksSheet(checks: checks),
      );

  @override
  ConsumerState<DueChecksSheet> createState() => _DueChecksSheetState();
}

class _DueChecksSheetState extends ConsumerState<DueChecksSheet> {
  late final _open = [...widget.checks];
  final _busy = <String>{};
  bool _skipping = false;

  String _keyOf(DueDate due) =>
      due.key ?? 'due:${due.cashflowId}:${due.dueDay}';

  /// «دفعته» opens the pay sheet, so what is recorded is what the person saw there: the payment already recorded, or
  /// the amount, the day and the account of a new one. A bill whose amount is not known goes there too when it was paid
  /// off the records.
  Future<void> _pay(DueDate due, {required bool record}) async {
    final paid = await PaySheet.show(context, due, record: record);
    if (paid == true && mounted) _done(due);
  }

  void _done(DueDate due) {
    setState(() => _open.remove(due));
    if (_open.isEmpty) Navigator.of(context).pop();
  }

  Future<void> _answer(DueDate due, String answer) async {
    if (answer == 'paid') return _pay(due, record: true);
    if (answer == 'paid_off_records' && (due.estimated || due.amount == null)) {
      return _pay(due, record: false);
    }
    final key = _keyOf(due);
    setState(() => _busy.add(key));
    try {
      await ref.read(commitmentApiProvider).answer(key, answer);
      if (!mounted) return;
      refreshCommitments(ref);
      _done(due);
    } on Object {
      if (mounted) {
        setState(() => _busy.remove(key));
        showSmartSpendNotice(
          context,
          AppLocalizations.of(context).cmChangeFailed,
        );
      }
    }
  }

  /// «تخطي»: nobody said whether the dates left here were paid; they stay in the list and are not asked about again.
  Future<void> _skipAll() async {
    setState(() => _skipping = true);
    final api = ref.read(commitmentApiProvider);
    for (final due in [..._open]) {
      try {
        await api.answer(_keyOf(due), 'skip');
      } on Object {
        // Asked again next time.
      }
    }
    refreshCommitments(ref);
    if (mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        SmartSpendSpacing.screen,
        0,
        SmartSpendSpacing.screen,
        SmartSpendSpacing.lg,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.cmDueChecksTitle, style: textTheme.titleLarge),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(
            l10n.cmDueChecksBody,
            style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          Flexible(
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (final due in _open)
                    _DueCheck(
                      key: ValueKey(_keyOf(due)),
                      due: due,
                      busy: _busy.contains(_keyOf(due)) || _skipping,
                      onAnswer: (answer) => _answer(due, answer),
                    ),
                ],
              ),
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            key: const ValueKey('due-checks-skip'),
            label: l10n.cmSkip,
            variant: ButtonVariant.quiet,
            busy: _skipping,
            onPressed: _skipping ? null : _skipAll,
          ),
        ],
      ),
    );
  }
}

class _DueCheck extends StatelessWidget {
  const _DueCheck({
    super.key,
    required this.due,
    required this.busy,
    required this.onAnswer,
  });

  final DueDate due;
  final bool busy;
  final ValueChanged<String> onAnswer;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final amount = due.remaining ?? due.amount;
    return Card(
      margin: const EdgeInsets.only(bottom: SmartSpendSpacing.sm),
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.md),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                CommitmentAvatar(
                  kind: due.kind,
                  title: due.title,
                  slug: due.catalogSlug,
                  brandColor: due.brandColor,
                  logoUrl: due.logoUrl,
                  size: 36,
                ),
                const SizedBox(width: SmartSpendSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(due.title, style: textTheme.titleSmall),
                      Text(
                        l10n.cmWasDueOn(commitmentDayLabel(context, due.day)),
                        style: textTheme.labelSmall?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                    ],
                  ),
                ),
                if (amount != null && due.estimated)
                  Text(
                    '${l10n.cmAbout} ${moneyText(context, amount)}',
                    style: textTheme.titleSmall,
                  )
                else if (amount != null)
                  AmountText(amount, style: textTheme.titleSmall),
              ],
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            Wrap(
              spacing: SmartSpendSpacing.sm,
              runSpacing: SmartSpendSpacing.xs,
              children: [
                FilledButton(
                  style: FilledButton.styleFrom(minimumSize: const Size(0, 44)),
                  onPressed: busy ? null : () => onAnswer('paid'),
                  child: Text(due.isIncome ? l10n.cmGotIt : l10n.cmPaidIt),
                ),
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(0, 44),
                  ),
                  onPressed: busy ? null : () => onAnswer('paid_off_records'),
                  child: Text(l10n.cmPaidOffRecords),
                ),
                TextButton(
                  style: TextButton.styleFrom(minimumSize: const Size(0, 44)),
                  onPressed: busy ? null : () => onAnswer('not_yet'),
                  child: Text(l10n.cmNotYet),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
