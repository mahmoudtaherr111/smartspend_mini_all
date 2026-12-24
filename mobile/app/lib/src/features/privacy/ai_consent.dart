import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/preferences.dart';
import '../../core/providers.dart';
import '../../l10n/app_localizations.dart';
import '../auth/session_controller.dart';
import '../ledger/offline/outbox.dart';
import 'legal_links.dart';

/// The version of the text [AiConsentSheet] shows; the server keeps it with the yes
/// (`AI_CONSENT_TEXT_VERSION` in `contracts/ai-consent.ts`, held equal by `tests/ai-consent.test.ts`). A changed text
/// gets a new version in both places.
const aiConsentTextVersion = '2026-12-24';

/// What a refusal for want of the yes carries (`AI_CONSENT_LIMIT_KIND`).
const aiConsentLimitKind = 'ai_consent';

/// The person's say as the server keeps it (docs/decisions/0094-ai-reads-only-after-a-yes.md).
final class AiConsentStatus {
  const AiConsentStatus({required this.granted, this.companies = const []});

  factory AiConsentStatus.fromJson(Object? json) {
    final map = json as Map<String, Object?>? ?? const {};
    return AiConsentStatus(
      granted:
          map['granted'] == true && map['textVersion'] == aiConsentTextVersion,
      companies: [
        for (final name in map['companies'] as List<Object?>? ?? const [])
          if (name is String) name,
      ],
    );
  }

  final bool granted;

  /// The AI companies the server sends to now, by name.
  final List<String> companies;
}

/// No waiting between tries: whoever is about to send is told at once that the answer did not come.
final aiConsentProvider =
    AsyncNotifierProvider<AiConsentController, AiConsentStatus>(
      AiConsentController.new,
      retry: (_, _) => null,
    );

/// How long a person who is not known to have agreed waits for the server to say.
const _answerWithin = Duration(seconds: 10);

/// What the server says about the yes, with a note of it on the phone: a person who agreed writes at once, on a slow
/// network or none, while the server is asked behind them. The server still decides each time, and what it says replaces
/// the note.
class AiConsentController extends AsyncNotifier<AiConsentStatus> {
  TrpcClient get _client => ref.read(trpcClientProvider);

  /// The server itself said yes, so the note may be written; a status taken from the note proves nothing new.
  bool _confirmed = false;

  /// The person answered here since the server was asked: what it says of the time before is old.
  bool _answered = false;

  /// Names the account and the text, so a yes never counts for another person or another text. Null while the app has
  /// opened on a stored token and does not know yet whose it is.
  String? get _mark => switch (ref.read(sessionProvider)) {
    SignedIn(:final user?) => '${accountKeyOf(user)}@$aiConsentTextVersion',
    _ => null,
  };

  @override
  Future<AiConsentStatus> build() async {
    // The server may answer about the yes before it says who the person is: the note waits for the name.
    ref.listen(sessionProvider, (_, _) {
      if (_confirmed) unawaited(_remember(true));
    });
    final kept = (await ref.read(preferencesStoreProvider).read()).aiConsent;
    final mark = _mark;
    // Without a name yet, the note is this person's: signing out forgets it.
    final agreed =
        kept != null &&
        (mark == null ? kept.endsWith('@$aiConsentTextVersion') : kept == mark);
    if (!agreed) return _ask();
    unawaited(_check());
    return const AiConsentStatus(granted: true);
  }

  Future<AiConsentStatus> _ask() async {
    final status = AiConsentStatus.fromJson(
      await _client.query(Procedures.privacy.aiConsent).timeout(_answerWithin),
    );
    if (ref.mounted && !_answered) {
      _confirmed = status.granted;
      await _remember(status.granted);
    }
    return status;
  }

  /// Puts the server's answer in place of the note's.
  Future<void> _check() async {
    try {
      final status = await _ask();
      if (!ref.mounted) return;
      // After the note's own status is in place.
      await future;
      if (ref.mounted && !_answered) state = AsyncData(status);
    } on Object {
      // Not reached: the note stands, and the server refuses what it should.
    }
  }

  /// The server refused for want of the yes: taken back on another phone, or the text or the companies changed. The
  /// note goes, and the server is asked what to show.
  Future<void> refused() async {
    _answered = true;
    _confirmed = false;
    await _remember(false);
    if (ref.mounted) ref.invalidateSelf();
  }

  /// Keeps the answer to the question as it was shown, with [companies].
  Future<void> set({
    required bool granted,
    List<String> companies = const [],
  }) async {
    await _client.mutate(
      Procedures.privacy.setAiConsent,
      input: {
        'granted': granted,
        if (granted) ...{
          'textVersion': aiConsentTextVersion,
          'companies': companies,
        },
      },
    );
    if (!ref.mounted) return;
    _answered = true;
    _confirmed = granted;
    await _remember(granted);
    if (!ref.mounted) return;
    state = AsyncData(
      AiConsentStatus(
        granted: granted,
        companies: granted ? companies : state.value?.companies ?? const [],
      ),
    );
    // What waited for the yes goes now.
    if (granted) unawaited(ref.read(outboxProvider.notifier).flush());
  }

  Future<void> _remember(bool granted) async {
    final mark = granted ? _mark : null;
    // Agreed, by someone not named yet: written once the name is known.
    if (granted && mark == null) return;
    final store = ref.read(preferencesStoreProvider);
    final stored = await store.read();
    if (stored.aiConsent != mark) await store.write(stored.withAiConsent(mark));
  }
}

/// Asks the server ahead of the first send, so that sending waits for nothing and works if the network goes meanwhile.
void warmAiConsent(WidgetRef ref) =>
    ref.read(aiConsentProvider.future).ignore();

/// Whether AI may read what the person is about to send: at once when they agreed before, else after asking them now.
/// False leaves everything where it was; the caller sends nothing.
/// [whileAsking] runs the wait for the server, so the caller can show it.
Future<bool> ensureAiConsent(
  BuildContext context,
  WidgetRef ref, {
  Future<AiConsentStatus?> Function(Future<AiConsentStatus?> Function() ask)?
  whileAsking,
}) async {
  Future<AiConsentStatus?> ask() => _knownStatus(context, ref);
  final status = await (whileAsking == null ? ask() : whileAsking(ask));
  if (status == null) return false;
  if (status.granted) return true;
  if (!context.mounted) return false;
  return await showSmartSpendSheet<bool>(
        context: context,
        scrollable: true,
        builder: (context) => AiConsentSheet(companies: status.companies),
      ) ??
      false;
}

/// Null when the server could not be asked, which the person has then been told.
Future<AiConsentStatus?> _knownStatus(
  BuildContext context,
  WidgetRef ref,
) async {
  try {
    // A failed read is asked again; a read in progress is waited for.
    if (ref.read(aiConsentProvider).hasError) ref.invalidate(aiConsentProvider);
    final status = await ref.read(aiConsentProvider.future);
    // The question names the companies, so it is never asked without them.
    if (!status.granted && status.companies.isEmpty && context.mounted) {
      return await ref.refresh(aiConsentProvider.future);
    }
    return status;
  } on ApiException catch (error) {
    if (context.mounted) showSmartSpendNotice(context, error.message);
    return null;
  } on Object {
    if (context.mounted) {
      showSmartSpendNotice(
        context,
        AppLocalizations.of(context).aiConsentNeedsNetwork,
      );
    }
    return null;
  }
}

/// Asks again after the server refused what was sent for want of the yes. True once the person agreed.
Future<bool> askAiConsentAgain(BuildContext context, WidgetRef ref) async {
  await ref.read(aiConsentProvider.notifier).refused();
  return context.mounted && await ensureAiConsent(context, ref);
}

/// Runs [send], which a model answers, once the person has agreed. When the server says the yes no longer holds, the
/// question is shown again and [send] runs once more after a new yes. Null when they did not agree.
Future<T?> withAiConsent<T extends Object>(
  BuildContext context,
  WidgetRef ref,
  Future<T> Function() send,
) async {
  if (!await ensureAiConsent(context, ref) || !context.mounted) return null;
  try {
    return await send();
  } on ApiException catch (error) {
    if (error.limitKind != aiConsentLimitKind || !context.mounted) rethrow;
  }
  if (!await askAiConsentAgain(context, ref) || !context.mounted) return null;
  return send();
}

/// The question itself: what is sent, to whom, why, and how to stop. Agreeing is one tap, and so is not agreeing.
class AiConsentSheet extends ConsumerStatefulWidget {
  const AiConsentSheet({super.key, required this.companies});

  final List<String> companies;

  @override
  ConsumerState<AiConsentSheet> createState() => _AiConsentSheetState();
}

class _AiConsentSheetState extends ConsumerState<AiConsentSheet> {
  bool _busy = false;
  String? _error;

  Future<void> _agree() async {
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(aiConsentProvider.notifier)
          .set(granted: true, companies: widget.companies);
      if (mounted) Navigator.of(context).pop(true);
    } on ApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } on Object {
      if (mounted) setState(() => _error = l10n.aiConsentNotSaved);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final error = _error;
    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: SmartSpendSpacing.screen,
        vertical: SmartSpendSpacing.lg,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.aiConsentTitle, style: textTheme.titleLarge),
          const SizedBox(height: SmartSpendSpacing.md),
          AiConsentText(companies: widget.companies),
          const LegalLinks(privacyOnly: true),
          if (error != null) ...[
            InlineMessage(error),
            const SizedBox(height: SmartSpendSpacing.md),
          ],
          SmartSpendButton(
            label: l10n.aiConsentAgree,
            busy: _busy,
            onPressed: _agree,
          ),
          SmartSpendButton(
            label: l10n.aiConsentNotNow,
            variant: ButtonVariant.quiet,
            onPressed: _busy ? null : () => Navigator.of(context).pop(false),
          ),
        ],
      ),
    );
  }
}

/// The four lines of the text, also shown where the yes can be taken back.
class AiConsentText extends StatelessWidget {
  const AiConsentText({super.key, required this.companies});

  final List<String> companies;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final names = companies.isEmpty
        ? l10n.aiConsentGoogle
        : companies.map(ltrIsolate).join(l10n.aiConsentAnd);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (title, body) in [
          (l10n.aiConsentWhatTitle, l10n.aiConsentWhatBody),
          (l10n.aiConsentWhoTitle, l10n.aiConsentWhoBody(names)),
          (l10n.aiConsentWhyTitle, l10n.aiConsentWhyBody),
          (l10n.aiConsentStopTitle, l10n.aiConsentStopBody),
        ]) ...[
          Text(title, style: textTheme.titleSmall),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(
            body,
            style: textTheme.bodyMedium?.copyWith(
              color: context.smartSpendColors.mutedForeground,
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
        ],
      ],
    );
  }
}

/// Shows [child] once AI may read; before that, why it needs the person's yes and the button that asks for it. For the
/// screens that ask a model as they open.
class AiConsentGate extends ConsumerWidget {
  const AiConsentGate({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final status = ref.watch(aiConsentProvider);
    if (status.value?.granted == true) return child;
    if (status.isLoading && !status.hasValue) {
      return const Center(child: CircularProgressIndicator());
    }
    if (status.hasError && !status.hasValue) {
      return ErrorState(
        message: l10n.aiConsentNeedsNetwork,
        retryLabel: l10n.retry,
        onRetry: () => ref.invalidate(aiConsentProvider),
      );
    }
    return EmptyState(
      icon: Icons.auto_awesome_outlined,
      title: l10n.aiConsentGateTitle,
      message: l10n.aiConsentGateBody,
      actionLabel: l10n.aiConsentGateAction,
      onAction: () => ensureAiConsent(context, ref),
    );
  }
}
