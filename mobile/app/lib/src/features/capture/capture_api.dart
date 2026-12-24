import 'dart:io';

import 'package:smartspend_api/smartspend_api.dart';

/// Whether capture is open on the server, what the person agreed to, and the consent text version to agree to
/// (`capture.status`).
final class CaptureServerStatus {
  const CaptureServerStatus({
    required this.enabled,
    required this.consented,
    required this.consentTextVersion,
    this.aiReading = false,
    this.used = 0,
    this.limit = 0,
    this.held = 0,
    this.heldUntil,
    this.automatic = false,
    this.questionsEnabled = false,
    this.walletTypesEnabled = false,
    this.samples = false,
    this.samplesOffered = false,
    this.questions = false,
    this.companies = const [],
  });

  final bool enabled;
  final bool consented;
  final bool automatic;
  final bool questionsEnabled;
  final bool walletTypesEnabled;
  final String consentTextVersion;

  /// The AI companies that read messages, by name, for the consent text.
  final List<String> companies;

  /// The person lets the admin's model read the messages the code could not read with confidence (decision 0031).
  final bool aiReading;

  /// The person lets us keep their messages, with names and numbers hidden, to improve reading without AI; and
  /// whether the server offers that at all.
  final bool samples;
  final bool samplesOffered;

  /// The person asked to be asked what a payment filed under "general" was for, after it is saved (decision 0049).
  final bool questions;

  /// New payments counted this month against the plan's limit, and the limit (0 = none).
  final int used;
  final int limit;

  /// Payments held over the limit, recorded if the person subscribes (decision 0028).
  final int held;

  /// When the first held payment is forgotten, if any is held.
  final DateTime? heldUntil;
}

/// A captured payment waiting for the person's answer (`capture.pending`): one per payment, however many messages
/// it arrived in (decision 0029).
final class PendingCapture {
  const PendingCapture({
    required this.eventId,
    required this.kind,
    required this.amount,
    required this.currency,
    required this.amountEgp,
    required this.party,
    required this.source,
    required this.category,
    required this.subCategory,
    required this.certain,
    this.possibleDuplicate = false,
    this.card,
    this.sourceSlug,
  });

  final int eventId;

  /// The reader's kind ("card_purchase", "atm_withdrawal"…).
  final String kind;
  final double amount;
  final String currency;

  /// The amount in pounds, or null when the message gave only a foreign one: the person types it.
  final double? amountEgp;

  /// The merchant or person, as the message wrote it.
  final String? party;

  /// The bank or wallet, in Arabic as the catalog names it.
  final String? source;

  /// Where it would be filed, in the taxonomy's own words (drawn through category_names.dart, decision 0088).
  final String category;
  final String subCategory;

  /// The reader was sure of the amount and the kind.
  final bool certain;

  /// It says exactly what an earlier one said minutes before: the person decides whether it is a second payment.
  final bool possibleDuplicate;

  /// The last digits of the card or account the message named, so the person can ignore that card.
  final String? card;

  /// The bank or wallet's `capture.sources` slug, when the catalog knows it.
  final String? sourceSlug;

  static PendingCapture? fromJson(Object? data) {
    if (data is! Map<String, Object?>) return null;
    final reading = data['reading'];
    final suggestion = data['suggestion'];
    final id = data['eventId'];
    if (reading is! Map<String, Object?> ||
        suggestion is! Map<String, Object?> ||
        id is! int) {
      return null;
    }
    final money = reading['amount'];
    if (money is! Map<String, Object?> || money['value'] is! num) return null;
    final party = reading['counterparty'];
    final source = reading['sourceName'];
    return PendingCapture(
      eventId: id,
      kind: reading['kind'] as String? ?? 'other',
      amount: (money['value'] as num).toDouble(),
      currency: money['currency'] as String? ?? 'EGP',
      amountEgp: (suggestion['amountEgp'] as num?)?.toDouble(),
      party: party is Map<String, Object?>
          ? (party['name'] as String? ??
                (party['phoneTail'] is String
                    ? '••${party['phoneTail']}'
                    : null))
          : null,
      source: source is Map<String, Object?> ? source['ar'] as String? : null,
      category: suggestion['category'] as String? ?? '',
      subCategory: suggestion['subCategory'] as String? ?? '',
      certain: reading['confidence'] == 'certain',
      possibleDuplicate: data['possibleDuplicate'] == true,
      card:
          reading['cardSuffix'] as String? ??
          reading['accountSuffix'] as String?,
      sourceSlug: reading['sourceSlug'] as String?,
    );
  }
}

/// A bank and kind of message the person recorded as read three times in a row: the app offers to record them on
/// their own (`capture.autoOffers`, decision 0030).
final class AutoOffer {
  const AutoOffer({required this.sourceSlug, required this.kind, this.source});

  final String sourceSlug;
  final String kind;

  /// The bank's Arabic name, as the catalog gives it.
  final String? source;

  static AutoOffer? fromJson(Object? data) {
    if (data is! Map<String, Object?>) return null;
    final slug = data['sourceSlug'];
    final kind = data['kind'];
    if (slug is! String || kind is! String) return null;
    final name = data['sourceName'];
    return AutoOffer(
      sourceSlug: slug,
      kind: kind,
      source: name is Map<String, Object?> ? name['ar'] as String? : null,
    );
  }
}

/// A card or account seen in the person's messages with no wallet yet (`capture.walletOffers`, decision 0034).
final class WalletOffer {
  const WalletOffer({
    required this.sourceSlug,
    required this.suffix,
    required this.source,
  });

  final String sourceSlug;

  /// The last three digits.
  final String suffix;

  /// The bank's Arabic name.
  final String source;

  static WalletOffer? fromJson(Object? data) {
    if (data is! Map<String, Object?>) return null;
    final slug = data['sourceSlug'];
    final suffix = data['suffix'];
    final name = data['sourceName'];
    if (slug is! String || suffix is! String || name is! Map<String, Object?>) {
      return null;
    }
    return WalletOffer(
      sourceSlug: slug,
      suffix: suffix,
      source: name['ar'] as String? ?? slug,
    );
  }
}

/// A card, a sender or a phrase the person asked capture to ignore (`capture.ignored`, decisions 0033 and 0084).
final class IgnoredMarker {
  const IgnoredMarker({
    required this.id,
    required this.card,
    required this.value,
    this.sourceSlug,
    this.sender,
    this.wholeSender = false,
    this.hits = 0,
    this.lastHitAt,
  });

  final int id;

  /// A card or account (its last digits, or every message of [sourceSlug] or [sender]), else a phrase.
  final bool card;

  /// The digits or the phrase; empty when [wholeSender].
  final String value;

  /// The bank or wallet whose messages it names (a `capture.sources` slug); null with [sender] or for any bank.
  final String? sourceSlug;

  /// The sender id it names when the catalog does not know it (folded).
  final String? sender;

  /// Every message of that sender.
  final bool wholeSender;

  /// How many messages it hid, and when the last one came. Nothing of them is kept.
  final int hits;
  final DateTime? lastHitAt;

  static IgnoredMarker? fromJson(Object? data) {
    if (data is! Map<String, Object?>) return null;
    final id = data['id'];
    final kind = data['kind'];
    final value = data['value'];
    if (id is! int || value is! String) return null;
    if (kind != 'ignore_card' && kind != 'ignore_phrase') return null;
    return IgnoredMarker(
      id: id,
      card: kind == 'ignore_card',
      value: value,
      sourceSlug: switch (data['sourceSlug']) {
        final String slug when slug.isNotEmpty => slug,
        _ => null,
      },
      sender: switch (data['sender']) {
        final String sender when sender.isNotEmpty => sender,
        _ => null,
      },
      wholeSender: data['wholeSender'] == true,
      hits: (data['hits'] as num?)?.toInt() ?? 0,
      lastHitAt: switch (data['lastHitAt']) {
        final String at => DateTime.tryParse(at)?.toLocal(),
        _ => null,
      },
    );
  }
}

/// Where «مش بتاعي» starts (decision 0084): one of the person's accounts, a transaction from a bank message, or
/// digits typed with their bank.
final class NotMineTarget {
  NotMineTarget.account(int walletId) : input = {'walletId': walletId};
  NotMineTarget.entry(int expenseId) : input = {'expenseId': expenseId};
  NotMineTarget.digits(String digits, {String? sourceSlug})
    : input = {'digits': digits, 'sourceSlug': ?sourceSlug};

  final Map<String, Object?> input;
}

/// What «مش بتاعي» would ignore, and what was recorded from it (`capture.ignoreTarget`).
final class NotMinePreview {
  const NotMinePreview({
    this.walletId,
    this.walletName,
    this.sourceSlug,
    this.sender,
    this.digits = const [],
    this.mark,
    this.wholeSender = false,
    this.pastCount = 0,
    this.moneyOut = 0,
    this.moneyIn = 0,
  });

  factory NotMinePreview.fromJson(Map<String, Object?> json) {
    final past = json['past'];
    final money = past is Map<String, Object?>
        ? past
        : const <String, Object?>{};
    num amount(Object? value) => switch (value) {
      final num number => number,
      final String text => num.tryParse(text) ?? 0,
      _ => 0,
    };
    return NotMinePreview(
      walletId: (json['walletId'] as num?)?.toInt(),
      walletName: json['walletName'] as String?,
      sourceSlug: json['sourceSlug'] as String?,
      sender: json['sender'] as String?,
      digits: [
        for (final digits in (json['digits'] as List<Object?>? ?? const []))
          if (digits is String && digits.isNotEmpty) digits,
      ],
      mark: json['mark'] as String?,
      wholeSender: json['wholeSender'] == true,
      pastCount: (money['count'] as num?)?.toInt() ?? 0,
      moneyOut: amount(money['moneyOut']),
      moneyIn: amount(money['moneyIn']),
    );
  }

  /// The person's account for this card: removing the past removes it too.
  final int? walletId;
  final String? walletName;
  final String? sourceSlug;
  final String? sender;
  final List<String> digits;
  final String? mark;
  final bool wholeSender;

  /// Payments recorded from it, and the money that went out and came in with them.
  final int pastCount;
  final num moneyOut;
  final num moneyIn;
}

/// What «مش بتاعي» did (`capture.ignoreAccount`).
final class NotMineResult {
  const NotMineResult({required this.removed, required this.walletRemoved});

  factory NotMineResult.fromJson(Object? data) {
    final json = data is Map<String, Object?>
        ? data
        : const <String, Object?>{};
    return NotMineResult(
      removed: (json['removed'] as num?)?.toInt() ?? 0,
      walletRemoved: json['walletRemoved'] == true,
    );
  }

  /// Payments removed with it.
  final int removed;
  final bool walletRemoved;
}

/// A phone registered to send the person's bank messages (`capture.devices`).
final class CaptureDeviceRow {
  const CaptureDeviceRow({
    required this.id,
    required this.platform,
    required this.installationId,
    this.label,
    this.lastSeenAt,
  });

  final int id;
  final String platform;
  final String installationId;
  final String? label;
  final DateTime? lastSeenAt;

  static CaptureDeviceRow? fromJson(Object? data) {
    if (data is! Map<String, Object?>) return null;
    final id = data['id'];
    // Revoked phones are not listed: they cannot send any more.
    if (id is! int || data['revokedAt'] != null) return null;
    final seen = data['lastSeenAt'];
    return CaptureDeviceRow(
      id: id,
      platform: data['platform'] as String? ?? 'android',
      installationId: data['installationId'] as String? ?? '',
      label: data['label'] as String?,
      lastSeenAt: seen is String ? DateTime.tryParse(seen) : null,
    );
  }
}

/// The capture procedures the app calls (`api/capture-router.ts`, decision 0028).
/// One ready-made iPhone shortcut (`capture.iosShortcuts`, decision 0061): the word its automation looks for in a
/// message, its iCloud link (null until the owner publishes it), its version, and whether this person likely needs
/// it.
final class IosShortcut {
  const IosShortcut({
    required this.word,
    required this.url,
    required this.version,
    required this.common,
    required this.suggested,
  });
  factory IosShortcut.fromJson(Map<String, Object?> json) => IosShortcut(
    word: json['word'] as String? ?? '',
    url: switch (json['url']) {
      final String url when url.startsWith('https://www.icloud.com/') =>
        Uri.tryParse(url),
      _ => null,
    },
    version: (json['version'] as num?)?.toInt() ?? 1,
    common: json['common'] == true,
    suggested: json['suggested'] == true,
  );

  final String word;
  final Uri? url;
  final int version;
  final bool common;
  final bool suggested;
}

class CaptureApi {
  CaptureApi(this._client);

  final TrpcClient _client;

  /// The ready-made iPhone shortcuts, the ones this person's banks need first.
  Future<List<IosShortcut>> iosShortcuts() async {
    final data = await _client.query(Procedures.capture.iosShortcuts);
    final list = data is Map<String, Object?> ? data['shortcuts'] : null;
    return [
      if (list is List<Object?>)
        for (final item in list)
          if (item is Map<String, Object?>) IosShortcut.fromJson(item),
    ].where((item) => item.word.isNotEmpty).toList();
  }

  Future<CaptureServerStatus> status({String? platform}) async {
    final resolvedPlatform =
        platform ??
        (Platform.isIOS
            ? 'ios'
            : Platform.isAndroid
            ? 'android'
            : null);
    final data = await _client.query(
      Procedures.capture.status,
      input: resolvedPlatform == null ? null : {'platform': resolvedPlatform},
    );
    final map = data is Map<String, Object?> ? data : const <String, Object?>{};
    final consent = map['consent'];
    final usage = map['usage'];
    int number(String key) => usage is Map<String, Object?> && usage[key] is num
        ? (usage[key] as num).toInt()
        : 0;
    return CaptureServerStatus(
      enabled: map['enabled'] == true,
      automatic: map['mode'] == 'automatic',
      questionsEnabled: map['questionsEnabled'] == true,
      walletTypesEnabled: map['walletTypesEnabled'] == true,
      consented: consent is Map<String, Object?> && consent['capture'] == true,
      consentTextVersion: map['consentTextVersion'] as String? ?? '',
      companies: [
        for (final name in map['companies'] as List<Object?>? ?? const [])
          if (name is String) name,
      ],
      aiReading:
          consent is Map<String, Object?> && consent['aiReading'] == true,
      samples: consent is Map<String, Object?> && consent['samples'] == true,
      samplesOffered: map['samplesOffered'] == true,
      questions:
          consent is Map<String, Object?> && consent['questions'] == true,
      used: number('used'),
      limit: number('limit'),
      held: number('held'),
      heldUntil: usage is Map<String, Object?> && usage['heldUntil'] is String
          ? DateTime.tryParse(usage['heldUntil'] as String)
          : null,
    );
  }

  /// Records the person's consent to read their bank notifications, for [textVersion] of the text they read.
  Future<void> consent(String textVersion) => _client.mutate(
    Procedures.capture.setConsent,
    input: {'scope': 'capture', 'granted': true, 'textVersion': textVersion},
  );

  /// Gives or takes back the consent to let the admin's model read unclear messages.
  Future<void> setAiReading(bool granted, String textVersion) => _client.mutate(
    Procedures.capture.setConsent,
    input: {
      'scope': 'ai_reading',
      'granted': granted,
      'textVersion': textVersion,
    },
  );

  /// Turns the questions after saving on or off for this person.
  Future<void> setQuestions(bool granted, String textVersion) => _client.mutate(
    Procedures.capture.setConsent,
    input: {
      'scope': 'purpose_questions',
      'granted': granted,
      'textVersion': textVersion,
    },
  );

  /// Gives or takes back the consent to keep redacted messages; taking it back deletes the kept ones.
  Future<void> setSamples(bool granted, String textVersion) => _client.mutate(
    Procedures.capture.setConsent,
    input: {
      'scope': 'message_samples',
      'granted': granted,
      'textVersion': textVersion,
    },
  );

  /// The device token for this installation; the server shows it once.
  Future<String> registerDevice({
    required String installationId,
    required String platform,
    String? appVersion,
  }) async {
    final data = await _client.mutate(
      Procedures.capture.registerDevice,
      input: {
        'platform': platform,
        'installationId': installationId,
        'appVersion': ?appVersion,
      },
    );
    final token = data is Map<String, Object?> ? data['token'] : null;
    if (token is! String || token.isEmpty) {
      throw const FormatException('registerDevice answered without a token');
    }
    return token;
  }

  Future<List<PendingCapture>> pending() async {
    final data = await _client.query(Procedures.capture.pending);
    return [
      for (final item in data is List<Object?> ? data : const <Object?>[])
        ?PendingCapture.fromJson(item),
    ];
  }

  Future<List<AutoOffer>> autoOffers() async {
    final data = await _client.query(Procedures.capture.autoOffers);
    return [
      for (final item in data is List<Object?> ? data : const <Object?>[])
        ?AutoOffer.fromJson(item),
    ];
  }

  /// The person's answer to an offer: record this bank and kind on their own, or keep asking.
  Future<void> setAuto(AutoOffer offer, {required bool enabled}) =>
      _client.mutate(
        Procedures.capture.setAuto,
        input: {
          'sourceSlug': offer.sourceSlug,
          'kind': offer.kind,
          'enabled': enabled,
        },
      );

  Future<List<WalletOffer>> walletOffers() async {
    final data = await _client.query(Procedures.capture.walletOffers);
    return [
      for (final item in data is List<Object?> ? data : const <Object?>[])
        ?WalletOffer.fromJson(item),
    ];
  }

  /// Adds the suggested wallet, or stops suggesting it.
  Future<void> answerWalletOffer(WalletOffer offer, {required bool accept}) =>
      _client.mutate(
        Procedures.capture.answerWalletOffer,
        input: {
          'sourceSlug': offer.sourceSlug,
          'suffix': offer.suffix,
          'accept': accept,
        },
      );

  Future<List<IgnoredMarker>> ignored() async {
    final data = await _client.query(Procedures.capture.ignored);
    return [
      for (final item in data is List<Object?> ? data : const <Object?>[])
        ?IgnoredMarker.fromJson(item),
    ];
  }

  /// Ignores from now on the messages carrying a word or phrase, of one bank ([sourceSlug]) or any.
  Future<void> ignorePhrase(String phrase, {String? sourceSlug}) =>
      _client.mutate(
        Procedures.capture.ignore,
        input: {
          'kind': 'ignore_phrase',
          'value': phrase,
          'sourceSlug': ?sourceSlug,
        },
      );

  /// What «مش بتاعي» would ignore for [target], and what was recorded from it (decision 0084).
  Future<NotMinePreview> ignoreTarget(NotMineTarget target) async {
    final data = await _client.query(
      Procedures.capture.ignoreTarget,
      input: target.input,
    );
    return NotMinePreview.fromJson(
      data is Map<String, Object?> ? data : const {},
    );
  }

  /// Ignores [target] from now on; with [removePast], what was recorded from it and its account go too.
  Future<NotMineResult> ignoreAccount(
    NotMineTarget target, {
    required bool removePast,
  }) async => NotMineResult.fromJson(
    await _client.mutate(
      Procedures.capture.ignoreAccount,
      input: {...target.input, 'removePast': removePast},
    ),
  );

  Future<void> unignore(int id) =>
      _client.mutate(Procedures.capture.unignore, input: {'id': id});

  Future<List<CaptureDeviceRow>> devices() async {
    final data = await _client.query(Procedures.capture.devices);
    return [
      for (final item in data is List<Object?> ? data : const <Object?>[])
        ?CaptureDeviceRow.fromJson(item),
    ];
  }

  Future<void> revokeDevice(int id) =>
      _client.mutate(Procedures.capture.revokeDevice, input: {'deviceId': id});

  /// Forgets what capture keeps about the person and stops it on every phone; the ledger stays.
  Future<void> deleteMyData() =>
      _client.mutate(Procedures.capture.deleteMyData);

  /// Records the transaction (with [amountEgp] when only a foreign amount was known) or dismisses it.
  Future<void> answer(int eventId, {required bool record, double? amountEgp}) =>
      _client.mutate(
        Procedures.capture.answer,
        input: {
          'eventId': eventId,
          'action': record ? 'record' : 'dismiss',
          'amountEgp': ?amountEgp,
        },
      );
}
