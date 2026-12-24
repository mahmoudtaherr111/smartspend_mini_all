import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../../routing/notice_messenger.dart';
import 'ledger_models.dart';
import 'offline/ledger_store.dart';
import 'offline/outbox.dart';
import 'offline/removals.dart';

/// Deletes [entry] with an undo, from any screen: it leaves every list at once and [RemovalQueue] tells the server.
void deleteEntryWithUndo(BuildContext context, LedgerEntry entry) {
  final l10n = AppLocalizations.of(context);
  unawaited(SmartSpendHaptics.impact());
  _removeWithUndo(
    context,
    removal: (kind: RemovalKind.entry, id: entry.id),
    message: l10n.entryDeleted,
    refused: l10n.deleteFailed,
  );
}

/// Dismisses a question the server keeps, with an undo.
void dismissClarificationWithUndo(
  BuildContext context,
  PendingClarification item,
) {
  final l10n = AppLocalizations.of(context);
  unawaited(SmartSpendHaptics.selection());
  _removeWithUndo(
    context,
    removal: (kind: RemovalKind.question, id: item.id),
    message: l10n.pendingQuestionDismissed,
    refused: l10n.pendingQuestionsFailed,
  );
}

/// Takes [item] out of the outbox with an undo. It leaves the outbox at once, so nothing sends it while the notice
/// shows, and the undo puts it back, a voice note with its audio. A question the server keeps for it is dismissed too, so it cannot come back from
/// `expense.getPendingClarifications`.
void dismissOutboxWithUndo(BuildContext context, OutboxItem item) {
  final l10n = AppLocalizations.of(context);
  final outbox = ProviderScope.containerOf(
    context,
    listen: false,
  ).read(outboxProvider.notifier);
  final clarificationId = item.parse?.clarificationId;
  unawaited(SmartSpendHaptics.selection());
  unawaited(outbox.discard(item, keepAudio: true));
  _removeWithUndo(
    context,
    removal: clarificationId == null
        ? null
        : (kind: RemovalKind.question, id: clarificationId),
    message: clarificationId == null
        ? l10n.outboxDismissedNotice
        : l10n.pendingQuestionDismissed,
    refused: l10n.pendingQuestionsFailed,
    onUndo: () => unawaited(outbox.restore(item)),
    onGone: () => unawaited(outbox.forgetAudio(item)),
  );
}

void _removeWithUndo(
  BuildContext context, {
  required Removal? removal,
  required String message,
  required String refused,
  VoidCallback? onUndo,
  VoidCallback? onGone,
}) {
  final l10n = AppLocalizations.of(context);
  final container = ProviderScope.containerOf(context, listen: false);
  final queue = container.read(removalQueueProvider.notifier);
  // The screen that asked may close with the row it showed: the notice and what follows it live above every screen.
  final app = Navigator.of(context, rootNavigator: true);
  final ticket = removal == null
      ? null
      // The notice ends the time to undo; the queue ends it too when the notice is not on a screen that counts.
      : queue.add(
          removal,
          undoFor: undoNoticeTime(context) + const Duration(seconds: 2),
        );

  // After the frame that closes the screen, so the notice goes where the person now is.
  WidgetsBinding.instance
    ..addPostFrameCallback((_) {
      if (!app.mounted) {
        onGone?.call();
        return;
      }
      var undone = false;
      final notice = showSmartSpendNotice(
        app.context,
        message,
        undoLabel: l10n.undo,
        messenger: visibleRecordMessenger(container),
        onUndo: () {
          undone = true;
          if (removal != null) queue.undo(removal);
          onUndo?.call();
        },
      );
      if (onGone != null) {
        unawaited(
          notice.closed.then((_) {
            if (!undone) onGone();
          }),
        );
      }
      if (removal == null || ticket == null) return;
      var open = true;
      unawaited(
        notice.closed.then((reason) {
          open = false;
          // An undo already took the removal out of the queue.
          queue.endUndo(removal);
        }),
      );
      unawaited(
        ticket.undoOver.then((_) {
          if (open) notice.close();
        }),
      );
      unawaited(
        ticket.outcome.then((done) {
          if (done || !app.mounted) return;
          unawaited(SmartSpendHaptics.error());
          showSmartSpendNotice(
            app.context,
            refused,
            messenger: visibleRecordMessenger(container),
          );
        }),
      );
    })
    ..ensureVisualUpdate();
}
