import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../auth/auth_widgets.dart';
import '../auth/google_identity.dart';
import '../auth/session_controller.dart';

/// Whether a Google account opens this phone account too.
final googleLinkedProvider = FutureProvider.autoDispose<bool>(
  (ref) => ref.watch(authApiProvider).googleLinked(),
);

/// Adds Google as a second way into a phone account, or removes it, after the password.
class GoogleLinkSheet extends ConsumerStatefulWidget {
  const GoogleLinkSheet({super.key, required this.linked});

  /// Whether Google is added now, so the sheet removes it.
  final bool linked;

  static Future<void> show(BuildContext context, {required bool linked}) =>
      showSmartSpendSheet<void>(
        context: context,
        scrollable: true,
        builder: (_) => GoogleLinkSheet(linked: linked),
      );

  @override
  ConsumerState<GoogleLinkSheet> createState() => _GoogleLinkSheetState();
}

class _GoogleLinkSheetState extends ConsumerState<GoogleLinkSheet> {
  final _password = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context);
    if (_password.text.isEmpty) {
      setState(() => _error = l10n.googleLinkPasswordNeeded);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final api = ref.read(authApiProvider);
      if (widget.linked) {
        await api.unlinkGoogle(password: _password.text);
      } else {
        final identity = ref.read(googleIdentityProvider);
        final credential = await identity.requestCredential();
        if (credential == null) return;
        await api.linkGoogle(
          idToken: credential.idToken,
          nonce: credential.nonce,
          password: _password.text,
        );
      }
      if (!mounted) return;
      ref.invalidate(googleLinkedProvider);
      showSmartSpendNotice(
        context,
        widget.linked ? l10n.googleUnlinkDone : l10n.googleLinkDone,
      );
      Navigator.of(context).pop();
    } on GoogleIdentityFailure {
      if (mounted) setState(() => _error = l10n.googleFailed);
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
    final title = widget.linked ? l10n.googleUnlinkTitle : l10n.googleLinkTitle;
    return Padding(
      padding: const EdgeInsets.all(SmartSpendSpacing.screen),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(title, style: textTheme.titleMedium),
          const SizedBox(height: SmartSpendSpacing.sm),
          Text(
            widget.linked ? l10n.googleUnlinkBody : l10n.googleLinkBody,
            style: textTheme.bodyMedium,
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          if (_error case final error?) ...[
            InlineMessage(error),
            const SizedBox(height: SmartSpendSpacing.lg),
          ],
          PasswordField(
            controller: _password,
            label: l10n.changePasswordCurrent,
            onSubmitted: (_) => _submit(),
          ),
          const SizedBox(height: SmartSpendSpacing.xl),
          SmartSpendButton(label: title, busy: _busy, onPressed: _submit),
        ],
      ),
    );
  }
}
