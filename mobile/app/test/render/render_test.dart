// The local render loop (FND-01 in .agents/mobile-program): the app's screens drawn at a small and a large phone, in
// both themes, Arabic and English, and at text scale 1 and 2, with the real Cairo and Material icon fonts, saved as
// PNG files to look at before shipping. It runs only on request and writes outside the repository:
//
//   SMARTSPEND_RENDER_DIR=E:/smartspend_V1_fixed/.agents/mobile-program/renders flutter test test/render
//
// SMARTSPEND_RENDER_PLATFORM=both adds the iPhone pictures beside the Android ones (see `_platforms`).
//
// Without SMARTSPEND_RENDER_DIR every case is skipped, so CI never runs it.
import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:bank_capture/bank_capture.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_app/src/app.dart';
import 'package:smartspend_app/src/config/app_config.dart';
import 'package:smartspend_app/src/core/install_marker.dart';
import 'package:smartspend_app/src/core/preferences.dart';
import 'package:smartspend_app/src/core/providers.dart';
import 'package:smartspend_app/src/features/ai/assistant/assistant_models.dart';
import 'package:smartspend_app/src/features/ai/assistant/assistant_picker_sheet.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_controller.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_launcher.dart';
import 'package:smartspend_app/src/features/ai/voice/voice_call_screen.dart';
import 'package:smartspend_app/src/features/ledger/ledger_providers.dart';
import 'package:smartspend_app/src/features/ledger/offline/ledger_store.dart';
import 'package:smartspend_app/src/features/ledger/offline/outbox.dart';
import 'package:smartspend_app/src/features/lock/app_lock.dart';
import 'package:smartspend_app/src/features/lock/lock_store.dart';
import 'package:smartspend_app/src/features/plans/store_purchases.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../support/fake_call_audio.dart';
import '../support/fake_voice_socket.dart';
import '../support/sample_calendar.dart';
import '../support/sample_commitments.dart';
import '../support/sample_money.dart';
import '../support/sample_month.dart';
import '../support/test_app.dart';

final _outDir = Platform.environment['SMARTSPEND_RENDER_DIR'];
final _only = Platform.environment['SMARTSPEND_RENDER_ONLY'];

/// A phone size in logical pixels: a small Android phone and a large one.
const _sizes = [('small', Size(360, 800)), ('large', Size(412, 915))];

/// The same for iPhones: an iPhone SE and a Pro Max.
const _iosSizes = [('small', Size(375, 667)), ('large', Size(430, 932))];

/// SMARTSPEND_RENDER_PLATFORM=ios draws the screens as an iPhone runs them (Cupertino page transitions, adaptive
/// widgets, iPhone sizes), `both` draws each screen on Android and on iOS side by side as `<screen>/<platform>-…`.
/// Unset, Android only, named as before.
final _platformChoice = Platform.environment['SMARTSPEND_RENDER_PLATFORM'];
final _platforms = switch (_platformChoice) {
  'ios' => [('ios', TargetPlatform.iOS)],
  'both' => [('android', TargetPlatform.android), ('ios', TargetPlatform.iOS)],
  _ => [('android', TargetPlatform.android)],
};
const _themes = [('dark', Brightness.dark), ('light', Brightness.light)];
const _languages = [('ar', AppLanguage.arabic), ('en', AppLanguage.english)];
const _scales = [('x1', 1.0), ('x2', 2.0)];

/// With SMARTSPEND_RENDER_QUICK set, three pictures of a screen instead of sixteen: each theme, and English at
/// twice the text size.
final _quick = Platform.environment['SMARTSPEND_RENDER_QUICK'] != null;

/// SMARTSPEND_RENDER_CASES=large-dark-ar-x1,… draws only those cases.
final _cases = Platform.environment['SMARTSPEND_RENDER_CASES']?.split(',');
const _quickCases = {
  'small-dark-ar-x1',
  'small-light-ar-x1',
  'small-dark-en-x2',
};

/// One screen to draw: how to reach it once the app is open, signed in or not.
typedef Reach = Future<void> Function(
  WidgetTester tester,
  AppLanguage language,
);

typedef PrepareApi = void Function(FakeApi api);

/// A two-item reading the server wants the person to check: the review card (REC-02).
void _reviewApi(FakeApi api) => api.answer(
  'ai.parseExpense',
  (_) => {
    'decision': 'review',
    'classificationLogId': 1,
    'items': [
      {
        'amount': 60,
        'type': 'expense',
        'category': 'مواصلات',
        'subCategory': 'أوبر/كريم',
        'description': 'Uber',
        'purpose': {'category': 'transport', 'sub': 'ride_apps'},
        'reviewReasons': ['model_doubt:category'],
      },
      {
        'amount': 45,
        'type': 'expense',
        'category': 'أكل وشرب',
        'subCategory': 'قهوة وكافيه',
        'description': 'قهوة',
      },
    ],
  },
);

Future<void> _sendSentence(WidgetTester tester, AppLanguage language) async {
  await tester.enterText(find.byType(TextField), 'قهوة 45 وأوبر 60');
  await tester.testTextInput.receiveAction(TextInputAction.send);
  await tester.pumpAndSettle();
}

final _screens = <(String, bool, PrepareApi?, Reach)>[
  ('sign-in', false, null, (tester, _) async {}),
  ('record', true, null, (tester, _) async {}),
  (
    'pending-questions',
    true,
    (api) {
      api.answer(
        'expense.getPendingClarifications',
        (_) => [
          {
            'id': 51,
            'originalText': 'دفعت 400 جنيه لمحمد امبارح',
            'question': 'الـ 400 جنيه لمحمد كانت سلفة ولا مصروف على إيه؟',
          },
        ],
      );
    },
    (tester, _) async {},
  ),
  ('review-card', true, _reviewApi, _sendSentence),
  (
    'review-fix',
    true,
    _reviewApi,
    (tester, language) async {
      await _sendSentence(tester, language);
      await tester.tap(find.text(inlineName('Uber')));
      await tester.pumpAndSettle();
    },
  ),
  (
    'transactions',
    true,
    null,
    (tester, language) async {
      await tester.tap(
        find.text(language == AppLanguage.english ? 'See all' : 'الكل'),
      );
      await tester.pumpAndSettle();
    },
  ),
  (
    'transaction',
    true,
    null,
    (tester, _) async {
      final row = find.text(inlineName('Talabat')).first;
      await tester.ensureVisible(row);
      await tester.pumpAndSettle();
      await tester.tap(row);
      await tester.pumpAndSettle();
    },
  ),
  (
    'edit-transaction',
    true,
    null,
    (tester, language) async {
      final row = find.text(inlineName('Talabat')).first;
      await tester.ensureVisible(row);
      await tester.pumpAndSettle();
      await tester.tap(row);
      await tester.pumpAndSettle();
      final editRow = find.text(
        language == AppLanguage.english ? 'Edit transaction' : 'تعديل العملية',
      );
      await tester.ensureVisible(editRow);
      await tester.pumpAndSettle();
      await tester.tap(editRow);
      await tester.pumpAndSettle();
    },
  ),
  (
    'stats',
    true,
    null,
    (tester, language) async {
      await tester.tap(
        find.text(language == AppLanguage.english ? 'Stats' : 'إحصائيات').last,
      );
      await tester.pumpAndSettle();
    },
  ),
  (
    'category',
    true,
    null,
    (tester, language) async {
      await tester.tap(
        find.text(language == AppLanguage.english ? 'Stats' : 'إحصائيات').last,
      );
      await tester.pumpAndSettle();
      final row = find.text('أكل وشرب');
      await tester.ensureVisible(row);
      await tester.pumpAndSettle();
      await tester.tap(row);
      await tester.pumpAndSettle();
    },
  ),
  (
    'more',
    true,
    null,
    (tester, language) async {
      await tester.tap(
        find.text(language == AppLanguage.english ? 'More' : 'المزيد').last,
      );
      await tester.pumpAndSettle();
    },
  ),
  ('wallets', true, null, _openWallets),
  (
    'wallet',
    true,
    null,
    (tester, language) async {
      await _openWallets(tester, language);
      await tester.tap(find.text('كارت CIB'));
      await tester.pumpAndSettle();
    },
  ),
  (
    'manual-record',
    true,
    null,
    (tester, _) async {
      final btn = find.byIcon(Icons.add_rounded);
      await tester.tap(btn);
      await tester.pumpAndSettle();
    },
  ),
  (
    'calendar',
    true,
    answerSampleCalendar,
    (tester, language) async {
      await tester.tap(
        find.text(language == AppLanguage.english ? 'Calendar' : 'تقويم').last,
      );
      await tester.pumpAndSettle();
    },
  ),
  (
    'calendar-commitments',
    true,
    (api) {
      answerSampleCalendar(api);
      answerSampleCommitments(api);
    },
    (tester, language) async {
      await tester.tap(
        find.text(language == AppLanguage.english ? 'Calendar' : 'تقويم').last,
      );
      await tester.pumpAndSettle();
      await tester.drag(find.byType(ListView).first, const Offset(0, -560));
      await tester.pumpAndSettle();
    },
  ),
  (
    'calendar-day-due',
    true,
    (api) {
      answerSampleCalendar(api);
      answerSampleCommitments(api);
    },
    (tester, language) async {
      await tester.tap(
        find.text(language == AppLanguage.english ? 'Calendar' : 'تقويم').last,
      );
      await tester.pumpAndSettle();
      final day = find.text('12');
      await _reveal(tester, day);
      await tester.tap(day.first);
      await tester.pumpAndSettle();
    },
  ),
  ('commitments', true, _commitmentsApi, _push('/commitments')),
  (
    'commitments-scrolled',
    true,
    _commitmentsApi,
    (tester, language) async {
      await _push('/commitments')(tester, language);
      await tester.drag(find.byType(ListView).last, const Offset(0, -700));
      await tester.pumpAndSettle();
    },
  ),
  ('commitment-fridge', true, _commitmentsApi, _push('/commitments/1')),
  ('commitment-add', true, _commitmentsApi, _push('/commitments/add')),
  (
    'commitment-subscriptions',
    true,
    _commitmentsApi,
    (tester, language) async {
      await _push('/commitments/add')(tester, language);
      await tester.tap(find.byKey(const ValueKey('type-subscription')));
      await tester.pumpAndSettle();
    },
  ),
  (
    'commitment-netflix-form',
    true,
    _commitmentsApi,
    (tester, language) async {
      await _push('/commitments/add')(tester, language);
      await tester.tap(find.byKey(const ValueKey('type-subscription')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('brand-netflix')));
      await tester.pumpAndSettle();
    },
  ),
  (
    'commitment-installment-form',
    true,
    _commitmentsApi,
    (tester, language) async {
      await _push('/commitments/add')(tester, language);
      await tester.tap(find.byKey(const ValueKey('type-installment')));
      await tester.pumpAndSettle();
    },
  ),
  (
    'commitment-gam3eya-form',
    true,
    _commitmentsApi,
    (tester, language) async {
      await _push('/commitments/add')(tester, language);
      final tile = find.byKey(const ValueKey('type-gam3eya'));
      await _reveal(tester, tile);
      await tester.tap(tile);
      await tester.pumpAndSettle();
    },
  ),
  (
    'commitment-pay',
    true,
    _commitmentsApi,
    (tester, language) async {
      await _push('/commitments')(tester, language);
      final row = find.byKey(const ValueKey('upcoming-2-2026-11-12'));
      await _reveal(tester, row);
      await tester.tap(
        find.descendant(of: row, matching: find.byType(TextButton)),
      );
      await tester.pumpAndSettle();
    },
  ),
  ('commitment-property-form', true, _commitmentsApi, _openType('property')),
  ('commitment-school-form', true, _commitmentsApi, _openType('school')),
  ('commitment-bill-form', true, _commitmentsApi, _openType('bill')),
  ('commitment-debt-form', true, _commitmentsApi, _openType('debt')),
  ('commitment-loan-form', true, _commitmentsApi, _openType('loan')),
  ('commitment-income-form', true, _commitmentsApi, _openType('income')),
  (
    'commitments-prompt',
    true,
    (api) {
      answerSampleMoney(api);
      answerSampleCommitments(api, withQuestions: true);
    },
    (tester, _) async {},
  ),
  ('ai', true, answerSampleMoney, _openAi),
  ('ai-report', true, answerSampleMoney, _aiTab(1)),
  ('ai-compare', true, answerSampleMoney, _aiTab(2)),
  ('ai-yearly', true, answerSampleMoney, _aiTab(3)),
  ('assistant-picker', true, answerSampleMoney, _openAssistantPicker),
  ('voice-trial', true, answerSampleMoney, _openTrial),
  ('voice-busy', true, answerSampleMoney, _openBusy),
  ('voice-call', true, answerSampleMoney, _openCall()),
  ('voice-call-draft', true, answerSampleMoney, _openCall(draft: true)),
  ('voice-call-ended', true, answerSampleMoney, _openCall(ended: true)),
  for (final path in const [
    '/more/settings',
    '/more/profile',
    '/more/money-prefs',
    '/more/sessions',
    '/more/onboarding',
    '/more/help',
    '/more/plan',
    '/more/cancel-plan',
    '/more/terms',
    '/more/data-stored',
    '/more/capture',
    '/more/capture-settings',
    '/more/contacts',
    '/more/budgets',
    '/more/goals',
    '/more/seasons',
    '/more/export',
    '/more/business',
    '/more/whatsapp',
    '/more/security',
    '/more/security/pin',
    '/notifications',
    '/search',
    '/settings/notifications',
  ])
    (
      path.substring(1).replaceAll('/', '-'),
      true,
      answerSampleMoney,
      _push(path),
    ),
  // The iPhone's bank messages and the accounts made from them (decision 0069).
  ('ios-more-start', true, _iPhoneApi, _openMore),
  ('ios-setup-consent', true, _iPhoneNotConnected, _startSetup),
  (
    'ios-setup-pick',
    true,
    _iPhoneApi,
    (tester, language) async {
      await _startSetup(tester, language);
      await tester.tap(find.byKey(const ValueKey('shape-جم')));
      await tester.tap(find.byKey(const ValueKey('shape-جنيه')));
      await tester.pumpAndSettle();
    },
  ),
  ('ios-setup-add', true, _iPhoneApi, _toAdd),
  (
    'ios-setup-turn-on',
    true,
    _iPhoneApi,
    (tester, language) async {
      await _toAdd(tester, language);
      await tester.tap(find.text('ضفته خلاص'));
      await tester.pumpAndSettle();
    },
  ),
  (
    'ios-setup-check',
    true,
    _iPhoneApi,
    (tester, language) async {
      await _toAdd(tester, language);
      await tester.tap(find.text('ضفته خلاص'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('شغّلته خلاص'));
      await tester.pumpAndSettle();
    },
  ),
  (
    'ios-setup-done',
    true,
    _iPhoneApi,
    (tester, language) async {
      await _toAdd(tester, language);
      for (final step in ['ضفته خلاص', 'شغّلته خلاص', 'أيوه، كده']) {
        await tester.tap(find.text(step));
        await tester.pumpAndSettle();
      }
    },
  ),
  (
    'ios-setup-banner',
    true,
    _iPhoneApi,
    (tester, language) async {
      await _push('/more/bank-setup?view=done')(tester, language);
      await tester.ensureVisible(
        find.text('إشعار «Running…» اللي بيظهر كل مرة؟'),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('إشعار «Running…» اللي بيظهر كل مرة؟'));
      await tester.pumpAndSettle();
    },
  ),
  ('ios-more-running', true, _iPhoneRunning, _openMore),
  ('accounts-from-messages', true, _accountsApi, _openWallets),
  (
    'account-made-from-messages',
    true,
    _accountsApi,
    (tester, language) async {
      await _openWallets(tester, language);
      await tester.tap(find.text('بنك QNB ••1234'));
      await tester.pumpAndSettle();
    },
  ),
  (
    'account-credit',
    true,
    _accountsApi,
    (tester, language) async {
      await _openWallets(tester, language);
      await tester.tap(find.text('فيزا CIB كريدت'));
      await tester.pumpAndSettle();
    },
  ),
  (
    'account-form',
    true,
    _accountsApi,
    (tester, language) async {
      await _openWallets(tester, language);
      await tester.ensureVisible(find.text('ضيف محفظة أو كارت'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('ضيف محفظة أو كارت'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('account-kind-card')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('card-kind-credit')));
      await tester.pumpAndSettle();
    },
  ),
];

/// Scrolls the screen's list until [finder] is built and on screen: a long list builds only what it shows.
Future<void> _reveal(WidgetTester tester, Finder finder) async {
  if (finder.evaluate().isEmpty) {
    await tester.scrollUntilVisible(
      finder,
      200,
      scrollable: find.byType(Scrollable).first,
    );
  }
  await tester.ensureVisible(finder.first);
  await tester.pumpAndSettle();
}

/// The add flow opened on one type's form.
Reach _openType(String type) => (tester, language) async {
  await _push('/commitments/add')(tester, language);
  final tile = find.byKey(ValueKey('type-$type'));
  await _reveal(tester, tile);
  await tester.tap(tile);
  await tester.pumpAndSettle();
};

void _commitmentsApi(FakeApi api) {
  answerSampleMoney(api);
  answerSampleCommitments(api);
}

Reach _push(String path) => (tester, _) async {
  // Any page under the router: iOS has its own tab bar, not Material's NavigationBar.
  unawaited(
    GoRouter.of(tester.element(find.byType(Scaffold).first)).push(path),
  );
  await tester.pumpAndSettle();
};

Future<void> _openAi(WidgetTester tester, AppLanguage language) async {
  await tester.tap(
    find.text(language == AppLanguage.english ? 'AI Center' : 'مركز AI').last,
  );
  await tester.pumpAndSettle();
}

/// What a trial call means, before the first one (decision 0087).
Future<void> _openTrial(WidgetTester tester, AppLanguage language) async {
  unawaited(showVoiceTrialSheet(tester.element(find.byType(Scaffold).first)));
  await tester.pumpAndSettle();
}

/// Every call line is busy (decision 0087).
Future<void> _openBusy(WidgetTester tester, AppLanguage language) async {
  unawaited(
    showVoiceBusySheet(
      tester.element(find.byType(Scaffold).first),
      message: 'كل الخطوط مشغولة دلوقتي. غالبًا هيفضى خط خلال دقيقة تقريبًا، وتقدر تكمل بالكتابة في الشات.',
    ),
  );
  await tester.pumpAndSettle();
}

/// The choice of assistant (decision 0085): Loji and Hazem, Hazem chosen.
Future<void> _openAssistantPicker(
  WidgetTester tester,
  AppLanguage language,
) async {
  unawaited(
    AssistantPickerSheet.show(
      tester.element(find.byType(Scaffold).first),
      personas: const [
        AssistantPersona(
          id: 'loji',
          nameAr: 'لوجي',
          nameEn: 'Loji',
          gender: AssistantGender.female,
          taglineAr: 'دمها خفيف وبتهزر، وفاهمة في الفلوس وبتقولك الصراحة.',
          taglineEn: 'Light-hearted and quick to laugh, knows money and tells you straight.',
        ),
        AssistantPersona(
          id: 'hazem',
          nameAr: 'حازم',
          nameEn: 'Hazem',
          gender: AssistantGender.male,
          taglineAr:
              'هادي وصريح، كلامه قليل ومحدد، وبيفكّرك باللي وعدت نفسك بيه.',
          taglineEn: 'Calm and direct, few words, keeps you to what you promised yourself.',
        ),
      ],
      initialId: 'hazem',
    ),
  );
  await tester.pumpAndSettle();
}

/// The sockets of the call screens drawn here: a call is started on a fake socket and told what the server would say.
final _callSockets = FakeVoiceSocketFactory();

/// The live call screen: connected and listening, with a draft waiting for «تأكيد», or ended with its summary.
Reach _openCall({
  bool draft = false,
  bool ended = false,
}) => (tester, language) async {
  final container = ProviderScope.containerOf(
    tester.element(find.byType(SmartSpendApp)),
  );
  final controller = container.read(voiceCallControllerProvider.notifier);
  unawaited(
    controller.start(
      const VoiceCallLaunch(
        callId: 'vc_0123456789abcdef',
        ticket: 'tk_abcdefghijklmnopqrstuvwxyz',
        maxSeconds: 300,
        notification: CallNotificationTexts(
          title: 'call',
          text: 'call',
          channelName: 'call',
          endLabel: 'end',
        ),
      ),
      microphoneAllowed: true,
    ),
  );
  await tester.pump(const Duration(milliseconds: 50));
  await tester.pump(const Duration(milliseconds: 50));
  final socket = _callSockets.last;
  socket.receive(readyMessage());
  if (draft || ended) {
    socket.receive({
      'type': 'caption',
      'role': 'user',
      'text': language == AppLanguage.english
          ? 'I spent 50 on transport and 70 on breakfast'
          : 'دفعت 50 مواصلات و70 فطار',
    });
  }
  if (draft) {
    socket.receive({
      'type': 'card',
      'card': {
        'kind': 'draft',
        'draftId': 'draft_0123456789',
        'title': language == AppLanguage.english ? 'Two expenses' : 'مصروفين',
        'items': [
          {
            'label': language == AppLanguage.english ? 'Transport' : 'مواصلات',
            'amount': 50,
          },
          {
            'label': language == AppLanguage.english ? 'Breakfast' : 'فطار',
            'amount': 70,
          },
        ],
        'total': 120,
        'status': 'pending',
        'expiresAt': '2099-01-01T00:00:00.000Z',
      },
    });
  }
  if (ended) {
    socket.receive({
      'type': 'ended',
      'reason': 'time_limit',
      'summary': {
        'done': [
          language == AppLanguage.english
              ? 'Saved two expenses, 120 EGP'
              : 'اتسجّل مصروفين بـ 120 ج.م',
        ],
        'notDone': <Object?>[],
        'billedSeconds': 95,
      },
    });
    socket.drop();
  }
  await tester.pump(const Duration(milliseconds: 50));
  await tester.pump(const Duration(milliseconds: 50));
  unawaited(openVoiceCallScreen(tester.element(find.byType(Scaffold).first)));
  await tester.pumpAndSettle();
};

Reach _aiTab(int index) => (tester, language) async {
  await _openAi(tester, language);
  final tab = find.byType(Tab).at(index);
  await tester.ensureVisible(tab);
  await tester.pumpAndSettle();
  await tester.tap(tab);
  await tester.pumpAndSettle();
};

Future<void> _openWallets(WidgetTester tester, AppLanguage language) async {
  final english = language == AppLanguage.english;
  await tester.tap(find.text(english ? 'More' : 'المزيد').last);
  await tester.pumpAndSettle();
  final entry = find.text(english ? 'Wallets and cards' : 'المحافظ والكروت');
  await tester.ensureVisible(entry);
  await tester.pumpAndSettle();
  await tester.tap(entry);
  await tester.pumpAndSettle();
}

Future<void> _loadFonts() async {
  final cairo = FontLoader('packages/smartspend_ui/Cairo')
    ..addFont(
      _bytes('../packages/smartspend_ui/assets/fonts/Cairo-Variable.ttf'),
    );
  await cairo.load();
  // The icon font of the Flutter SDK this test runs on, found by walking up from its test runner. Its name has
  // capitals on disk; Windows matches it either way, Linux and macOS only as written.
  var dir = File(Platform.resolvedExecutable).parent;
  const iconFonts = [
    'cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
    'cache/artifacts/material_fonts/materialicons-regular.otf',
  ];
  String? found() => iconFonts
      .map((name) => '${dir.path}/$name')
      .where((path) => File(path).existsSync())
      .firstOrNull;
  while (found() == null && dir.parent.path != dir.path) {
    dir = dir.parent;
  }
  final icons = FontLoader('MaterialIcons')..addFont(_bytes(found()!));
  await icons.load();
}

Future<ByteData> _bytes(String path) async =>
    ByteData.sublistView(await File(path).readAsBytes());

final _frame = GlobalKey();

/// The phone's capture side for the screen being drawn; a screen's API set-up may make it an iPhone.
var _capture = FakeBankCapture();

Future<void> _open(
  WidgetTester tester, {
  required bool signedIn,
  required AppLanguage language,
  PrepareApi? prepareApi,
}) async {
  StaggeredReveal.resetSession();
  _capture = FakeBankCapture();
  final api = FakeApi()..answer('localAuth.me', (_) => phoneUser());
  answerSampleMonth(api);
  prepareApi?.call(api);
  await tester.pumpWidget(
    RepaintBoundary(
      key: _frame,
      child: ProviderScope(
        key: UniqueKey(),
        overrides: [
          appConfigProvider.overrideWithValue(
            AppConfig(
              environment: 'development',
              apiBaseUri: Uri.parse('http://localhost:3000'),
              userAgent: 'SmartSpend-Mobile (render)',
            ),
          ),
          installMarkerProvider.overrideWithValue(MemoryInstallMarker()),
          sessionStoreProvider.overrideWithValue(
            MemorySessionStore(signedIn ? 'render-session' : null),
          ),
          httpClientProvider.overrideWithValue(api.client),
          ledgerStoreProvider.overrideWithValue(MemoryLedgerStore()),
          outboxRetryDelaysProvider.overrideWithValue(const []),
          lockStoreProvider.overrideWithValue(MemoryLockStore()),
          deviceLockProvider.overrideWithValue(FakeDeviceLock()),
          bankCaptureProvider.overrideWithValue(_capture),
          preferencesStoreProvider.overrideWithValue(MemoryPreferencesStore()),
          initialPreferencesProvider.overrideWithValue(
            DevicePreferences(language: language),
          ),
          storePurchasesProvider.overrideWithValue(const NoStorePurchases()),
          callAudioProvider.overrideWithValue(FakeCallAudio()),
          voiceSocketFactoryProvider.overrideWithValue(_callSockets.call),
        ],
        child: LogoImageScope(
          imageFor: _logoImage,
          child: const SmartSpendApp(),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

/// The logos the server fetched, read from a local folder (SMARTSPEND_RENDER_LOGOS: the files the brand-logos job
/// stored, named `<slug>-<hash>.png`), so the pictures show the real logos without the network.
final _logoDir = Platform.environment['SMARTSPEND_RENDER_LOGOS'];

ImageProvider? _logoImage(String url) {
  final dir = _logoDir;
  final slug = RegExp(r'/brand-logos/([a-z0-9_]+)').firstMatch(url)?.group(1);
  if (dir == null || slug == null) return null;
  final files = Directory(dir)
      .listSync()
      .whereType<File>()
      .where((file) => file.uri.pathSegments.last.startsWith('$slug-'))
      .toList();
  return files.isEmpty ? null : MemoryImage(files.first.readAsBytesSync());
}

Future<void> _save(WidgetTester tester, String name) async {
  // Images decode on the engine's own time: let it finish before drawing.
  await tester.runAsync(
    () => Future<void>.delayed(const Duration(milliseconds: 300)),
  );
  await tester.pump();
  await tester.runAsync(() async {
    final boundary =
        _frame.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final image = await boundary.toImage(pixelRatio: 2);
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    final file = File('$_outDir/$name.png');
    await file.parent.create(recursive: true);
    await file.writeAsBytes(png!.buffer.asUint8List());
  });
}

void main() {
  setUpAll(() async {
    sampleCommitmentLogos = _logoDir != null;
    if (_outDir != null) await _loadFonts();
  });

  for (final (screen, signedIn, prepareApi, reach) in _screens) {
    final only = _only;
    if (only != null && !only.split(',').contains(screen)) continue;
    testWidgets('renders $screen', skip: _outDir == null, (tester) async {
      for (final (platformName, platform) in _platforms) {
        debugDefaultTargetPlatformOverride = platform;
        final prefix = _platformChoice == null ? '' : '$platformName-';
        for (final (sizeName, size)
            in platform == TargetPlatform.iOS ? _iosSizes : _sizes) {
          for (final (themeName, brightness) in _themes) {
            for (final (languageName, language) in _languages) {
              for (final (scaleName, scale) in _scales) {
                final name = '$sizeName-$themeName-$languageName-$scaleName';
                if (_quick && !_quickCases.contains(name)) continue;
                if (_cases?.contains(name) == false) continue;
                tester.view
                  ..physicalSize = size * 2
                  ..devicePixelRatio = 2;
                tester.platformDispatcher
                  ..platformBrightnessTestValue = brightness
                  ..textScaleFactorTestValue = scale;
                await _open(
                  tester,
                  signedIn: signedIn,
                  language: language,
                  prepareApi: prepareApi,
                );
                await reach(tester, language);
                await _save(tester, '$screen/$prefix$name');
              }
            }
          }
        }
      }
      debugDefaultTargetPlatformOverride = null;
      tester.view.reset();
      tester.platformDispatcher.clearAllTestValues();
    });
  }
}

// ─── The iPhone's bank messages (decision 0069) ───

const _shortcutWords = ['جم', 'EGP', 'جنيه', 'ج.م'];

void _iPhone({bool connected = true, Map<String, int>? runs}) {
  _capture
    ..method = CaptureMethod.shortcutsAutomation
    ..access = CaptureAccess.unknown
    ..iosMajorVersion = 27
    ..shortcutRuns = runs
    ..setup = connected
        ? CaptureSetup(
            baseUrl: 'http://localhost:3000',
            deviceToken: 'cap_device-token',
            ownerKey: 'local:42',
            language: 'ar',
          )
        : null;
}

void _shortcutsApi(FakeApi api) => api
  ..answer(
    'capture.iosShortcuts',
    (_) => {
      'published': true,
      'shortcuts': [
        for (final (index, word) in _shortcutWords.indexed)
          {
            'word': word,
            'url':
                'https://www.icloud.com/shortcuts/0123456789abcdef0123456789abcde$index',
            'version': 5,
            'common': index < 2,
            'suggested': false,
          },
      ],
    },
  )
  ..answer(
    'capture.status',
    (_) => {
      'enabled': true,
      'consented': true,
      'automatic': true,
      'aiReading': true,
      'questionsEnabled': true,
      'walletTypesEnabled': true,
      'consentTextVersion': '2026-12-09',
      'limit': 0,
    },
  );

void _iPhoneApi(FakeApi api) {
  _iPhone();
  _shortcutsApi(api);
}

void _iPhoneNotConnected(FakeApi api) {
  _iPhone(connected: false);
  _shortcutsApi(api);
}

void _iPhoneRunning(FakeApi api) {
  _iPhone(
    runs: {
      'جم': DateTime.now()
          .subtract(const Duration(hours: 2))
          .millisecondsSinceEpoch,
    },
  );
  _shortcutsApi(api);
}

Future<void> _openMore(WidgetTester tester, AppLanguage language) async {
  await tester.tap(
    find.text(language == AppLanguage.english ? 'More' : 'المزيد').last,
  );
  await tester.pumpAndSettle();
}

Future<void> _startSetup(WidgetTester tester, AppLanguage language) async {
  await _openMore(tester, language);
  await tester.tap(find.byKey(const ValueKey('ios-bank-start')));
  await tester.pumpAndSettle();
}

Future<void> _toAdd(WidgetTester tester, AppLanguage language) async {
  await _startSetup(tester, language);
  await tester.tap(find.byKey(const ValueKey('shape-جم')));
  await tester.pumpAndSettle();
  await tester.tap(find.text('كمّل · اختصار واحد'));
  await tester.pumpAndSettle();
}

/// Accounts as the server gives them after a few bank messages: cash, a bank account with its debit card, a credit
/// card with its limit, a Vodafone Cash wallet, and an account just made from QNB's messages.
void _accountsApi(FakeApi api) {
  final today = DateTime.now().toUtc().toIso8601String();
  api.answer(
    'wallet.getWallets',
    (_) => [
      {
        'id': 1,
        'name': 'كاش',
        'provider': 'Cash',
        'balance': '1250.00',
        'currentBalance': 1250,
        'balanceObservedAt': today,
        'balanceKind': 'cash',
      },
      {
        'id': 2,
        'name': 'حساب CIB الجاري',
        'provider': 'CIB',
        'balance': '18400.00',
        'currentBalance': 18400,
        'balanceObservedAt': today,
        'balanceKind': 'bank',
        'captureSourceSlug': 'cib',
        'lastFourDigits': '1234',
        'extraDigits': ['4821'],
      },
      {
        'id': 3,
        'name': 'فيزا CIB كريدت',
        'provider': 'Visa',
        'balance': '-3400.00',
        'currentBalance': -3400,
        'balanceObservedAt': today,
        'balanceKind': 'credit',
        'cashBalanceIncluded': false,
        'captureSourceSlug': 'cib',
        'lastFourDigits': '7712',
        'creditLimit': 20000,
        'creditPosition': true,
        'owed': 3400,
        'available': 16600,
      },
      {
        'id': 4,
        'name': 'فودافون كاش',
        'provider': 'VodafoneCash',
        'balance': '2140.00',
        'currentBalance': 2140,
        'balanceObservedAt': today,
        'balanceKind': 'cash',
        'captureSourceSlug': 'vodafone_cash',
      },
      {
        'id': 5,
        'name': 'بنك QNB ••1234',
        'provider': 'QNB',
        'balance': '0.00',
        'currentBalance': 0,
        'balanceKind': 'debit',
        'captureSourceSlug': 'qnb',
        'lastFourDigits': '1234',
        'fromMessages': 'new',
      },
    ],
  );
  api.answer(
    'capture.sources',
    (_) => {
      'version': 1,
      'sources': [
        {
          'slug': 'cib',
          'kind': 'bank',
          'nameAr': 'البنك التجاري الدولي',
          'nameEn': 'CIB',
        },
        {'slug': 'qnb', 'kind': 'bank', 'nameAr': 'بنك QNB', 'nameEn': 'QNB'},
        {
          'slug': 'vodafone_cash',
          'kind': 'wallet',
          'nameAr': 'فودافون كاش',
          'nameEn': 'Vodafone Cash',
        },
      ],
    },
  );
}
