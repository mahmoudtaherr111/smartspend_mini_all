import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../l10n/app_localizations.dart';
import '../notifications/push_permission_offer.dart';
import '../privacy/ai_consent.dart';
import 'whatsapp_api.dart';

/// Link or unlink WhatsApp to this account, and manage Law 151 message consents (decision 0078).
class WhatsAppScreen extends ConsumerStatefulWidget {
  const WhatsAppScreen({super.key});

  static const path = '/more/whatsapp';

  @override
  ConsumerState<WhatsAppScreen> createState() => _WhatsAppScreenState();
}

class _WhatsAppScreenState extends ConsumerState<WhatsAppScreen> {
  WhatsAppLinkCode? _pendingCode;
  bool _busy = false;
  bool _savingConsent = false;

  Future<void> _startLink() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context);
    try {
      // What is sent on WhatsApp is read by the same models.
      final code = await withAiConsent(context, ref, () {
        setState(() => _busy = true);
        return ref.read(whatsappApiProvider).linkCode();
      });
      if (!mounted || code == null) return;
      setState(() => _pendingCode = code);
      await _openLink(code.link);
    } on ApiException catch (e) {
      if (mounted) {
        showSmartSpendNotice(
          context,
          e.message.isNotEmpty ? e.message : l10n.genericActionFailed,
        );
      }
    } catch (_) {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _openLink(String link) async {
    final l10n = AppLocalizations.of(context);
    final uri = Uri.tryParse(link);
    if (uri == null) {
      showSmartSpendNotice(context, l10n.whatsappOpenFailed);
      return;
    }
    final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!ok && mounted) {
      showSmartSpendNotice(context, l10n.whatsappOpenFailed);
    }
  }

  Future<void> _copyCode(String code) async {
    await Clipboard.setData(ClipboardData(text: code));
    if (!mounted) return;
    showSmartSpendNotice(
      context,
      AppLocalizations.of(context).whatsappCodeCopied,
    );
  }

  Future<void> _unlink() async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await confirmInSheet(
      context: context,
      title: l10n.whatsappUnlinkConfirmTitle,
      message: l10n.whatsappUnlinkConfirmBody,
      confirmLabel: l10n.whatsappUnlinkAction,
      cancelLabel: l10n.aiCancel,
      destructive: true,
    );
    if (!confirmed || !mounted) return;
    setState(() => _busy = true);
    try {
      await ref.read(whatsappApiProvider).unlink();
      if (!mounted) return;
      setState(() => _pendingCode = null);
      ref.invalidate(whatsappStatusProvider);
      showSmartSpendNotice(context, l10n.whatsappUnlinkedNotice);
    } catch (_) {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _updateConsent({
    bool? reports,
    bool? reminders,
    bool? marketing,
  }) async {
    if (_savingConsent) return;
    final l10n = AppLocalizations.of(context);
    setState(() => _savingConsent = true);
    try {
      await ref
          .read(whatsappApiProvider)
          .setConsents(
            reports: reports,
            reminders: reminders,
            marketing: marketing,
          );
      ref.invalidate(whatsappStatusProvider);
      if (mounted) showSmartSpendNotice(context, l10n.whatsappConsentsSaved);
    } catch (_) {
      if (mounted) showSmartSpendNotice(context, l10n.saveChangesFailed);
    } finally {
      if (mounted) setState(() => _savingConsent = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    ref.listen<AsyncValue<WhatsAppStatus>>(whatsappStatusProvider, (
      prev,
      next,
    ) {
      final wasLinked = prev?.value?.linked ?? false;
      final nowLinked = next.value?.linked ?? false;
      if (!wasLinked && nowLinked && _pendingCode != null && mounted) {
        _pendingCode = null;
        unawaited(offerPushAfterSave(context, ref));
      }
    });
    final statusAsync = ref.watch(whatsappStatusProvider);

    return Scaffold(
      appBar: AppBar(title: Text(l10n.whatsappTitle)),
      body: statusAsync.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (_, _) => Center(
          child: ErrorState(
            message: l10n.whatsappLoadFailed,
            retryLabel: l10n.retry,
            onRetry: () => ref.invalidate(whatsappStatusProvider),
          ),
        ),
        data: (status) => _buildBody(context, status, l10n),
      ),
    );
  }

  Widget _buildBody(
    BuildContext context,
    WhatsAppStatus status,
    AppLocalizations l10n,
  ) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;

    if (!status.available) {
      return SingleChildScrollView(
        padding: const EdgeInsets.all(SmartSpendSpacing.screen),
        child: EmptyState(
          icon: Icons.chat_bubble_outline_rounded,
          title: l10n.whatsappUnavailableTitle,
          message: l10n.whatsappUnavailableBody,
        ),
      );
    }

    return SingleChildScrollView(
      padding: const EdgeInsets.all(SmartSpendSpacing.screen),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.all(SmartSpendSpacing.md),
            decoration: BoxDecoration(
              color: colors.surface,
              borderRadius: BorderRadius.circular(SmartSpendRadii.md),
              border: Border.all(
                color: status.linked ? colors.accent : colors.border,
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Icon(
                      status.linked
                          ? Icons.check_circle_rounded
                          : Icons.chat_rounded,
                      color: status.linked ? colors.accent : colors.ai,
                    ),
                    const SizedBox(width: SmartSpendSpacing.sm),
                    Expanded(
                      child: Text(
                        status.linked
                            ? l10n.whatsappLinkedTitle
                            : l10n.whatsappNotLinkedTitle,
                        style: textTheme.titleMedium?.copyWith(
                          color: colors.foreground,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: SmartSpendSpacing.sm),
                if (status.linked && status.number != null)
                  Text(
                    l10n.whatsappLinkedNumber(inlineName(status.number!)),
                    style: textTheme.bodyMedium?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  )
                else if (status.reachableByPhone)
                  Text(
                    l10n.whatsappLinkedPhoneAccount,
                    style: textTheme.bodyMedium?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  )
                else
                  Text(
                    l10n.whatsappNotLinkedBody,
                    style: textTheme.bodyMedium?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                const SizedBox(height: SmartSpendSpacing.md),
                if (!status.linked)
                  SmartSpendButton(
                    label: l10n.whatsappLinkAction,
                    busy: _busy,
                    onPressed: _startLink,
                  )
                else
                  SmartSpendButton(
                    label: l10n.whatsappUnlinkAction,
                    variant: ButtonVariant.secondary,
                    busy: _busy,
                    onPressed: _unlink,
                  ),
              ],
            ),
          ),

          if (!status.linked &&
              _pendingCode != null &&
              _pendingCode!.code.isNotEmpty) ...[
            const SizedBox(height: SmartSpendSpacing.md),
            Container(
              padding: const EdgeInsets.all(SmartSpendSpacing.md),
              decoration: BoxDecoration(
                color: colors.surfaceRaised,
                borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                border: Border.all(color: colors.ai),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    l10n.whatsappLinkStepTitle,
                    style: textTheme.titleSmall?.copyWith(
                      color: colors.foreground,
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.xs),
                  Text(
                    l10n.whatsappLinkStepBody,
                    style: textTheme.bodySmall?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.md),
                  SelectableText(
                    inlineName(_pendingCode!.code),
                    textAlign: TextAlign.center,
                    style: textTheme.headlineMedium?.copyWith(
                      color: colors.foreground,
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.md),
                  Row(
                    children: [
                      Expanded(
                        child: SmartSpendButton(
                          label: l10n.whatsappCopyCode,
                          variant: ButtonVariant.secondary,
                          onPressed: () => _copyCode(_pendingCode!.code),
                        ),
                      ),
                      const SizedBox(width: SmartSpendSpacing.sm),
                      Expanded(
                        child: SmartSpendButton(
                          label: l10n.whatsappOpenAgain,
                          onPressed: () => _openLink(_pendingCode!.link),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: SmartSpendSpacing.sm),
                  TextButton(
                    onPressed: () => ref.invalidate(whatsappStatusProvider),
                    child: Text(l10n.whatsappCheckStatus),
                  ),
                ],
              ),
            ),
          ],

          const SizedBox(height: SmartSpendSpacing.lg),
          GroupedSection(
            title: l10n.whatsappConsentsSection,
            children: [
              SwitchListTile(
                title: Text(l10n.whatsappConsentReportsTitle),
                subtitle: Text(l10n.whatsappConsentReportsBody),
                value: status.reportsConsent,
                onChanged: _savingConsent
                    ? null
                    : (value) => _updateConsent(reports: value),
              ),
              SwitchListTile(
                title: Text(l10n.whatsappConsentRemindersTitle),
                subtitle: Text(l10n.whatsappConsentRemindersBody),
                value: status.remindersConsent,
                onChanged: _savingConsent
                    ? null
                    : (value) => _updateConsent(reminders: value),
              ),
              SwitchListTile(
                title: Text(l10n.whatsappConsentMarketingTitle),
                subtitle: Text(l10n.whatsappConsentMarketingBody),
                value: status.marketingConsent,
                onChanged: _savingConsent
                    ? null
                    : (value) => _updateConsent(marketing: value),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
