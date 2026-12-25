import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import 'ledger_models.dart';
import 'ledger_providers.dart';
import 'offline/ledger_store.dart';
import 'offline/outbox.dart';
import 'offline/removals.dart';
import 'record_flow.dart';
import 'removal_notice.dart';

/// Unified pending entry shown on the Record tab: either a local outbox item or a server-only
/// pending clarification (e.g. from partial booking, another device, or an earlier session).
sealed class _PendingEntry {
  const _PendingEntry();

  bool get needsYou;
  bool get isSending => false;
  String get keyId;
}

final class _OutboxEntry extends _PendingEntry {
  const _OutboxEntry(this.item);
  final OutboxItem item;

  @override
  bool get needsYou => item.state == OutboxState.needsYou;

  @override
  bool get isSending => item.state == OutboxState.sending;

  @override
  String get keyId => 'outbox-${item.id}';
}

final class _ServerClarificationEntry extends _PendingEntry {
  const _ServerClarificationEntry(this.item);
  final PendingClarification item;

  @override
  bool get needsYou => true;

  @override
  String get keyId => 'clarification-${item.id}';
}

List<_PendingEntry> _collectPendingEntries(WidgetRef ref) {
  final outboxItems = ref.watch(outboxProvider).value?.items ?? const [];
  final hiddenClarifications = ref.watch(hiddenClarificationIdsProvider);
  final clarifications =
      ref.watch(pendingClarificationsProvider).value ?? const [];

  final visibleOutbox = [
    for (final item in outboxItems.reversed)
      if (!hiddenClarifications.contains(item.parse?.clarificationId)) item,
  ];

  final outboxClarificationIds = <int>{
    for (final item in outboxItems)
      if (item.parse?.clarificationId case final int id) id,
  };

  final visibleServer = [
    for (final item in clarifications)
      if (!hiddenClarifications.contains(item.id) &&
          !outboxClarificationIds.contains(item.id))
        item,
  ];

  return [
    for (final item in visibleOutbox) _OutboxEntry(item),
    for (final item in visibleServer) _ServerClarificationEntry(item),
  ];
}

Future<void> _openEntry(
  BuildContext context,
  WidgetRef ref,
  _PendingEntry entry,
) async {
  switch (entry) {
    case _ServerClarificationEntry(:final item):
      await answerPartialQuestion(context, ref, item);
    case _OutboxEntry(:final item):
      final parse = item.parse;
      if (item.state == OutboxState.needsYou && parse != null) {
        if (parse.decision == ParseDecision.clarify) {
          await answerAndSave(context, ref, item);
          return;
        }
        final saved = await reviewAndSave(context, ref, item);
        if (saved == false) {
          if (context.mounted) await _editSentence(context, ref, item);
        }
        return;
      }
      if (item.state == OutboxState.sending) return;
      await showSmartSpendSheet<void>(
        context: context,
        scrollable: true,
        builder: (sheetContext) =>
            _OutboxActions(item: item, hostContext: context, hostRef: ref),
      );
  }
}

/// Takes [item] out of the outbox for the person to edit or delete, or says why it stays or that it was saved after
/// all, and returns null. [context] and [ref] are the Record tab's: the sheet the person tapped in closes meanwhile.
Future<OutboxItem?> _takeBack(
  BuildContext context,
  WidgetRef ref,
  OutboxItem item,
) async {
  final result = await ref.read(outboxProvider.notifier).takeBack(item);
  switch (result) {
    case TakenBack(:final item):
      return item;
    case TakeBackSaved(:final entries):
      if (context.mounted) _announceFound(context, ref, entries);
    case TakeBackUnknown():
      if (context.mounted) {
        showSmartSpendNotice(
          context,
          AppLocalizations.of(context).outboxCheckFirst,
        );
      }
  }
  return null;
}

void _announceFound(
  BuildContext context,
  WidgetRef ref,
  List<LedgerEntry> entries,
) {
  if (entries.isEmpty) return;
  announceSaved(
    context,
    ref,
    [for (final entry in entries) savedItemOf(entry)],
    [for (final entry in entries) entry.id],
    automatic: true,
  );
}

/// Takes [item] back and puts its sentence in the composer.
Future<void> _editSentence(
  BuildContext context,
  WidgetRef ref,
  OutboxItem item,
) async {
  final draft = ref.read(composerDraftProvider.notifier);
  final outbox = ref.read(outboxProvider.notifier);
  final taken = await _takeBack(context, ref, item);
  if (taken == null) return;
  if (taken.isVoice) {
    await outbox.forgetAudio(taken);
  } else {
    draft.put(taken.text);
  }
}

Future<void> _deleteItem(
  BuildContext context,
  WidgetRef ref,
  OutboxItem item,
) async {
  if (!item.hasUncertainSave) {
    dismissOutboxWithUndo(context, item);
    return;
  }
  final taken = await _takeBack(context, ref, item);
  if (taken != null && context.mounted) dismissOutboxWithUndo(context, taken);
}

void _dismissEntry(BuildContext context, WidgetRef ref, _PendingEntry entry) {
  switch (entry) {
    case _OutboxEntry(:final item):
      unawaited(_deleteItem(context, ref, item));
    case _ServerClarificationEntry(:final item):
      dismissClarificationWithUndo(context, item);
  }
}

/// Unified, calm pending area on the Record tab (combining the local outbox and server questions):
/// - 0 entries: takes zero space.
/// - 1 entry: renders one compact card with direct tap-to-resolve and one-tap dismiss with undo.
/// - 2+ entries: collapses into a single summary card that opens the organized pending tray sheet,
///   so recent transactions always stay visible above the fold (matching [CaptureNotices]).
class OutboxSection extends ConsumerWidget {
  const OutboxSection({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final entries = _collectPendingEntries(ref);
    if (entries.isEmpty) return const SizedBox.shrink();

    if (entries.length == 1) {
      return Padding(
        padding: const EdgeInsets.only(
          top: SmartSpendSpacing.md,
          bottom: SmartSpendSpacing.sm,
        ),
        child: Card(
          clipBehavior: Clip.antiAlias,
          child: _PendingEntryRow(
            entry: entries.single,
            onTap: () => unawaited(_openEntry(context, ref, entries.single)),
            onDismiss: entries.single.isSending
                ? null
                : () => _dismissEntry(context, ref, entries.single),
          ),
        ),
      );
    }

    return Padding(
      padding: const EdgeInsets.only(
        top: SmartSpendSpacing.md,
        bottom: SmartSpendSpacing.sm,
      ),
      child: _PendingSummaryCard(
        entries: entries,
        hostContext: context,
        hostRef: ref,
      ),
    );
  }
}

class _PendingSummaryCard extends ConsumerWidget {
  const _PendingSummaryCard({
    required this.entries,
    required this.hostContext,
    required this.hostRef,
  });

  final List<_PendingEntry> entries;
  final BuildContext hostContext;
  final WidgetRef hostRef;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    final needsYouCount = entries.where((e) => e.needsYou).length;
    final waitingCount = entries.length - needsYouCount;
    final hasFailure = entries.any(
      (e) => e is _OutboxEntry && e.item.state == OutboxState.failed,
    );
    final tint = needsYouCount > 0
        ? colors.ai
        : (hasFailure ? colors.danger : colors.warning);
    final icon = needsYouCount > 0
        ? Icons.help_outline_rounded
        : (hasFailure ? Icons.error_outline_rounded : Icons.schedule_rounded);

    final parts = <String>[
      if (needsYouCount > 0) l10n.pendingTrayNeedsReplyCount(needsYouCount),
      if (waitingCount > 0) l10n.pendingTrayWaitingCount(waitingCount),
    ];

    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        key: const ValueKey('pending-tray-summary'),
        onTap: () {
          unawaited(SmartSpendHaptics.selection());
          unawaited(
            showSmartSpendSheet<void>(
              context: hostContext,
              scrollable: true,
              builder: (_) =>
                  _PendingTraySheet(hostContext: hostContext, hostRef: hostRef),
            ),
          );
        },
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 60),
          child: Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: SmartSpendSpacing.md,
              vertical: SmartSpendSpacing.sm,
            ),
            child: Row(
              children: [
                Container(
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(
                    color: tint.withValues(alpha: 0.14),
                    borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
                  ),
                  child: Icon(icon, color: tint, size: 20),
                ),
                const SizedBox(width: SmartSpendSpacing.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        l10n.pendingTrayCount(entries.length),
                        style: textTheme.titleSmall,
                      ),
                      if (parts.isNotEmpty)
                        Text(
                          parts.join(' · '),
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                    ],
                  ),
                ),
                const SizedBox(width: SmartSpendSpacing.sm),
                Icon(
                  Icons.chevron_right_rounded,
                  color: colors.mutedForeground,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _PendingTraySheet extends ConsumerWidget {
  const _PendingTraySheet({required this.hostContext, required this.hostRef});

  /// The Record tab's, which outlive this sheet: what is asked of the server ends after it has closed.
  final BuildContext hostContext;
  final WidgetRef hostRef;

  Future<void> _clearAll(
    BuildContext sheetContext,
    List<_PendingEntry> dismissible,
  ) async {
    final l10n = AppLocalizations.of(sheetContext);
    final confirmed = await showSmartSpendSheet<bool>(
      context: sheetContext,
      isDismissible: false,
      builder: (confirmContext) => Padding(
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
              l10n.pendingTrayClearAllTitle,
              style: Theme.of(confirmContext).textTheme.titleLarge,
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            Text(
              l10n.pendingTrayClearAllBody,
              style: Theme.of(confirmContext).textTheme.bodyMedium?.copyWith(
                color: confirmContext.smartSpendColors.mutedForeground,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.lg),
            SmartSpendButton(
              key: const ValueKey('pending-clear-all-confirm'),
              label: l10n.pendingTrayClearAll,
              variant: ButtonVariant.destructive,
              onPressed: () => Navigator.pop(confirmContext, true),
            ),
            const SizedBox(height: SmartSpendSpacing.xs),
            SmartSpendButton(
              label: l10n.monCancel,
              variant: ButtonVariant.quiet,
              onPressed: () => Navigator.pop(confirmContext, false),
            ),
          ],
        ),
      ),
    );
    if (confirmed != true || !sheetContext.mounted) return;
    final api = hostRef.read(ledgerApiProvider);
    final outbox = hostRef.read(outboxProvider.notifier);
    final container = ProviderScope.containerOf(sheetContext, listen: false);
    final clarificationIds = <int>{};
    final alreadySaved = <LedgerEntry>[];
    var unchecked = false;
    for (final entry in dismissible) {
      switch (entry) {
        case _OutboxEntry(:final item):
          switch (await outbox.takeBack(item)) {
            case TakenBack(item: final taken):
              if (taken.parse?.clarificationId case final int id) {
                clarificationIds.add(id);
              }
              await outbox.forgetAudio(taken);
            case TakeBackSaved(:final entries):
              alreadySaved.addAll(entries);
            case TakeBackUnknown():
              unchecked = true;
          }
        case _ServerClarificationEntry(:final item):
          clarificationIds.add(item.id);
      }
    }
    for (final id in clarificationIds) {
      try {
        await api.dismissClarification(id);
      } on ApiException catch (error) {
        if (error.code != 'NOT_FOUND') {
          // Keep clearing the remaining items; the list refresh shows anything still open.
        }
      } on Object {
        // Offline or transient failure: server list refresh will reflect true state.
      }
    }
    container.invalidate(pendingClarificationsProvider);
    // An emptied tray closes itself.
    if (sheetContext.mounted && ModalRoute.isCurrentOf(sheetContext) == true) {
      Navigator.pop(sheetContext);
    }
    if (!hostContext.mounted) return;
    if (alreadySaved.isNotEmpty) {
      _announceFound(hostContext, hostRef, alreadySaved);
    } else {
      unawaited(SmartSpendHaptics.selection());
      showSmartSpendNotice(
        hostContext,
        unchecked ? l10n.outboxCheckFirst : l10n.pendingTrayClearedNotice,
        messenger: container.read(recordMessengerKeyProvider).currentState,
      );
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final entries = _collectPendingEntries(ref);
    if (entries.isEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (context.mounted && Navigator.canPop(context)) {
          Navigator.pop(context);
        }
      });
      return const SizedBox.shrink();
    }

    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final needsYou = [
      for (final entry in entries)
        if (entry.needsYou) entry,
    ];
    final waiting = [
      for (final entry in entries)
        if (!entry.needsYou) entry,
    ];
    final dismissible = [
      for (final entry in entries)
        if (!entry.isSending) entry,
    ];

    void openAndClose(_PendingEntry entry) {
      Navigator.pop(context);
      if (hostContext.mounted) {
        unawaited(_openEntry(hostContext, hostRef, entry));
      }
    }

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
          Row(
            children: [
              Expanded(
                child: Text(l10n.outboxTitle, style: textTheme.titleLarge),
              ),
              if (dismissible.length > 1)
                SmartSpendButton(
                  key: const ValueKey('pending-clear-all'),
                  label: l10n.pendingTrayClearAll,
                  variant: ButtonVariant.quiet,
                  expand: false,
                  onPressed: () => unawaited(_clearAll(context, dismissible)),
                ),
            ],
          ),
          if (needsYou.isNotEmpty)
            GroupedSection(
              title: l10n.pendingTraySectionNeedsYou,
              children: [
                for (final entry in needsYou)
                  _PendingEntryRow(
                    entry: entry,
                    onTap: () => openAndClose(entry),
                    onDismiss: () => _dismissEntry(hostContext, hostRef, entry),
                  ),
              ],
            ),
          if (waiting.isNotEmpty)
            GroupedSection(
              title: l10n.pendingTraySectionWaiting,
              children: [
                for (final entry in waiting)
                  _PendingEntryRow(
                    entry: entry,
                    onTap: entry.isSending ? null : () => openAndClose(entry),
                    onDismiss: entry.isSending
                        ? null
                        : () => _dismissEntry(hostContext, hostRef, entry),
                  ),
              ],
            ),
        ],
      ),
    );
  }
}

class _PendingEntryRow extends StatelessWidget {
  const _PendingEntryRow({
    required this.entry,
    required this.onTap,
    required this.onDismiss,
  });

  final _PendingEntry entry;
  final VoidCallback? onTap;
  final VoidCallback? onDismiss;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final hidden = MoneyPrivacy.hiddenOf(context);
    final large = MediaQuery.textScalerOf(context).scale(10) > 15;

    final IconData icon;
    final Color color;
    final String rawTitle;
    final String status;
    final num? total;
    final Key? rowKey;

    switch (entry) {
      case _ServerClarificationEntry(:final item):
        icon = Icons.help_outline_rounded;
        color = colors.ai;
        rawTitle = item.reviewItems.isNotEmpty
            ? l10n.reviewTitle
            : item.question.trim().isNotEmpty
            ? item.question.trim()
            : l10n.outboxNeedsAnswer;
        final orig = item.originalText.trim();
        status = orig.isNotEmpty
            ? '«${hidden ? maskDigits(orig) : inlineName(orig)}»'
            : l10n.outboxNeedsAnswer;
        total = null;
        rowKey = ValueKey('pending-clarification-${item.id}');
      case _OutboxEntry(:final item):
        final (rowIcon, rowColor, rowStatus) = switch (item.state) {
          OutboxState.queued => (
            Icons.schedule_rounded,
            colors.warning,
            item.message ?? l10n.outboxQueued,
          ),
          OutboxState.sending => (
            Icons.sync_rounded,
            colors.info,
            l10n.outboxSending,
          ),
          OutboxState.needsYou =>
            item.parse?.decision == ParseDecision.clarify
                ? (
                    Icons.help_outline_rounded,
                    colors.ai,
                    l10n.outboxNeedsAnswer,
                  )
                : (
                    Icons.fact_check_outlined,
                    colors.ai,
                    l10n.outboxNeedsReview,
                  ),
          OutboxState.failed => (
            Icons.error_outline_rounded,
            colors.danger,
            item.message ??
                (item.lostAudio ? l10n.outboxVoiceExpired : l10n.outboxFailed),
          ),
        };
        icon = rowIcon;
        color = rowColor;
        // Never show a vague "Voice recording" title when we already have the exact question.
        final specificQuestion = item.parse?.clarificationQuestion?.trim();
        final showQuestionAsTitle =
            item.isVoice &&
            item.state == OutboxState.needsYou &&
            item.parse?.decision == ParseDecision.clarify &&
            specificQuestion != null &&
            specificQuestion.isNotEmpty;
        rawTitle = showQuestionAsTitle
            ? (item.parse!.items.isEmpty ? specificQuestion : l10n.reviewTitle)
            : item.text;
        status = showQuestionAsTitle ? '${item.text} · $rowStatus' : rowStatus;
        final savableTotal = item.parse?.items
            .where((entry) => entry.isSavable)
            .fold<num>(0, (sum, entry) => sum + entry.amount);
        total = savableTotal != null && savableTotal > 0 ? savableTotal : null;
        rowKey = item.parse?.clarificationId != null
            ? ValueKey('pending-clarification-${item.parse!.clarificationId}')
            : ValueKey('outbox-item-${item.id}');
    }

    final displayTitle = hidden ? maskDigits(rawTitle) : rawTitle;

    return InkWell(
      key: rowKey,
      onTap: onTap == null
          ? null
          : () {
              unawaited(SmartSpendHaptics.selection());
              onTap!();
            },
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 60),
        child: Padding(
          padding: const EdgeInsetsDirectional.fromSTEB(
            SmartSpendSpacing.md,
            SmartSpendSpacing.sm,
            SmartSpendSpacing.xs,
            SmartSpendSpacing.sm,
          ),
          child: Row(
            crossAxisAlignment: large
                ? CrossAxisAlignment.start
                : CrossAxisAlignment.center,
            children: [
              Container(
                width: 36,
                height: 36,
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
                ),
                child: Icon(icon, color: color, size: 20),
              ),
              const SizedBox(width: SmartSpendSpacing.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      displayTitle,
                      maxLines: large ? null : 2,
                      overflow: large ? null : TextOverflow.ellipsis,
                      style: textTheme.titleSmall,
                    ),
                    const SizedBox(height: SmartSpendSpacing.xs / 2),
                    Text(
                      status,
                      maxLines: large ? null : 2,
                      overflow: large ? null : TextOverflow.ellipsis,
                      style: textTheme.bodySmall?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                    if (total != null && large) ...[
                      const SizedBox(height: SmartSpendSpacing.xs),
                      AmountText(total, kind: AmountKind.pending),
                    ],
                  ],
                ),
              ),
              if (total != null && !large) ...[
                const SizedBox(width: SmartSpendSpacing.sm),
                AmountText(total, kind: AmountKind.pending),
              ],
              if (onDismiss != null)
                IconButton(
                  key: ValueKey('pending-dismiss-${entry.keyId}'),
                  tooltip: l10n.outboxDismissTooltip,
                  icon: Icon(
                    Icons.close_rounded,
                    color: colors.mutedForeground,
                    size: 20,
                  ),
                  onPressed: onDismiss,
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// What can be done with a sentence still waiting or refused: send it now, edit it in the composer,
/// or delete it. Retries are strictly user-initiated to protect per-request token limits.
class _OutboxActions extends ConsumerWidget {
  const _OutboxActions({
    required this.item,
    required this.hostContext,
    required this.hostRef,
  });

  final OutboxItem item;
  final BuildContext hostContext;
  final WidgetRef hostRef;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final outbox = ref.read(outboxProvider.notifier);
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
          Text(item.text, style: Theme.of(context).textTheme.titleLarge),
          if (item.message ?? (item.lostAudio ? l10n.outboxVoiceExpired : null)
              case final String message) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            InlineMessage(message),
          ],
          const SizedBox(height: SmartSpendSpacing.lg),
          if (!item.lostAudio)
            SmartSpendButton(
              label: l10n.outboxSendNow,
              icon: Icons.send_outlined,
              onPressed: () {
                Navigator.pop(context);
                unawaited(outbox.retry(item));
              },
            ),
          if (!item.isVoice) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            SmartSpendButton(
              label: l10n.outboxEditSentence,
              icon: Icons.edit_outlined,
              variant: ButtonVariant.secondary,
              onPressed: () {
                Navigator.pop(context);
                if (hostContext.mounted) {
                  unawaited(_editSentence(hostContext, hostRef, item));
                }
              },
            ),
          ],
          const SizedBox(height: SmartSpendSpacing.xs),
          SmartSpendButton(
            label: l10n.outboxDelete,
            variant: ButtonVariant.quiet,
            onPressed: () {
              Navigator.pop(context);
              if (hostContext.mounted) {
                unawaited(_deleteItem(hostContext, hostRef, item));
              }
            },
          ),
        ],
      ),
    );
  }
}
