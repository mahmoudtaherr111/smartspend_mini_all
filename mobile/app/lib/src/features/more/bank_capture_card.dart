import 'dart:async';

import 'package:bank_capture/bank_capture.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import '../capture/capture_api.dart';
import '../capture/capture_background_steps.dart';
import '../capture/capture_consent_text.dart';
import '../capture/capture_controller.dart';
import '../capture/capture_review_screen.dart';
import '../capture/capture_senders.dart';
import '../capture/capture_settings_screen.dart';
import '../capture/ios_setup_screen.dart';
import '../notifications/push_permission_offer.dart';
import 'ios_bank_entry.dart';

/// Bank and wallet message capture on this phone (decision 0028): turning it on (consent, a device token, the
/// native side connected), the notification access it still needs, and once it runs, what waits to be sent and the
/// transactions waiting for the person. The status is read again whenever the app comes back from a settings screen.
///
/// With [compactWhenOn] (the More tab), a phone where capture already runs shows one row instead: the full card only
/// stays while setting up needs the person, and the row opens the bank messages page with everything else.
class BankCaptureCard extends ConsumerStatefulWidget {
  const BankCaptureCard({super.key, this.compactWhenOn = false});

  final bool compactWhenOn;

  @override
  ConsumerState<BankCaptureCard> createState() => _BankCaptureCardState();
}

class _BankCaptureCardState extends ConsumerState<BankCaptureCard> {
  late final AppLifecycleListener _lifecycle;
  CaptureAccess? _lastAccess;
  bool _offeredPushThisSession = false;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(onResume: _onResume);
  }

  Future<void> _onResume() async {
    final wasNotGranted =
        _lastAccess != null && _lastAccess != CaptureAccess.granted;
    ref
      ..invalidate(captureStatusProvider)
      ..invalidate(capturePendingProvider);
    if (!wasNotGranted || _offeredPushThisSession) return;
    try {
      final updated = await ref.read(captureStatusProvider.future);
      if (!mounted) return;
      _lastAccess = updated.access;
      if (updated.connected &&
          updated.access == CaptureAccess.granted &&
          !_offeredPushThisSession) {
        _offeredPushThisSession = true;
        unawaited(offerPushAfterSave(context, ref));
      }
    } on Object {
      // Status errors are surfaced by the card itself.
    }
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final status = ref.watch(captureStatusProvider);
    final server = ref.watch(captureServerStatusProvider).value;
    final value = status.value;
    if (value != null && _lastAccess == null) {
      _lastAccess = value.access;
    } else if (value != null && value.access != CaptureAccess.granted) {
      _lastAccess = value.access;
    }
    // An iPhone's More tab shows one entry that says what is next (decision 0069); the full card stays on the bank
    // messages page, with the switches.
    if (widget.compactWhenOn &&
        value != null &&
        value.method != CaptureMethod.notificationListener) {
      return IosBankEntry(status: value);
    }
    final asks = value?.newSenders?.isNotEmpty ?? false;
    // Only in automatic mode does the messages page hold the settings too (`CaptureReviewScreen`).
    if (widget.compactWhenOn &&
        server?.automatic == true &&
        value != null &&
        captureRunning(value, server)) {
      return GroupedSection(
        children: [
          GroupedRow(
            icon: Icons.sms_outlined,
            title: l10n.walletCaptureLog,
            subtitle: asks ? l10n.captureNewSendersRow : l10n.captureOnRow,
            value: Text(
              asks ? l10n.captureNewSendersValue : l10n.captureOn,
              style: Theme.of(context).textTheme.labelLarge?.copyWith(
                color: asks
                    ? context.smartSpendColors.warning
                    : context.smartSpendColors.accent,
              ),
            ),
            onTap: () => context.push(CaptureReviewScreen.path),
          ),
        ],
      );
    }
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(SmartSpendSpacing.lg),
        child: switch (status) {
          AsyncData(:final value) => _StatusBody(status: value),
          AsyncError() => Text(l10n.captureStatusFailed),
          _ => const Center(child: CircularProgressIndicator()),
        },
      ),
    );
  }
}

class _StatusBody extends ConsumerStatefulWidget {
  const _StatusBody({required this.status});

  final CaptureStatus status;

  @override
  ConsumerState<_StatusBody> createState() => _StatusBodyState();
}

class _StatusBodyState extends ConsumerState<_StatusBody> {
  bool _busy = false;
  bool _starting = false;

  Future<void> _start() async {
    if (_starting) return;
    _starting = true;
    setState(() => _busy = true);
    final l10n = AppLocalizations.of(context);
    try {
      final server = await ref.read(captureApiProvider).status();
      if (!mounted) return;
      setState(() => _busy = false);
      final agreed = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(l10n.captureConsentTitle),
          content: SingleChildScrollView(
            child: CaptureConsentText(ios: false, companies: server.companies),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(context).pop(true),
              child: Text(l10n.captureConsentAgree),
            ),
          ],
        ),
      );
      if (agreed != true || !mounted) return;
      setState(() => _busy = true);
      final outcome = await ref
          .read(captureConnectorProvider)
          .connect(automaticConsentAccepted: server.automatic);
      if (!mounted) return;
      if (outcome == CaptureConnectOutcome.unavailable) {
        showSmartSpendNotice(context, l10n.captureUnavailable);
      } else {
        final status = await ref.read(bankCaptureProvider).status();
        if (!mounted) return;
        if (status.access != CaptureAccess.granted) {
          await ref.read(bankCaptureProvider).openAccessSettings();
        } else {
          unawaited(offerPushAfterSave(context, ref));
        }
      }
    } on ApiException catch (error) {
      if (mounted) {
        showSmartSpendNotice(
          context,
          error.message,
          actionLabel: error.code == 'FORBIDDEN'
              ? l10n.captureNoticeOpen
              : null,
          onAction: error.code == 'FORBIDDEN'
              ? () => context.push(CaptureSettingsScreen.path)
              : null,
        );
      }
    } on Object {
      if (mounted) {
        showSmartSpendNotice(context, l10n.captureConnectFailed);
      }
    } finally {
      _starting = false;
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final status = widget.status;
    final android = status.method == CaptureMethod.notificationListener;
    final granted = status.access == CaptureAccess.granted;
    final server = ref.watch(captureServerStatusProvider).value;
    final needsRenewal =
        server?.automatic == true && (!server!.consented || !server.aiReading);
    final running = captureRunning(status, server);
    final muted = textTheme.bodyMedium?.copyWith(color: colors.mutedForeground);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                android ? l10n.captureAndroidTitle : l10n.captureIosTitle,
                style: textTheme.titleMedium,
              ),
            ),
            if (status.access != CaptureAccess.unknown || status.connected)
              Text(
                running ? l10n.captureOn : l10n.captureOff,
                style: textTheme.labelLarge?.copyWith(
                  color: running ? colors.accent : colors.warning,
                ),
              ),
          ],
        ),
        const SizedBox(height: SmartSpendSpacing.sm),
        Text(
          android
              ? (server?.automatic == true
                    // Said as a fact only while it runs; before that, as what turning it on does.
                    ? (running
                          ? l10n.captureAutomaticBody
                          : l10n.captureAutomaticBodyOff)
                    : l10n.captureAndroidBody)
              : l10n.captureIosBody,
          style: muted,
        ),
        if (!android) ...[
          const SizedBox(height: SmartSpendSpacing.md),
          // First the app is connected (the consent and this phone's token); then the shortcuts, which need it.
          if (!status.connected || needsRenewal) ...[
            if (needsRenewal && status.connected)
              Text(l10n.captureRenewConsent),
            if (status.lastError == 'device_revoked') ...[
              const SizedBox(height: SmartSpendSpacing.sm),
              Text(l10n.captureRevoked, style: muted),
            ],
            SmartSpendButton(
              label: l10n.iosShortcutsConnectAction,
              busy: _busy,
              onPressed: () async {
                await context.push(IosSetupScreen.path);
                if (!context.mounted) return;
                final updated = await ref.read(bankCaptureProvider).status();
                if (context.mounted && updated.connected) {
                  unawaited(offerPushAfterSave(context, ref));
                }
              },
            ),
          ] else ...[
            // The shortcuts are set up, added to and updated in their own steps (decision 0069).
            GroupedSection(
              children: [
                GroupedRow(
                  key: const ValueKey('ios-shortcuts-manage'),
                  icon: Icons.bolt_rounded,
                  title: l10n.iosEntryManage,
                  subtitle: (status.shortcutRuns?.isNotEmpty ?? false)
                      ? l10n.iosEntryManageWorking(
                          (status.shortcutRuns!.keys.toList()..sort()).join(
                            '، ',
                          ),
                        )
                      : l10n.iosEntryReadyBody,
                  onTap: () => context.push(IosSetupScreen.donePath),
                ),
              ],
            ),
            if (status.lastError == 'offline')
              Text(l10n.captureOffline, style: muted),
            if (status.lastError == 'update_required')
              Text(
                l10n.captureUpdateRequired,
                style: textTheme.bodyMedium?.copyWith(color: colors.warning),
              ),
            const SizedBox(height: SmartSpendSpacing.sm),
            Text(l10n.captureWaiting(status.waiting), style: muted),
            CaptureSenders(status: status),
            const _UsageLines(),
            const _AiReadingSwitch(),
            const _QuestionsSwitch(),
            const _SamplesSwitch(),
            const SizedBox(height: SmartSpendSpacing.sm),
            const _PendingLink(),
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(l10n.captureSettingsTitle),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => context.go(CaptureSettingsScreen.path),
            ),
          ],
        ] else if (!status.connected || needsRenewal) ...[
          // A new consent is asked of a phone that was connected; one never connected just starts.
          if (needsRenewal && status.connected) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            Text(l10n.captureRenewConsent),
          ],
          if (status.lastError == 'device_revoked') ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            Text(l10n.captureRevoked, style: muted),
          ],
          const SizedBox(height: SmartSpendSpacing.lg),
          SmartSpendButton(
            label: l10n.captureStart,
            busy: _busy,
            onPressed: _start,
          ),
        ] else if (!granted) ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          Text(l10n.captureNeedsAccess, style: muted),
          const SizedBox(height: SmartSpendSpacing.lg),
          SmartSpendButton(
            label: l10n.captureOpenSettings,
            onPressed: () => ref.read(bankCaptureProvider).openAccessSettings(),
          ),
        ] else ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          Text(l10n.captureWaiting(status.waiting), style: muted),
          CaptureBackgroundSteps(status: status),
          CaptureSenders(status: status),
          const _UsageLines(),
          const _AiReadingSwitch(),
          const _QuestionsSwitch(),
          const _SamplesSwitch(),
          if (status.smsSupported == true) _SmsSection(status: status),
          if (status.lastError == 'offline')
            Text(l10n.captureOffline, style: muted),
          if (status.lastError == 'update_required')
            Text(
              l10n.captureUpdateRequired,
              style: textTheme.bodyMedium?.copyWith(color: colors.warning),
            ),
          if (!status.notificationsAllowed)
            Text(l10n.captureNotificationsOff, style: muted),
          const SizedBox(height: SmartSpendSpacing.sm),
          const _PendingLink(),
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(l10n.captureSettingsTitle),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => context.go(CaptureSettingsScreen.path),
          ),
        ],
      ],
    );
  }
}

/// Whether capture runs on this phone: connected, with its consent current, and on Android the notification access
/// granted and the app not put to sleep; an iPhone is "on" once a message has come through, since iOS tells no app
/// whether an automation exists.
bool captureRunning(CaptureStatus status, CaptureServerStatus? server) {
  final needsRenewal =
      server?.automatic == true && (!server!.consented || !server.aiReading);
  final android = status.method == CaptureMethod.notificationListener;
  final on = android
      ? status.access == CaptureAccess.granted && !captureAsleep(status)
      : (status.shortcutRuns?.isNotEmpty ?? false) ||
            status.lastCaptureAt != null;
  return status.connected && on && !needsRenewal;
}

/// The month's use against the plan's limit, and what is held over it.
class _UsageLines extends ConsumerWidget {
  const _UsageLines();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final server = ref.watch(captureServerStatusProvider).value;
    if (server == null || server.limit == 0) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          l10n.captureUsage(server.used, server.limit),
          style: textTheme.bodyMedium?.copyWith(color: colors.mutedForeground),
        ),
        if (server.held > 0)
          Text(
            l10n.captureHeld(server.held),
            style: textTheme.bodyMedium?.copyWith(color: colors.warning),
          ),
        if (server.held > 0 && server.heldUntil != null)
          Text(
            l10n.captureHeldUntil(
              MaterialLocalizations.of(context)
                  .formatMediumDate(server.heldUntil!.toLocal()),
            ),
            style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
      ],
    );
  }
}

/// The consent to let the admin's model read messages the code could not read with confidence (decision 0031).
class _AiReadingSwitch extends ConsumerStatefulWidget {
  const _AiReadingSwitch();

  @override
  ConsumerState<_AiReadingSwitch> createState() => _AiReadingSwitchState();
}

class _AiReadingSwitchState extends ConsumerState<_AiReadingSwitch> {
  bool _busy = false;

  Future<void> _set(CaptureServerStatus server, bool granted) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    try {
      await ref
          .read(captureApiProvider)
          .setAiReading(granted, server.consentTextVersion);
      ref.invalidate(captureServerStatusProvider);
    } on Object {
      if (mounted) {
        showSmartSpendNotice(context, l10n.captureAiReadingFailed);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final server = ref.watch(captureServerStatusProvider).value;
    if (server == null) return const SizedBox.shrink();
    return SwitchListTile(
      contentPadding: EdgeInsets.zero,
      title: Text(
        server.automatic
            ? l10n.captureAutomaticAiTitle
            : l10n.captureAiReadingTitle,
      ),
      subtitle: Text(
        server.automatic
            ? l10n.captureAutomaticAiBody
            : l10n.captureAiReadingBody,
      ),
      value: server.aiReading,
      onChanged: _busy ? null : (granted) => _set(server, granted),
    );
  }
}

/// Reading bank SMS directly, in the SMS build only (plan v6 §6.1): the permission, then a one-time import of the
/// last 30 days.
class _SmsSection extends ConsumerStatefulWidget {
  const _SmsSection({required this.status});

  final CaptureStatus status;

  @override
  ConsumerState<_SmsSection> createState() => _SmsSectionState();
}

class _SmsSectionState extends ConsumerState<_SmsSection> {
  bool _busy = false;

  Future<void> _run(Future<void> Function() action) async {
    setState(() => _busy = true);
    try {
      await action();
    } finally {
      if (mounted) setState(() => _busy = false);
      ref.invalidate(captureStatusProvider);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final capture = ref.read(bankCaptureProvider);
    final granted = widget.status.smsAccess == CaptureAccess.granted;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(l10n.captureSmsTitle),
          subtitle: Text(granted ? l10n.captureSmsOn : l10n.captureSmsBody),
          trailing: granted
              ? null
              : TextButton(
                  onPressed: _busy
                      ? null
                      : () => _run(() async {
                          await capture.requestSmsPermission();
                        }),
                  child: Text(l10n.captureSmsAllow),
                ),
        ),
        if (granted)
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: TextButton(
              onPressed: _busy
                  ? null
                  : () => _run(() async {
                      final count = await capture.importSmsInbox();
                      if (context.mounted) {
                        showSmartSpendNotice(
                          context,
                          l10n.captureSmsImported(count),
                        );
                      }
                    }),
              child: Text(l10n.captureSmsImport),
            ),
          ),
      ],
    );
  }
}

/// The consent to keep messages with names and numbers hidden, offered only while the admin keeps them (v7 §8).
/// "Ask me what it was for": after a payment is saved under "general", the app asks once (decision 0049).
class _QuestionsSwitch extends ConsumerStatefulWidget {
  const _QuestionsSwitch();

  @override
  ConsumerState<_QuestionsSwitch> createState() => _QuestionsSwitchState();
}

class _QuestionsSwitchState extends ConsumerState<_QuestionsSwitch> {
  bool _busy = false;

  Future<void> _set(CaptureServerStatus server, bool granted) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    try {
      await ref
          .read(captureApiProvider)
          .setQuestions(granted, server.consentTextVersion);
      ref.invalidate(captureServerStatusProvider);
    } on Object {
      if (mounted) {
        showSmartSpendNotice(context, l10n.captureAiReadingFailed);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final server = ref.watch(captureServerStatusProvider).value;
    if (server == null || !server.questionsEnabled) {
      return const SizedBox.shrink();
    }
    return SwitchListTile(
      contentPadding: EdgeInsets.zero,
      title: Text(l10n.captureQuestionsTitle),
      subtitle: Text(l10n.captureQuestionsBody),
      value: server.questions,
      onChanged: _busy ? null : (granted) => _set(server, granted),
    );
  }
}

class _SamplesSwitch extends ConsumerStatefulWidget {
  const _SamplesSwitch();

  @override
  ConsumerState<_SamplesSwitch> createState() => _SamplesSwitchState();
}

class _SamplesSwitchState extends ConsumerState<_SamplesSwitch> {
  bool _busy = false;

  Future<void> _set(CaptureServerStatus server, bool granted) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    try {
      await ref
          .read(captureApiProvider)
          .setSamples(granted, server.consentTextVersion);
      ref.invalidate(captureServerStatusProvider);
    } on Object {
      if (mounted) {
        showSmartSpendNotice(context, l10n.captureAiReadingFailed);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final server = ref.watch(captureServerStatusProvider).value;
    if (server == null || !server.samplesOffered) {
      return const SizedBox.shrink();
    }
    return SwitchListTile(
      contentPadding: EdgeInsets.zero,
      title: Text(l10n.captureSamplesTitle),
      subtitle: Text(l10n.captureSamplesBody),
      value: server.samples,
      onChanged: _busy ? null : (granted) => _set(server, granted),
    );
  }
}

class _PendingLink extends ConsumerWidget {
  const _PendingLink();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final count = ref.watch(capturePendingProvider).value?.length ?? 0;
    return ListTile(
      contentPadding: EdgeInsets.zero,
      title: Text(
        ref.watch(captureServerStatusProvider).value?.automatic == true
            ? l10n.captureAutomaticTitle
            : l10n.captureReviewEntry(count),
      ),
      trailing: const Icon(Icons.chevron_right),
      onTap: () => context.go(CaptureReviewScreen.path),
    );
  }
}
