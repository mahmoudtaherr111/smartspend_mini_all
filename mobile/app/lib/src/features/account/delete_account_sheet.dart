import 'dart:async';

import 'package:device_lock/device_lock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/arabic_text.dart';
import '../../l10n/app_localizations.dart';
import '../auth/auth_api.dart';
import '../auth/session_controller.dart';
import '../lock/app_lock.dart';
import '../lock/step_up_auth.dart';
import '../plans/cancel_plan_screen.dart';
import '../plans/plan_providers.dart';
import 'account_providers.dart';

/// Unswipeable Account Deletion Sheet (ACC-05, SEC-F1, SEC-F2).
///
/// Says first when a store goes on charging after the account is gone, then what
/// is deleted and how long backups hold it; requires typed confirmation phrase «احذف حسابي», requires password for
/// phone-based accounts, triggers Step-Up Authentication, and executes
/// full account purge on confirmation.
class DeleteAccountSheet extends ConsumerStatefulWidget {
  const DeleteAccountSheet({super.key});

  static Future<bool?> show(BuildContext context) {
    return showSmartSpendSheet<bool>(
      context: context,
      isDismissible: false,
      builder: (ctx) => const DeleteAccountSheet(),
    );
  }

  @override
  ConsumerState<DeleteAccountSheet> createState() => _DeleteAccountSheetState();
}

class _DeleteAccountSheetState extends ConsumerState<DeleteAccountSheet> {
  final _confirmationController = TextEditingController();
  final _passwordController = TextEditingController();
  late final DeviceLock _deviceLock;
  bool _obscurePassword = true;
  bool _deleting = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _deviceLock = ref.read(deviceLockProvider);
    unawaited(_deviceLock.setScreenProtected(true));
    // They may have subscribed, or cancelled at the store, since the plan was last asked for.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) ref.invalidate(userPlanProvider);
    });
  }

  @override
  void dispose() {
    unawaited(_deviceLock.setScreenProtected(false));
    _confirmationController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  static final _zeroWidth = RegExp(r'[\u200B-\u200D\uFEFF]');

  bool _isConfirmed(String text) {
    if (_zeroWidth.hasMatch(text)) return false;
    final normalized = foldWords(text);
    return normalized == 'احذف حسابي' || normalized == 'delete my account';
  }

  Future<void> _executeDelete() async {
    final l10n = AppLocalizations.of(context);
    final user = switch (ref.read(sessionProvider)) {
      SignedIn(:final user) => user,
      _ => null,
    };
    final isLocal = user?.kind == AccountKind.phone;

    setState(() {
      _errorMessage = null;
    });

    if (isLocal && _passwordController.text.trim().isEmpty) {
      setState(() {
        _errorMessage = l10n.deleteAccountPasswordHint;
      });
      return;
    }

    // Step-up authentication check (SEC-F1)
    final stepUpSuccess = await promptStepUpAuth(
      context,
      ref: ref,
      reason: l10n.deleteAccountTitle,
      keepScreenProtectedOnClose: true,
    );
    if (mounted) {
      unawaited(_deviceLock.setScreenProtected(true));
    }
    if (!stepUpSuccess || !mounted) return;

    setState(() => _deleting = true);

    try {
      await ref
          .read(accountRepositoryProvider)
          .deleteMyAccount(
            confirmation: _confirmationController.text.trim(),
            password: isLocal ? _passwordController.text.trim() : null,
          );

      if (!mounted) return;
      final session = ref.read(sessionProvider.notifier);
      Navigator.of(context).pop(true);
      // The sign-in screen says the account is gone.
      await session.signOut(accountDeleted: true);
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _deleting = false;
        _errorMessage = e.message;
      });
    } on Object {
      if (!mounted) return;
      setState(() {
        _deleting = false;
        _errorMessage = l10n.deleteAccountFailed;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    final user = switch (ref.watch(sessionProvider)) {
      SignedIn(:final user) => user,
      _ => null,
    };
    final isLocal = user?.kind == AccountKind.phone;

    final canSubmit =
        _isConfirmed(_confirmationController.text) &&
        (!isLocal || _passwordController.text.trim().isNotEmpty) &&
        !_deleting;

    return PopScope(
      canPop: !_deleting,
      child: SafeArea(
        child: Padding(
          padding: EdgeInsets.only(
            bottom: MediaQuery.of(context).viewInsets.bottom,
          ),
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(SmartSpendSpacing.screen),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Container(
                      width: 44,
                      height: 44,
                      decoration: BoxDecoration(
                        color: colors.danger.withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                      ),
                      child: Icon(
                        Icons.delete_forever_rounded,
                        color: colors.danger,
                        size: 26,
                      ),
                    ),
                    const SizedBox(width: SmartSpendSpacing.md),
                    Expanded(
                      child: Text(
                        l10n.deleteAccountTitle,
                        style: textTheme.titleMedium,
                      ),
                    ),
                  ],
                ),
                const _StoreGoesOnCharging(),
                const SizedBox(height: SmartSpendSpacing.lg),
                Container(
                  padding: const EdgeInsets.all(SmartSpendSpacing.md),
                  decoration: BoxDecoration(
                    color: colors.surfaceRaised.withValues(alpha: 0.4),
                    borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                  ),
                  child: Text(
                    l10n.deleteAccountBody,
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.foreground,
                      height: 1.5,
                    ),
                  ),
                ),
                const SizedBox(height: SmartSpendSpacing.lg),
                Text(
                  l10n.deleteAccountPhraseInstruction,
                  style: textTheme.titleSmall,
                ),
                const SizedBox(height: SmartSpendSpacing.sm),
                TextField(
                  controller: _confirmationController,
                  enabled: !_deleting,
                  decoration: InputDecoration(
                    hintText: l10n.deleteAccountPhrase,
                    prefixIcon: const Icon(Icons.edit_outlined),
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                    ),
                  ),
                  onChanged: (_) => setState(() {}),
                ),
                if (isLocal) ...[
                  const SizedBox(height: SmartSpendSpacing.md),
                  Text(
                    l10n.deleteAccountPasswordLabel,
                    style: textTheme.titleSmall,
                  ),
                  const SizedBox(height: SmartSpendSpacing.sm),
                  TextField(
                    controller: _passwordController,
                    obscureText: _obscurePassword,
                    enabled: !_deleting,
                    decoration: InputDecoration(
                      hintText: l10n.deleteAccountPasswordHint,
                      prefixIcon: const Icon(Icons.lock_outline),
                      suffixIcon: IconButton(
                        icon: Icon(
                          _obscurePassword
                              ? Icons.visibility_outlined
                              : Icons.visibility_off_outlined,
                        ),
                        onPressed: () => setState(
                          () => _obscurePassword = !_obscurePassword,
                        ),
                      ),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                      ),
                    ),
                    onChanged: (_) => setState(() {}),
                  ),
                ],
                if (_errorMessage != null) ...[
                  const SizedBox(height: SmartSpendSpacing.md),
                  Container(
                    padding: const EdgeInsets.all(SmartSpendSpacing.sm),
                    decoration: BoxDecoration(
                      color: colors.danger.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(SmartSpendRadii.sm),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(
                          _errorMessage!,
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.danger,
                          ),
                        ),
                        const SizedBox(height: SmartSpendSpacing.xs),
                        GestureDetector(
                          onTap: () {
                            Navigator.of(context).pop();
                            context.push('/more/help');
                          },
                          child: Text(
                            l10n.deleteAccountContactSupport,
                            style: textTheme.labelMedium?.copyWith(
                              color: colors.accent,
                              decoration: TextDecoration.underline,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
                const SizedBox(height: SmartSpendSpacing.xl),
                SmartSpendButton(
                  label: l10n.deleteAccountConfirmButton,
                  variant: ButtonVariant.destructive,
                  busy: _deleting,
                  onPressed: canSubmit ? _executeDelete : null,
                ),
                const SizedBox(height: SmartSpendSpacing.sm),
                SmartSpendButton(
                  label: l10n.deleteAccountCancelButton,
                  variant: ButtonVariant.quiet,
                  onPressed: _deleting
                      ? null
                      : () => Navigator.of(context).pop(false),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Deleting the account does not end a subscription bought from a store: the person hears it before anything else, with
/// the way to its page there. When the plan could not be read, the same is said as a condition.
class _StoreGoesOnCharging extends ConsumerWidget {
  const _StoreGoesOnCharging();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final plan = ref.watch(userPlanProvider);
    final store = plan.value?.chargingStore;
    final known = plan.value?.confirmed ?? false;
    if (store == null && (known || (plan.isLoading && !plan.hasError))) {
      return const SizedBox.shrink();
    }
    final name = store == 'app_store' ? 'App Store' : 'Google Play';
    return Padding(
      padding: const EdgeInsets.only(top: SmartSpendSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InlineMessage(
            store == null
                ? l10n.deleteAccountStoreUnknown
                : l10n.deleteAccountStoreCharges(name),
            tone: MessageTone.warning,
          ),
          if (store != null) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            SmartSpendButton(
              label: l10n.deleteAccountStoreOpen(name),
              icon: Icons.open_in_new_rounded,
              variant: ButtonVariant.secondary,
              onPressed: () => openStoreSubscriptions(context, store: store),
            ),
          ],
        ],
      ),
    );
  }
}
