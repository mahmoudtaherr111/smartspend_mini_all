import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import '../account/account_providers.dart';
import 'push_notification_service.dart';

/// Notification settings (NOT-03): whether this phone may show them, and the switches the server reads before every
/// push (`preferences.notifyBudgets` and the others, `contracts/notification-types.ts`). A switch nobody chose stands at the
/// server's default: offers and news are off.
class NotificationSettingsScreen extends ConsumerStatefulWidget {
  const NotificationSettingsScreen({super.key});

  static const path = '/settings/notifications';

  @override
  ConsumerState<NotificationSettingsScreen> createState() =>
      _NotificationSettingsScreenState();
}

class _NotificationSettingsScreenState
    extends ConsumerState<NotificationSettingsScreen> {
  /// Each switch and whether it is on before the person chooses, as the server has it.
  static const _defaults = {
    'notifyBudgets': true,
    'notifyPayments': true,
    'notifyDaily': true,
    'notifyOffers': false,
  };

  /// The switch a change is on its way for, and the value chosen.
  ({String name, bool value})? _pending;

  /// What the phone allows; it can be off while the account's alerts are on.
  PushPermission? _permission;
  bool _asking = false;
  bool _denied = false;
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
    final store = ref.read(preferencesStoreProvider);
    final prefs = await store.read();
    var denied = prefs.pushPermissionDenied;
    if (permission == PushPermission.granted && denied) {
      denied = false;
      await store.write(prefs.copyWith(pushPermissionDenied: false));
    }
    if (!mounted) return;
    setState(() {
      _permission = permission;
      _denied = permission == PushPermission.notGranted && denied;
    });
  }

  Future<void> _openNotificationSettings() async {
    await ref.read(pushNotificationServiceProvider).openNotificationSettings();
  }

  /// The phone does not let the app notify: ask it (iOS, and Android 13 and newer).
  Future<void> _askPermission() async {
    setState(() => _asking = true);
    final granted = await ref
        .read(pushNotificationServiceProvider)
        .requestPermission();
    final store = ref.read(preferencesStoreProvider);
    final prefs = await store.read();
    if (prefs.pushPermissionDenied != !granted) {
      await store.write(prefs.copyWith(pushPermissionDenied: !granted));
    }
    if (!mounted) return;
    setState(() {
      _asking = false;
      if (granted) {
        _permission = PushPermission.granted;
        _denied = false;
      } else {
        _denied = true;
      }
    });
    if (!granted) {
      final l10n = AppLocalizations.of(context);
      showSmartSpendNotice(
        context,
        l10n.notificationPermissionStillOff,
        actionLabel: l10n.notificationPermissionOpenSettings,
        onAction: _openNotificationSettings,
      );
    }
  }

  Future<void> _set(String name, bool value) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _pending = (name: name, value: value));
    try {
      await ref
          .read(trpcClientProvider)
          .mutate(
            Procedures.profile.updateSmartProfile,
            input: {
              'preferences': {name: value},
            },
          );
      ref.invalidate(userProfileProvider);
      await ref.read(userProfileProvider.future);
      if (mounted) {
        showSmartSpendNotice(context, l10n.appNotificationSettingsSaved);
      }
    } on ApiException catch (e) {
      if (mounted) showSmartSpendNotice(context, e.message);
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    } finally {
      if (mounted) setState(() => _pending = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final profile = ref.watch(userProfileProvider);
    final saving = _pending != null;
    final switches = [
      (
        name: 'notifyBudgets',
        icon: Icons.savings_outlined,
        title: l10n.notificationSettingsBudgets,
        hint: l10n.notificationSettingsBudgetsHint,
      ),
      (
        name: 'notifyPayments',
        icon: Icons.event_outlined,
        title: l10n.notificationSettingsPayments,
        hint: l10n.notificationSettingsPaymentsHint,
      ),
      (
        name: 'notifyDaily',
        icon: Icons.edit_note_outlined,
        title: l10n.notificationSettingsDaily,
        hint: l10n.notificationSettingsDailyHint,
      ),
      (
        name: 'notifyOffers',
        icon: Icons.campaign_outlined,
        title: l10n.notificationSettingsOffers,
        hint: l10n.notificationSettingsOffersHint,
      ),
    ];
    bool shown(String name) {
      if (_pending?.name == name) return _pending!.value;
      final stored = profile.value?.rawPreferences[name];
      return stored is bool ? stored : _defaults[name]!;
    }

    return Scaffold(
      appBar: AppBar(title: Text(l10n.notificationSettingsTitle)),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(SmartSpendSpacing.screen),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_permission == PushPermission.notGranted) ...[
              InlineMessage(
                _denied
                    ? l10n.notificationPermissionStillOff
                    : l10n.notificationPermissionOff,
                tone: MessageTone.warning,
              ),
              const SizedBox(height: SmartSpendSpacing.sm),
              SmartSpendButton(
                label: _denied
                    ? l10n.notificationPermissionOpenSettings
                    : l10n.notificationPermissionContinue,
                busy: _asking,
                onPressed: _denied ? _openNotificationSettings : _askPermission,
              ),
              const SizedBox(height: SmartSpendSpacing.lg),
            ],
            GroupedSection(
              children: [
                for (final item in switches)
                  SwitchListTile(
                    key: ValueKey(item.name),
                    secondary: Icon(item.icon),
                    title: Text(item.title),
                    subtitle: Text(item.hint),
                    value: shown(item.name),
                    // Read from the server first, so a switch never shows a default as a choice.
                    onChanged: profile.hasValue && !saving
                        ? (value) => _set(item.name, value)
                        : null,
                  ),
              ],
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            Text(
              l10n.notificationSettingsAlways,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ],
        ),
      ),
    );
  }
}
