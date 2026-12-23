import 'dart:async';

import 'package:flutter/foundation.dart';

/// Tells our own server that the app failed: the class of the error, where its code was and on which screen, so a fault
/// that only happens on people's phones is seen. An error's message is never read: it can quote an amount, a name or a
/// message's text.
class CrashReporter {
  CrashReporter({
    required this.send,
    required this.appVersion,
    required this.platform,
    required this.screen,
    this.limit = 5,
  });

  /// Posts one report to `clientReport.crash`.
  final Future<void> Function(Map<String, Object?> report) send;
  final String appVersion;

  /// `android` or `ios`.
  final String platform;

  /// The pattern of the route on screen (`/more/wallets/:walletId`), never the address with its values.
  final String Function() screen;

  /// Most reports one run of the app sends: a fault repeating on every frame says nothing new.
  final int limit;

  final Set<String> _sent = {};

  /// A frame of the app's or Flutter's code. Anything else in a stack's text is left out.
  static final _frame = RegExp(r'^#\d+\s.*\((package|dart):[^)]*\)$');
  static final _errorClass = RegExp(r'^_?[A-Za-z][\w$<>, ?]{0,80}$');
  static final _route = RegExp(r'^[A-Za-z_\-/:]{0,80}$');

  /// Takes what Flutter and the platform report as unhandled, after whoever handled it before.
  void listen() {
    final presented = FlutterError.onError;
    FlutterError.onError = (details) {
      presented?.call(details);
      if (!details.silent) report(details.exception, details.stack);
    };
    final dispatcher = PlatformDispatcher.instance;
    final earlier = dispatcher.onError;
    dispatcher.onError = (error, stack) {
      report(error, stack);
      // False leaves the error to be printed as before.
      return earlier?.call(error, stack) ?? false;
    };
  }

  /// Sends one report. Never throws: it runs inside the error handlers.
  void report(Object error, StackTrace? stack) {
    try {
      final frames = [
        for (final line in '${stack ?? ''}'.split('\n'))
          if (_frame.hasMatch(line.trim()) && line.trim().length <= 400)
            line.trim(),
      ].take(30).toList();
      final type = '${error.runtimeType}';
      final name = _errorClass.hasMatch(type) ? type : 'Error';
      final key = '$name ${frames.take(3).join(' ')}';
      if (_sent.length >= limit || !_sent.add(key)) return;
      var route = '';
      try {
        route = screen();
      } on Object {
        // The router is what failed: the report goes without a screen.
      }
      unawaited(
        send({
          'appVersion': appVersion,
          'platform': platform,
          'screen': _route.hasMatch(route) ? route : '',
          'error': name,
          'stack': frames,
        }).catchError((Object _) {
          // No connection or a limit: the report is dropped, never a second error.
        }),
      );
    } on Object {
      // Reporting must not fail the thing that reports.
    }
  }
}
