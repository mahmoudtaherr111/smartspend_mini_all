import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:smartspend_app/src/bootstrap.dart';
import 'package:smartspend_app/src/config/app_config.dart';
import 'package:smartspend_app/src/core/crash_reporter.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/core/session_store.dart';

const _stack = '''
#0      _WalletScreenState.build.<anonymous closure> (package:smartspend_app/src/features/wallets/wallet_screen.dart:40:12)
#1      new _Future._complete (dart:async/future_impl.dart:5:3)
You paid 350 EGP to Ahmed
<asynchronous suspension>
''';

class _NoSession extends SessionStore {
  @override
  Future<String?> readToken() async => null;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late List<Map<String, Object?>> sent;

  CrashReporter reporter() => CrashReporter(
    send: (report) async => sent.add(report),
    appVersion: '1.4.0',
    platform: 'android',
    screen: () => '/more/wallets/:walletId',
  );

  setUp(() => sent = []);

  test('a report names the error and where it was, never what it said', () {
    reporter().report(
      StateError('balance of Ahmed is 500.00'),
      StackTrace.fromString(_stack),
    );
    expect(sent.single, {
      'appVersion': '1.4.0',
      'platform': 'android',
      'screen': '/more/wallets/:walletId',
      'error': 'StateError',
      'stack': [
        '#0      _WalletScreenState.build.<anonymous closure> (package:smartspend_app/src/features/wallets/wallet_screen.dart:40:12)',
        '#1      new _Future._complete (dart:async/future_impl.dart:5:3)',
      ],
    });
    expect(jsonEncode(sent), isNot(contains('Ahmed')));
  });

  test('the same fault is sent once, and one run sends only a few', () {
    final reports = reporter();
    final stack = StackTrace.fromString(_stack);
    for (var i = 0; i < 3; i++) {
      reports.report(StateError('x'), stack);
    }
    expect(sent, hasLength(1));
    for (var line = 0; line < 20; line++) {
      reports.report(
        StateError('x'),
        StackTrace.fromString('#0      f (package:smartspend/a.dart:$line:1)'),
      );
    }
    expect(sent, hasLength(5));
  });

  test('what Flutter and the platform report reaches it', () {
    final before = FlutterError.onError;
    final platformBefore = PlatformDispatcher.instance.onError;
    FlutterError.onError = (_) {};
    addTearDown(() {
      FlutterError.onError = before;
      PlatformDispatcher.instance.onError = platformBefore;
    });
    reporter().listen();

    FlutterError.reportError(
      FlutterErrorDetails(
        exception: ArgumentError('a name'),
        stack: StackTrace.fromString(_stack),
      ),
    );
    final handled = PlatformDispatcher.instance.onError!(
      const FormatException('a message'),
      StackTrace.current,
    );
    expect(handled, isFalse);
    expect(sent.map((report) => report['error']), [
      'ArgumentError',
      'FormatException',
    ]);
  });

  test('the app posts it to our own server', () async {
    final requests = <http.Request>[];
    final container = ProviderContainer(
      overrides: [
        appConfigProvider.overrideWithValue(
          AppConfig.resolve(
            environment: 'production',
            apiUrl: 'https://api.example.com',
            isReleaseBuild: true,
            platform: 'android',
          ),
        ),
        sessionStoreProvider.overrideWithValue(_NoSession()),
        httpClientProvider.overrideWithValue(
          MockClient((request) async {
            requests.add(request);
            return http.Response('{"result":{"data":{"received":true}}}', 200);
          }),
        ),
      ],
    );
    addTearDown(container.dispose);

    crashReporterFor(
      container,
      appVersion: '1.4.0',
    ).report(StateError('500 EGP'), StackTrace.fromString(_stack));
    await Future<void>.delayed(const Duration(milliseconds: 100));

    expect(requests.single.url.path, '/api/trpc/clientReport.crash');
    final body = jsonDecode(requests.single.body) as Map<String, Object?>;
    expect(body['error'], 'StateError');
    expect(requests.single.body, isNot(contains('500 EGP')));
  });
}
