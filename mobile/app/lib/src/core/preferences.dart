import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';

import 'providers.dart';

/// The interface language. Arabic is the source and the default; everything the app itself writes follows the choice,
/// while what people type, say and name stays as they wrote it
/// (docs/decisions/0088-the-interface-language-is-the-whole-language.md).
enum AppLanguage {
  arabic('ar'),
  english('en');

  const AppLanguage(this.code);

  final String code;

  Locale get locale => Locale(code);

  static AppLanguage fromCode(Object? code) =>
      code == english.code ? english : arabic;
}

enum ThemeChoice {
  system('system'),
  light('light'),
  dark('dark');

  const ThemeChoice(this.code);
  final String code;

  static ThemeChoice fromCode(Object? code) => switch (code) {
    'light' => ThemeChoice.light,
    'dark' => ThemeChoice.dark,
    _ => ThemeChoice.system,
  };
}

/// Choices that belong to the phone, not to the account: they stay through signing out, so the sign-in screen
/// already speaks the person's language.
final class DevicePreferences {
  const DevicePreferences({
    this.language = AppLanguage.arabic,
    this.themeChoice = ThemeChoice.system,
    this.captureInstallationId,
    this.supportDraft = const SupportDraft(),
    this.iosShortcutsPicked = const [],
    this.iosShortcutsTurnedOn = const [],
    this.callVoice,
    this.pushOfferCount = 0,
    this.pushOfferedAt,
    this.pushPermissionDenied = false,
    this.holdToRecord = false,
    this.paydayTip = const PaydayTipRecord(),
    this.aiConsent,
    this.workMode,
  });

  final AppLanguage language;
  final ThemeChoice themeChoice;

  /// This installation's id for bank message capture (`capture.registerDevice`): kept through signing out, so
  /// registering again replaces the same device instead of adding one.
  final String? captureInstallationId;

  /// The message to the support team that was typed and not sent yet. Unlike the rest it is a person's, so it names
  /// its account and goes when that account leaves the phone.
  final SupportDraft supportDraft;

  /// The iPhone shortcut words this phone's person picked and has not finished setting up (decision 0069): the
  /// More tab offers to finish them.
  final List<String> iosShortcutsPicked;

  /// The words they said they turned on: waiting for a first message to prove it (`shortcutRuns`).
  final List<String> iosShortcutsTurnedOn;

  /// The id of the voice this phone's person picked last for the live call. It is preselected next time while the
  /// admin still offers it.
  final String? callVoice;

  /// How many times the app offered notifications after a save, and when last (`offerPushAfterSave`): it offers
  /// at most three times, a week apart, and never once the phone allows them.
  final int pushOfferCount;
  final DateTime? pushOfferedAt;

  /// Whether the phone already refused push permission when asked, so Settings › Notifications can send the person
  /// straight to the phone's notification settings instead of asking again.
  final bool pushPermissionDenied;

  /// The mic records only while held; false (the default) is one tap to start and one to send.
  final bool holdToRecord;

  /// How far the Calendar's payday-month line has gone on this phone (`PaydayTipController`).
  final PaydayTipRecord paydayTip;

  /// The account and the text version of the person's last known yes to AI reading (`AiConsentController`), so that a
  /// phone that starts without a network does not ask again. The server holds the yes itself.
  final String? aiConsent;

  /// Work mode as the person left it on; null in personal mode. It names its account and goes when that account signs
  /// out.
  final WorkModeRecord? workMode;

  /// These choices with [aiConsent] set, or forgotten when null.
  DevicePreferences withAiConsent(String? aiConsent) =>
      DevicePreferences.fromJson({...toJson(), 'aiConsent': aiConsent});

  /// These choices with [workMode] set, or off when null.
  DevicePreferences withWorkMode(WorkModeRecord? workMode) =>
      DevicePreferences.fromJson({...toJson(), 'workMode': workMode?.toJson()});

  DevicePreferences copyWith({
    AppLanguage? language,
    ThemeChoice? themeChoice,
    String? captureInstallationId,
    SupportDraft? supportDraft,
    List<String>? iosShortcutsPicked,
    List<String>? iosShortcutsTurnedOn,
    String? callVoice,
    int? pushOfferCount,
    DateTime? pushOfferedAt,
    bool? pushPermissionDenied,
    bool? holdToRecord,
    PaydayTipRecord? paydayTip,
  }) => DevicePreferences(
    language: language ?? this.language,
    themeChoice: themeChoice ?? this.themeChoice,
    captureInstallationId: captureInstallationId ?? this.captureInstallationId,
    supportDraft: supportDraft ?? this.supportDraft,
    iosShortcutsPicked: iosShortcutsPicked ?? this.iosShortcutsPicked,
    iosShortcutsTurnedOn: iosShortcutsTurnedOn ?? this.iosShortcutsTurnedOn,
    callVoice: callVoice ?? this.callVoice,
    pushOfferCount: pushOfferCount ?? this.pushOfferCount,
    pushOfferedAt: pushOfferedAt ?? this.pushOfferedAt,
    pushPermissionDenied: pushPermissionDenied ?? this.pushPermissionDenied,
    holdToRecord: holdToRecord ?? this.holdToRecord,
    paydayTip: paydayTip ?? this.paydayTip,
    aiConsent: aiConsent,
    workMode: workMode,
  );

  Map<String, Object?> toJson() => {
    'version': 1,
    'language': language.code,
    'themeChoice': themeChoice.code,
    'captureInstallationId': ?captureInstallationId,
    if (!supportDraft.isEmpty) 'supportDraft': supportDraft.toJson(),
    if (iosShortcutsPicked.isNotEmpty) 'iosShortcutsPicked': iosShortcutsPicked,
    if (iosShortcutsTurnedOn.isNotEmpty)
      'iosShortcutsTurnedOn': iosShortcutsTurnedOn,
    'callVoice': ?callVoice,
    if (pushOfferCount > 0) 'pushOfferCount': pushOfferCount,
    'pushOfferedAt': ?pushOfferedAt?.toUtc().toIso8601String(),
    if (pushPermissionDenied) 'pushPermissionDenied': true,
    if (holdToRecord) 'holdToRecord': true,
    if (paydayTip.salaryDay != null) 'paydayTip': paydayTip.toJson(),
    'aiConsent': ?aiConsent,
    'workMode': ?workMode?.toJson(),
  };

  static DevicePreferences fromJson(Map<String, Object?> json) =>
      DevicePreferences(
        language: AppLanguage.fromCode(json['language']),
        themeChoice: ThemeChoice.fromCode(json['themeChoice']),
        captureInstallationId: switch (json['captureInstallationId']) {
          final String id when id.isNotEmpty => id,
          _ => null,
        },
        supportDraft: SupportDraft.fromJson(json['supportDraft']),
        iosShortcutsPicked: _words(json['iosShortcutsPicked']),
        iosShortcutsTurnedOn: _words(json['iosShortcutsTurnedOn']),
        callVoice: switch (json['callVoice']) {
          final String id when id.isNotEmpty && id.length <= 64 => id,
          _ => null,
        },
        pushOfferCount: switch (json['pushOfferCount']) {
          final int count when count >= 0 => count,
          _ => 0,
        },
        pushOfferedAt: switch (json['pushOfferedAt']) {
          final String at => DateTime.tryParse(at),
          _ => null,
        },
        pushPermissionDenied: json['pushPermissionDenied'] == true,
        holdToRecord: json['holdToRecord'] == true,
        paydayTip: PaydayTipRecord.fromJson(json['paydayTip']),
        aiConsent: switch (json['aiConsent']) {
          final String mark when mark.isNotEmpty => mark,
          _ => null,
        },
        workMode: WorkModeRecord.fromJson(json['workMode']),
      );
}

/// Work mode kept through closing the app: whose it is (`accountKeyOf`) and the business that entries go to, so what is
/// recorded before the server answers, or without a network, still goes there.
final class WorkModeRecord {
  const WorkModeRecord({
    required this.accountKey,
    this.businessId,
    this.businessName,
  });

  final String accountKey;
  final int? businessId;
  final String? businessName;

  Map<String, Object?> toJson() => {
    'accountKey': accountKey,
    'businessId': ?businessId,
    'businessName': ?businessName,
  };

  static WorkModeRecord? fromJson(Object? json) => switch (json) {
    {'accountKey': final String key} when key.isNotEmpty => WorkModeRecord(
      accountKey: key,
      businessId: switch (json['businessId']) {
        final int id when id > 0 => id,
        _ => null,
      },
      businessName: switch (json['businessName']) {
        final String name => name,
        _ => null,
      },
    ),
    _ => null,
  };
}

/// What a person typed for the support team and has not sent, with the account it belongs to (`accountKeyOf`; null when
/// the app opened offline and the server had not named the person yet).
final class SupportDraft {
  const SupportDraft({this.accountKey, this.subject = '', this.message = ''});

  final String? accountKey;
  final String subject;
  final String message;

  bool get isEmpty => subject.isEmpty && message.isEmpty;

  Map<String, Object?> toJson() => {
    'accountKey': ?accountKey,
    'subject': subject,
    'message': message,
  };

  static SupportDraft fromJson(Object? json) => switch (json) {
    {'subject': final String subject, 'message': final String message} =>
      SupportDraft(
        accountKey: switch (json['accountKey']) {
          final String key => key,
          _ => null,
        },
        subject: subject,
        message: message,
      ),
    _ => const SupportDraft(),
  };
}

/// The payday-month line of the Calendar, for the payday it explained: on how many different days it was shown,
/// the last of them (`YYYY-MM-DD`, Cairo), and whether the person closed or opened it.
final class PaydayTipRecord {
  const PaydayTipRecord({
    this.salaryDay,
    this.daysShown = 0,
    this.lastShownDay,
    this.done = false,
  });

  final int? salaryDay;
  final int daysShown;
  final String? lastShownDay;
  final bool done;

  Map<String, Object?> toJson() => {
    'salaryDay': salaryDay,
    'daysShown': daysShown,
    'lastShownDay': ?lastShownDay,
    if (done) 'done': true,
  };

  static PaydayTipRecord fromJson(Object? json) => switch (json) {
    {'salaryDay': final int day} when day >= 1 && day <= 31 => PaydayTipRecord(
      salaryDay: day,
      daysShown: switch (json['daysShown']) {
        final int n when n >= 0 => n,
        _ => 0,
      },
      lastShownDay: switch (json['lastShownDay']) {
        final String d when d.length == 10 => d,
        _ => null,
      },
      done: json['done'] == true,
    ),
    _ => const PaydayTipRecord(),
  };
}

abstract interface class PreferencesStore {
  Future<DevicePreferences> read();
  Future<void> write(DevicePreferences preferences);
}

/// `preferences.json` in the app's private folder. Nothing here is secret.
class FilePreferencesStore implements PreferencesStore {
  FilePreferencesStore([this._directory = getApplicationSupportDirectory]);

  final Future<Directory> Function() _directory;

  Future<File> _file() async => File(
    '${(await _directory()).path}${Platform.pathSeparator}preferences.json',
  );

  @override
  Future<DevicePreferences> read() async {
    try {
      final file = await _file();
      if (!await file.exists()) return const DevicePreferences();
      final data = jsonDecode(await file.readAsString());
      return data is Map<String, Object?>
          ? DevicePreferences.fromJson(data)
          : const DevicePreferences();
    } on Object {
      return const DevicePreferences();
    }
  }

  @override
  Future<void> write(DevicePreferences preferences) async {
    final file = await _file();
    await file.parent.create(recursive: true);
    final temporary = File('${file.path}.tmp');
    await temporary.writeAsString(
      jsonEncode(preferences.toJson()),
      flush: true,
    );
    await temporary.rename(file.path);
  }
}

/// For tests.
class MemoryPreferencesStore implements PreferencesStore {
  MemoryPreferencesStore([this.preferences = const DevicePreferences()]);

  DevicePreferences preferences;

  @override
  Future<DevicePreferences> read() async => preferences;

  @override
  Future<void> write(DevicePreferences preferences) async =>
      this.preferences = preferences;
}

final preferencesStoreProvider = Provider<PreferencesStore>(
  (ref) => FilePreferencesStore(),
);

/// The preferences as `bootstrap()` read them before the first frame, so the app never opens in one language and
/// flips to the other.
/// The phone's preferences as stored now: read again after a write by invalidating it.
final devicePreferencesProvider = FutureProvider<DevicePreferences>(
  (ref) => ref.watch(preferencesStoreProvider).read(),
);

final initialPreferencesProvider = Provider<DevicePreferences>(
  (ref) => const DevicePreferences(),
);

final languageProvider = NotifierProvider<LanguageController, AppLanguage>(
  LanguageController.new,
);

class LanguageController extends Notifier<AppLanguage> {
  @override
  AppLanguage build() => ref.read(initialPreferencesProvider).language;

  Future<void> choose(AppLanguage language) async {
    state = language;
    // The bank transaction notices follow the interface language.
    unawaited(
      ref
          .read(bankCaptureProvider)
          .setLanguage(language.code)
          .catchError((Object _) {}),
    );
    final store = ref.read(preferencesStoreProvider);
    await store.write((await store.read()).copyWith(language: language));
  }
}

final themeModeProvider = NotifierProvider<ThemeModeController, ThemeChoice>(
  ThemeModeController.new,
);

class ThemeModeController extends Notifier<ThemeChoice> {
  @override
  ThemeChoice build() => ref.read(initialPreferencesProvider).themeChoice;

  Future<void> choose(ThemeChoice choice) async {
    state = choice;
    final store = ref.read(preferencesStoreProvider);
    await store.write((await store.read()).copyWith(themeChoice: choice));
  }
}

/// A stored list of shortcut words; anything else is none.
List<String> _words(Object? raw) => [
  for (final word in (raw is List<Object?> ? raw : const <Object?>[]))
    if (word is String && word.isNotEmpty && word.length <= 16) word,
];
