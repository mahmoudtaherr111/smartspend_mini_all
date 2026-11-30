import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../lock/app_lock.dart';
import 'notification_providers.dart';
import 'push_notification_service.dart';

/// Shows a push that arrives while the app is open as a notice. In the foreground neither Android nor iOS shows the
/// notification, so without this it would reach only the bell, which is refreshed here too.
///
/// Nothing is shown while the app lock covers the screen, and only the title while amounts are hidden: a budget
/// notification's body names amounts.
class PushNoticeListener extends ConsumerStatefulWidget {
  const PushNoticeListener({super.key, required this.child});

  final Widget child;

  @override
  ConsumerState<PushNoticeListener> createState() => _PushNoticeListenerState();
}

class _PushNoticeListenerState extends ConsumerState<PushNoticeListener> {
  StreamSubscription<ForegroundPush>? _subscription;

  @override
  void initState() {
    super.initState();
    _subscription = ref
        .read(pushNotificationServiceProvider)
        .onForegroundMessage
        .listen(_show);
  }

  @override
  void dispose() {
    unawaited(_subscription?.cancel());
    super.dispose();
  }

  void _show(ForegroundPush push) {
    if (!mounted) return;
    ref.invalidate(inAppNotificationsProvider);
    final lock = ref.read(appLockProvider);
    if (!lock.ready || lock.locked) return;
    final text = lock.hideAmounts
        ? push.title
        : [push.title, push.body].where((part) => part.isNotEmpty).join('\n');
    if (text.isEmpty) return;
    showSmartSpendNotice(context, text);
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
