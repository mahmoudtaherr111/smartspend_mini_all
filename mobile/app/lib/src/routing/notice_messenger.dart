import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/ledger/ledger_providers.dart';
import '../features/ledger/record_screen.dart';
import 'app_router.dart';

/// The messenger whose notices the person can see now: the record tab's own while that screen shows, so a notice sits
/// above the sentence box instead of over its send button; null means the app's.
///
/// The record tab stays built while another tab or a screen opened over it shows, and a notice raised on it then
/// would be out of sight, so the screen on top decides.
ScaffoldMessengerState? visibleRecordMessenger(ProviderContainer container) {
  final record = container.read(recordMessengerKeyProvider).currentState;
  if (record == null || !record.mounted) return null;
  final shown = container
      .read(routerProvider)
      .routerDelegate
      .currentConfiguration;
  if (shown.isEmpty) return null;
  return shown.last.matchedLocation == RecordScreen.path ? record : null;
}
