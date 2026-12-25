import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_app/src/features/ai/ai_center_screen.dart';
import 'package:smartspend_app/src/features/ai/ai_providers.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_controller.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_screen.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_state.dart';
import 'package:smartspend_app/src/features/commitments/add_commitment_screen.dart';
import 'package:smartspend_app/src/features/commitments/commitment_form.dart';
import 'package:smartspend_app/src/l10n/app_localizations.dart';
import 'package:smartspend_app/src/routing/app_router.dart';

import 'support/test_app.dart';

/// A call in progress, without a socket or a microphone.
class _ActiveCall extends VoiceCallController {
  @override
  VoiceCallState build() =>
      const VoiceCallState(status: VoiceCallStatus.listening);
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 12; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

Future<TestApp> _start(WidgetTester tester) async {
  tester.view.physicalSize = const Size(1200, 2600);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final app = TestApp(
    token: 'session-token',
    api: FakeApi()
      ..answer('localAuth.me', (_) => phoneUser())
      ..answer(
        'chat.getConversation',
        (_) => {
          'messages': [
            {'id': 1, 'role': 'user', 'content': 'كشري 50'},
          ],
        },
      ),
    overrides: [voiceCallControllerProvider.overrideWith(_ActiveCall.new)],
  );
  await app.pump(tester);
  return app;
}

String _shown(GoRouter router) =>
    router.routerDelegate.currentConfiguration.last.matchedLocation;

/// The tabs show, on [route], with nothing over them.
void _expectOpen(WidgetTester tester, GoRouter router, String route) {
  expect(tester.takeException(), isNull, reason: route);
  expect(_shown(router), Uri.parse(route).path);
  expect(find.byType(NavigationBar).hitTestable(), findsOneWidget);
}

void main() {
  group('a conversation opened again from its notification', () {
    const link = '/ai?conversation=3';
    late TestApp app;
    late GoRouter router;
    int reads() =>
        app.api.paths.where((path) => path == 'chat.getConversation').length;
    int? open() => app.container.read(activeConversationIdProvider);

    Future<void> tap(WidgetTester tester) async {
      openAppRoute(router, link);
      await _settle(tester);
      expect(tester.takeException(), isNull);
      expect(open(), 3);
      expect(find.byType(AiCenterScreen), findsOneWidget);
    }

    Future<void> start(WidgetTester tester) async {
      app = await _start(tester);
      router = app.container.read(routerProvider);
      await tap(tester);
      expect(reads(), 1);
    }

    testWidgets('reads what was added while it was open', (tester) async {
      await start(tester);
      app.api.answer(
        'chat.getConversation',
        (_) => {
          'messages': [
            {'id': 1, 'role': 'user', 'content': 'كشري 50'},
            {'id': 2, 'role': 'user', 'content': 'قهوة 30'},
          ],
        },
      );
      await tap(tester);
      expect(reads(), 2);
      expect(find.text('قهوة 30'), findsOneWidget);
    });

    testWidgets('comes back over another chat, a new one and another tab', (
      tester,
    ) async {
      await start(tester);
      final active = app.container.read(activeConversationIdProvider.notifier);
      active.select(9);
      await _settle(tester);
      await tap(tester);
      active.select(null);
      await _settle(tester);
      await tap(tester);
      router.go('/stats');
      await _settle(tester);
      await tap(tester);
    });

    testWidgets('leaves the chat the person chose when the tab comes back', (
      tester,
    ) async {
      await start(tester);
      app.container.read(activeConversationIdProvider.notifier).select(9);
      await _settle(tester);
      await tester.tap(find.byIcon(appTabs[1].icon));
      await _settle(tester);
      await tester.tap(find.byIcon(appTabs[2].icon));
      await _settle(tester);
      expect(open(), 9);
    });
  });

  group('a form with something typed', () {
    late GoRouter router;
    late AppLocalizations l10n;

    /// Types an amount in the add form over the tabs, then taps a notification for [route].
    Future<void> typeThenTap(WidgetTester tester, String route) async {
      final app = await _start(tester);
      router = app.container.read(routerProvider);
      unawaited(router.push('/commitments'));
      await _settle(tester);
      unawaited(router.push(AddCommitmentScreen.path));
      await _settle(tester);
      await tester.tap(find.byKey(const ValueKey('type-installment')));
      await _settle(tester);
      await tester.enterText(find.byType(TextField).first, '12345');
      await _settle(tester);
      l10n = AppLocalizations.of(tester.element(find.byType(CommitmentForm)));
      openAppRoute(router, route);
      await _settle(tester);
      expect(find.text(l10n.discardChangesTitle), findsOneWidget);
    }

    testWidgets('stays with its words when the person keeps it', (
      tester,
    ) async {
      await typeThenTap(tester, '/record');
      await tester.tap(find.text(l10n.discardChangesCancel));
      await _settle(tester);
      expect(tester.takeException(), isNull);
      expect(find.byType(CommitmentForm).hitTestable(), findsOneWidget);
      expect(find.text('12345'), findsOneWidget);
      expect(router.canPop(), isTrue);
    });

    for (final route in ['/record', '/more/budgets']) {
      testWidgets('gives way to $route when the person drops it', (
        tester,
      ) async {
        await typeThenTap(tester, route);
        await tester.tap(find.text(l10n.discardChangesConfirm));
        await _settle(tester);
        _expectOpen(tester, router, route);
        expect(find.byType(CommitmentForm), findsNothing);
      });
    }

    testWidgets('stays under a page of its own', (tester) async {
      final app = await _start(tester);
      router = app.container.read(routerProvider);
      unawaited(router.push(AddCommitmentScreen.path));
      await _settle(tester);
      await tester.tap(find.byKey(const ValueKey('type-installment')));
      await _settle(tester);
      await tester.enterText(find.byType(TextField).first, '12345');
      openAppRoute(router, '/notifications');
      await _settle(tester);
      expect(_shown(router), '/notifications');
      router.pop();
      await _settle(tester);
      expect(find.text('12345'), findsOneWidget);
    });
  });

  testWidgets('a call goes on behind the page a notification opens', (
    tester,
  ) async {
    final app = await _start(tester);
    final router = app.container.read(routerProvider);
    for (final route in [
      '/record',
      '/stats',
      '/ai?conversation=3',
      '/more/plan',
      '/more/budgets',
    ]) {
      router.go('/stats');
      await _settle(tester);
      unawaited(
        openVoiceCallScreen(tester.element(find.byType(NavigationBar))),
      );
      await _settle(tester);
      expect(find.byType(VoiceCallScreen), findsOneWidget);
      openAppRoute(router, route);
      await _settle(tester);
      _expectOpen(tester, router, route);
      expect(find.byType(VoiceCallScreen), findsNothing);
      final call = app.container.read(voiceCallControllerProvider);
      expect(call.status, VoiceCallStatus.listening);
      expect(call.minimized, isTrue);
    }
  });

  testWidgets('an open sheet closes for the page a notification opens', (
    tester,
  ) async {
    final app = await _start(tester);
    final router = app.container.read(routerProvider);
    router.go('/stats');
    await _settle(tester);
    unawaited(
      showModalBottomSheet<void>(
        context: tester.element(find.byType(NavigationBar)),
        useRootNavigator: true,
        builder: (_) => const Text('a sheet'),
      ),
    );
    await _settle(tester);
    openAppRoute(router, '/more/help');
    await _settle(tester);
    _expectOpen(tester, router, '/more/help');
    expect(find.text('a sheet'), findsNothing);
  });
}
