import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/cairo_time.dart';
import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import '../ledger/category_names.dart';
import '../ledger/ledger_providers.dart';
import '../wallets/wallet_models.dart';
import '../wallets/wallet_providers.dart';
import 'commitment_api.dart';
import 'commitment_models.dart';
import 'subscription_brands.dart';

/// The icon of a commitment's kind.
IconData commitmentKindIcon(String kind) => switch (kind) {
  'installment' => Icons.shopping_bag_outlined,
  'loan' => Icons.account_balance_outlined,
  'property' => Icons.apartment_outlined,
  'card' => Icons.credit_card_outlined,
  'school' => Icons.school_outlined,
  'university' => Icons.history_edu_outlined,
  'lessons' => Icons.menu_book_outlined,
  'rent' => Icons.home_outlined,
  'bill' => Icons.receipt_long_outlined,
  'subscription' => Icons.subscriptions_outlined,
  'debt' => Icons.handshake_outlined,
  'gam3eya' => Icons.groups_2_outlined,
  'salary' => Icons.payments_outlined,
  'freelance' => Icons.work_outline,
  _ => Icons.event_note_outlined,
};

/// «12 نوفمبر» for a Cairo day key; the key itself when it is not one.
String commitmentDayLabel(BuildContext context, String dayKey) {
  final match = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$').firstMatch(dayKey);
  if (match == null) return dayKey;
  final month = int.parse(match.group(2)!);
  return '${int.parse(match.group(3)!)} ${DateWords.of(context).months[month - 1]}';
}

/// The day key ("2026-11-05") of a date the person picked.
String dayKeyOf(DateTime date) =>
    '${date.year.toString().padLeft(4, '0')}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}';

/// The date of a day key, for a date picker; null when it is not one.
DateTime? dateOfKey(String? key) {
  final match = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$').firstMatch(key ?? '');
  if (match == null) return null;
  return DateTime(
    int.parse(match.group(1)!),
    int.parse(match.group(2)!),
    int.parse(match.group(3)!),
  );
}

/// Asks for a day, starting at [initial] (a day key from the server); returns its key, or null when closed.
Future<String?> pickCommitmentDay(
  BuildContext context, {
  String? initial,
  String? today,
}) async {
  final base = dateOfKey(initial) ?? dateOfKey(today) ?? cairoNowDate();
  // Without this the amount typed last takes the focus back when the picker closes, and its keyboard covers «احفظ».
  FocusManager.instance.primaryFocus?.unfocus();
  final picked = await showSmartSpendDatePicker(
    context: context,
    doneLabel: AppLocalizations.of(context).keyboardDone,
    initialDate: base,
    firstDate: DateTime(base.year - 5),
    lastDate: DateTime(base.year + 30),
  );
  return picked == null ? null : dayKeyOf(picked);
}

/// «نوفمبر 2027» for a day key.
String commitmentMonthLabel(BuildContext context, String dayKey) =>
    dayKey.length >= 7
    ? DateWords.of(context).month(dayKey.substring(0, 7))
    : dayKey;

/// The words and colour of a due date's status.
(String, Color) dueStatusLook(BuildContext context, DueDate due) {
  final l10n = AppLocalizations.of(context);
  final colors = context.smartSpendColors;
  // A date paid ahead read as «اتدفع» beside a day still to come, and people could not tell whether it was paid or
  // only due: the day the money went out says it.
  final paidDays = [
    for (final payment in due.settlements)
      if (payment.date case final DateTime date) dayKeyOf(date),
  ]..sort();
  final paidDay = paidDays.lastOrNull;
  return switch (due.status) {
    'paid' when paidDay != null => (
      due.isIncome
          ? l10n.cmReceivedOn(commitmentDayLabel(context, paidDay))
          : l10n.cmPaidOn(commitmentDayLabel(context, paidDay)),
      colors.accent,
    ),
    'paid' => (due.isIncome ? l10n.cmReceived : l10n.cmPaid, colors.accent),
    'partial' => (l10n.cmPartlyPaid, colors.warning),
    'overdue' => (l10n.cmOverdue, colors.danger),
    'skipped' => (l10n.cmSkipped, colors.mutedForeground),
    'unconfirmed' => (l10n.cmPaidOrNot, colors.info),
    _ => (due.undated ? l10n.cmOpen : l10n.cmDue, colors.mutedForeground),
  };
}

/// A logo address as the app can load it: the server stores fetched logos under its own `/api/brand-logos/`.
String? resolveLogoUrl(WidgetRef ref, String? url) {
  if (url == null || url.isEmpty) return null;
  if (url.startsWith('/')) {
    return ref.read(appConfigProvider).apiBaseUri.resolve(url).toString();
  }
  return url;
}

/// A commitment's mark: a known service's logo or brand colour, else its kind's icon.
class CommitmentAvatar extends ConsumerWidget {
  const CommitmentAvatar({
    super.key,
    required this.kind,
    required this.title,
    this.slug,
    this.brandColor,
    this.logoUrl,
    this.size = 40,
  });

  CommitmentAvatar.of(Commitment item, {super.key, this.size = 40})
    : kind = item.kind,
      title = item.catalog?.name ?? item.title,
      slug = item.catalog?.slug,
      brandColor = item.catalog?.brandColor,
      logoUrl = item.catalog?.logoUrl;

  final String kind;
  final String title;
  final String? slug;
  final String? brandColor;
  final String? logoUrl;
  final double size;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final colors = context.smartSpendColors;
    if (slug != null) {
      return LogoBadge(
        label: title,
        color: brandColorOf(slug, brandColor, colors.accent),
        imageUrl: resolveLogoUrl(ref, logoUrl),
        size: size,
      );
    }
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: colors.accent.withValues(alpha: 0.12),
        shape: BoxShape.circle,
      ),
      child: Icon(
        commitmentKindIcon(kind),
        color: colors.accent,
        size: size * 0.5,
      ),
    );
  }
}

/// One due date in a list: what, when, how much, its status, and «دفعته» while it is open.
class DueRow extends ConsumerWidget {
  const DueRow({super.key, required this.due, this.onTap, this.showPay = true});

  final DueDate due;
  final VoidCallback? onTap;
  final bool showPay;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final (status, tint) = dueStatusLook(context, due);
    // An open date shows what is still owed; a paid one what was paid.
    final amount = due.isOpen
        ? (due.remaining ?? due.amount)
        : (due.paid > 0 ? due.paid : due.amount);
    final when = due.undated
        ? l10n.cmNoDate
        : commitmentDayLabel(context, due.day);
    final count = due.number != null && due.total != null
        ? ' · ${l10n.cmInstallmentOf('${due.number}', '${due.total}')}'
        : '';
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(SmartSpendRadii.md),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: SmartSpendSpacing.sm),
        child: Row(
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
                  Text(
                    due.label == null
                        ? due.title
                        : '${due.title} · ${due.label}',
                    style: textTheme.titleSmall?.copyWith(
                      color: colors.foreground,
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.xs / 2),
                  Wrap(
                    spacing: SmartSpendSpacing.sm,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Text(
                        '$when$count',
                        style: textTheme.labelSmall?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                      StatusTag(status, color: tint),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(width: SmartSpendSpacing.sm),
            Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Text(
                  amount == null
                      ? l10n.cmAmountUnknown
                      : '${due.estimated ? '${l10n.cmAbout} ' : ''}${moneyText(context, amount)}',
                  style: textTheme.titleSmall?.copyWith(
                    color: colors.foreground,
                  ),
                ),
                if (showPay && due.isOpen && due.status != 'unconfirmed')
                  TextButton(
                    style: TextButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      padding: const EdgeInsets.symmetric(
                        horizontal: SmartSpendSpacing.sm,
                      ),
                    ),
                    onPressed: () => PaySheet.show(context, due),
                    child: Text(due.isIncome ? l10n.cmGotIt : l10n.cmPaidIt),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Says a date was paid, from every screen that can: the hub, a commitment's page, the calendar and the question asked
/// when the app opens. When payments already recorded could be it, they come first, and the person says it is one of
/// them (it is linked, nothing is recorded) or that it is new. A new one is recorded with the amount, the day and the
/// account shown here, or said to be paid off the records (someone else paid it).
class PaySheet extends ConsumerStatefulWidget {
  const PaySheet({super.key, required this.due, this.record = true});

  final DueDate due;

  /// Whether the switch starts on "record it in my spending".
  final bool record;

  /// True when the date was paid.
  static Future<bool?> show(
    BuildContext context,
    DueDate due, {
    bool record = true,
  }) => showSmartSpendSheet<bool>(
    context: context,
    scrollable: true,
    builder: (_) => PaySheet(due: due, record: record),
  );

  @override
  ConsumerState<PaySheet> createState() => _PaySheetState();
}

class _PaySheetState extends ConsumerState<PaySheet> {
  /// Only an amount that is known fills itself in: a bill's guess is shown beside the field, never as what was paid.
  late final _amount = TextEditingController(
    text: widget.due.estimated ? '' : _plain(widget.due.remaining),
  );
  final _amountFocus = FocusNode();

  /// One key for this sheet's payment, sent on every tap: a tap again after a lost answer is recorded once.
  final String _payKey = newCommitmentRequestKey('pay');
  late bool _record = widget.record;

  /// The payments that could be this date's; null while they are asked for.
  List<PossiblePayment>? _possible;

  /// The one the person said it is, and whether they said it is none of them.
  int? _linked;
  bool _isNew = false;

  /// The day it was paid; null for the suggested one ([_suggestedDay]).
  String? _day;
  int? _walletId;
  bool _busy = false;
  String? _error;

  static String _plain(num? value) {
    if (value == null) return '';
    return value == value.roundToDouble()
        ? value.toInt().toString()
        : value.toString();
  }

  @override
  void initState() {
    super.initState();
    unawaited(_findRecorded());
  }

  Future<void> _findRecorded() async {
    var found = const <PossiblePayment>[];
    try {
      found = await ref
          .read(commitmentApiProvider)
          .paymentsFor(widget.due.cashflowId, widget.due.dueDay);
    } on Object {
      // Without an answer the payment can still be recorded.
    }
    if (mounted) setState(() => _possible = found);
  }

  @override
  void dispose() {
    _amountFocus.dispose();
    _amount.dispose();
    super.dispose();
  }

  String get _today => formatCairoIsoDate(ref.read(cairoTodayProvider));

  /// A date that has passed was most likely paid then, so its month keeps its own spending; any other, today.
  String get _suggestedDay {
    final due = widget.due;
    return !due.undated && due.day.compareTo(_today) < 0 ? due.day : _today;
  }

  Future<void> _pickDay() async {
    final today = dateOfKey(_today)!;
    FocusManager.instance.primaryFocus?.unfocus();
    final picked = await showSmartSpendDatePicker(
      context: context,
      doneLabel: AppLocalizations.of(context).keyboardDone,
      initialDate: dateOfKey(_day ?? _suggestedDay) ?? today,
      firstDate: DateTime(today.year - 10),
      lastDate: today,
    );
    if (picked != null && mounted) setState(() => _day = dayKeyOf(picked));
  }

  Future<void> _save() async {
    final l10n = AppLocalizations.of(context);
    final due = widget.due;
    final linked = _linked;
    if (linked != null) {
      final payment = _possible!.firstWhere((item) => item.id == linked);
      await _send(
        (api) => api.link(linked, due.cashflowId, due.dueDay),
        payment.amount,
      );
      return;
    }
    final amount = parseAmount(_amount.text);
    if (amount == null || amount <= 0) {
      setState(() => _error = l10n.cmEnterAmount);
      return;
    }
    final asked = due.estimated ? null : due.remaining;
    final more = asked != null && amount > asked;
    if (more) {
      final sure = await confirmInSheet(
        context: context,
        title: l10n.cmMoreTitle,
        message: l10n.cmMoreBody(
          moneyText(context, asked),
          moneyText(context, amount),
        ),
        confirmLabel: l10n.cmMoreConfirm,
        cancelLabel: l10n.cmMoreFix,
        destructive: false,
      );
      if (!sure || !mounted) return;
    }
    await _send(
      (api) => api.pay(
        due.cashflowId,
        due.dueDay,
        amount: amount,
        record: _record,
        date: _record ? _day ?? _suggestedDay : null,
        walletId: _record ? _walletId : null,
        acceptMore: more,
        clientRequestId: _payKey,
      ),
      amount,
    );
  }

  Future<void> _send(
    Future<void> Function(CommitmentApi api) action,
    num amount,
  ) async {
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    String? problem;
    try {
      await action(ref.read(commitmentApiProvider));
    } on ApiException catch (error) {
      // The server says why it refused (more than the date owes, already paid), in the guide's words.
      problem =
          (error.code == 'BAD_REQUEST' || error.code == 'CONFLICT') &&
              error.message.isNotEmpty
          ? error.message
          : l10n.cmPayFailed;
    } on ApiNetworkException {
      // The payment may have been recorded. Its key makes another tap safe, so say so instead of "try again".
      problem = l10n.cmPayUnsure;
      refreshCommitments(ref);
      refreshLedger(ref);
    } on Object {
      problem = l10n.cmPayFailed;
    }
    if (problem != null) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = problem;
        });
      }
      return;
    }
    refreshCommitments(ref);
    refreshLedger(ref);
    if (!mounted) return;
    showSmartSpendNotice(
      context,
      l10n.cmPayDone(moneyText(context, amount), widget.due.title),
    );
    Navigator.of(context).pop(true);
  }

  Widget _choice({
    required Key key,
    required String title,
    String? subtitle,
    required bool selected,
    required VoidCallback onTap,
  }) => ListTile(
    key: key,
    contentPadding: EdgeInsets.zero,
    leading: Icon(
      selected
          ? Icons.radio_button_checked_rounded
          : Icons.radio_button_off_rounded,
      color: selected
          ? context.smartSpendColors.accent
          : context.smartSpendColors.mutedForeground,
    ),
    title: Text(title),
    subtitle: subtitle == null ? null : Text(subtitle),
    selected: selected,
    onTap: _busy ? null : onTap,
  );

  /// «مسجل عندك قبل كده؟»: the payments that could be it, and «لأ، سجّلها دلوقتي».
  List<Widget> _recorded(AppLocalizations l10n, List<PossiblePayment> list) => [
    Text(l10n.cmPaidAlready, style: Theme.of(context).textTheme.titleSmall),
    const SizedBox(height: SmartSpendSpacing.xs),
    Text(l10n.cmPaidAlreadyHint, style: Theme.of(context).textTheme.bodySmall),
    for (final payment in list)
      _choice(
        key: ValueKey('pay-recorded-${payment.id}'),
        title:
            '${moneyText(context, payment.amount)} · ${payment.description ?? context.categoryText(payment.category)}',
        subtitle: payment.date == null
            ? null
            : commitmentDayLabel(context, dayKeyOf(payment.date!)),
        selected: _linked == payment.id,
        onTap: () => setState(() {
          _linked = payment.id;
          _isNew = false;
          _error = null;
        }),
      ),
    _choice(
      key: const ValueKey('pay-as-new'),
      title: l10n.cmRecordNew,
      selected: _isNew,
      onTap: () => setState(() {
        _linked = null;
        _isNew = true;
        _error = null;
      }),
    ),
    const SizedBox(height: SmartSpendSpacing.sm),
  ];

  List<Widget> _newPayment(AppLocalizations l10n) {
    final due = widget.due;
    final guess = due.estimated ? due.amount : null;
    final wallets = ref.watch(walletsProvider).value ?? const <Wallet>[];
    return [
      TextField(
        key: const ValueKey('pay-amount'),
        controller: _amount,
        focusNode: _amountFocus,
        keyboardType: const TextInputType.numberWithOptions(decimal: true),
        decoration: InputDecoration(
          labelText: l10n.cmAmountPaid,
          helperText: guess == null
              ? null
              : l10n.cmAboutAmount(moneyText(context, guess)),
          suffixText: MoneyLocale.of(context).symbol,
        ),
      ),
      SwitchListTile.adaptive(
        contentPadding: EdgeInsets.zero,
        value: _record,
        onChanged: (value) => setState(() => _record = value),
        title: Text(l10n.cmRecordInSpending),
        subtitle: Text(
          _record ? l10n.cmRecordInSpendingHint : l10n.cmOffRecordsHint,
        ),
      ),
      if (_record) ...[
        InkWell(
          key: const ValueKey('pay-day'),
          borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
          onTap: _busy ? null : _pickDay,
          child: InputDecorator(
            decoration: InputDecoration(
              labelText: due.isIncome ? l10n.cmReceivedWhen : l10n.cmPaidWhen,
              suffixIcon: const Icon(Icons.event_outlined),
            ),
            child: Text(commitmentDayLabel(context, _day ?? _suggestedDay)),
          ),
        ),
        const SizedBox(height: SmartSpendSpacing.md),
        if (wallets.isNotEmpty) ...[
          DropdownButtonFormField<int?>(
            key: const ValueKey('pay-wallet'),
            initialValue: _walletId,
            isExpanded: true,
            decoration: InputDecoration(
              labelText: due.isIncome ? l10n.cmReceivedIn : l10n.cmPaidFrom,
            ),
            items: [
              DropdownMenuItem<int?>(child: Text(l10n.cmNoAccount)),
              for (final wallet in wallets)
                DropdownMenuItem<int?>(
                  value: wallet.id,
                  child: Text(wallet.name, overflow: TextOverflow.ellipsis),
                ),
            ],
            onChanged: _busy ? null : (id) => setState(() => _walletId = id),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
        ],
      ],
    ];
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    final due = widget.due;
    final possible = _possible;
    final asks = possible != null && possible.isNotEmpty;
    final chosen = !asks || _isNew || _linked != null;
    return SmartSpendKeyboardAccessory(
      focusNodes: [_amountFocus],
      doneLabel: l10n.keyboardDone,
      child: Padding(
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
            Text(
              due.isIncome
                  ? l10n.cmReceivedTitle(due.title)
                  : l10n.cmPaidTitle(due.title),
              style: textTheme.titleLarge,
            ),
            const SizedBox(height: SmartSpendSpacing.xs),
            Text(
              due.undated
                  ? l10n.cmNoDate
                  : l10n.cmDueOn(commitmentDayLabel(context, due.day)),
              style: textTheme.bodySmall?.copyWith(
                color: colors.mutedForeground,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
            if (asks) ..._recorded(l10n, possible),
            if (!asks || _isNew) ..._newPayment(l10n),
            if (_error != null) ...[
              InlineMessage(_error!, tone: MessageTone.warning),
              const SizedBox(height: SmartSpendSpacing.sm),
            ],
            SmartSpendButton(
              key: const ValueKey('pay-save'),
              label: _linked != null
                  ? l10n.cmThisIsIt
                  : due.isIncome
                  ? l10n.cmGotIt
                  : l10n.cmPaidIt,
              busy: _busy,
              onPressed: _busy || possible == null || !chosen ? null : _save,
            ),
          ],
        ),
      ),
    );
  }
}

/// «أنهي دول اتدفع؟»: asked once, right after adding a commitment whose dates had begun. The ticked ones are said to be
/// paid; the rest stay open and nothing asks about them again. Closed without saving, the app asks when it opens.
class PastDatesSheet extends ConsumerStatefulWidget {
  const PastDatesSheet({super.key, required this.id, required this.past});

  final int id;
  final List<DueDate> past;

  static Future<void> show(BuildContext context, int id, List<DueDate> past) =>
      showSmartSpendSheet<void>(
        context: context,
        scrollable: true,
        builder: (_) => PastDatesSheet(id: id, past: past),
      );

  @override
  ConsumerState<PastDatesSheet> createState() => _PastDatesSheetState();
}

class _PastDatesSheetState extends ConsumerState<PastDatesSheet> {
  final _paid = <DueDate>{};
  bool _busy = false;
  String? _error;

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(commitmentApiProvider)
          .settlePast(widget.id, _paid.toList());
      refreshCommitments(ref);
      if (mounted) Navigator.of(context).pop();
    } on Object {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = AppLocalizations.of(context).cmChangeFailed;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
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
          Text(l10n.cmPastTitle, style: textTheme.titleLarge),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(l10n.cmPastBody, style: textTheme.bodySmall),
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: TextButton(
              key: const ValueKey('past-all'),
              onPressed: _busy
                  ? null
                  : () => setState(() => _paid.addAll(widget.past)),
              child: Text(l10n.cmPastAll),
            ),
          ),
          for (final due in widget.past)
            CheckboxListTile(
              key: ValueKey('past-${due.cashflowId}-${due.dueDay}'),
              contentPadding: EdgeInsets.zero,
              value: _paid.contains(due),
              onChanged: _busy
                  ? null
                  : (value) => setState(() {
                      if (value ?? false) {
                        _paid.add(due);
                      } else {
                        _paid.remove(due);
                      }
                    }),
              title: Text(
                '${commitmentDayLabel(context, due.day)} ${due.day.substring(0, 4)}',
              ),
              subtitle: Text(
                [
                  if (due.isIncome) due.title else ?due.label,
                  if (due.amount != null) moneyText(context, due.amount!),
                ].join(' · '),
              ),
            ),
          if (_error != null) ...[
            InlineMessage(_error!, tone: MessageTone.warning),
            const SizedBox(height: SmartSpendSpacing.sm),
          ],
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            key: const ValueKey('past-save'),
            label: l10n.cmSave,
            busy: _busy,
            onPressed: _busy ? null : _save,
          ),
        ],
      ),
    );
  }
}

/// After a save: says which commitment the payment paid (with undo, or with "use the new price" when its price moved),
/// or says a payment may belong to a commitment with a button that opens the choice. Nothing opens on its own: an
/// unanswered choice waits on the commitments page. [known]: what the save's own answer said, so nothing is asked.
Future<void> announceCommitmentLinks(
  BuildContext context,
  WidgetRef ref,
  List<int> ids, {
  List<CommitmentLink>? known,
}) async {
  if (ids.isEmpty) return;
  final List<CommitmentLink> links;
  try {
    links = known ?? await ref.read(commitmentApiProvider).linksFor(ids);
  } on Object {
    return;
  }
  if (!context.mounted) return;
  final l10n = AppLocalizations.of(context);
  final linked = links.where((link) => link.status == 'linked').toList();
  final ask = links
      .where((link) => link.status == 'ask' && link.candidates.isNotEmpty)
      .toList();
  if (linked.isNotEmpty) {
    final link = linked.first;
    final count = link.number != null && link.total != null
        ? ' · ${l10n.cmInstallmentOf('${link.number}', '${link.total}')}'
        : '';
    final left = link.remainingAmount != null && link.remainingAmount! > 0
        ? ' · ${l10n.cmLeftAmount(moneyText(context, link.remainingAmount!))}'
        : '';
    refreshCommitments(ref);
    final from = link.priceFrom;
    final to = link.priceTo;
    final cashflowId = link.cashflowId;
    if (from != null && to != null && cashflowId != null) {
      showSmartSpendNotice(
        context,
        l10n.cmPriceMoved(
          link.title ?? '',
          moneyText(context, from),
          moneyText(context, to),
        ),
        undoLabel: l10n.cmUseNewPrice,
        onUndo: () =>
            unawaited(_useNewPrice(context, ref, cashflowId, to, l10n)),
      );
    } else {
      showSmartSpendNotice(
        context,
        l10n.cmCountedAs('${link.title}$count$left'),
        undoLabel: l10n.undo,
        onUndo: () => unawaited(_unlinkAll(context, ref, link.settlementIds)),
      );
    }
    return;
  }
  if (ask.isNotEmpty) {
    final question = LinkQuestion(
      key: ask.first.questionKey ?? 'link:${ask.first.expenseId}',
      amount: 0,
      candidates: ask.first.candidates,
    );
    // The screen that saved may be gone when the button is tapped: the sheet opens over the whole app.
    final navigator = Navigator.of(context, rootNavigator: true);
    showSmartSpendNotice(
      context,
      l10n.cmWhichCommitment,
      undoLabel: l10n.cmChoose,
      onUndo: () {
        if (navigator.mounted) {
          unawaited(LinkQuestionSheet.show(navigator.context, question));
        }
      },
    );
  }
}

/// Makes the price a payment came at the commitment's price from the next date on (decision 0062).
Future<void> _useNewPrice(
  BuildContext context,
  WidgetRef ref,
  int cashflowId,
  num price,
  AppLocalizations l10n,
) async {
  try {
    await ref.read(commitmentApiProvider).update(cashflowId, {'amount': price});
    refreshCommitments(ref);
    if (context.mounted) showSmartSpendNotice(context, l10n.cmPriceUpdated);
  } on Object {
    if (context.mounted) {
      showSmartSpendNotice(context, l10n.genericActionFailed);
    }
  }
}

Future<void> _unlinkAll(
  BuildContext context,
  WidgetRef ref,
  List<int> ids,
) async {
  final api = ref.read(commitmentApiProvider);
  try {
    for (final id in ids) {
      await api.unlink(id);
    }
  } on Object {
    // The link stays; the commitment's page can unlink it.
  }
  refreshCommitments(ref);
}

/// «الـ 4,000 دي لأنهي واحد؟» with a button per candidate and «مش منهم».
class LinkQuestionSheet extends ConsumerWidget {
  const LinkQuestionSheet({super.key, required this.question});

  final LinkQuestion question;

  static Future<void> show(BuildContext context, LinkQuestion question) =>
      showSmartSpendSheet<void>(
        context: context,
        scrollable: true,
        builder: (_) => LinkQuestionSheet(question: question),
      );

  Future<void> _answer(
    BuildContext context,
    WidgetRef ref,
    String answer,
  ) async {
    try {
      await ref.read(commitmentApiProvider).answer(question.key, answer);
    } on Object {
      // Asked again next time the app opens.
    }
    refreshCommitments(ref);
    if (context.mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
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
          Text(
            question.amount > 0
                ? l10n.cmWhichOneAmount(moneyText(context, question.amount))
                : l10n.cmWhichOne,
            style: textTheme.titleLarge,
          ),
          if (question.description != null) ...[
            const SizedBox(height: SmartSpendSpacing.xs),
            Text(question.description!, style: textTheme.bodySmall),
          ],
          const SizedBox(height: SmartSpendSpacing.md),
          for (final candidate in question.candidates) ...[
            SmartSpendButton(
              label: candidate.amount == null
                  ? candidate.title
                  : '${candidate.title} · ${moneyText(context, candidate.amount!)}',
              variant: ButtonVariant.secondary,
              onPressed: () => _answer(context, ref, candidate.answer),
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
          ],
          TextButton(
            onPressed: () => _answer(context, ref, 'none'),
            child: Text(l10n.cmNoneOfThem),
          ),
        ],
      ),
    );
  }
}
