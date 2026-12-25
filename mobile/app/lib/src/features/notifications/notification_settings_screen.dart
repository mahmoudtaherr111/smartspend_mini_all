import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import '../account/account_providers.dart';
import '../account/smart_profile.dart';
import 'push_notification_service.dart';

/// Notification settings (NOT-03): whether this phone may show them, and the one choice the server keeps.
///
/// The server reads a single preference, `preferences.alertsEnabled` (`api/notification-engine.ts`): off, the
/// account gets only messages the SmartSpend team sends. The web's settings offer the same switch. Switches the
/// server never reads would promise what nothing does, so there are none.
class NotificationSettingsScreen extends ConsumerStatefulWidget {
  const NotificationSettingsScreen({super.key});

  static const path = '/settings/notifications';

  @override
  ConsumerState<NotificationSettingsScreen> createState() =>
      _NotificationSettingsScreenState();
}

class _NotificationSettingsScreenState
    extends ConsumerState<NotificationSettingsScreen> {
  /// The switch while a change is on its way; null shows what the server holds.
  bool? _alertsPending;

  /// What the phone allows; it can be off while the account's alerts are on.
  PushPermission? _permission;
  bool _asking = false;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    // The person may come back from the phone's settings with notifications turned on.
    _lifecycle = AppLifecycleListener(onResume: _readPermission);
    _readPermission();
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  Future<void> _readPermission() async {
    final permission = await ref
        .read(pushNotificationServiceProvider)
        .permission();
    if (mounted) setState(() => _permission = permission);
  }

  /// The phone does not let the app notify: ask it (iOS, and Android 13 and newer).
  Future<void> _askPermission() async {
    setState(() => _asking = true);
    final granted = await ref
        .read(pushNotificationServiceProvider)
        .requestPermission();
    if (!mounted) return;
    setState(() {
      _asking = false;
      if (granted) _permission = PushPermission.granted;
    });
    if (!granted) {
      showSmartSpendNotice(
        context,
        AppLocalizations.of(context).notificationPermissionStillOff,
      );
    }
  }

  Future<void> _setAlerts(bool value) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _alertsPending = value);
    try {
      await ref
          .read(trpcClientProvider)
          .mutate(
            Procedures.profile.updateSmartProfile,
            input: {
              'preferences': {'alertsEnabled': value},
            },
          );
      ref.invalidate(smartProfileProvider);
      await ref.read(userProfileProvider.future);
      if (mounted) {
        showSmartSpendNotice(context, l10n.appNotificationSettingsSaved);
      }
    } on ApiException catch (e) {
      if (mounted) showSmartSpendNotice(context, e.message);
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    } finally {
      if (mounted) setState(() => _alertsPending = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final profile = ref.watch(userProfileProvider);
    final stored = profile.value?.rawPreferences['alertsEnabled'] != false;
    final saving = _alertsPending != null;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.notificationSettingsTitle)),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(SmartSpendSpacing.screen),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_permission == PushPermission.notGranted) ...[
              InlineMessage(
                l10n.notificationPermissionOff,
                tone: MessageTone.warning,
              ),
              const SizedBox(height: SmartSpendSpacing.sm),
              SmartSpendButton(
                label: l10n.notificationPermissionContinue,
                busy: _asking,
                onPressed: _askPermission,
              ),
              const SizedBox(height: SmartSpendSpacing.lg),
            ],
            GroupedSection(
              children: [
                SwitchListTile(
                  secondary: const Icon(Icons.savings_outlined),
                  title: Text(l10n.notificationSettingsAlerts),
                  subtitle: Text(l10n.notificationSettingsAlertsHint),
                  value: _alertsPending ?? stored,
                  // Read from the server first, so the switch never shows a default as a choice.
                  onChanged: profile.hasValue && !saving ? _setAlerts : null,
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
