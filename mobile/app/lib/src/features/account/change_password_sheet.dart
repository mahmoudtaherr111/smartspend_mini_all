import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../auth/auth_widgets.dart';
import '../auth/session_controller.dart';
import 'account_providers.dart';
import 'google_link_sheet.dart';

/// A signed-in phone account's new password: the current one first, and every other device is signed out.
class ChangePasswordSheet extends ConsumerStatefulWidget {
  const ChangePasswordSheet({super.key});

  static Future<void> show(BuildContext context) => showSmartSpendSheet<void>(
    context: context,
    scrollable: true,
    builder: (_) => const ChangePasswordSheet(),
  );

  @override
  ConsumerState<ChangePasswordSheet> createState() =>
      _ChangePasswordSheetState();
}

class _ChangePasswordSheetState extends ConsumerState<ChangePasswordSheet> {
  final _current = TextEditingController();
  final _next = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context);
    if (_current.text.isEmpty || _next.text.isEmpty) {
      setState(() => _error = l10n.changePasswordFields);
      return;
    }
    if (_next.text.length < 6) {
      setState(() => _error = l10n.passwordTooShort);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(authApiProvider)
          .changePassword(
            currentPassword: _current.text,
            newPassword: _next.text,
          );
      if (!mounted) return;
      ref.invalidate(userSessionsProvider);
      ref.invalidate(googleLinkedProvider);
      showSmartSpendNotice(context, l10n.changePasswordDone);
      Navigator.of(context).pop();
    } on ApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } on ApiNetworkException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final error = _error;
    return Padding(
      padding: const EdgeInsets.all(SmartSpendSpacing.screen),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.changePasswordTitle, style: textTheme.titleMedium),
          const SizedBox(height: SmartSpendSpacing.sm),
          Text(l10n.changePasswordBody, style: textTheme.bodyMedium),
          const SizedBox(height: SmartSpendSpacing.lg),
          if (error != null) ...[
            InlineMessage(error),
            const SizedBox(height: SmartSpendSpacing.lg),
          ],
          PasswordField(
            controller: _current,
            label: l10n.changePasswordCurrent,
            textInputAction: TextInputAction.next,
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          PasswordField(
            controller: _next,
            label: l10n.resetPasswordNew,
            newPassword: true,
            helperText: l10n.passwordHint,
            onSubmitted: (_) => _submit(),
          ),
          const SizedBox(height: SmartSpendSpacing.xl),
          SmartSpendButton(
            label: l10n.changePasswordTitle,
            busy: _busy,
            onPressed: _submit,
          ),
        ],
      ),
    );
  }
}
