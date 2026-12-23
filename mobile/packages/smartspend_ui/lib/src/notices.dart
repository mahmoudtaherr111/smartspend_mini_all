import 'package:flutter/material.dart';

import 'theme.dart';
import 'tokens.dart';

/// How long an undo is offered: long enough to read the notice and reach the button, and longer for someone who
/// moves through the screen with a screen reader or a switch.
Duration undoNoticeTime(BuildContext context) =>
    MediaQuery.accessibleNavigationOf(context)
    ? const Duration(seconds: 30)
    : const Duration(seconds: 8);

/// Shows a short notice at the bottom of the screen. With [undoLabel] and [onUndo] it offers to take the action
/// back, which is how reversible actions are confirmed (rule 7.5 of docs/guides/mobile-design.md); a notice with an
/// undo stays for [undoNoticeTime] and then leaves on its own, or earlier when it is used, closed or replaced.
///
/// [messenger] shows it on a given messenger instead of the nearest one above [context]: a screen with its own notice
/// area (the record tab) is reached this way from code above it. A messenger's own key gives a context above the
/// messenger, so `ScaffoldMessenger.of` on it would find the outer one.
///
/// With [actionLabel] and [onAction] (and no undo) the notice leads somewhere: a tap on the notice or on its action
/// opens it, and it leaves on its own after six seconds.
ScaffoldFeatureController<SnackBar, SnackBarClosedReason> showSmartSpendNotice(
  BuildContext context,
  String message, {
  String? undoLabel,
  VoidCallback? onUndo,
  String? actionLabel,
  VoidCallback? onAction,
  ScaffoldMessengerState? messenger,
}) {
  final colors = context.smartSpendColors;
  final target = (messenger ?? ScaffoldMessenger.of(context))
    ..hideCurrentSnackBar();
  final canUndo = undoLabel != null && onUndo != null;
  final leads = !canUndo && actionLabel != null && onAction != null;
  final text = Text(
    message,
    style: Theme.of(context).textTheme.bodyMedium
        ?.copyWith(color: colors.foreground),
  );
  return target.showSnackBar(
    SnackBar(
      content: leads
          ? GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () {
                target.hideCurrentSnackBar();
                onAction();
              },
              child: text,
            )
          : text,
      backgroundColor: colors.surfaceRaised,
      behavior: SnackBarBehavior.floating,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
        side: BorderSide(color: colors.border),
      ),
      duration: canUndo
          ? undoNoticeTime(context)
          : leads
          ? const Duration(seconds: 6)
          : const Duration(seconds: 4),
      // Without this a snack bar with an action never leaves.
      persist: false,
      showCloseIcon: canUndo,
      closeIconColor: colors.mutedForeground,
      action: canUndo
          ? SnackBarAction(
              label: undoLabel,
              textColor: colors.accent,
              onPressed: onUndo,
            )
          : leads
          ? SnackBarAction(
              label: actionLabel,
              textColor: colors.accent,
              onPressed: onAction,
            )
          : null,
    ),
  );
}
