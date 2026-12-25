import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/cairo_time.dart';
import '../../l10n/app_localizations.dart';
import '../commitments/commitment_api.dart';
import '../commitments/commitment_models.dart';
import '../commitments/commitment_ui.dart';
import '../privacy/ai_consent.dart';
import 'category_names.dart';
import 'category_style.dart';
import 'ledger_api.dart';
import 'ledger_models.dart';
import 'ledger_providers.dart';
import 'offline/ledger_store.dart';
import 'offline/outbox.dart';
import 'removal_notice.dart';
import 'taxonomy_catalog.dart';

/// Text to put back in the sentence box: a sentence the person chose to edit from the outbox.
final composerDraftProvider = NotifierProvider<ComposerDraft, String?>(
  ComposerDraft.new,
);

class ComposerDraft extends Notifier<String?> {
  @override
  String? build() => null;

  void put(String text) => state = text;

  void taken() => state = null;
}

/// Says what was saved and offers to take it back (rule 7.5).
void announceSaved(
  BuildContext context,
  WidgetRef ref,
  List<ParsedItem> items,
  List<int> ids, {
  bool automatic = false,
  bool partial = false,
  SaveNews? news,
}) {
  if (!context.mounted) return;
  final l10n = AppLocalizations.of(context);
  SmartSpendHaptics.success();
  final arabic = Localizations.localeOf(context).languageCode == 'ar';
  // moneyText: «•••• ج.م» while amounts are hidden.
  String savedItem(ParsedItem item) {
    final label =
        item.purposeLabels?.label(arabic: arabic) ??
        item.categoryLabel(arabic: arabic);
    return '${moneyText(context, item.amount)} · ${inlineName(label)}';
  }

  final summary = partial || items.length == 1
      ? items.map(savedItem).join('\n')
      : l10n.savedItemsSummary(
          items.length,
          moneyText(
            context,
            items.fold<num>(0, (sum, item) => sum + item.amount),
          ),
        );
  showSmartSpendNotice(
    context,
    automatic ? l10n.savedAuto(summary) : l10n.savedManual(summary),
    undoLabel: ids.isEmpty ? null : l10n.undo,
    onUndo: ids.isEmpty ? null : () => _undo(context, ref, ids),
  );
  unawaited(_afterSaved(context, ref, ids, partial: partial, news: news));
}

/// What the server knows about rows just saved, as it said with the save ([news]) or asked for now: the bank's message
/// had recorded one already (decision 0064), or one is a commitment's payment, which it names or asks about (decision
/// 0051).
Future<void> _afterSaved(
  BuildContext context,
  WidgetRef ref,
  List<int> ids, {
  required bool partial,
  required SaveNews? news,
}) async {
  if (ids.isEmpty) return;
  final api = ref.read(ledgerApiProvider);
  try {
    final same = news == null ? await api.samePaymentOf(ids) : news.samePayment;
    if (same != null) {
      if (!context.mounted) return;
      final l10n = AppLocalizations.of(context);
      showSmartSpendNotice(
        context,
        l10n.savedSamePayment(moneyText(context, same.amount)),
        undoLabel: l10n.transactionSameYes,
        onUndo: () =>
            unawaited(_mergeSamePayment(context, ref, api, same.expenseId)),
      );
      return;
    }
  } on Object {
    // The question stays on both transactions.
  }
  if (!partial && context.mounted) {
    await announceCommitmentLinks(context, ref, ids, known: news?.links);
  }
}

Future<void> _mergeSamePayment(
  BuildContext context,
  WidgetRef ref,
  LedgerApi api,
  int expenseId,
) async {
  try {
    await api.answerSamePayment(expenseId, same: true);
    if (!context.mounted) return;
    refreshLedger(ref);
    showSmartSpendNotice(
      context,
      AppLocalizations.of(context).transactionSameYesDone,
    );
  } on Object {
    if (context.mounted) {
      showSmartSpendNotice(context, AppLocalizations.of(context).editFailed);
    }
  }
}

Future<void> _undo(BuildContext context, WidgetRef ref, List<int> ids) async {
  final l10n = AppLocalizations.of(context);
  final api = ref.read(ledgerApiProvider);
  try {
    await Future.wait(ids.map(api.delete));
    if (context.mounted) showSmartSpendNotice(context, l10n.undone);
  } on Object {
    if (context.mounted) {
      unawaited(SmartSpendHaptics.warning());
      showSmartSpendNotice(context, l10n.undoFailed);
    }
  } finally {
    refreshLedger(ref);
  }
}

/// Shows what the server read from [item] and saves it when the person agrees. Each item can be corrected
/// (amount, category, date) or left out before saving, as on the web's review card; a changed category teaches the
/// server (`learnFromReview` in `api/expense-router.ts`). Returns false when they chose to edit or discard the
/// sentence, true when it was saved, and null when it still needs review.
Future<bool?> reviewAndSave(
  BuildContext context,
  WidgetRef ref,
  OutboxItem item,
) async {
  final l10n = AppLocalizations.of(context);
  final parse = item.parse;
  if (parse == null) return null;
  final items = parse.items.where((entry) => entry.isSavable).toList();
  final choice = await showSmartSpendSheet<Object>(
    context: context,
    scrollable: true,
    // The person opened it to check the amounts: they show even while amounts are hidden.
    builder: (sheetContext) => MoneyPrivacy(
      hidden: false,
      child: ReviewSheet(
        items: items,
        alert: parse.alertMessage,
        editLabel: item.isVoice ? l10n.discardChangesConfirm : l10n.reviewEdit,
      ),
    ),
  );
  if (choice == false) return false;
  if (choice is! List<ParsedItem> || choice.isEmpty || !context.mounted) {
    return null;
  }
  try {
    final saved = await ref
        .read(outboxProvider.notifier)
        .confirm(item.copyWith(parse: parse.withItems(choice)));
    if (context.mounted) {
      announceSaved(context, ref, choice, saved.ids, news: saved.news);
    }
    return true;
  } on ApiException catch (error) {
    if (context.mounted) showSmartSpendNotice(context, error.message);
  } on ApiNetworkException {
    if (context.mounted) {
      showSmartSpendNotice(context, l10n.monWeCouldnTSaveIt);
    }
  }
  return null;
}

/// What the person chose after an unclear voice recording was rejected (`restateSentence`).
enum VoiceRestatementAction { recordAgain, editWords, dismiss }

/// Sentinel returned by [_ClarifySheet] when the person removes a waiting question.
const Object _dismissClarifyChoice = Object();

/// Shown immediately when a voice recording could not be saved (`restateSentence`) so it never
/// piles up in the outbox. The heard [transcript] stays in memory only (mobile rule 7).
Future<VoiceRestatementAction> showVoiceRestatementSheet(
  BuildContext context, {
  required String? question,
  String? transcript,
}) async {
  final l10n = AppLocalizations.of(context);
  final trimmed = transcript?.trim();
  final hasTranscript = trimmed != null && trimmed.isNotEmpty;
  final choice = await showSmartSpendSheet<VoiceRestatementAction>(
    context: context,
    scrollable: true,
    builder: (sheetContext) {
      final colors = sheetContext.smartSpendColors;
      final textTheme = Theme.of(sheetContext).textTheme;
      return MoneyPrivacy(
        hidden: false,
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
              Row(
                children: [
                  Container(
                    width: SmartSpendSpacing.xxl,
                    height: SmartSpendSpacing.xxl,
                    decoration: BoxDecoration(
                      color: colors.warning.withValues(alpha: 0.14),
                      borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
                    ),
                    child: Icon(
                      Icons.mic_off_rounded,
                      color: colors.warning,
                      size: 20,
                    ),
                  ),
                  const SizedBox(width: SmartSpendSpacing.md),
                  Expanded(
                    child: Text(
                      l10n.voiceNotSavedTitle,
                      style: textTheme.titleLarge,
                    ),
                  ),
                ],
              ),
              if (hasTranscript) ...[
                const SizedBox(height: SmartSpendSpacing.md),
                Container(
                  padding: const EdgeInsets.all(SmartSpendSpacing.md),
                  decoration: BoxDecoration(
                    color: colors.surfaceRaised,
                    borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                    border: Border.all(color: colors.border),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        l10n.voiceHeardLabel,
                        style: textTheme.labelSmall?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                      const SizedBox(height: SmartSpendSpacing.xs),
                      Text(
                        '«${inlineName(trimmed)}»',
                        style: textTheme.titleSmall,
                      ),
                    ],
                  ),
                ),
              ],
              const SizedBox(height: SmartSpendSpacing.md),
              InlineMessage(
                question?.trim().isNotEmpty == true
                    ? question!.trim()
                    : l10n.clarifyDefault,
                tone: MessageTone.warning,
              ),
              const SizedBox(height: SmartSpendSpacing.lg),
              SmartSpendButton(
                key: const ValueKey('voice-restate-record-again'),
                label: l10n.voiceRecordAgain,
                icon: Icons.mic_rounded,
                onPressed: () => Navigator.pop(
                  sheetContext,
                  VoiceRestatementAction.recordAgain,
                ),
              ),
              if (hasTranscript) ...[
                const SizedBox(height: SmartSpendSpacing.sm),
                SmartSpendButton(
                  key: const ValueKey('voice-restate-edit-words'),
                  label: l10n.voiceEditWords,
                  icon: Icons.edit_outlined,
                  variant: ButtonVariant.secondary,
                  onPressed: () => Navigator.pop(
                    sheetContext,
                    VoiceRestatementAction.editWords,
                  ),
                ),
              ],
              const SizedBox(height: SmartSpendSpacing.xs),
              SmartSpendButton(
                key: const ValueKey('voice-restate-dismiss'),
                label: l10n.voiceIgnore,
                variant: ButtonVariant.quiet,
                onPressed: () =>
                    Navigator.pop(sheetContext, VoiceRestatementAction.dismiss),
              ),
            ],
          ),
        ),
      );
    },
  );
  return choice ?? VoiceRestatementAction.dismiss;
}

/// Asks the server's question about [item] until it is saved, dismissed, or left for later.
Future<void> answerAndSave(
  BuildContext context,
  WidgetRef ref,
  OutboxItem item,
) async {
  final l10n = AppLocalizations.of(context);
  var current = item;
  String? answerNote;
  // «دفعت نتفليكس» with no amount: one button pays the commitment the sentence names, for what is due.
  SentenceCommitment? named;
  if (!item.isVoice && item.parse?.clarificationId != null) {
    try {
      named = await ref.read(commitmentApiProvider).forSentence(item.text);
    } on Object {
      named = null;
    }
  }
  while (true) {
    if (!context.mounted) return;
    final question =
        current.parse?.clarificationQuestion ?? l10n.clarifyDefault;
    final clarificationId = current.parse?.clarificationId;
    if (clarificationId == null) {
      // A question the server could not store cannot be answered here: the person rephrases the sentence.
      await ref.read(outboxProvider.notifier).discard(current);
      if (!current.isVoice && context.mounted) {
        ref.read(composerDraftProvider.notifier).put(current.text);
      }
      if (context.mounted) showSmartSpendNotice(context, question);
      return;
    }
    String? contextText = current.isVoice
        ? current.parse?.transcript
        : current.text;
    if (contextText == null || contextText.trim().isEmpty) {
      final serverMatch = ref
          .read(pendingClarificationsProvider)
          .value
          ?.where((entry) => entry.id == clarificationId)
          .firstOrNull;
      if (serverMatch != null && serverMatch.originalText.trim().isNotEmpty) {
        contextText = serverMatch.originalText;
      }
    }
    final choice = await showSmartSpendSheet<Object>(
      context: context,
      scrollable: true,
      builder: (sheetContext) => MoneyPrivacy(
        hidden: false,
        child: _ClarifySheet(
          question: question,
          originalText: contextText,
          askAbout: current.parse?.askAbout,
          reviewItems: current.parse?.items ?? const [],
          answerNote: answerNote,
          answerLabel: l10n.clarifyAnswerLabel,
          sendLabel: l10n.clarifySend,
          laterLabel: l10n.clarifyLater,
          dismissLabel: l10n.clarifyDismiss,
          named: named,
        ),
      ),
    );
    if (choice == _dismissClarifyChoice && context.mounted) {
      dismissOutboxWithUndo(context, current);
      return;
    }
    if (choice is SentenceCommitment && context.mounted) {
      await _payNamed(context, ref, current, choice);
      return;
    }
    final answer = choice is String ? choice : null;
    if (answer == null || answer.trim().isEmpty || !context.mounted) return;
    final ClarificationResult result;
    try {
      final answered = await withAiConsent(
        context,
        ref,
        () => ref.read(outboxProvider.notifier).answer(current, answer.trim()),
      );
      if (answered == null) return;
      result = answered;
      answerNote = _noteOnAnswer(answered, l10n);
    } on ApiException catch (error) {
      if (context.mounted) showSmartSpendNotice(context, error.message);
      return;
    } on ApiNetworkException {
      if (context.mounted) {
        showSmartSpendNotice(context, l10n.monWeCouldnTSaveIt);
      }
      return;
    }
    if (result.nextQuestion == null) {
      if (result.savedIds.isNotEmpty && context.mounted) {
        announceSaved(
          context,
          ref,
          result.savedItems,
          result.savedIds,
          news: result.news,
        );
      }
      return;
    }
    final waiting = ref
        .read(outboxProvider)
        .value
        ?.items
        .where((entry) => entry.id == current.id)
        .firstOrNull;
    if (waiting == null) return;
    current = waiting;
  }
}

/// Opens a server-owned question (from a partial booking, earlier session, or another device).
Future<void> answerPartialQuestion(
  BuildContext context,
  WidgetRef ref,
  PendingClarification first,
) async {
  final l10n = AppLocalizations.of(context);
  var question = first;
  String? answerNote;
  while (context.mounted) {
    final choice = await showSmartSpendSheet<Object>(
      context: context,
      scrollable: true,
      builder: (sheetContext) => MoneyPrivacy(
        hidden: false,
        child: _ClarifySheet(
          question: question.question,
          originalText: question.originalText,
          reviewItems: question.reviewItems,
          answerNote: answerNote,
          answerLabel: l10n.clarifyAnswerLabel,
          sendLabel: l10n.clarifySend,
          laterLabel: l10n.clarifyLater,
          dismissLabel: l10n.clarifyDismiss,
        ),
      ),
    );
    if (choice == _dismissClarifyChoice && context.mounted) {
      dismissClarificationWithUndo(context, question);
      return;
    }
    final answer = choice is String ? choice : null;
    if (answer == null || answer.trim().isEmpty || !context.mounted) return;
    try {
      final result = await withAiConsent(
        context,
        ref,
        () => ref.read(ledgerApiProvider).answer(question.id, answer.trim()),
      );
      if (!context.mounted || result == null) return;
      refreshLedger(ref);
      if (result.savedIds.isNotEmpty) {
        announceSaved(
          context,
          ref,
          result.savedItems,
          result.savedIds,
          partial: true,
          news: result.news,
        );
      }
      final next = result.nextQuestion;
      if (next == null) return;
      question = PendingClarification(
        id: result.clarificationId ?? question.id,
        originalText: question.originalText,
        question: next,
        reviewItems: result.reviewItems,
      );
      answerNote = _noteOnAnswer(result, l10n);
    } on ApiException catch (error) {
      if (context.mounted) {
        ref.invalidate(pendingClarificationsProvider);
        showSmartSpendNotice(context, error.message);
      }
      return;
    } on ApiNetworkException {
      if (context.mounted) {
        showSmartSpendNotice(context, l10n.monWeCouldnTSaveIt);
      }
      return;
    }
  }
}

/// Pays the commitment a sentence named: recorded where the commitment files it and linked to its open date, under
/// the outbox item's id so a repeated tap is stored once; the server's question about the sentence is then dropped.
Future<void> _payNamed(
  BuildContext context,
  WidgetRef ref,
  OutboxItem item,
  SentenceCommitment named,
) async {
  final l10n = AppLocalizations.of(context);
  try {
    await ref
        .read(commitmentApiProvider)
        .pay(
          named.cashflowId,
          named.dueDay,
          amount: named.amount,
          clientRequestId: item.id,
        );
  } on Object {
    if (context.mounted) showSmartSpendNotice(context, l10n.cmPayFailed);
    return;
  }
  final clarificationId = item.parse?.clarificationId;
  if (clarificationId != null) {
    try {
      await ref.read(ledgerApiProvider).dismissClarification(clarificationId);
    } on Object {
      // The question stays in the list of questions; the payment is saved.
    }
  }
  await ref.read(outboxProvider.notifier).discard(item);
  refreshLedger(ref);
  refreshCommitments(ref);
  if (!context.mounted) return;
  unawaited(SmartSpendHaptics.success());
  final count = named.number != null && named.total != null
      ? ' · ${l10n.cmInstallmentOf('${named.number}', '${named.total}')}'
      : '';
  showSmartSpendNotice(context, l10n.cmCountedAs('${named.title}$count'));
}

/// The review card: what will be saved, each item correctable before it is. Pops the items to save, or false to
/// edit (or, for a recording or a receipt, discard) what was read.
class ReviewSheet extends StatefulWidget {
  const ReviewSheet({
    super.key,
    required this.items,
    required this.editLabel,
    this.alert,
  });

  final List<ParsedItem> items;
  final String? alert;
  final String editLabel;

  @override
  State<ReviewSheet> createState() => _ReviewSheetState();
}

class _ReviewSheetState extends State<ReviewSheet> {
  late final List<ParsedItem> _items = [...widget.items];

  Future<void> _fix(int index) async {
    final fixed = await showSmartSpendSheet<ParsedItem>(
      context: context,
      scrollable: true,
      builder: (sheetContext) => MoneyPrivacy(
        hidden: false,
        child: FixReviewItemSheet(item: _items[index]),
      ),
    );
    if (fixed != null && mounted) {
      unawaited(SmartSpendHaptics.selection());
      setState(() => _items[index] = fixed);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final notes = {
      if (widget.alert case final String note when note.isNotEmpty) note,
      for (final item in _items)
        for (final reason in item.reviewReasons) _reviewReason(l10n, reason),
    };

    return SingleChildScrollView(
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
          Text(l10n.reviewTitle, style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(
            l10n.reviewTapToFix,
            style: Theme.of(context).textTheme.bodySmall,
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          if (notes.isNotEmpty) ...[
            InlineMessage(notes.join('\n'), tone: MessageTone.warning),
            const SizedBox(height: SmartSpendSpacing.sm),
          ],
          for (final (index, item) in _items.indexed)
            _ReviewRow(
              key: ValueKey('review-item-$index'),
              item: item,
              onTap: () => _fix(index),
              onRemove: _items.length > 1
                  ? () => setState(() => _items.removeAt(index))
                  : null,
            ),
          const SizedBox(height: SmartSpendSpacing.lg),
          SmartSpendButton(
            label: l10n.reviewSave,
            onPressed: () =>
                Navigator.pop(context, List<ParsedItem>.of(_items)),
          ),
          SmartSpendButton(
            label: widget.editLabel,
            variant: ButtonVariant.quiet,
            onPressed: () => Navigator.pop(context, false),
          ),
        ],
      ),
    );
  }
}

class _ReviewRow extends StatelessWidget {
  const _ReviewRow({super.key, required this.item, this.onTap, this.onRemove});

  final ParsedItem item;
  final VoidCallback? onTap;
  final VoidCallback? onRemove;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final direction = switch (item.directionToSave ?? item.type) {
      'incoming' || 'income' => l10n.cfMoneyIn,
      'outgoing' || 'expense' => l10n.cfMoneyOut,
      _ => l10n.reviewDirectionUnknown,
    };
    final date = reviewDay(item);
    final categoryLabel = item.categoryLabel(arabic: context.readsArabic);
    final purpose = item.purposeLabels?.label(arabic: context.readsArabic);
    final arabicPurpose = item.purposeLabels?.label(arabic: true);
    final personName = item.personName?.trim();
    final needsPerson =
        item.reviewReasons.contains('person_needed') ||
        item.purpose?.category == 'debts' ||
        (item.category == loanCategory && item.subCategory == loanSubCategory);
    final personLabel = personName != null && personName.isNotEmpty
        ? l10n.reviewWithPerson(inlineName(personName))
        : needsPerson
        ? l10n.editPersonNone
        : null;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: TransactionRow(
                icon: categoryIcon(item.category),
                iconColor: categoryColor(context, item.category),
                title: item.description?.trim().isNotEmpty == true
                    ? item.description!
                    : purpose ?? categoryLabel,
                subtitle: purpose ?? categoryLabel,
                amount: item.amount,
                kind: itemKind(item),
                onTap: onTap,
              ),
            ),
            if (onRemove != null)
              IconButton(
                tooltip: l10n.reviewRemoveItem,
                icon: const Icon(Icons.close_rounded),
                onPressed: onRemove,
              ),
          ],
        ),
        Padding(
          padding: const EdgeInsetsDirectional.only(
            start: SmartSpendSpacing.sm,
            bottom: SmartSpendSpacing.sm,
          ),
          child: Text(
            [
              if (purpose != null && arabicPurpose != item.categoryLabel())
                l10n.reviewFilesAs(categoryLabel),
              [
                direction,
                ?personLabel,
                date == null
                    ? l10n.reviewDateAtSave
                    : DateWords.of(context).date(date),
              ].join(' · '),
            ].join('\n'),
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ),
      ],
    );
  }
}

/// The calendar day the server sent for [item], whatever time zone this phone is in; null when it is dated on
/// saving.
DateTime? reviewDay(ParsedItem item) {
  final dayKey = item.date?.split('T').first;
  return dayKey == null ? null : DateTime.tryParse(dayKey);
}

/// Corrects one item of the review card: its amount, its category from the server's catalog, and its day.
class FixReviewItemSheet extends ConsumerStatefulWidget {
  const FixReviewItemSheet({super.key, required this.item});

  final ParsedItem item;

  @override
  ConsumerState<FixReviewItemSheet> createState() => _FixReviewItemSheetState();
}

class _FixReviewItemSheetState extends ConsumerState<FixReviewItemSheet> {
  late final _amount = TextEditingController(text: _plain(widget.item.amount));
  late final _person = TextEditingController(
    text: (widget.item.personName ?? '').trim(),
  );
  // The number pad has no key that closes it; the bar above it does (iOS).
  final _amountFocus = FocusNode();
  final _personFocus = FocusNode();
  TaxonomyPurpose? _purpose;
  TaxonomyOption? _sub;
  late int? _contactId = widget.item.contactId;
  late String? _personRelationship = widget.item.personRelationship;
  late DateTime? _day = reviewDay(widget.item);
  String? _error;

  static String _plain(num amount) =>
      amount == amount.truncate() ? '${amount.toInt()}' : '$amount';

  @override
  void dispose() {
    _amount.dispose();
    _person.dispose();
    _amountFocus.dispose();
    _personFocus.dispose();
    super.dispose();
  }

  /// The purpose and subcategory the item is filed under now, when the catalog knows them.
  (TaxonomyPurpose, TaxonomyOption)? _current(List<TaxonomyPurpose> options) {
    final purpose = widget.item.purpose;
    if (purpose == null) return null;
    for (final candidate in options) {
      if (candidate.id != purpose.category) continue;
      for (final sub in candidate.subs) {
        if (sub.id == purpose.sub) return (candidate, sub);
      }
    }
    return null;
  }

  Future<void> _pickDay() async {
    final today = clock.now();
    final picked = await showSmartSpendDatePicker(
      context: context,
      doneLabel: AppLocalizations.of(context).keyboardDone,
      initialDate: _day ?? today,
      firstDate: DateTime(today.year - 2),
      lastDate: today,
    );
    if (picked != null && mounted) setState(() => _day = picked);
  }

  void _done(List<TaxonomyPurpose> options, List<ContactSummary> contacts) {
    final l10n = AppLocalizations.of(context);
    final amount = parseAmount(_amount.text);
    if (amount == null || amount <= 0) {
      unawaited(SmartSpendHaptics.warning());
      setState(() => _error = l10n.manualRecordAmountRequired);
      return;
    }
    final current = _current(options);
    final purpose = _purpose;
    final sub = _sub;
    // Only a different choice is a correction: the same purpose keeps the reading's own filing.
    final changed =
        purpose != null &&
        sub != null &&
        (current == null ||
            current.$1.id != purpose.id ||
            current.$2.id != sub.id);
    final originalDay = reviewDay(widget.item);
    final day = _day;
    final dayChanged =
        day != null &&
        (originalDay == null || !DateUtils.isSameDay(originalDay, day));
    final typedPerson = _person.text.trim();
    var contactId = _contactId;
    var relationship = _personRelationship;
    if (typedPerson.isEmpty) {
      contactId = null;
      relationship = null;
    } else if (contactId == null) {
      final matches = contacts
          .where(
            (c) => c.name.trim().toLowerCase() == typedPerson.toLowerCase(),
          )
          .toList();
      if (matches.length == 1) {
        contactId = matches.single.id;
        relationship = matches.single.relation;
      }
    }
    final personChanged =
        contactId != widget.item.contactId ||
        typedPerson != (widget.item.personName ?? '').trim() ||
        relationship != widget.item.personRelationship;
    Navigator.pop(
      context,
      widget.item.corrected(
        amount: amount,
        filing: changed
            ? (
                category: purpose.name,
                subCategory: sub.name,
                purpose: SpendingPurpose(category: purpose.id, sub: sub.id),
              )
            : null,
        person: personChanged
            ? (
                contactId: contactId,
                name: typedPerson.isEmpty ? null : typedPerson,
                relationship: typedPerson.isEmpty ? null : relationship,
              )
            : null,
        date: dayChanged ? noonUtcOf(day) : null,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final catalog =
        ref.watch(taxonomyCatalogProvider).value ?? const <TaxonomyPurpose>[];
    final contacts =
        ref.watch(contactsProvider).value ?? const <ContactSummary>[];
    final options = purposesForType(catalog, widget.item.type).toList();
    final current = _current(options);
    final purpose = _purpose ?? current?.$1;
    final sub = _sub ?? (_purpose == null ? current?.$2 : null);
    final textTheme = Theme.of(context).textTheme;
    final personQuery = _person.text.trim().toLowerCase();
    final visibleContacts =
        (personQuery.isEmpty
                ? contacts
                : contacts.where(
                    (c) =>
                        c.name.toLowerCase().contains(personQuery) ||
                        c.id == _contactId,
                  ))
            .take(8)
            .toList();

    return SmartSpendKeyboardAccessory(
      focusNodes: [_amountFocus, _personFocus],
      doneLabel: l10n.keyboardDone,
      child: SingleChildScrollView(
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
            Text(l10n.reviewFixTitle, style: textTheme.titleLarge),
            const SizedBox(height: SmartSpendSpacing.md),
            TextField(
              key: const ValueKey('review-fix-amount'),
              controller: _amount,
              focusNode: _amountFocus,
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
              ),
              onChanged: (_) {
                if (_error != null) setState(() => _error = null);
              },
              decoration: InputDecoration(
                labelText: l10n.reviewFixAmount,
                errorText: _error,
              ),
            ),
            if (options.isNotEmpty) ...[
              const SizedBox(height: SmartSpendSpacing.md),
              Text(l10n.reviewFixCategory, style: textTheme.titleSmall),
              const SizedBox(height: SmartSpendSpacing.xs),
              Wrap(
                spacing: SmartSpendSpacing.xs,
                runSpacing: SmartSpendSpacing.xs,
                children: [
                  for (final option in options)
                    ChoiceChip(
                      label: Text(context.categoryText(option.name)),
                      selected: option.id == purpose?.id,
                      onSelected: (_) => setState(() {
                        _purpose = option;
                        _sub = option.id == current?.$1.id
                            ? current?.$2
                            : option.defaultSub;
                      }),
                    ),
                ],
              ),
              if (purpose != null && purpose.subs.length > 1) ...[
                const SizedBox(height: SmartSpendSpacing.md),
                Text(l10n.reviewFixSub, style: textTheme.titleSmall),
                const SizedBox(height: SmartSpendSpacing.xs),
                Wrap(
                  spacing: SmartSpendSpacing.xs,
                  runSpacing: SmartSpendSpacing.xs,
                  children: [
                    for (final option in purpose.subs)
                      ChoiceChip(
                        label: Text(
                          context.subCategoryText(purpose.name, option.name),
                        ),
                        selected: option.id == sub?.id,
                        onSelected: (_) => setState(() {
                          _purpose = purpose;
                          _sub = option;
                        }),
                      ),
                  ],
                ),
              ],
            ],
            const SizedBox(height: SmartSpendSpacing.md),
            Text(l10n.editPersonLabel, style: textTheme.titleSmall),
            const SizedBox(height: SmartSpendSpacing.xs),
            TextField(
              key: const ValueKey('review-fix-person'),
              controller: _person,
              focusNode: _personFocus,
              maxLength: 60,
              onChanged: (value) => setState(() {
                _contactId = null;
                if (value.trim() != (widget.item.personName ?? '').trim()) {
                  _personRelationship = null;
                }
              }),
              decoration: InputDecoration(
                hintText: l10n.reviewFixPersonHint,
                counterText: '',
                suffixIcon: _person.text.trim().isNotEmpty
                    ? IconButton(
                        icon: const Icon(Icons.clear_rounded),
                        onPressed: () => setState(() {
                          _person.clear();
                          _contactId = null;
                          _personRelationship = null;
                        }),
                      )
                    : null,
              ),
            ),
            if (visibleContacts.isNotEmpty) ...[
              const SizedBox(height: SmartSpendSpacing.xs),
              Wrap(
                spacing: SmartSpendSpacing.xs,
                runSpacing: SmartSpendSpacing.xs,
                children: [
                  for (final contact in visibleContacts)
                    ChoiceChip(
                      label: Text(inlineName(contact.name)),
                      selected: _contactId == contact.id,
                      onSelected: (selected) => setState(() {
                        if (selected) {
                          _contactId = contact.id;
                          _person.text = contact.name;
                          _personRelationship = contact.relation;
                        } else {
                          _contactId = null;
                          _person.clear();
                          _personRelationship = null;
                        }
                      }),
                    ),
                ],
              ),
            ],
            const SizedBox(height: SmartSpendSpacing.md),
            Text(l10n.reviewFixDate, style: textTheme.titleSmall),
            const SizedBox(height: SmartSpendSpacing.xs),
            SmartSpendButton(
              key: const ValueKey('review-fix-date'),
              icon: Icons.calendar_today_rounded,
              variant: ButtonVariant.secondary,
              label: _day == null
                  ? l10n.reviewDateAtSave
                  : DateWords.of(context).date(_day!),
              onPressed: _pickDay,
            ),
            const SizedBox(height: SmartSpendSpacing.lg),
            SmartSpendButton(
              label: l10n.reviewFixDone,
              onPressed: () => _done(options, contacts),
            ),
          ],
        ),
      ),
    );
  }
}

/// [day] as an ISO timestamp: the real current instant when [day] is today in Cairo, or noon UTC for another day so it
/// stays on the same calendar day in Cairo.
String noonUtcOf(DateTime day) {
  final now = clock.now();
  final cairoToday = cairoNowDate(now);
  if (day.year == cairoToday.year &&
      day.month == cairoToday.month &&
      day.day == cairoToday.day) {
    return now.toUtc().toIso8601String();
  }
  return '${day.year.toString().padLeft(4, '0')}-${day.month.toString().padLeft(2, '0')}-${day.day.toString().padLeft(2, '0')}T12:00:00.000Z';
}

String _reviewReason(AppLocalizations l10n, String reason) => switch (reason) {
  'amount_missing' ||
  'amount_not_in_text' ||
  'amount_outside_quote' ||
  'amount_has_non_money_role' ||
  'amount_derived' ||
  'amount_out_of_range' ||
  'number_unaccounted' ||
  'number_role_unverified' ||
  'total_mismatch' ||
  'model_doubt:amount' ||
  'model_doubt:split' ||
  'bought_on_instalments' => l10n.reviewReasonAmount,
  'dated' ||
  'date_invalid' ||
  'date_unverified' ||
  'model_doubt:date' => l10n.reviewReasonDate,
  'flow_impossible' ||
  'model_doubt:flow' ||
  'own_money_direction' => l10n.reviewReasonDirection,
  'taxonomy_invalid' ||
  'sub_repaired' ||
  'kind_category_mismatch' ||
  'model_doubt:category' ||
  'model_doubt:purpose' ||
  'model_doubt:kind' ||
  'relative_transfer' => l10n.reviewReasonCategory,
  'person_needed' || 'model_doubt:person' => l10n.reviewReasonPerson,
  'commitment_unknown' ||
  'model_doubt:commitment' => l10n.reviewReasonCommitment,
  'wallet_unknown' => l10n.reviewReasonWallet,
  'duplicate_event' => l10n.reviewReasonDuplicate,
  'quote_not_in_text' ||
  'local_negation_disagrees' ||
  'ignored_quote_unverified' ||
  'events_dropped' ||
  'action_unaccounted' ||
  'many_events' => l10n.reviewReasonTransactions,
  'large_first_time' => l10n.reviewReasonLarge,
  'auto_save_off' => l10n.reviewReasonAutoOff,
  'context_incomplete' => l10n.reviewReasonContext,
  _ => l10n.reviewReasonGeneral,
};

/// What to say above a question that stands after [result], or null when the answer was taken.
String? _noteOnAnswer(ClarificationResult result, AppLocalizations l10n) =>
    result.noEntryInAnswer
    ? result.answerQuestion ?? l10n.clarifyAnswerNoEntry
    : null;

class _ClarifySheet extends StatefulWidget {
  const _ClarifySheet({
    required this.question,
    required this.answerLabel,
    required this.sendLabel,
    required this.laterLabel,
    required this.dismissLabel,
    this.originalText,
    this.askAbout,
    this.named,
    this.reviewItems = const [],
    this.answerNote,
  });

  final String question;
  final String? originalText;
  final String? askAbout;
  final String answerLabel;
  final String sendLabel;
  final String laterLabel;
  final String dismissLabel;

  /// A commitment the sentence names, offered as one tap.
  final SentenceCommitment? named;

  /// The entries the question asks to confirm: shown with a button that saves them.
  final List<ParsedItem> reviewItems;

  /// What kept the last answer from being an entry; the same question is asked again.
  final String? answerNote;

  @override
  State<_ClarifySheet> createState() => _ClarifySheetState();
}

class _ClarifySheetState extends State<_ClarifySheet> {
  final _answer = TextEditingController();
  final _answerFocus = FocusNode();

  @override
  void dispose() {
    _answer.dispose();
    _answerFocus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final review = widget.reviewItems.isNotEmpty;
    final numeric = !review && widget.askAbout == 'amount';
    final contextLine = widget.originalText?.trim();
    final hasContext = contextLine != null && contextLine.isNotEmpty;

    final body = Padding(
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
          if (hasContext) ...[
            Container(
              padding: const EdgeInsets.symmetric(
                horizontal: SmartSpendSpacing.md,
                vertical: SmartSpendSpacing.sm,
              ),
              decoration: BoxDecoration(
                color: colors.surfaceRaised,
                borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                border: Border.all(color: colors.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    l10n.clarifyOriginalLabel,
                    style: textTheme.labelSmall?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.xs),
                  Text(
                    '«${inlineName(contextLine)}»',
                    style: textTheme.bodyMedium,
                  ),
                ],
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
          ],
          Text(
            review ? l10n.reviewTitle : widget.question,
            style: textTheme.titleLarge,
          ),
          if (review) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            for (final item in widget.reviewItems) _ReviewRow(item: item),
          ],
          if (widget.answerNote case final String note) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            InlineMessage(note, tone: MessageTone.warning),
          ],
          if (review) ...[
            const SizedBox(height: SmartSpendSpacing.md),
            SmartSpendButton(
              key: const ValueKey('clarify-agree'),
              label: l10n.reviewSave,
              onPressed: () =>
                  Navigator.pop(context, ClarificationResult.agree),
            ),
          ],
          const SizedBox(height: SmartSpendSpacing.lg),
          if (widget.named case final SentenceCommitment named) ...[
            SmartSpendButton(
              key: const ValueKey('pay-named-commitment'),
              icon: Icons.check_rounded,
              variant: ButtonVariant.secondary,
              label: named.amount == null
                  ? l10n.cmPayNamed(named.title)
                  : l10n.cmPayNamedAmount(
                      named.title,
                      moneyText(context, named.amount!),
                    ),
              onPressed: () => Navigator.pop(context, named),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
          ],
          TextField(
            controller: _answer,
            focusNode: _answerFocus,
            autofocus: !review,
            maxLength: 200,
            keyboardType: numeric
                ? const TextInputType.numberWithOptions(decimal: true)
                : TextInputType.text,
            textInputAction: TextInputAction.send,
            onSubmitted: (value) => Navigator.pop(context, value),
            decoration: InputDecoration(
              labelText: review ? l10n.clarifyCorrectLabel : widget.answerLabel,
              hintText: numeric ? l10n.clarifyAmountHint : null,
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            label: widget.sendLabel,
            variant: review ? ButtonVariant.secondary : ButtonVariant.primary,
            onPressed: () => Navigator.pop(context, _answer.text),
          ),
          const SizedBox(height: SmartSpendSpacing.xs),
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            spacing: SmartSpendSpacing.sm,
            runSpacing: SmartSpendSpacing.xs,
            children: [
              SmartSpendButton(
                key: const ValueKey('clarify-later'),
                label: widget.laterLabel,
                variant: ButtonVariant.quiet,
                expand: false,
                onPressed: () => Navigator.pop(context),
              ),
              SmartSpendButton(
                key: const ValueKey('clarify-dismiss'),
                label: widget.dismissLabel,
                variant: ButtonVariant.quiet,
                expand: false,
                onPressed: () => Navigator.pop(context, _dismissClarifyChoice),
              ),
            ],
          ),
        ],
      ),
    );

    return numeric
        ? SmartSpendKeyboardAccessory(
            focusNodes: [_answerFocus],
            doneLabel: l10n.keyboardDone,
            child: body,
          )
        : body;
  }
}
