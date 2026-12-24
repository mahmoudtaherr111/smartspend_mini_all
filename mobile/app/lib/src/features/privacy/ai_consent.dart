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

final aiConsentProvider =
    AsyncNotifierProvider<AiConsentController, AiConsentStatus>(
      AiConsentController.new,
    );

/// Asks the server once a session and keeps a yes on the phone, so a person who agreed can write without a network.
/// The server still decides each time.
class AiConsentController extends AsyncNotifier<AiConsentStatus> {
  TrpcClient get _client => ref.read(trpcClientProvider);

  /// Names the account and the text, so a yes never counts for another person or another text.
  String? get _mark => switch (ref.read(sessionProvider)) {
    SignedIn(:final user?) => '${accountKeyOf(user)}@$aiConsentTextVersion',
    _ => null,
  };

  @override
  Future<AiConsentStatus> build() async {
    ref.watch(trpcClientProvider);
    try {
      final status = AiConsentStatus.fromJson(
        await _client.query(Procedures.privacy.aiConsent),
      );
      await _remember(status.granted);
      return status;
    } on ApiNetworkException {
      final kept = (await ref.read(preferencesStoreProvider).read()).aiConsent;
      // Opened offline, the app does not know the person's name yet; signing out forgets the mark, so it is theirs.
      if (kept != null &&
          (kept == _mark ||
              (_mark == null && kept.endsWith('@$aiConsentTextVersion')))) {
        return const AiConsentStatus(granted: true);
      }
      rethrow;
    }
  }

  Future<void> set({required bool granted}) async {
    await _client.mutate(
      Procedures.privacy.setAiConsent,
      input: {
        'granted': granted,
        if (granted) 'textVersion': aiConsentTextVersion,
      },
    );
    await _remember(granted);
    state = AsyncData(
      AiConsentStatus(
        granted: granted,
        companies: state.value?.companies ?? const [],
      ),
    );
    // What waited for the yes goes now.
    if (granted) unawaited(ref.read(outboxProvider.notifier).flush());
  }

  Future<void> _remember(bool granted) async {
    final store = ref.read(preferencesStoreProvider);
    final stored = await store.read();
    final mark = granted ? _mark : null;
    if (stored.aiConsent != mark) await store.write(stored.withAiConsent(mark));
  }
}

/// Asks the server ahead of the first send, so that sending waits for nothing and works if the network goes meanwhile.
void warmAiConsent(WidgetRef ref) =>
    ref.read(aiConsentProvider.future).ignore();

/// Whether AI may read what the person is about to send: at once when they agreed before, else after asking them now.
/// False leaves everything where it was; the caller sends nothing.
Future<bool> ensureAiConsent(BuildContext context, WidgetRef ref) async {
  AiConsentStatus status;
  try {
    // A failed read is asked again; a read in progress is waited for.
    if (ref.read(aiConsentProvider).hasError) ref.invalidate(aiConsentProvider);
    status = await ref.read(aiConsentProvider.future);
  } on ApiException catch (error) {
    if (context.mounted) showSmartSpendNotice(context, error.message);
    return false;
  } on Object {
    if (context.mounted) {
      showSmartSpendNotice(
        context,
        AppLocalizations.of(context).aiConsentNeedsNetwork,
      );
    }
    return false;
  }
  if (status.granted) return true;
  if (!context.mounted) return false;
  return await showSmartSpendSheet<bool>(
        context: context,
        scrollable: true,
        builder: (context) => AiConsentSheet(companies: status.companies),
      ) ??
      false;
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
      await ref.read(aiConsentProvider.notifier).set(granted: true);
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
