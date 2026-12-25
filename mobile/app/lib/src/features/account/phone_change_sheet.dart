import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../config/app_config.dart';
import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import '../auth/auth_api.dart';
import '../auth/human_check.dart';
import '../auth/session_controller.dart';
import 'account_providers.dart';
import 'smart_profile.dart';

/// Modal bottom sheet for changing account phone number via WhatsApp Cloud API challenge (ACC-03, GAP-24).
class PhoneChangeSheet extends ConsumerStatefulWidget {
  const PhoneChangeSheet({super.key});

  static Future<bool?> show(BuildContext context) {
    return showSmartSpendSheet<bool>(
      context: context,
      scrollable: true,
      builder: (ctx) => const PhoneChangeSheet(),
    );
  }

  @override
  ConsumerState<PhoneChangeSheet> createState() => _PhoneChangeSheetState();
}

enum _Step { inputPhone, verifyCode }

class _PhoneChangeSheetState extends ConsumerState<PhoneChangeSheet> {
  final _phoneController = TextEditingController();
  final _codeController = TextEditingController();
  final _phoneFocusNode = FocusNode();
  final _codeFocusNode = FocusNode();
  var _step = _Step.inputPhone;
  bool _busy = false;
  String? _errorMessage;
  String? _verificationTicket;
  String? _humanToken;
  int _humanReset = 0;
  int _resendInSeconds = 60;
  Timer? _countdownTimer;

  @override
  void dispose() {
    _countdownTimer?.cancel();
    _phoneController.dispose();
    _codeController.dispose();
    _phoneFocusNode.dispose();
    _codeFocusNode.dispose();
    super.dispose();
  }

  void _startCountdown() {
    _countdownTimer?.cancel();
    _countdownTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) return;
      setState(() {
        if (_resendInSeconds > 0) {
          _resendInSeconds--;
        } else {
          timer.cancel();
        }
      });
    });
  }

  Future<void> _requestChallenge() async {
    final l10n = AppLocalizations.of(context);
    final phone = normalizePhoneNumber(_phoneController.text.trim());
    if (phone.isEmpty || !RegExp(r'^01[0125]\d{8}$').hasMatch(phone)) {
      setState(() {
        _errorMessage = AppLocalizations.of(context)
            .appEnterAValidEgyptianMobile;
      });
      return;
    }

    final humanCheck = ref.read(humanCheckProvider);
    final envConfig = AppConfig.fromEnvironment();
    final providerConfig = ref.read(appConfigProvider);
    final hasTurnstileKey =
        humanCheck != null ||
        providerConfig.turnstileSiteKey.isNotEmpty ||
        envConfig.turnstileSiteKey.isNotEmpty;
    final turnstileToken = _humanToken;
    if (hasTurnstileKey &&
        humanCheck != null &&
        (turnstileToken == null || turnstileToken.isEmpty)) {
      setState(() => _errorMessage = l10n.humanCheckPending);
      return;
    }

    setState(() {
      _busy = true;
      _errorMessage = null;
      if (hasTurnstileKey) {
        _humanToken = null;
        _humanReset++;
      }
    });

    try {
      final res = await ref
          .read(accountRepositoryProvider)
          .requestPhoneChange(
            phone,
            turnstileToken: hasTurnstileKey ? turnstileToken : null,
          );
      if (!mounted) return;
      setState(() {
        _busy = false;
        _verificationTicket = res['ticket'] as String?;
        _resendInSeconds = (res['resendInSeconds'] as int?) ?? 60;
        _step = _Step.verifyCode;
      });
      _startCountdown();
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _errorMessage = e.message;
      });
    } on Object {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _errorMessage = l10n.genericActionFailed;
      });
    }
  }

  Future<void> _confirmChallenge({bool takeNumber = false}) async {
    final l10n = AppLocalizations.of(context);
    final code = normalizeArabicDigits(_codeController.text.trim())
        .replaceAll(RegExp(r'\D'), '');
    if (code.length != 6) {
      setState(() {
        _errorMessage = AppLocalizations.of(context).appEnterThe6DigitCode;
      });
      return;
    }

    setState(() {
      _busy = true;
      _errorMessage = null;
    });

    try {
      await ref
          .read(accountRepositoryProvider)
          .confirmPhoneChange(
            code: code,
            verificationTicket: _verificationTicket ?? '',
            takeNumber: takeNumber,
          );

      if (!mounted) return;
      showSmartSpendNotice(context, l10n.phoneChangeSuccess);
      await ref.read(sessionProvider.notifier).refresh();
      ref.invalidate(smartProfileProvider);
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } on ApiException catch (e) {
      if (!mounted) return;
      if (e.code == 'PRECONDITION_FAILED' && !takeNumber) {
        setState(() => _busy = false);
        final move = await confirmInSheet(
          context: context,
          title: l10n.numberOnOtherAccountTitle,
          message: l10n.numberOnOtherAccountBody,
          confirmLabel: l10n.numberOnOtherAccountMove,
          cancelLabel: l10n.numberOnOtherAccountLeave,
        );
        if (!mounted) return;
        if (move) return _confirmChallenge(takeNumber: true);
      }
      setState(() {
        _busy = false;
        _errorMessage = e.message;
      });
    } on Object {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _errorMessage = l10n.genericActionFailed;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final humanCheck = ref.watch(humanCheckProvider);

    return SmartSpendKeyboardAccessory(
      focusNodes: [_phoneFocusNode, _codeFocusNode],
      doneLabel: l10n.keyboardDone,
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.screen),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(
                  Icons.phone_android_rounded,
                  color: colors.accent,
                  size: 28,
                ),
                const SizedBox(width: SmartSpendSpacing.md),
                Expanded(
                  child: Text(
                    l10n.phoneChangeTitle,
                    style: textTheme.titleMedium,
                  ),
                ),
              ],
            ),
            const SizedBox(height: SmartSpendSpacing.md),
            Text(
              l10n.phoneChangeBody,
              style: textTheme.bodyMedium?.copyWith(
                color: colors.mutedForeground,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.lg),
            if (_step == _Step.inputPhone) ...[
              TextField(
                controller: _phoneController,
                focusNode: _phoneFocusNode,
                keyboardType: TextInputType.phone,
                enabled: !_busy,
                decoration: InputDecoration(
                  labelText: l10n.phoneChangeNewNumber,
                  hintText: '01xxxxxxxxx',
                  prefixIcon: const Icon(Icons.phone_outlined),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                  ),
                ),
              ),
              if (humanCheck != null) ...[
                const SizedBox(height: SmartSpendSpacing.md),
                humanCheck(
                  (token) => setState(() => _humanToken = token),
                  _humanReset,
                ),
              ],
              const SizedBox(height: SmartSpendSpacing.xl),
              SmartSpendButton(
                label: l10n.phoneChangeSendCode,
                busy: _busy,
                onPressed: _requestChallenge,
              ),
            ] else ...[
              TextField(
                controller: _codeController,
                focusNode: _codeFocusNode,
                keyboardType: TextInputType.number,
                enabled: !_busy,
                maxLength: 6,
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.headlineMedium
                    ?.copyWith(letterSpacing: SmartSpendSpacing.sm),
                decoration: InputDecoration(
                  labelText: l10n.phoneChangeEnterCode,
                  counterText: '',
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                  ),
                ),
              ),
              const SizedBox(height: SmartSpendSpacing.md),
              if (_resendInSeconds > 0)
                Text(
                  AppLocalizations.of(context)
                      .appYouCanAskForA('$_resendInSeconds'),
                  textAlign: TextAlign.center,
                  style: textTheme.bodySmall?.copyWith(
                    color: colors.mutedForeground,
                  ),
                )
              else ...[
                if (humanCheck != null) ...[
                  humanCheck(
                    (token) => setState(() => _humanToken = token),
                    _humanReset,
                  ),
                  const SizedBox(height: SmartSpendSpacing.sm),
                ],
                TextButton(
                  onPressed: _busy ? null : _requestChallenge,
                  child: Text(l10n.phoneChangeSendCode),
                ),
              ],
              const SizedBox(height: SmartSpendSpacing.lg),
              SmartSpendButton(
                label: l10n.profileSave,
                busy: _busy,
                onPressed: () => _confirmChallenge(),
              ),
            ],
            if (_errorMessage != null) ...[
              const SizedBox(height: SmartSpendSpacing.md),
              Text(
                _errorMessage!,
                style: textTheme.bodySmall?.copyWith(color: colors.danger),
                textAlign: TextAlign.center,
              ),
            ],
          ],
        ),
      ),
    );
  }
}
