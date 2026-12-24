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
          if (!context.mounted) return;
          if (!await _confirmNotAlreadySaved(context, ref, item)) return;
          await ref.read(outboxProvider.notifier).discard(item);
          if (!item.isVoice && context.mounted) {
            ref.read(composerDraftProvider.notifier).put(item.text);
          }
        }
        return;
      }
      if (item.state == OutboxState.sending) return;
      await showSmartSpendSheet<void>(
        context: context,
        scrollable: true,
        builder: (sheetContext) =>
            _OutboxActions(item: item, hostContext: context),
      );
  }
}

/// Verifies with the server before editing or removing an outbox item whose save reply was lost.
/// Returns true only when it is confirmed not saved on the server; otherwise announces what happened and returns false.
Future<bool> _confirmNotAlreadySaved(
  BuildContext context,
  WidgetRef ref,
  OutboxItem item,
) async {
  if (!item.hasUncertainSave) return true;
  final found = await ref
      .read(outboxProvider.notifier)
      .resolveUncertainSave(item);
  if (!context.mounted) return false;
  if (found == null) {
    showSmartSpendNotice(
      context,
      AppLocalizations.of(context).monWeCouldnTSaveIt,
    );
    return false;
  }
  if (found.isNotEmpty) {
    announceSaved(
      context,
      ref,
      [
        for (final entry in found)
          ParsedItem(
            amount: entry.amount.abs(),
            type: entry.type,
            category: entry.category,
            subCategory: entry.subCategory,
            description: entry.description,
            purposeLabels: entry.purposeLabels,
          ),
      ],
      [for (final entry in found) entry.id],
      automatic: true,
    );
    return false;
  }
  return true;
}

void _dismissEntry(BuildContext context, WidgetRef ref, _PendingEntry entry) {
  switch (entry) {
    case _OutboxEntry(:final item):
      if (item.hasUncertainSave) {
        unawaited(() async {
          if (!await _confirmNotAlreadySaved(context, ref, item)) return;
          if (context.mounted) dismissOutboxWithUndo(context, item);
        }());
        return;
      }
      dismissOutboxWithUndo(context, item);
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
      child: _PendingSummaryCard(entries: entries, hostContext: context),
    );
  }
}

class _PendingSummaryCard extends ConsumerWidget {
  const _PendingSummaryCard({required this.entries, required this.hostContext});

  final List<_PendingEntry> entries;
  final BuildContext hostContext;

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
              builder: (_) => _PendingTraySheet(hostContext: hostContext),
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
  const _PendingTraySheet({required this.hostContext});

  final BuildContext hostContext;

  Future<void> _clearAll(
    BuildContext sheetContext,
    WidgetRef ref,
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
    final api = ref.read(ledgerApiProvider);
    final outbox = ref.read(outboxProvider.notifier);
    final clarificationIds = <int>{};
    for (final entry in dismissible) {
      switch (entry) {
        case _OutboxEntry(:final item):
          if (item.parse?.clarificationId case final int id) {
            clarificationIds.add(id);
          }
          await outbox.discard(item);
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
    ref.invalidate(pendingClarificationsProvider);
    if (sheetContext.mounted) Navigator.pop(sheetContext);
    if (hostContext.mounted) {
      unawaited(SmartSpendHaptics.selection());
      showSmartSpendNotice(
        hostContext,
        l10n.pendingTrayClearedNotice,
        messenger: ref.read(recordMessengerKeyProvider).currentState,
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
        unawaited(_openEntry(hostContext, ref, entry));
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
                  onPressed: () =>
                      unawaited(_clearAll(context, ref, dismissible)),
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
                    onDismiss: () => _dismissEntry(hostContext, ref, entry),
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
                        : () => _dismissEntry(hostContext, ref, entry),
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
        rawTitle = item.question.trim().isNotEmpty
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
            item.message ?? l10n.outboxFailed,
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
        rawTitle = showQuestionAsTitle ? specificQuestion : item.text;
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
  const _OutboxActions({required this.item, required this.hostContext});

  final OutboxItem item;
  final BuildContext hostContext;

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
          if (item.message case final String message) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            InlineMessage(message),
          ],
          const SizedBox(height: SmartSpendSpacing.lg),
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
                unawaited(() async {
                  if (hostContext.mounted &&
                      !await _confirmNotAlreadySaved(hostContext, ref, item)) {
                    return;
                  }
                  await outbox.discard(item);
                  ref.read(composerDraftProvider.notifier).put(item.text);
                }());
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
                unawaited(() async {
                  if (!await _confirmNotAlreadySaved(hostContext, ref, item)) {
                    return;
                  }
                  if (hostContext.mounted) {
                    dismissOutboxWithUndo(hostContext, item);
                  }
                }());
              }
            },
          ),
        ],
      ),
    );
  }
}
