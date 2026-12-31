import 'dart:async';

import 'package:bank_capture/bank_capture.dart';
import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import '../infrastructure/data_stored_screen.dart';
import '../notifications/push_permission_offer.dart';
import '../wallets/wallets_screen.dart';
import 'capture_api.dart';
import 'capture_consent_text.dart';
import 'capture_controller.dart';
import 'capture_review_screen.dart';
import 'capture_settings_screen.dart';
import 'ios_setup_pictures.dart';
import 'ios_ui_labels.dart';

/// Where the iPhone's bank messages are set up (decisions 0061 and 0069): one thing per screen. Consent once, then
/// the shapes of message the person's banks write (several may be picked), then for each one: add its ready-made
/// shortcut, turn its automation on, check it; then what comes next (their accounts) and, apart, the "Running…"
/// banner. iOS tells no app whether an automation is on: a word shows as working only once its shortcut has run on a
/// message (`shortcutRuns`). Progress stays on the phone (`DevicePreferences`), so the More tab can offer to finish.
class IosSetupScreen extends ConsumerStatefulWidget {
  const IosSetupScreen({super.key, this.word, this.showDone = false});

  static const path = '/more/bank-setup';

  /// Opens on where the setup stands: each word, working or waiting for its first message.
  static const donePath = '$path?view=done';

  /// Opens straight on adding one word (a newer version, or one picked and not finished).
  static String pathForWord(String word) =>
      '$path?word=${Uri.encodeQueryComponent(word)}';

  final String? word;
  final bool showDone;

  @override
  ConsumerState<IosSetupScreen> createState() => _IosSetupScreenState();
}

enum _Step { consent, pick, add, turnOn, check, done, banner, manual }

class _IosSetupScreenState extends ConsumerState<IosSetupScreen> {
  _Step? _step;
  List<String> _queue = const [];
  int _index = 0;
  final Set<String> _picked = {};
  bool _awaitingReturn = false;
  bool _busy = false;
  bool _offeredPush = false;
  late final AppLifecycleListener _lifecycle;

  String? get _word => _index < _queue.length ? _queue[_index] : null;

  /// Moves to [step] by the person's own tap: a return from Shortcuts no longer moves anything.
  void _go(_Step step) => setState(() {
    _awaitingReturn = false;
    _step = step;
  });

  /// The words to set up for [word]: it, then the others picked with it earlier.
  List<String> _queueFor(String word, DevicePreferences preferences) {
    final picked = preferences.iosShortcutsPicked;
    return picked.contains(word)
        ? [word, ...picked.where((item) => item != word)]
        : [word];
  }

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(onResume: _onResume);
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  /// Back from the Shortcuts app: the step that sent the person there moves on by itself.
  void _onResume() {
    ref
      ..invalidate(captureStatusProvider)
      ..invalidate(captureServerStatusProvider);
    if (!_awaitingReturn || !mounted) return;
    setState(() {
      _awaitingReturn = false;
      if (_step == _Step.add) {
        _step = _Step.turnOn;
      } else if (_step == _Step.turnOn) {
        _step = _Step.check;
      }
    });
  }

  /// The first step for this phone: consent while it is not connected, a given word, else the shapes.
  _Step _firstStep(
    CaptureStatus status,
    CaptureServerStatus? server,
    DevicePreferences preferences,
  ) {
    final renew =
        server?.automatic == true && (!server!.consented || !server.aiReading);
    if (!status.connected || renew) return _Step.consent;
    if (widget.showDone) return _Step.done;
    final word = widget.word;
    if (word != null) {
      // A word picked earlier goes on with the rest picked with it.
      _queue = _queueFor(word, preferences);
      _index = 0;
      return _Step.add;
    }
    if (preferences.iosShortcutsPicked.isNotEmpty) {
      _queue = [...preferences.iosShortcutsPicked];
      _index = 0;
      return _Step.add;
    }
    return _Step.pick;
  }

  Future<void> _savePicked(
    List<String> picked, {
    List<String>? turnedOn,
  }) async {
    final store = ref.read(preferencesStoreProvider);
    final current = await store.read();
    await store.write(
      current.copyWith(
        iosShortcutsPicked: picked,
        iosShortcutsTurnedOn: turnedOn ?? current.iosShortcutsTurnedOn,
      ),
    );
    ref.invalidate(devicePreferencesProvider);
  }

  Future<void> _consent() async {
    if (_busy) return;
    setState(() => _busy = true);
    final l10n = AppLocalizations.of(context);
    try {
      final server = await ref.read(captureApiProvider).status();
      final outcome = await ref
          .read(captureConnectorProvider)
          .connect(automaticConsentAccepted: server.automatic);
      if (!mounted) return;
      if (outcome == CaptureConnectOutcome.unavailable) {
        showSmartSpendNotice(context, l10n.captureUnavailable);
        return;
      }
      ref
        ..invalidate(captureStatusProvider)
        ..invalidate(captureServerStatusProvider);
      final preferences = await ref.read(preferencesStoreProvider).read();
      if (!mounted) return;
      final word = widget.word;
      if (word != null) {
        _queue = _queueFor(word, preferences);
        _index = 0;
        _go(_Step.add);
      } else if (preferences.iosShortcutsPicked.isNotEmpty) {
        _queue = [...preferences.iosShortcutsPicked];
        _index = 0;
        _go(_Step.add);
      } else if (preferences.iosShortcutsTurnedOn.isNotEmpty ||
          (ref.read(captureStatusProvider).value?.shortcutRuns?.isNotEmpty ??
              false)) {
        _go(_Step.done);
      } else {
        _go(_Step.pick);
      }
    } on ApiException catch (error) {
      if (!mounted) return;
      showSmartSpendNotice(
        context,
        error.message,
        actionLabel: error.code == 'FORBIDDEN' ? l10n.captureNoticeOpen : null,
        onAction: error.code == 'FORBIDDEN'
            ? () => context.push(CaptureSettingsScreen.path)
            : null,
      );
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.captureConnectFailed);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _startWords() async {
    final words = _picked.toList();
    if (words.isEmpty) return;
    await _savePicked(words);
    if (!mounted) return;
    setState(() {
      _queue = words;
      _index = 0;
      _step = _Step.add;
    });
  }

  Future<void> _openLink(IosShortcut? shortcut) async {
    final url = shortcut?.url;
    if (url == null) return;
    final opened = await launchUrl(url, mode: LaunchMode.externalApplication);
    if (!mounted) return;
    if (opened) {
      setState(() => _awaitingReturn = true);
    } else {
      showSmartSpendNotice(
        context,
        AppLocalizations.of(context).iosShortcutOpenFailed,
      );
    }
  }

  Future<void> _openShortcuts() async {
    await ref.read(bankCaptureProvider).openAccessSettings();
    if (mounted) setState(() => _awaitingReturn = true);
  }

  /// The person says this word's switch is green: it waits for a message to prove it; the next word, or done.
  Future<void> _confirmed() async {
    final word = _word;
    if (word == null) return;
    final preferences = await ref.read(preferencesStoreProvider).read();
    final remaining = [
      for (final item in preferences.iosShortcutsPicked)
        if (item != word) item,
    ];
    await _savePicked(
      remaining,
      turnedOn: {...preferences.iosShortcutsTurnedOn, word}.toList(),
    );
    if (!mounted) return;
    final completed = _index + 1 >= _queue.length;
    setState(() {
      if (!completed) {
        _index++;
        _step = _Step.add;
      } else {
        _step = _Step.done;
      }
    });
    if (completed && !_offeredPush) {
      _offeredPush = true;
      unawaited(offerPushAfterSave(context, ref));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final status = ref.watch(captureStatusProvider).value;
    final server = ref.watch(captureServerStatusProvider).value;
    final preferences = ref.watch(devicePreferencesProvider).value;
    final shortcuts = ref.watch(iosShortcutsProvider);
    final serverStatus = ref.watch(captureServerStatusProvider);
    if (status == null ||
        preferences == null ||
        !shortcuts.hasValue ||
        (_step == null && server == null)) {
      return Scaffold(
        appBar: AppBar(title: Text(l10n.iosSetupTitle)),
        body: shortcuts.hasError || serverStatus.hasError
            ? ErrorState(
                message: l10n.iosSetupLoadFailed,
                retryLabel: l10n.retry,
                onRetry: () => ref
                  ..invalidate(iosShortcutsProvider)
                  ..invalidate(captureServerStatusProvider),
              )
            : const Center(child: CircularProgressIndicator()),
      );
    }
    final published = shortcuts.value!
        .where((item) => item.url != null)
        .toList();
    final ready = (status.iosMajorVersion ?? 0) >= 27 && published.isNotEmpty;
    // Before iOS 17 no automation runs on its own for a message; until iOS 27, and without a published link, the person
    // makes it by hand. The consent and the connection come first either way.
    final tooOld = (status.iosMajorVersion ?? 17) < 17;
    final first = _step ??= tooOld
        ? _Step.manual
        : _firstStep(status, server, preferences);
    final step = ready || first == _Step.consent ? first : _Step.manual;
    final word = _word;
    final shortcut = published.where((item) => item.word == word).firstOrNull;
    final labels = IosUiLabels.ofPlatform();
    final wordsLine = _queue.length > 1 && word != null
        ? l10n.iosSetupWordOf('${_index + 1}', '${_queue.length}')
        : null;

    final (Widget body, Widget? actions) = switch (step) {
      _Step.consent => (
        _Consent(companies: server?.companies ?? const []),
        _Actions(
          primary: l10n.iosSetupConsentAgree,
          onPrimary: _consent,
          busy: _busy,
          secondary: l10n.iosSetupConsentDetails,
          onSecondary: () => context.push(DataStoredScreen.path),
        ),
      ),
      _Step.pick => (
        _Pick(
          shortcuts: published,
          runs: status.shortcutRuns ?? const {},
          picked: _picked,
          onToggle: (word) => setState(
            () => _picked.contains(word)
                ? _picked.remove(word)
                : _picked.add(word),
          ),
        ),
        _Actions(
          primary: _picked.isEmpty
              ? l10n.iosSetupPickNone
              : l10n.iosSetupPickContinue(_picked.length),
          onPrimary: _picked.isEmpty ? null : _startWords,
        ),
      ),
      _Step.add => (
        _WordStep(
          word: word ?? '',
          line: wordsLine,
          title: l10n.iosSetupAddTitle(word ?? ''),
          body: l10n.iosSetupAddBody,
          picture: AddShortcutPicture(word: word ?? '', labels: labels),
          after: l10n.iosSetupAddAfter,
        ),
        _Actions(
          primary: l10n.iosSetupOpenShortcuts,
          onPrimary: () => _openLink(shortcut),
          secondary: l10n.iosSetupAddAgain,
          onSecondary: () => _openLink(shortcut),
          tertiary: l10n.iosSetupAddedAlready,
          onTertiary: () => _go(_Step.turnOn),
        ),
      ),
      _Step.turnOn => (
        _WordStep(
          word: word ?? '',
          line: wordsLine,
          title: l10n.iosSetupTurnOnTitle(word ?? ''),
          body: l10n.iosSetupTurnOnBody,
          picture: TurnOnPictures(word: word ?? '', labels: labels),
        ),
        _Actions(
          primary: l10n.iosSetupOpenShortcuts,
          onPrimary: _openShortcuts,
          secondary: l10n.iosSetupTurnOnMissing,
          onSecondary: () => _go(_Step.add),
          tertiary: l10n.iosSetupTurnedOnAlready,
          onTertiary: () => _go(_Step.check),
        ),
      ),
      _Step.check => (
        _WordStep(
          word: word ?? '',
          line: wordsLine,
          title: l10n.iosSetupCheckTitle,
          body: l10n.iosSetupCheckBody,
          picture: CheckPicture(word: word ?? '', labels: labels),
          bullets: [
            l10n.iosSetupCheckAutomation(labels.automation),
            l10n.iosSetupCheckConfirm(labels.confirmBeforeRun),
          ],
        ),
        _Actions(
          primary: l10n.iosSetupCheckYes,
          onPrimary: _confirmed,
          secondary: l10n.iosSetupCheckNo,
          onSecondary: () => _go(_Step.turnOn),
        ),
      ),
      _Step.done => (
        _Done(
          status: status,
          shortcuts: published,
          turnedOn: preferences.iosShortcutsTurnedOn,
          onAccounts: () => context.go(WalletsScreen.path),
          onBanner: () => _go(_Step.banner),
          onAnotherShape: () => setState(() {
            _picked.clear();
            _step = _Step.pick;
          }),
        ),
        _Actions(
          primary: l10n.iosSetupDoneOk,
          onPrimary: () => context.pop(),
          variant: ButtonVariant.secondary,
        ),
      ),
      _Step.banner => (
        _Banner(labels: labels),
        _Actions(
          primary: l10n.iosSetupBannerOk,
          onPrimary: () => _go(_Step.done),
        ),
      ),
      _Step.manual when tooOld => (const _TooOld(), null),
      _Step.manual => (
        const _Manual(),
        _Actions(
          primary: l10n.captureOpenShortcuts,
          onPrimary: () => ref.read(bankCaptureProvider).openAccessSettings(),
          secondary: l10n.iosManualDone,
          onSecondary: () => context.pop(),
        ),
      ),
    };

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.iosSetupTitle),
        leading: IconButton(
          tooltip: l10n.iosSetupClose,
          icon: const Icon(Icons.close_rounded),
          onPressed: () => context.pop(),
        ),
      ),
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (ready && step != _Step.manual && step != _Step.banner)
              _Progress(step: step),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.fromLTRB(
                  SmartSpendSpacing.screen,
                  SmartSpendSpacing.lg,
                  SmartSpendSpacing.screen,
                  SmartSpendSpacing.lg,
                ),
                children: [body],
              ),
            ),
            ?actions,
          ],
        ),
      ),
    );
  }
}

/// Four steps: shapes, add, turn on, check.
class _Progress extends StatelessWidget {
  const _Progress({required this.step});

  final _Step step;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final reached = switch (step) {
      _Step.consent => 0,
      _Step.pick => 1,
      _Step.add => 2,
      _Step.turnOn => 3,
      _Step.check || _Step.done || _Step.banner || _Step.manual => 4,
    };
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: SmartSpendSpacing.screen),
      child: Semantics(
        label: l10n.iosSetupStepOf('$reached', '4'),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(SmartSpendRadii.pill),
          child: LinearProgressIndicator(value: reached / 4),
        ),
      ),
    );
  }
}

/// The step's buttons, fixed under its content.
class _Actions extends StatelessWidget {
  const _Actions({
    required this.primary,
    required this.onPrimary,
    this.busy = false,
    this.variant = ButtonVariant.primary,
    this.secondary,
    this.onSecondary,
    this.tertiary,
    this.onTertiary,
  });

  final String primary;
  final VoidCallback? onPrimary;
  final bool busy;
  final ButtonVariant variant;
  final String? secondary;
  final VoidCallback? onSecondary;
  final String? tertiary;
  final VoidCallback? onTertiary;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(
      SmartSpendSpacing.screen,
      SmartSpendSpacing.sm,
      SmartSpendSpacing.screen,
      SmartSpendSpacing.lg,
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        SmartSpendButton(
          label: primary,
          busy: busy,
          variant: variant,
          onPressed: onPrimary,
        ),
        if (secondary != null)
          SmartSpendButton(
            label: secondary!,
            variant: ButtonVariant.quiet,
            onPressed: busy ? null : onSecondary,
          ),
        if (tertiary != null)
          SmartSpendButton(
            label: tertiary!,
            variant: ButtonVariant.quiet,
            onPressed: busy ? null : onTertiary,
          ),
      ],
    ),
  );
}

class _Consent extends StatelessWidget {
  const _Consent({required this.companies});

  final List<String> companies;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(l10n.iosSetupConsentTitle, style: textTheme.headlineSmall),
        const SizedBox(height: SmartSpendSpacing.sm),
        CaptureConsentText(ios: true, companies: companies),
      ],
    );
  }
}

/// A word's card: the word, and one message with the word marked. The four examples say the same thing so only the
/// word differs: a bank or a wallet may write any of them, so the card never names a kind of account.
(String, String) shapeOf(AppLocalizations l10n, String word) => (
  l10n.iosShortcutWord(word),
  switch (word) {
    'جم' => l10n.iosShapeGmExample,
    'EGP' => l10n.iosShapeEgpExample,
    'جنيه' => l10n.iosShapeGenehExample,
    'ج.م' => l10n.iosShapeGdotMExample,
    _ => l10n.iosShortcutExample(word),
  },
);

class _Pick extends StatelessWidget {
  const _Pick({
    required this.shortcuts,
    required this.runs,
    required this.picked,
    required this.onToggle,
  });

  final List<IosShortcut> shortcuts;
  final Map<String, int> runs;
  final Set<String> picked;
  final ValueChanged<String> onToggle;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(l10n.iosSetupPickTitle, style: textTheme.headlineSmall),
        const SizedBox(height: SmartSpendSpacing.sm),
        Text(
          l10n.iosSetupPickBody,
          style: textTheme.bodyMedium?.copyWith(color: colors.mutedForeground),
        ),
        const SizedBox(height: SmartSpendSpacing.lg),
        for (final shortcut in shortcuts) ...[
          ShapeCard(
            key: ValueKey('shape-${shortcut.word}'),
            word: shortcut.word,
            shape: shapeOf(l10n, shortcut.word),
            selected: picked.contains(shortcut.word),
            working: runs.containsKey(shortcut.word),
            common: shortcut.common,
            onTap: () => onToggle(shortcut.word),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
        ],
        Text(
          l10n.iosSetupPickUnsure,
          textAlign: TextAlign.center,
          style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
        ),
      ],
    );
  }
}

/// One step of one word: the word, where it is in the queue, what to do, and its picture.
class _WordStep extends StatelessWidget {
  const _WordStep({
    required this.word,
    required this.line,
    required this.title,
    required this.body,
    required this.picture,
    this.after,
    this.bullets = const [],
  });

  final String word;
  final String? line;
  final String title;
  final String body;
  final Widget picture;
  final String? after;
  final List<String> bullets;

  @override
  Widget build(BuildContext context) {
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            WordBadge(word: word),
            if (line != null) ...[
              const SizedBox(width: SmartSpendSpacing.sm),
              Text(
                line!,
                style: textTheme.bodySmall?.copyWith(
                  color: colors.mutedForeground,
                ),
              ),
            ],
          ],
        ),
        const SizedBox(height: SmartSpendSpacing.md),
        Text(title, style: textTheme.headlineSmall),
        const SizedBox(height: SmartSpendSpacing.sm),
        Text(
          body,
          style: textTheme.bodyMedium?.copyWith(color: colors.mutedForeground),
        ),
        const SizedBox(height: SmartSpendSpacing.lg),
        picture,
        for (final bullet in bullets) ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          Text(bullet, style: textTheme.bodyMedium),
        ],
        if (after != null) ...[
          const SizedBox(height: SmartSpendSpacing.lg),
          Text(
            after!,
            textAlign: TextAlign.center,
            style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
        ],
      ],
    );
  }
}

class _Done extends StatelessWidget {
  const _Done({
    required this.status,
    required this.shortcuts,
    required this.turnedOn,
    required this.onAccounts,
    required this.onBanner,
    required this.onAnotherShape,
  });

  final CaptureStatus status;
  final List<IosShortcut> shortcuts;
  final List<String> turnedOn;
  final VoidCallback onAccounts;
  final VoidCallback onBanner;
  final VoidCallback onAnotherShape;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    final runs = status.shortcutRuns ?? const <String, int>{};
    final words = {...turnedOn, ...runs.keys}.toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Icon(
          Icons.check_circle_rounded,
          size: SmartSpendSpacing.xxl * 2,
          color: colors.accent,
        ),
        const SizedBox(height: SmartSpendSpacing.md),
        Text(l10n.iosSetupDoneTitle, style: textTheme.headlineSmall),
        const SizedBox(height: SmartSpendSpacing.sm),
        Text(
          l10n.iosSetupDoneBody,
          style: textTheme.bodyMedium?.copyWith(color: colors.mutedForeground),
        ),
        const SizedBox(height: SmartSpendSpacing.lg),
        if (words.isNotEmpty)
          GroupedSection(
            children: [
              for (final word in words)
                GroupedRow(
                  icon: runs.containsKey(word)
                      ? Icons.check_circle_outline_rounded
                      : Icons.schedule_rounded,
                  tint: runs.containsKey(word) ? colors.accent : colors.info,
                  title: shapeOf(l10n, word).$1,
                  subtitle: runs[word] == null
                      ? l10n.iosSetupWaitingFirst
                      : l10n.iosShortcutOn(_when(context, runs[word]!)),
                  trailing: const SizedBox.shrink(),
                ),
            ],
          ),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(
          l10n.iosSetupProof,
          style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
        ),
        TextButton(
          onPressed: onAnotherShape,
          child: Text(l10n.iosSetupNotRecorded),
        ),
        const SizedBox(height: SmartSpendSpacing.md),
        Text(l10n.iosSetupNext, style: textTheme.titleSmall),
        const SizedBox(height: SmartSpendSpacing.sm),
        GroupedSection(
          children: [
            GroupedRow(
              icon: Icons.account_balance_wallet_rounded,
              title: l10n.iosSetupAccountsTitle,
              subtitle: l10n.iosSetupAccountsBody,
              onTap: onAccounts,
            ),
            GroupedRow(
              icon: Icons.notifications_off_outlined,
              tint: colors.mutedForeground,
              title: l10n.iosSetupBannerRow,
              onTap: onBanner,
            ),
            GroupedRow(
              key: const ValueKey('ios-setup-bank-page'),
              icon: Icons.tune_rounded,
              tint: colors.mutedForeground,
              title: l10n.iosSetupBankPage,
              onTap: () => context.push(CaptureReviewScreen.path),
            ),
          ],
        ),
      ],
    );
  }
}

/// "اليوم 9:41 م", from the phone's own record of when the shortcut ran.
String _when(BuildContext context, int millis) {
  final words = DateWords.of(context);
  final at = DateTime.fromMillisecondsSinceEpoch(millis);
  return '${words.day(at, now: clock.now())} ${words.clock(at)}';
}

class _Banner extends StatelessWidget {
  const _Banner({required this.labels});

  final IosUiLabels labels;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    final steps = [
      l10n.iosSetupBannerStepSettings(labels.settings),
      labels.screenTime,
      labels.seeAllActivity,
      l10n.iosSetupBannerStepShortcuts(labels.shortcuts),
      l10n.iosSetupBannerStepOff(labels.notifications),
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(l10n.iosSetupBannerTitle, style: textTheme.headlineSmall),
        const SizedBox(height: SmartSpendSpacing.lg),
        RunningBannerPicture(labels: labels),
        const SizedBox(height: SmartSpendSpacing.lg),
        Text(l10n.iosSetupBannerBody, style: textTheme.bodyMedium),
        const SizedBox(height: SmartSpendSpacing.md),
        GroupedSection(
          children: [
            for (final (index, step) in steps.indexed)
              GroupedRow(
                icon: Icons.chevron_left_rounded,
                tint: colors.mutedForeground,
                title: '${index + 1}. ${ltrIsolate(step)}',
                trailing: const SizedBox.shrink(),
              ),
          ],
        ),
      ],
    );
  }
}

/// An iPhone whose system runs no automation on its own for a message.
class _TooOld extends StatelessWidget {
  const _TooOld();

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(l10n.iosManualTooOldTitle, style: textTheme.headlineSmall),
        const SizedBox(height: SmartSpendSpacing.sm),
        Text(l10n.iosManualTooOldBody, style: textTheme.bodyLarge),
      ],
    );
  }
}

/// Before iOS 27, or before the links are published: the automation is made by hand, on a phone already connected.
class _Manual extends StatelessWidget {
  const _Manual();

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final muted = textTheme.bodyMedium?.copyWith(
      color: context.smartSpendColors.mutedForeground,
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(l10n.iosShortcutsGuideTitle, style: textTheme.titleMedium),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.iosManualConnected, style: muted),
        const SizedBox(height: SmartSpendSpacing.sm),
        Text(l10n.iosShortcutsGuideStep1, style: textTheme.bodyMedium),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.iosShortcutsGuideStep2, style: textTheme.bodyMedium),
        const SizedBox(height: SmartSpendSpacing.xs),
        Text(l10n.iosShortcutsGuideStep3, style: textTheme.bodyMedium),
      ],
    );
  }
}
