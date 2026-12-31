import 'dart:async';

import 'package:flutter/foundation.dart' show mapEquals;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../contacts/contacts_providers.dart';
import 'add_commitment_screen.dart';
import 'commitment_api.dart';
import 'commitment_detail_screen.dart';
import 'commitment_models.dart';
import 'commitment_ui.dart';
import 'subscription_brands.dart';

/// Who finances purchases in installments in Egypt: offered as one tap, written as the commitment's provider.
const installmentProviders = [
  'valU',
  'Contact',
  'Souhoola',
  'aman',
  'halan',
  'Sympl',
  'Premium',
];

/// Egypt's largest banks, for a loan or a credit card.
const bankNames = [
  'NBE',
  'Banque Misr',
  'CIB',
  'QNB',
  'Banque du Caire',
  'HSBC',
  'ADIB',
  'AAIB',
];

/// One extra dated amount: a school installment, a flat's handover payment.
class _Item {
  _Item(this.label);

  final TextEditingController label;
  final amount = TextEditingController();
  String? day;

  /// Something was paid toward it: its day and amount stay as they are until that payment is unlinked.
  bool paid = false;

  bool get isBlank =>
      day == null && amount.text.trim().isEmpty && label.text.trim().isEmpty;

  void dispose() {
    label.dispose();
    amount.dispose();
  }
}

/// A choice offered as chips, with its label.
typedef _Choice<T> = (T value, String label);

/// The fields of one type, each designed for what that type really is (decision 0051): a subscription's renewal and
/// how it is charged, an installment's financing company and what is left, a flat's quarterly instalments and its
/// one-off payments, a school's dated fees, a debt's person, a gam3eya's turn. Sent as `commitments.create` takes them.
class CommitmentForm extends ConsumerStatefulWidget {
  const CommitmentForm({
    super.key,
    required this.type,
    this.brand,
    this.existing,
    this.existingDates = const [],
    this.onBack,
    this.prefill,
  });

  final CommitmentType type;
  final CatalogBrand? brand;

  /// Started from a payment (decision 0066): its name, amount and day fill the form, and it pays the first date.
  final CommitmentPrefill? prefill;
  final Commitment? existing;
  final List<DueDate> existingDates;
  final VoidCallback? onBack;

  @override
  ConsumerState<CommitmentForm> createState() => _CommitmentFormState();
}

class _CommitmentFormState extends ConsumerState<CommitmentForm> {
  final _title = TextEditingController();
  final _provider = TextEditingController();

  /// The company picked from the logo chips (a line, an installment company, a club, an insurer): its catalog entry
  /// names the commitment in any spelling and gives it its logo (decision 0066).
  CatalogBrand? _company;
  final _amount = TextEditingController();
  final _count = TextEditingController();
  final _totalCount = TextEditingController();
  final _person = TextEditingController();
  final _relation = TextEditingController();
  final _total = TextEditingController();
  final _paid = TextEditingController();
  final _turn = TextEditingController();
  final _turn2 = TextEditingController();
  final _turn3 = TextEditingController();
  final _numericFocusNodes = <TextEditingController, FocusNode>{};

  /// A gam3eya's shares: one, two or three, each with its own turn.
  int _shares = 1;
  final _items = <_Item>[];

  /// A schedule's dates as the form opened with them: sent again only when one of them changed.
  List<Map<String, Object?>> _datesAsOpened = const [];
  final _extras = <_Item>[];
  String? _day;
  String? _endDay;

  /// How often, in months (1, 3, 6, 12), or 0 for weekly.
  int _every = 1;
  bool _once = false;
  bool _varies = false;
  bool _university = false;
  bool _owedToMe = false;
  bool _incoming = false;
  bool _trial = false;
  bool _auto = false;
  int? _contactId;
  String? _subKind;
  String _repayment = 'flexible';
  int? _remindDays;
  bool _busy = false;
  bool _dirty = false;
  bool _confirmingDiscard = false;
  String? _error;

  /// One key for this form's save, sent on every try: when the answer to a save is lost and the person taps save
  /// again, the server returns the commitment the first try made instead of adding a second one.
  final String _saveKey = newCommitmentRequestKey('cm');

  CommitmentType get _type => widget.type;

  static String _plainNumber(num? value) {
    if (value == null) return '';
    return value == value.roundToDouble()
        ? value.toInt().toString()
        : value.toString();
  }

  FocusNode _focusFor(TextEditingController controller) =>
      _numericFocusNodes.putIfAbsent(controller, FocusNode.new);

  void _disposeItem(_Item item) {
    _numericFocusNodes.remove(item.amount)?.dispose();
    item.dispose();
  }

  @override
  void initState() {
    super.initState();
    final brand = widget.brand;
    if (brand != null) {
      _title.text = brand.name;
      _every = brand.cycle == 'yearly'
          ? 12
          : brand.cycle == 'quarterly'
          ? 3
          : 1;
    }
    switch (_type) {
      case CommitmentType.subscription:
        _auto = true;
      case CommitmentType.loan:
        _auto = true;
      case CommitmentType.card:
        _varies = true;
      case CommitmentType.school:
        if (widget.existing == null) {
          for (var index = 0; index < 2; index++) {
            _items.add(_Item(TextEditingController()));
          }
        }
      default:
    }
    final prefill = widget.prefill;
    if (prefill != null && widget.existing == null) {
      if (_title.text.isEmpty) _title.text = prefill.title;
      _amount.text = _plainNumber(prefill.amount);
      _day = prefill.day;
    }
    if (widget.existing case final Commitment existing) _fillFrom(existing);
  }

  /// Fills the edit form with the commitment as it is stored: its whole name, and its counts in all, never what is left.
  void _fillFrom(Commitment existing) {
    _title.text = existing.title;
    _provider.text = existing.provider ?? '';
    _amount.text = _plainNumber(existing.amount);
    _total.text = _plainNumber(existing.totalAmount);
    if (existing.occurrenceCount case final int all) _count.text = '$all';
    // A debt with no date is keyed by the day it was added, which is not a day to repay it.
    _day = existing.shape == CommitmentShape.balance
        ? existing.startDay
        : existing.startDay ?? existing.progress.next?.dueDay;
    _endDay = existing.endDay;
    _auto = _isAutomatic(existing);
    _every = existing.recurrence == 'weekly'
        ? 0
        : existing.recurrence == 'yearly'
        ? 12
        : existing.intervalCount;
    _once = existing.recurrence == 'once';
    _varies = existing.amountVaries;
    _remindDays = existing.remindDaysBefore;
    _repayment = existing.occurrenceCount != null
        ? 'installments'
        : _day != null
        ? 'once'
        : 'flexible';
    if (existing.shape == CommitmentShape.schedule) {
      _items.clear();
      final dates = {
        for (final due in widget.existingDates)
          if (due.cashflowId == existing.id) due.dueDay: due,
      };
      for (final item in [
        ...existing.items,
      ]..sort((a, b) => a.dueDay.compareTo(b.dueDay))) {
        final due = dates[item.dueDay];
        final paid = due != null && due.paid > 0;
        // A paid date is named as it was entered. The others open as the page shows them, with the day or the amount
        // the person gave that one date: what is saved here takes its place.
        final shown = paid ? null : due;
        _items.add(
          _Item(TextEditingController(text: item.label ?? ''))
            ..day = shown?.day ?? item.dueDay
            ..amount.text = _plainNumber(shown?.amount ?? item.amount)
            ..paid = paid,
        );
      }
      _datesAsOpened = _scheduleDates();
    }
  }

  @override
  void dispose() {
    for (final focus in _numericFocusNodes.values) {
      focus.dispose();
    }
    _numericFocusNodes.clear();
    for (final controller in [
      _title,
      _provider,
      _amount,
      _count,
      _totalCount,
      _person,
      _relation,
      _total,
      _paid,
      _turn,
      _turn2,
      _turn3,
    ]) {
      controller.dispose();
    }
    for (final item in [..._items, ..._extras]) {
      item.dispose();
    }
    super.dispose();
  }

  // ─── Reading the fields ───

  num? _money(TextEditingController controller) => parseAmount(controller.text);

  int? _int(TextEditingController controller) => int.tryParse(
    normalizeDigits(controller.text).replaceAll(RegExp('[,\u060C\\s]'), ''),
  );

  String? _text(TextEditingController controller) {
    final value = controller.text.trim();
    return value.isEmpty ? null : value;
  }

  /// The reminder this type starts with, when the person did not choose: a day before an automatic charge, two days
  /// before a free trial ends (time to cancel), a week before a flat's or a school's large amount, on the day for
  /// income; otherwise the admin's default.
  int? get _suggestedDays => switch (_type) {
    CommitmentType.subscription => _trial ? 2 : (_auto ? 1 : null),
    CommitmentType.property || CommitmentType.school => 7,
    CommitmentType.lessons => 1,
    CommitmentType.income => 0,
    _ => null,
  };

  Map<String, Object?> get _recurrence => _every == 0
      ? {'recurrence': 'weekly'}
      : _every == 12
      ? {'recurrence': 'yearly'}
      : {'recurrence': 'monthly', 'intervalCount': _every};

  /// The fields of the type, or what is missing in the person's words.
  (List<Map<String, Object?>>?, String?) _fields(AppLocalizations l10n) {
    final amount = _money(_amount);
    final title = _text(_title);
    final days = _remindDays ?? _suggestedDays;
    final reminder = <String, Object?>{
      'remindDaysBefore': ?days,
      'originExpenseId': ?widget.prefill?.originExpenseId,
    };
    String? need(bool missing, String message) => missing ? message : null;
    switch (_type) {
      case CommitmentType.subscription:
        final problem =
            need(title == null, l10n.cmNeedTitle) ??
            need(amount == null || amount <= 0, l10n.cmNeedAmount) ??
            need(_day == null, l10n.cmNeedDay);
        if (problem != null) return (null, problem);
        return (
          [
            {
              'shape': 'recurring',
              'kind': 'subscription',
              'title': title,
              'catalogSlug': ?widget.brand?.slug,
              'amount': amount,
              ..._recurrence,
              'startDay': _day,
              'paymentMethod': _auto ? 'card' : 'cash',
              ...reminder,
            },
          ],
          null,
        );
      case CommitmentType.installment ||
          CommitmentType.loan ||
          CommitmentType.property:
        final count = _int(_count);
        final all = _int(_totalCount);
        final problem =
            need(
              _type != CommitmentType.loan && title == null,
              l10n.cmNeedTitle,
            ) ??
            need(amount == null || amount <= 0, l10n.cmNeedAmount) ??
            need(count == null || count < 1, l10n.cmNeedCount) ??
            need(
              all != null && count != null && all < count,
              l10n.cfNeedTotalCount,
            ) ??
            need(_day == null, l10n.cmNeedDay) ??
            _itemsProblem(l10n, _extras, blankAllowed: false);
        if (problem != null) return (null, problem);
        final provider = _text(_provider);
        final name = title ?? l10n.cfLoanTitle(provider ?? l10n.cmKindLoan);
        return (
          [
            {
              'shape': 'fixed',
              'kind': _type.kind,
              'title': name,
              'provider': provider,
              'catalogSlug': ?_company?.slug,
              'amount': amount,
              'recurrence': 'monthly',
              'intervalCount': _type == CommitmentType.property ? _every : 1,
              'startDay': _day,
              'remainingCount': count,
              'occurrenceCount': ?all,
              'paymentMethod': _auto ? 'auto_debit' : null,
              ...reminder,
            },
            if (_extras.isNotEmpty)
              {
                'shape': 'schedule',
                'kind': _type.kind,
                'title': l10n.cfExtrasTitle(name),
                'provider': provider,
                'items': [
                  for (final item in _extras)
                    {
                      'dueDay': item.day,
                      'amount': _money(item.amount),
                      'label': _text(item.label),
                    },
                ],
                ...reminder,
              },
          ],
          null,
        );
      case CommitmentType.school:
        final items = [
          for (final (index, item) in _items.indexed)
            if (item.day != null && (_money(item.amount) ?? 0) > 0)
              {
                'dueDay': item.day,
                'amount': _money(item.amount),
                'label': _text(item.label) ?? l10n.cfNthInstallment(index + 1),
              },
        ];
        final paid = _money(_paid);
        final sum = items.fold<num>(
          0,
          (total, item) => total + (item['amount']! as num),
        );
        final problem =
            need(title == null, l10n.cmNeedSchool) ??
            need(items.isEmpty, l10n.cmNeedItems) ??
            _itemsProblem(l10n, _items) ??
            need(paid != null && paid > sum, l10n.cfNeedPaidBelowTotal);
        if (problem != null) return (null, problem);
        final child = _text(_person);
        return (
          [
            {
              'shape': 'schedule',
              'kind': _university ? 'university' : 'school',
              'title': child == null
                  ? title
                  : l10n.cmSchoolTitle(title!, child),
              'provider': title,
              'beneficiaryName': child,
              'beneficiaryRelation': _text(_relation),
              'items': items,
              'paidSoFar': ?(paid != null && paid > 0 ? paid : null),
              ...reminder,
            },
          ],
          null,
        );
      case CommitmentType.debt:
        final total = _money(_total);
        final paid = _money(_paid);
        final person = _text(_person);
        final problem =
            need(person == null && _contactId == null, l10n.cmNeedPerson) ??
            need(total == null || total <= 0, l10n.cmNeedAmount) ??
            need(
              paid != null && total != null && paid >= total,
              l10n.cfNeedPaidBelowTotal,
            ) ??
            need(_repayment != 'flexible' && _day == null, l10n.cmNeedDay) ??
            need(
              _repayment == 'installments' &&
                  ((amount ?? 0) <= 0 || (_int(_count) ?? 0) < 1),
              l10n.cmNeedInstallments,
            );
        if (problem != null) return (null, problem);
        return (
          [
            {
              'shape': 'balance',
              'kind': 'debt',
              'direction': _owedToMe ? 'in' : 'out',
              'title': _owedToMe
                  ? l10n.cmDebtToMeTitle(person!)
                  : l10n.cmDebtOnMeTitle(person!),
              'contactId': ?_contactId,
              'contactName': _contactId == null ? person : null,
              'contactRelation': _text(_relation),
              'totalAmount': total,
              'paidSoFar': ?(paid != null && paid > 0 ? paid : null),
              'repayment': _repayment,
              if (_repayment != 'flexible') 'startDay': _day,
              if (_repayment == 'installments') 'amount': amount,
              if (_repayment == 'installments') 'occurrenceCount': _int(_count),
              ...reminder,
            },
          ],
          null,
        );
      case CommitmentType.gam3eya:
        final months = _int(_count);
        final turns = _turns;
        final turn = turns.firstOrNull;
        final problem =
            need(amount == null || amount <= 0, l10n.cmNeedAmount) ??
            need(
              months == null || months < 2 || months > 60,
              l10n.cmNeedMonths,
            ) ??
            need(
              turns.length != _shares ||
                  turns.any(
                    (value) => value == null || value < 1 || value > months!,
                  ),
              l10n.cmNeedTurn,
            ) ??
            need(
              turns.toSet().length != turns.length,
              l10n.cfNeedDifferentTurns,
            ) ??
            need(_day == null, l10n.cmNeedDay);
        if (problem != null) return (null, problem);
        return (
          [
            {
              'shape': 'gam3eya',
              'kind': 'gam3eya',
              'title': title ?? l10n.cmKindGam3eya,
              'contactName': _text(_person),
              'amount': amount,
              'occurrenceCount': months,
              'gam3eyaTurn': turn,
              if (_shares > 1) 'gam3eyaTurns': turns,
              'startDay': _day,
              ...reminder,
            },
          ],
          null,
        );
      default:
        final named = switch (_type) {
          CommitmentType.rent => title ?? l10n.cmKindRent,
          CommitmentType.card => title == null ? null : l10n.cmCardTitle(title),
          CommitmentType.lessons when _text(_person) != null =>
            l10n.cmLessonsTitle(title ?? l10n.cmKindLessons, _text(_person)!),
          _ => title,
        };
        final problem =
            need(
              named == null,
              _type == CommitmentType.card ? l10n.cfNeedBank : l10n.cmNeedTitle,
            ) ??
            need(
              !_varies && (amount == null || amount <= 0),
              l10n.cmNeedAmount,
            ) ??
            need(_day == null, l10n.cmNeedDay) ??
            need(
              _endDay != null && _day != null && _endDay!.compareTo(_day!) < 0,
              l10n.cfNeedEndAfterStart,
            );
        if (problem != null) return (null, problem);
        final income =
            _type == CommitmentType.income ||
            (_type == CommitmentType.other && _incoming);
        return (
          [
            {
              'shape': 'recurring',
              'kind': switch (_type) {
                CommitmentType.income =>
                  _subKind == 'freelance' ? 'freelance' : 'salary',
                _ => _type.kind,
              },
              'title': named,
              'provider': _type == CommitmentType.card ? title : _company?.name,
              'catalogSlug': ?_company?.slug,
              'contactName': _type == CommitmentType.rent
                  ? _text(_person)
                  : null,
              'beneficiaryName': _type == CommitmentType.lessons
                  ? _text(_person)
                  : null,
              'direction': income ? 'in' : 'out',
              // An approximate amount with «بيتغير»: kept as the estimate the plans count on.
              'amount': amount != null && amount > 0 ? amount : null,
              'amountVaries': _varies,
              ...(_once ? {'recurrence': 'once'} : _recurrence),
              'startDay': _day,
              'endDay': ?_endDay,
              if (_type == CommitmentType.bill || _type == CommitmentType.card)
                'paymentMethod': _auto ? 'auto_debit' : null,
              ...reminder,
            },
          ],
          null,
        );
    }
  }

  /// A row half filled in is asked about, never left out of what is saved.
  String? _itemsProblem(
    AppLocalizations l10n,
    List<_Item> items, {
    bool blankAllowed = true,
  }) {
    for (final item in items) {
      if (blankAllowed && item.isBlank) continue;
      if (item.day == null || (_money(item.amount) ?? 0) <= 0) {
        return l10n.cfNeedExtras;
      }
    }
    return null;
  }

  /// A commitment the person already has under the same service or name: asked before adding a second one.
  Commitment? _existing(Map<String, Object?> fields) {
    final items =
        ref.read(commitmentsOverviewProvider).value?.items ??
        const <Commitment>[];
    final slug = fields['catalogSlug'];
    final title = (fields['title'] as String?)?.trim();
    for (final item in items) {
      if (item.status == 'ended') continue;
      if (slug != null && item.catalog?.slug == slug) return item;
      if (title != null &&
          item.title.trim() == title &&
          item.kind == fields['kind']) {
        return item;
      }
    }
    return null;
  }

  /// Whether it is taken from a card or an account on its own.
  static bool _isAutomatic(Commitment item) =>
      const {'card', 'auto_debit', 'app'}.contains(item.paymentMethod);

  bool _autoChanged(Commitment item) => _auto != _isAutomatic(item);

  List<Map<String, Object?>> _scheduleDates() => [
    for (final row in _items)
      if (row.day != null && (_money(row.amount) ?? 0) > 0)
        {
          'dueDay': row.day,
          'amount': _money(row.amount),
          'label': _text(row.label),
        },
  ];

  static bool _sameDates(
    List<Map<String, Object?>> a,
    List<Map<String, Object?>> b,
  ) =>
      a.length == b.length &&
      a.indexed.every((entry) => mapEquals(entry.$2, b[entry.$1]));

  /// What `commitments.update` takes from the edit form, and a schedule's dates; or what is missing. Each shape sends
  /// its own fields as they are stored: the name as typed, the count in all.
  (Map<String, Object?>?, List<Map<String, Object?>>?, String?) _changes(
    AppLocalizations l10n,
    Commitment item,
  ) {
    final title = _text(_title);
    final amount = _money(_amount);
    final all = _int(_count);
    final paid = item.progress.paidCount ?? 0;
    final needsAmount = amount == null || amount <= 0;
    String? problem;
    void need(bool missing, String message) {
      if (missing) problem ??= message;
    }

    need(title == null || title.length < 2, l10n.cmNeedTitle);
    final patch = <String, Object?>{
      'title': title,
      if (_remindDays != item.remindDaysBefore) 'remindDaysBefore': _remindDays,
    };
    List<Map<String, Object?>>? items;
    void count() {
      need(all == null || all < 1, l10n.cfNeedAllCount);
      need(all != null && all < paid, l10n.cfNeedCountAbovePaid('$paid'));
      patch['occurrenceCount'] = all;
    }

    switch (item.shape) {
      case CommitmentShape.fixed:
        need(needsAmount, l10n.cmNeedAmount);
        count();
        need(_day == null, l10n.cmNeedDay);
        patch.addAll({
          'provider': _text(_provider),
          'amount': amount,
          'startDay': _day,
          if (_type == CommitmentType.property) ..._recurrence,
          if (_type != CommitmentType.property && _autoChanged(item))
            'paymentMethod': _auto ? 'auto_debit' : null,
        });
      case CommitmentShape.gam3eya:
        need(needsAmount, l10n.cmNeedAmount);
        count();
        need(_day == null, l10n.cmNeedDay);
        patch.addAll({'amount': amount, 'startDay': _day});
      case CommitmentShape.balance:
        final total = _money(_total);
        need(total == null || total <= 0, l10n.cmNeedAmount);
        need(_repayment != 'flexible' && _day == null, l10n.cmNeedDay);
        if (_repayment == 'installments') {
          need(needsAmount || all == null || all < 1, l10n.cmNeedInstallments);
          count();
        } else {
          patch['occurrenceCount'] = null;
        }
        patch.addAll({
          'totalAmount': total,
          'recurrence': _repayment == 'installments' ? 'monthly' : 'once',
          'startDay': _repayment == 'flexible' ? null : _day,
          'amount': switch (_repayment) {
            'installments' => amount,
            'once' => total,
            _ => null,
          },
        });
      case CommitmentShape.schedule:
        final dates = _scheduleDates();
        need(dates.isEmpty, l10n.cmNeedItems);
        problem ??= _itemsProblem(l10n, _items);
        if (!_sameDates(dates, _datesAsOpened)) items = dates;
      case CommitmentShape.recurring:
        need(!_varies && needsAmount, l10n.cmNeedAmount);
        need(_day == null, l10n.cmNeedDay);
        need(
          _endDay != null && _day != null && _endDay!.compareTo(_day!) < 0,
          l10n.cfNeedEndAfterStart,
        );
        patch.addAll({
          'amount': needsAmount ? null : amount,
          'amountVaries': _varies,
          ...(_once ? {'recurrence': 'once'} : _recurrence),
          'startDay': _day,
          'endDay': _endDay,
          if (_autoChanged(item))
            'paymentMethod': _type == CommitmentType.subscription
                ? (_auto ? 'card' : 'cash')
                : (_auto ? 'auto_debit' : null),
        });
    }
    return problem == null ? (patch, items, null) : (null, null, problem);
  }

  Future<void> _handleBack() async {
    if (_confirmingDiscard) return;
    if (!_dirty) {
      if (widget.onBack != null) {
        widget.onBack!();
      } else if (mounted) {
        Navigator.of(context).pop();
      }
      return;
    }
    _confirmingDiscard = true;
    final l10n = AppLocalizations.of(context);
    final discard = await confirmInSheet(
      context: context,
      title: l10n.discardChangesTitle,
      message: l10n.discardChangesBody,
      confirmLabel: l10n.discardChangesConfirm,
      cancelLabel: l10n.discardChangesCancel,
    );
    _confirmingDiscard = false;
    if (!discard || !mounted) return;
    setState(() => _dirty = false);
    if (widget.onBack != null) {
      widget.onBack!();
    } else {
      Navigator.of(context).pop();
    }
  }

  Future<void> _save() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context);
    final editing = widget.existing;
    if (editing != null) {
      final (patch, items, missing) = _changes(l10n, editing);
      if (patch == null) {
        setState(() => _error = missing);
        return;
      }
      setState(() {
        _busy = true;
        _error = null;
      });
      try {
        final api = ref.read(commitmentApiProvider);
        // The dates first: they are what the server may refuse, and then nothing was changed.
        if (items != null) await api.replaceItems(editing.id, items);
        await api.update(editing.id, patch);
        refreshCommitments(ref);
        if (!mounted) return;
        setState(() => _dirty = false);
        showSmartSpendNotice(context, l10n.commitmentUpdatedNotice);
        Navigator.of(context).pop(true);
      } on ApiException catch (error) {
        if (!mounted) return;
        setState(() {
          _busy = false;
          _error = error.code == 'FORBIDDEN'
              ? l10n.cmNotInPlan
              : (error.code == 'BAD_REQUEST' || error.code == 'CONFLICT') &&
                    error.message.isNotEmpty
              ? error.message
              : l10n.cmSaveFailed;
        });
      } on Object {
        if (mounted) {
          setState(() {
            _busy = false;
            _error = l10n.cmSaveFailed;
          });
        }
      }
      return;
    }
    final (list, problem) = _fields(l10n);
    if (list == null) {
      setState(() => _error = problem);
      return;
    }
    final existing = _existing(list.first);
    if (existing != null) {
      final again = await showDialog<bool>(
        context: context,
        builder: (dialog) => AlertDialog(
          title: Text(l10n.cfDuplicateTitle),
          content: Text(l10n.cfDuplicateBody(existing.title)),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog, false),
              child: Text(l10n.cfOpenIt),
            ),
            TextButton(
              onPressed: () => Navigator.pop(dialog, true),
              child: Text(l10n.cfAddAnyway),
            ),
          ],
        ),
      );
      if (!mounted) return;
      if (again != true) {
        if (again == false) {
          setState(() => _dirty = false);
          context.pushReplacement(CommitmentDetailScreen.pathOf(existing.id));
        }
        return;
      }
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final api = ref.read(commitmentApiProvider);
      final made = [
        await api.create({...list.first, 'clientRequestId': _saveKey}),
      ];
      for (final (index, more) in list.skip(1).indexed) {
        final key = '$_saveKey:${index + 1}';
        made.add(await api.create({...more, 'clientRequestId': key}));
      }
      refreshCommitments(ref);
      if (!mounted) return;
      setState(() {
        _dirty = false;
        _busy = false;
      });
      showSmartSpendNotice(context, l10n.cmAdded);
      // Dates that had passed before it was added: only the person knows which of them were paid.
      for (final commitment in made) {
        if (commitment.past.isEmpty) continue;
        await PastDatesSheet.show(context, commitment.id, commitment.past);
        if (!mounted) return;
      }
      context.pushReplacement(CommitmentDetailScreen.pathOf(made.first.id));
    } on ApiException catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = error.code == 'FORBIDDEN'
            ? l10n.cmNotInPlan
            : error.code == 'BAD_REQUEST'
            ? error.message
            : l10n.cmSaveFailed;
      });
    } on ApiNetworkException {
      // The save may have reached the server. Its key makes another tap safe, so say so instead of "try again".
      refreshCommitments(ref);
      if (mounted) {
        setState(() {
          _busy = false;
          _error = l10n.cmSaveUnsure;
        });
      }
    } on Object {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = l10n.cmSaveFailed;
        });
      }
    }
  }

  // ─── Building blocks ───

  Widget _gap() => const SizedBox(height: SmartSpendSpacing.md);

  Widget _field(
    TextEditingController controller,
    String label, {
    String? hint,
    bool number = false,
    bool money = false,
    String key = '',
    String? helper,
  }) => TextField(
    key: key.isEmpty ? null : ValueKey(key),
    controller: controller,
    focusNode: (number || money) ? _focusFor(controller) : null,
    onChanged: (_) => setState(() => _dirty = true),
    keyboardType: number || money
        ? const TextInputType.numberWithOptions(decimal: true)
        : TextInputType.text,
    decoration: InputDecoration(
      labelText: label,
      hintText: hint,
      helperText: helper,
      suffixText: money ? MoneyLocale.of(context).symbol : null,
    ),
  );

  Widget _dayField(
    String label, {
    String? value,
    required ValueChanged<String> onPick,
    String key = 'field-day',
    String? helper,
  }) {
    final l10n = AppLocalizations.of(context);
    final today = ref.watch(commitmentsOverviewProvider).value?.today;
    return InkWell(
      key: ValueKey(key),
      borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
      onTap: () async {
        final day = await pickCommitmentDay(
          context,
          initial: value,
          today: today,
        );
        if (day != null) {
          _dirty = true;
          onPick(day);
        }
      },
      child: InputDecorator(
        decoration: InputDecoration(
          labelText: label,
          helperText: helper,
          suffixIcon: const Icon(Icons.event_outlined),
        ),
        child: Text(
          value == null ? l10n.cmPickDay : commitmentDayLabel(context, value),
        ),
      ),
    );
  }

  Widget _chips<T>(
    String? label,
    List<_Choice<T>> choices,
    T selected,
    ValueChanged<T> onPick,
  ) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      if (label != null) ...[
        Text(label, style: Theme.of(context).textTheme.titleSmall),
        const SizedBox(height: SmartSpendSpacing.sm),
      ],
      Wrap(
        spacing: SmartSpendSpacing.sm,
        runSpacing: SmartSpendSpacing.sm,
        children: [
          for (final (value, text) in choices)
            ChoiceChip(
              label: Text(text),
              selected: selected == value,
              onSelected: (_) => setState(() {
                _dirty = true;
                onPick(value);
              }),
            ),
        ],
      ),
    ],
  );

  /// Tapping a suggestion writes it in the field, which stays editable for anything not listed.
  /// Whether the server listed companies of [kind]: true, false, or null while loading.
  bool? _hasCompanies(String kind) =>
      ref.watch(companyChoicesProvider(kind)).value?.isNotEmpty;

  /// The companies of [kinds] as chips with their logos; picking one keeps it for the commitment.
  Widget _companies(String kinds, void Function(CatalogBrand brand) onPick) {
    final brands = ref.watch(companyChoicesProvider(kinds)).value ?? const [];
    if (brands.isEmpty) return const SizedBox.shrink();
    final accent = context.smartSpendColors.accent;
    return Padding(
      padding: const EdgeInsets.only(bottom: SmartSpendSpacing.sm),
      child: Wrap(
        spacing: SmartSpendSpacing.sm,
        runSpacing: SmartSpendSpacing.xs,
        children: [
          for (final brand in brands)
            ChoiceChip(
              avatar: LogoBadge(
                label: brand.name,
                color: brandColorOf(brand.slug, brand.brandColor, accent),
                imageUrl: resolveLogoUrl(ref, brand.logoUrl),
                size: 24,
              ),
              label: Text(inlineName(brand.name)),
              selected: _company?.slug == brand.slug,
              onSelected: (_) => setState(() {
                _dirty = true;
                _company = brand;
                onPick(brand);
              }),
            ),
        ],
      ),
    );
  }

  Widget _suggest(TextEditingController controller, List<String> names) => Wrap(
    spacing: SmartSpendSpacing.sm,
    runSpacing: SmartSpendSpacing.xs,
    children: [
      for (final name in names)
        ActionChip(
          label: Text(inlineName(name)),
          onPressed: () => setState(() {
            _dirty = true;
            controller.text = name;
          }),
        ),
    ],
  );

  Widget _switch(
    String title,
    bool value,
    ValueChanged<bool> onChanged, {
    String? subtitle,
  }) => SwitchListTile.adaptive(
    contentPadding: EdgeInsets.zero,
    value: value,
    onChanged: (next) => setState(() {
      _dirty = true;
      onChanged(next);
    }),
    title: Text(title),
    subtitle: subtitle == null ? null : Text(subtitle),
  );

  Widget _summary(String text) => Padding(
    padding: const EdgeInsets.only(top: SmartSpendSpacing.md),
    child: InlineMessage(text, tone: MessageTone.info),
  );

  List<_Choice<int>> _everyChoices(AppLocalizations l10n, List<int> months) => [
    for (final value in months)
      (
        value,
        switch (value) {
          0 => l10n.cmWeekly,
          1 => l10n.cmMonthly,
          12 => l10n.cmYearly,
          _ => l10n.cmEveryMonths(value),
        },
      ),
  ];

  Widget _itemRows(
    List<_Item> list,
    AppLocalizations l10n,
    String keyPrefix, {
    required bool labelled,
  }) => Column(
    children: [
      for (final (index, item) in list.indexed) ...[
        if (item.paid)
          ListTile(
            key: ValueKey('$keyPrefix-paid-$index'),
            contentPadding: EdgeInsets.zero,
            leading: Icon(
              Icons.check_circle_rounded,
              color: context.smartSpendColors.accent,
            ),
            title: Text(
              [
                ?_text(item.label),
                commitmentDayLabel(context, item.day!),
              ].join(' · '),
            ),
            subtitle: Text(l10n.cfItemPaidLocked),
            trailing: Text(moneyText(context, _money(item.amount) ?? 0)),
          )
        else
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                flex: 5,
                child: Column(
                  children: [
                    if (labelled) ...[
                      TextField(
                        key: ValueKey('$keyPrefix-label-$index'),
                        controller: item.label,
                        onChanged: (_) => setState(() => _dirty = true),
                        decoration: InputDecoration(
                          labelText: l10n.cfItemLabel,
                          hintText: keyPrefix == 'item'
                              ? l10n.cfNthInstallment(index + 1)
                              : l10n.cfExtraHint,
                        ),
                      ),
                      const SizedBox(height: SmartSpendSpacing.xs),
                    ],
                    _dayField(
                      l10n.cmItemDay(index + 1),
                      value: item.day,
                      key: '$keyPrefix-day-$index',
                      onPick: (day) => setState(() => item.day = day),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: SmartSpendSpacing.sm),
              Expanded(
                flex: 4,
                child: _field(
                  item.amount,
                  l10n.cmItemAmount,
                  money: true,
                  key: '$keyPrefix-amount-$index',
                ),
              ),
              IconButton(
                tooltip: l10n.cfRemove,
                icon: const Icon(Icons.close_rounded),
                onPressed: () => setState(() {
                  _dirty = true;
                  _disposeItem(list.removeAt(index));
                }),
              ),
            ],
          ),
        const SizedBox(height: SmartSpendSpacing.sm),
      ],
    ],
  );

  // ─── Editing ───

  /// What can be changed on a commitment, by its shape. Whom it is with, which way the money goes and a gam3eya's turns
  /// were set when it was added.
  List<Widget> _editing(AppLocalizations l10n, Commitment item) {
    final small = Theme.of(context).textTheme.bodySmall;
    final monthly = item.recurrence == 'monthly' || item.recurrence == 'yearly';
    final paid = item.progress.paidCount ?? 0;
    final all = _int(_count);
    final standing = all != null && all >= paid
        ? Text(
            l10n.cfPaidAndLeft('$paid', '${all - paid}'),
            key: const ValueKey('edit-left'),
            style: small,
          )
        : const SizedBox.shrink();
    Widget amount(String label) =>
        _field(_amount, label, money: true, key: 'field-amount');
    Widget count(String label) =>
        _field(_count, label, number: true, key: 'field-count');
    Widget day(String label) => _dayField(
      label,
      value: _day,
      onPick: (value) => setState(() => _day = value),
    );
    return [
      _field(_title, l10n.cfName, key: 'field-title'),
      if (item.contactName != null ||
          item.beneficiaryName != null ||
          item.shape == CommitmentShape.balance ||
          item.shape == CommitmentShape.gam3eya) ...[
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(
          item.shape == CommitmentShape.gam3eya
              ? l10n.cfTurnStays
              : l10n.cfPersonStays,
          key: const ValueKey('edit-stays'),
          style: small,
        ),
      ],
      _gap(),
      ...switch (item.shape) {
        CommitmentShape.fixed => [
          _field(
            _provider,
            _type == CommitmentType.loan
                ? l10n.cfWhichBank
                : _type == CommitmentType.property
                ? l10n.cfDeveloper
                : l10n.cfFinancedBy,
            key: 'field-provider',
          ),
          _gap(),
          amount(l10n.cmInstallmentAmount),
          _gap(),
          count(l10n.cfAllInstallments),
          standing,
          _gap(),
          if (_type == CommitmentType.property) ...[
            _chips(
              l10n.cfPaidEvery,
              _everyChoices(l10n, const [1, 3, 6, 12]),
              _every,
              (value) => _every = value,
            ),
            _gap(),
          ],
          day(l10n.cmFirstInstallmentDay),
          if (_type != CommitmentType.property)
            _switch(
              _type == CommitmentType.loan
                  ? l10n.cfAutoFromAccount
                  : l10n.cfAutoFromCard,
              _auto,
              (value) => _auto = value,
            ),
        ],
        CommitmentShape.gam3eya => [
          amount(l10n.cmMonthlyShare),
          _gap(),
          count(l10n.cmMonthsCount),
          standing,
          _gap(),
          day(l10n.cmFirstPaymentDay),
        ],
        CommitmentShape.balance => [
          _field(_total, l10n.cmDebtTotal, money: true, key: 'field-total'),
          _gap(),
          _chips(
            l10n.cmHowRepaid,
            [
              ('flexible', l10n.cmRepayFlexible),
              ('once', l10n.cmRepayOnce),
              ('installments', l10n.cmRepayInstallments),
            ],
            _repayment,
            (value) => _repayment = value,
          ),
          if (_repayment != 'flexible') ...[
            _gap(),
            day(
              _repayment == 'once'
                  ? l10n.cmRepayDay
                  : l10n.cmFirstInstallmentDay,
            ),
          ],
          if (_repayment == 'installments') ...[
            _gap(),
            amount(l10n.cmInstallmentAmount),
            _gap(),
            count(l10n.cfAllInstallments),
            standing,
          ],
        ],
        CommitmentShape.schedule => [
          Text(l10n.cfDates, style: Theme.of(context).textTheme.titleSmall),
          const SizedBox(height: SmartSpendSpacing.sm),
          _itemRows(_items, l10n, 'item', labelled: true),
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: TextButton.icon(
              icon: const Icon(Icons.add_rounded),
              label: Text(l10n.cmAddItem),
              onPressed: () =>
                  setState(() => _items.add(_Item(TextEditingController()))),
            ),
          ),
        ],
        CommitmentShape.recurring => [
          if (_type != CommitmentType.subscription)
            _switch(
              l10n.cmAmountVariesSwitch,
              _varies,
              (value) => _varies = value,
            ),
          amount(_varies ? l10n.cfAboutHowMuch : l10n.cmAmount),
          _gap(),
          day(l10n.cmNextDay),
          if (monthly || item.recurrence == 'weekly') ...[
            _gap(),
            _chips(
              l10n.cfRepeats,
              _everyChoices(l10n, ({0, 1, 2, 3, 12, _every}.toList()..sort())),
              _every,
              (value) => _every = value,
            ),
          ],
          if (_type == CommitmentType.rent ||
              _type == CommitmentType.lessons) ...[
            _gap(),
            _dayField(
              _type == CommitmentType.rent
                  ? l10n.cfContractEnds
                  : l10n.cfLessonsEnd,
              value: _endDay,
              key: 'field-end-day',
              onPick: (value) => setState(() => _endDay = value),
            ),
          ],
          if (_type == CommitmentType.subscription ||
              _type == CommitmentType.bill ||
              _type == CommitmentType.card)
            _switch(l10n.cfAutoDebit, _auto, (value) => _auto = value),
        ],
      },
    ];
  }

  // ─── Each type ───

  List<Widget> _subscription(AppLocalizations l10n) {
    final brand = widget.brand;
    final amount = _money(_amount);
    final yearly = amount == null || amount <= 0
        ? null
        : amount * (_every == 12 ? 1 : 12 / _every);
    return [
      if (brand != null) ...[
        Row(
          children: [
            LogoBadge(
              label: brand.name,
              color: brandColorOf(
                brand.slug,
                brand.brandColor,
                context.smartSpendColors.accent,
              ),
              imageUrl: resolveLogoUrl(ref, brand.logoUrl),
              size: 56,
            ),
            const SizedBox(width: SmartSpendSpacing.md),
            Expanded(
              child: Text(
                inlineName(brand.name),
                style: Theme.of(context).textTheme.titleLarge,
              ),
            ),
          ],
        ),
      ] else
        _field(
          _title,
          l10n.cmSubscriptionName,
          hint: l10n.cfSubscriptionNameHint,
          key: 'field-title',
        ),
      _gap(),
      _field(_amount, l10n.cfPrice, money: true, key: 'field-amount'),
      _gap(),
      _chips(
        l10n.cfRenews,
        _everyChoices(l10n, const [1, 3, 12]),
        _every,
        (value) => _every = value,
      ),
      _gap(),
      _switch(
        l10n.cfTrial,
        _trial,
        (value) => _trial = value,
        subtitle: _trial ? l10n.cfTrialHint : null,
      ),
      _dayField(
        _trial ? l10n.cfTrialEnds : l10n.cfNextCharge,
        value: _day,
        onPick: (day) => setState(() => _day = day),
      ),
      _gap(),
      _chips(
        l10n.cfHowPaid,
        [(true, l10n.cfPaidByCard), (false, l10n.cfPaidByHand)],
        _auto,
        (value) => _auto = value,
      ),
      if (yearly != null)
        _summary(l10n.cfYearlyCost(moneyText(context, yearly))),
    ];
  }

  List<Widget> _installment(AppLocalizations l10n) {
    final amount = _money(_amount);
    final count = _int(_count);
    final loan = _type == CommitmentType.loan;
    final property = _type == CommitmentType.property;
    return [
      if (!loan) ...[
        _field(
          _title,
          property ? l10n.cmPropertyWhat : l10n.cfBoughtWhat,
          hint: property ? l10n.cmPropertyWhatHint : l10n.cmInstallmentWhatHint,
          key: 'field-title',
        ),
        _gap(),
      ],
      _field(
        _provider,
        loan
            ? l10n.cfWhichBank
            : property
            ? l10n.cfDeveloper
            : l10n.cfFinancedBy,
        hint: property ? l10n.cfDeveloperHint : null,
        key: 'field-provider',
      ),
      if (!property) ...[
        const SizedBox(height: SmartSpendSpacing.sm),
        if (!loan)
          _companies('installment', (brand) => _provider.text = brand.name),
        _suggest(
          _provider,
          loan
              ? bankNames
              : [
                  if (_hasCompanies('installment') == false)
                    ...installmentProviders,
                  l10n.cfTheShop,
                  l10n.cfBankCard,
                ],
        ),
      ],
      if (loan) ...[
        _gap(),
        _field(
          _title,
          l10n.cfLoanFor,
          hint: l10n.cmLoanWhatHint,
          key: 'field-title',
        ),
      ],
      _gap(),
      _field(
        _amount,
        property ? l10n.cmInstallmentAmount : l10n.cfMonthlyInstallment,
        money: true,
        key: 'field-amount',
      ),
      if (property) ...[
        _gap(),
        _chips(
          l10n.cfPaidEvery,
          _everyChoices(l10n, const [1, 3, 6, 12]),
          _every,
          (value) => _every = value,
        ),
      ],
      _gap(),
      Row(
        children: [
          Expanded(
            child: _field(
              _count,
              l10n.cfLeftCount,
              number: true,
              key: 'field-count',
              helper: l10n.cfLeftCountHelp,
            ),
          ),
          const SizedBox(width: SmartSpendSpacing.sm),
          Expanded(
            child: _field(
              _totalCount,
              l10n.cfAllCount,
              number: true,
              key: 'field-total-count',
              helper: l10n.cfOptional,
            ),
          ),
        ],
      ),
      _gap(),
      _dayField(
        l10n.cmNextDay,
        value: _day,
        onPick: (day) => setState(() => _day = day),
      ),
      if (!property)
        _switch(
          loan ? l10n.cfAutoFromAccount : l10n.cfAutoFromCard,
          _auto,
          (value) => _auto = value,
        ),
      if (property) ...[
        _gap(),
        Text(l10n.cfExtras, style: Theme.of(context).textTheme.titleSmall),
        Text(l10n.cfExtrasHint, style: Theme.of(context).textTheme.bodySmall),
        const SizedBox(height: SmartSpendSpacing.sm),
        _itemRows(_extras, l10n, 'extra', labelled: true),
        Align(
          alignment: AlignmentDirectional.centerStart,
          child: TextButton.icon(
            icon: const Icon(Icons.add_rounded),
            label: Text(l10n.cfAddExtra),
            onPressed: () =>
                setState(() => _extras.add(_Item(TextEditingController()))),
          ),
        ),
      ],
      if (amount != null && amount > 0 && count != null && count > 0)
        _summary(
          l10n.cfLeftTotal(
            '$count',
            moneyText(context, amount),
            moneyText(context, amount * count),
          ),
        ),
    ];
  }

  List<Widget> _school(AppLocalizations l10n) {
    final sum = _items.fold<num>(
      0,
      (total, item) => total + (_money(item.amount) ?? 0),
    );
    final paid = _money(_paid) ?? 0;
    return [
      _chips(
        null,
        [(false, l10n.cmKindSchool), (true, l10n.cmKindUniversity)],
        _university,
        (value) => _university = value,
      ),
      _gap(),
      _field(
        _title,
        _university ? l10n.cmUniversityName : l10n.cmSchoolName,
        key: 'field-title',
      ),
      _gap(),
      _field(
        _person,
        l10n.cmChildName,
        hint: l10n.cmChildNameHint,
        key: 'field-person',
      ),
      const SizedBox(height: SmartSpendSpacing.sm),
      _suggest(_relation, [
        l10n.cfSon,
        l10n.cfDaughter,
        l10n.cfBrother,
        l10n.cfSister,
        l10n.cfMe,
      ]),
      _gap(),
      Text(
        l10n.cmFeeInstallments,
        style: Theme.of(context).textTheme.titleSmall,
      ),
      Text(l10n.cfFeeHint, style: Theme.of(context).textTheme.bodySmall),
      const SizedBox(height: SmartSpendSpacing.sm),
      _itemRows(_items, l10n, 'item', labelled: true),
      if (_items.length < 8)
        Align(
          alignment: AlignmentDirectional.centerStart,
          child: TextButton.icon(
            icon: const Icon(Icons.add_rounded),
            label: Text(l10n.cmAddItem),
            onPressed: () =>
                setState(() => _items.add(_Item(TextEditingController()))),
          ),
        ),
      _field(_paid, l10n.cfPaidSoFar, money: true, key: 'field-paid'),
      if (sum > 0)
        _summary(
          l10n.cfFeesTotal(
            moneyText(context, sum),
            moneyText(context, sum - paid),
          ),
        ),
    ];
  }

  List<Widget> _debt(AppLocalizations l10n) {
    final people = ref.watch(peopleDebtsDataProvider).value;
    final known = [
      ...?people?.activeDebts,
      ...?people?.settledContacts,
    ].where((person) => person.contactId != null).take(8).toList();
    return [
      _chips(
        null,
        [(false, l10n.cmIOwe), (true, l10n.cmOwedToMe)],
        _owedToMe,
        (value) => _owedToMe = value,
      ),
      _gap(),
      if (known.isNotEmpty) ...[
        Wrap(
          spacing: SmartSpendSpacing.sm,
          runSpacing: SmartSpendSpacing.xs,
          children: [
            for (final person in known)
              ChoiceChip(
                label: Text(person.name),
                selected: _contactId == person.contactId,
                onSelected: (_) => setState(() {
                  _contactId = person.contactId;
                  _person.text = person.name;
                  _relation.text = person.relation ?? '';
                }),
              ),
          ],
        ),
        const SizedBox(height: SmartSpendSpacing.sm),
      ],
      TextField(
        key: const ValueKey('field-person'),
        controller: _person,
        onChanged: (_) => setState(() => _contactId = null),
        decoration: InputDecoration(
          labelText: l10n.cmPersonName,
          hintText: l10n.cmPersonNameHint,
        ),
      ),
      if (_contactId == null) ...[
        const SizedBox(height: SmartSpendSpacing.sm),
        _field(
          _relation,
          l10n.cmRelation,
          hint: l10n.cmRelationHint,
          key: 'field-relation',
        ),
      ],
      _gap(),
      Row(
        children: [
          Expanded(
            child: _field(
              _total,
              l10n.cmDebtTotal,
              money: true,
              key: 'field-total',
            ),
          ),
          const SizedBox(width: SmartSpendSpacing.sm),
          Expanded(
            child: _field(
              _paid,
              l10n.cfRepaidSoFar,
              money: true,
              key: 'field-paid',
              helper: l10n.cfOptional,
            ),
          ),
        ],
      ),
      _gap(),
      _chips(
        l10n.cmHowRepaid,
        [
          ('flexible', l10n.cmRepayFlexible),
          ('once', l10n.cmRepayOnce),
          ('installments', l10n.cmRepayInstallments),
        ],
        _repayment,
        (value) => _repayment = value,
      ),
      if (_repayment != 'flexible') ...[
        _gap(),
        _dayField(
          _repayment == 'once' ? l10n.cmRepayDay : l10n.cmFirstInstallmentDay,
          value: _day,
          onPick: (day) => setState(() => _day = day),
        ),
      ],
      if (_repayment == 'installments') ...[
        _gap(),
        Row(
          children: [
            Expanded(
              child: _field(
                _amount,
                l10n.cmInstallmentAmount,
                money: true,
                key: 'field-amount',
              ),
            ),
            const SizedBox(width: SmartSpendSpacing.sm),
            Expanded(
              child: _field(
                _count,
                l10n.cmHowManyTimes,
                number: true,
                key: 'field-count',
              ),
            ),
          ],
        ),
      ],
      if (_repayment == 'flexible')
        _summary(_owedToMe ? l10n.cfFlexibleToMeHint : l10n.cfFlexibleOnMeHint),
    ];
  }

  /// The turn of each share, in the order typed.
  List<int?> get _turns =>
      [_turn, _turn2, _turn3].take(_shares).map(_int).toList();

  List<Widget> _gam3eya(AppLocalizations l10n) {
    final amount = _money(_amount);
    final months = _int(_count);
    final turns = _turns;
    final valid =
        amount != null &&
        amount > 0 &&
        months != null &&
        months > 1 &&
        turns.every(
          (value) => value != null && value >= 1 && value <= months,
        ) &&
        turns.toSet().length == turns.length;
    final sorted = valid ? ([...turns.cast<int>()]..sort()) : const <int>[];
    return [
      _field(
        _title,
        l10n.cmGam3eyaName,
        hint: l10n.cmGam3eyaNameHint,
        key: 'field-title',
      ),
      _gap(),
      _field(
        _person,
        l10n.cfGam3eyaHolder,
        hint: l10n.cfGam3eyaHolderHint,
        key: 'field-person',
      ),
      _gap(),
      _chips(
        l10n.cfShares,
        [(1, l10n.cfOneShare), (2, l10n.cfTwoShares), (3, l10n.cfThreeShares)],
        _shares,
        (value) => _shares = value,
      ),
      if (_shares > 1) ...[
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.cfSharesHint, style: Theme.of(context).textTheme.bodySmall),
      ],
      _gap(),
      _field(
        _amount,
        _shares > 1 ? l10n.cfShareAmount : l10n.cmMonthlyShare,
        money: true,
        key: 'field-amount',
      ),
      _gap(),
      _field(_count, l10n.cmMonthsCount, number: true, key: 'field-count'),
      _gap(),
      Row(
        children: [
          for (final (index, controller) in [
            _turn,
            _turn2,
            _turn3,
          ].take(_shares).indexed) ...[
            if (index > 0) const SizedBox(width: SmartSpendSpacing.sm),
            Expanded(
              child: _field(
                controller,
                _shares == 1 ? l10n.cmMyTurn : l10n.cfTurnOf(index + 1),
                number: true,
                key: index == 0 ? 'field-turn' : 'field-turn-${index + 1}',
              ),
            ),
          ],
        ],
      ),
      _gap(),
      _dayField(
        l10n.cmFirstPaymentDay,
        value: _day,
        onPick: (day) => setState(() => _day = day),
      ),
      if (valid)
        _summary(
          _shares == 1
              ? l10n.cfGam3eyaSummary(
                  moneyText(context, amount * months),
                  '${sorted.first}',
                  '$months',
                )
              : l10n.cfGam3eyaSharesSummary(
                  moneyText(context, amount * _shares),
                  moneyText(context, amount * months),
                  sorted.join(l10n.cfAnd),
                ),
        ),
    ];
  }

  List<Widget> _recurring(AppLocalizations l10n) {
    final bill = _type == CommitmentType.bill;
    final card = _type == CommitmentType.card;
    final income = _type == CommitmentType.income;
    final other = _type == CommitmentType.other;
    final amount = _money(_amount);
    return [
      if (bill) ...[
        _chips<String?>(
          l10n.cfWhichBill,
          [
            ('electricity', l10n.cfElectricity),
            ('water', l10n.cfWater),
            ('gas', l10n.cfGas),
            ('internet', l10n.cfInternet),
            ('mobile', l10n.cfMobile),
            ('landline', l10n.cfLandline),
          ],
          _subKind,
          (value) {
            _subKind = value;
            _title.text = switch (value) {
              'electricity' => l10n.cfElectricity,
              'water' => l10n.cfWater,
              'gas' => l10n.cfGas,
              'internet' => l10n.cfInternet,
              'mobile' => l10n.cfMobile,
              _ => l10n.cfLandline,
            };
            // Electricity, water, gas and a phone bill change every month; home internet usually does not.
            _varies = value != 'internet';
            if (!const ['internet', 'mobile', 'landline'].contains(value)) {
              _company = null;
            }
          },
        ),
        if (const ['internet', 'mobile', 'landline'].contains(_subKind)) ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          _companies('telecom', (brand) {
            final line = _title.text.trim();
            if (!line.contains(brand.name)) _title.text = '$line ${brand.name}';
          }),
        ],
        const SizedBox(height: SmartSpendSpacing.sm),
        _field(
          _title,
          l10n.cmBillWhat,
          hint: l10n.cmBillWhatHint,
          key: 'field-title',
        ),
      ] else if (income) ...[
        _chips<String?>(
          null,
          [
            ('salary', l10n.cfSalary),
            ('freelance', l10n.cfFreelance),
            ('rent_in', l10n.cfRentIn),
            ('pension', l10n.cfPension),
          ],
          _subKind,
          (value) {
            _subKind = value;
            _title.text = switch (value) {
              'salary' => l10n.cfSalary,
              'freelance' => l10n.cfFreelance,
              'rent_in' => l10n.cfRentIn,
              _ => l10n.cfPension,
            };
            _varies = value == 'freelance';
          },
        ),
        const SizedBox(height: SmartSpendSpacing.sm),
        _field(
          _title,
          l10n.cmIncomeWhat,
          hint: l10n.cmIncomeWhatHint,
          key: 'field-title',
        ),
      ] else if (card) ...[
        _field(
          _title,
          l10n.cmCardBank,
          hint: l10n.cmCardBankHint,
          key: 'field-title',
        ),
        const SizedBox(height: SmartSpendSpacing.sm),
        _suggest(_title, bankNames),
      ] else if (_type == CommitmentType.rent) ...[
        _field(
          _title,
          l10n.cfRentOf,
          hint: l10n.cfRentOfHint,
          key: 'field-title',
        ),
        _gap(),
        _field(_person, l10n.cfLandlord, key: 'field-person'),
      ] else if (_type == CommitmentType.lessons) ...[
        _field(
          _title,
          l10n.cmLessonsWhat,
          hint: l10n.cmLessonsWhatHint,
          key: 'field-title',
        ),
        _gap(),
        _field(
          _person,
          l10n.cmChildName,
          hint: l10n.cmChildNameHint,
          key: 'field-person',
        ),
      ] else ...[
        _field(_title, l10n.cmOtherWhat, key: 'field-title'),
        const SizedBox(height: SmartSpendSpacing.sm),
        // A club, a gym or an insurer: picked with its logo, the name fills in.
        _companies('club,insurance', (brand) {
          if (_title.text.trim().isEmpty) {
            _title.text = brand.nameAr.isNotEmpty ? brand.nameAr : brand.name;
          }
        }),
        _gap(),
        _chips(
          null,
          [(false, l10n.cfMoneyOut), (true, l10n.cfMoneyIn)],
          _incoming,
          (value) => _incoming = value,
        ),
      ],
      _gap(),
      if (bill || card || income || other)
        _switch(
          card ? l10n.cfCardVaries : l10n.cmAmountVariesSwitch,
          _varies,
          (value) => _varies = value,
        ),
      _field(
        _amount,
        _varies
            ? (card ? l10n.cfUsualCardAmount : l10n.cfAboutHowMuch)
            : income
            ? l10n.cmIncomeAmount
            : l10n.cmAmount,
        money: true,
        key: 'field-amount',
      ),
      _gap(),
      _dayField(
        income
            ? l10n.cmNextIncomeDay
            : card
            ? l10n.cfCardDueDay
            : l10n.cmNextDay,
        value: _day,
        onPick: (day) => setState(() => _day = day),
        helper: card ? l10n.cfCardDueHint : null,
      ),
      if (!card) ...[
        _gap(),
        if (other)
          _chips<int>(
            l10n.cfRepeats,
            [
              (-1, l10n.cmOnce),
              ..._everyChoices(l10n, const [1, 3, 12]),
            ],
            _once ? -1 : _every,
            (value) {
              _once = value == -1;
              if (!_once) _every = value;
            },
          )
        else
          _chips(
            income ? l10n.cfReceivedEvery : l10n.cfPaidEvery,
            _everyChoices(l10n, switch (_type) {
              CommitmentType.bill => const [1, 2, 3],
              CommitmentType.rent => const [1, 3, 12],
              _ => const [0, 1],
            }),
            _every,
            (value) => _every = value,
          ),
      ],
      if (_type == CommitmentType.rent || _type == CommitmentType.lessons) ...[
        _gap(),
        _dayField(
          _type == CommitmentType.rent
              ? l10n.cfContractEnds
              : l10n.cfLessonsEnd,
          value: _endDay,
          key: 'field-end-day',
          onPick: (day) => setState(() => _endDay = day),
        ),
      ],
      if (bill || card)
        _switch(l10n.cfAutoDebit, _auto, (value) => _auto = value),
      if (card) _summary(l10n.cfCardHint),
      if (!card &&
          !_once &&
          amount != null &&
          amount > 0 &&
          _every >= 1 &&
          !income)
        _summary(l10n.cfYearlyCost(moneyText(context, amount * (12 / _every)))),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final defaults = ref.watch(commitmentDefaultsProvider).value;
    final editing = widget.existing;
    final remind =
        _remindDays ??
        (editing == null ? _suggestedDays : null) ??
        defaults?.days ??
        3;
    final body = ListView(
      padding: const EdgeInsets.all(SmartSpendSpacing.screen),
      children: [
        if (editing != null)
          ..._editing(l10n, editing)
        else
          ...switch (_type) {
            CommitmentType.subscription => _subscription(l10n),
            CommitmentType.installment ||
            CommitmentType.loan ||
            CommitmentType.property => _installment(l10n),
            CommitmentType.school => _school(l10n),
            CommitmentType.debt => _debt(l10n),
            CommitmentType.gam3eya => _gam3eya(l10n),
            _ => _recurring(l10n),
          },
        const SizedBox(height: SmartSpendSpacing.lg),
        DropdownButtonFormField<int>(
          key: const ValueKey('field-remind'),
          initialValue: remind,
          decoration: InputDecoration(
            labelText: _type == CommitmentType.income
                ? l10n.cfRemindIncome
                : l10n.cmRemindBefore,
          ),
          items: [
            for (final days in reminderDayChoices)
              DropdownMenuItem(
                value: days,
                child: Text(
                  days == 0 ? l10n.cmOnTheDay : l10n.cmDaysBefore(days),
                ),
              ),
          ],
          onChanged: (days) => setState(() {
            _dirty = true;
            _remindDays = days;
          }),
        ),
        const SizedBox(height: SmartSpendSpacing.lg),
        if (_error != null) ...[
          InlineMessage(_error!, tone: MessageTone.warning),
          const SizedBox(height: SmartSpendSpacing.sm),
        ],
        SmartSpendButton(
          key: const ValueKey('commitment-save'),
          label: l10n.cmSave,
          busy: _busy,
          onPressed: _busy ? null : _save,
        ),
        const SizedBox(height: SmartSpendSpacing.sm),
        Text(l10n.cmAfterSaveHint, style: textTheme.bodySmall),
      ],
    );
    return PopScope(
      canPop: widget.onBack == null && !_dirty,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) unawaited(_handleBack());
      },
      child: SmartSpendKeyboardAccessory(
        focusNodes: _numericFocusNodes.values.toList(),
        doneLabel: l10n.keyboardDone,
        child: body,
      ),
    );
  }
}
