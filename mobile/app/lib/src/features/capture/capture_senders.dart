import 'package:bank_capture/bank_capture.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';

/// The person's word on who is a bank. A message from a sender the phone does not know stays on the phone
/// until it is answered here: "yes" sends what waits and what comes, "no" deletes it and keeps no more.
class CaptureSenders extends ConsumerStatefulWidget {
  const CaptureSenders({super.key, required this.status});

  final CaptureStatus status;

  @override
  ConsumerState<CaptureSenders> createState() => _CaptureSendersState();
}

/// The same question at the top of the bank messages page while a sender waits for it: the notification and the More
/// tab's row that say so open that page.
class CaptureNewSenders extends ConsumerWidget {
  const CaptureNewSenders({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final status = ref.watch(captureStatusProvider).value;
    if (status?.newSenders?.isEmpty ?? true) return const SizedBox.shrink();
    return Card(
      margin: const EdgeInsets.only(bottom: SmartSpendSpacing.md),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(
          SmartSpendSpacing.lg,
          0,
          SmartSpendSpacing.lg,
          SmartSpendSpacing.lg,
        ),
        child: CaptureSenders(status: status!),
      ),
    );
  }
}

class _CaptureSendersState extends ConsumerState<CaptureSenders> {
  bool _busy = false;

  Future<void> _decide(String name, {required bool send}) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    try {
      await ref.read(bankCaptureProvider).decideSender(name, send: send);
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.captureSettingsFailed);
    } finally {
      ref.invalidate(captureStatusProvider);
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final muted = textTheme.bodySmall?.copyWith(
      color: context.smartSpendColors.mutedForeground,
    );
    final fresh = widget.status.newSenders ?? const <CaptureSender>[];
    final picked = widget.status.pickedSenders ?? const <String>[];
    final refused = widget.status.refusedSenders ?? const <String>[];
    if (fresh.isEmpty && picked.isEmpty && refused.isEmpty) {
      return const SizedBox.shrink();
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (fresh.isNotEmpty) ...[
          const SizedBox(height: SmartSpendSpacing.md),
          Text(l10n.captureNewSendersTitle, style: textTheme.titleSmall),
          Text(l10n.captureNewSendersBody, style: muted),
          for (final sender in fresh)
            Padding(
              padding: const EdgeInsets.only(top: SmartSpendSpacing.sm),
              child: Wrap(
                alignment: WrapAlignment.spaceBetween,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text(inlineName(sender.name), style: textTheme.bodyLarge),
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      TextButton(
                        onPressed: _busy
                            ? null
                            : () => _decide(sender.name, send: true),
                        child: Text(l10n.captureNewSenderYes),
                      ),
                      TextButton(
                        onPressed: _busy
                            ? null
                            : () => _decide(sender.name, send: false),
                        child: Text(l10n.captureNewSenderNo),
                      ),
                    ],
                  ),
                ],
              ),
            ),
        ],
        for (final (names, title, body, action, send) in [
          (
            picked,
            l10n.capturePickedSendersTitle,
            l10n.capturePickedSendersBody,
            l10n.capturePickedSenderRemove,
            false,
          ),
          (
            refused,
            l10n.captureRefusedSendersTitle,
            l10n.captureRefusedSendersBody,
            l10n.captureNewSenderYes,
            true,
          ),
        ])
          if (names.isNotEmpty) ...[
            const SizedBox(height: SmartSpendSpacing.md),
            Text(title, style: textTheme.titleSmall),
            Text(body, style: muted),
            for (final name in names)
              Row(
                children: [
                  Expanded(
                    child: Text(inlineName(name), style: textTheme.bodyLarge),
                  ),
                  TextButton(
                    onPressed: _busy ? null : () => _decide(name, send: send),
                    child: Text(action),
                  ),
                ],
              ),
          ],
      ],
    );
  }
}
