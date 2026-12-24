import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../capture/capture_api.dart';
import '../capture/capture_controller.dart';
import '../capture/capture_review_screen.dart';
import '../capture/not_mine_sheet.dart';
import '../ledger/ledger_providers.dart';
import '../ledger/ledger_widgets.dart';
import 'message_source.dart';
import 'quick_balance_sheet.dart';
import 'wallet_form.dart';
import 'wallet_models.dart';
import 'wallet_providers.dart';
import 'wallet_style.dart';
import 'wallets_screen.dart';

/// One wallet or card (MON-02, MON-03 in .agents/mobile-program/features.json): its balance as the hero with when it
/// was given, this month's money in and out as the server sums it (`wallet.getWalletMonth`), its
/// transactions a page at a time, and editing or deleting it.
class WalletDetailScreen extends ConsumerWidget {
  const WalletDetailScreen({super.key, required this.walletId});

  static const path = ':walletId';

  static String pathFor(int id) => '${WalletsScreen.path}/$id';

  final int walletId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final online = ref.watch(networkStatusProvider);
    final detail = ref.watch(walletDetailProvider(walletId));
    final name = detail.value?.wallet.name;

    Future<void> refresh() async {
      try {
        ref.invalidate(walletsProvider);
        ref.invalidate(walletDetailProvider(walletId));
        await ref.read(walletDetailProvider(walletId).future);
      } catch (_) {
        if (context.mounted) {
          showSmartSpendNotice(context, l10n.refreshFailedNotice);
        }
      }
    }

    return Scaffold(
      appBar: AppBar(
        title: Text(name == null ? l10n.walletsTitle : inlineName(name)),
      ),
      body: Column(
        children: [
          if (!online) OfflineBanner(l10n.offlineBanner),
          Expanded(
            child: RefreshIndicator(
              onRefresh: refresh,
              child: () {
                final WalletDetail? value = detail.value;
                if (detail.hasValue) {
                  if (value == null) {
                    return WalletsScrolling(
                      children: [
                        EmptyState(
                          icon: Icons.account_balance_wallet_outlined,
                          title: l10n.walletNotFound,
                          message: l10n.walletNotFoundBody,
                          actionLabel: l10n.walletsBack,
                          onAction: () => context.go(WalletsScreen.path),
                        ),
                      ],
                    );
                  }
                  return WalletsScrolling(children: [_Filled(detail: value)]);
                }
                if (detail.hasError) {
                  return WalletsScrolling(
                    children: [
                      ErrorState(
                        message: switch (detail.error) {
                          ApiException(:final message) => message,
                          _ => l10n.walletsLoadFailed,
                        },
                        retryLabel: l10n.retry,
                        onRetry: () => ref.invalidate(walletsProvider),
                      ),
                    ],
                  );
                }
                return const _Loading();
              }(),
            ),
          ),
        ],
      ),
    );
  }
}

class _Filled extends ConsumerWidget {
  const _Filled({required this.detail});

  final WalletDetail detail;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final wallet = detail.wallet;
    final capture = ref.watch(captureServerStatusProvider).value;
    final observed = wallet.balanceObservedAt;
    final when = observed == null
        ? null
        : DateWords.of(context).day(observed, now: clock.now());
    final label = [
      accountKindName(l10n, wallet),
      if (wallet.lastFour != null)
        l10n.walletsLastFour(ltrIsolate(wallet.lastFour!)),
    ].join(' · ');
    final others = (ref.watch(walletsProvider).value ?? const <Wallet>[])
        .where((other) => other.id != wallet.id)
        .toList();

    final sourceName = switch (wallet.captureSourceSlug) {
      final String slug =>
        ref
                .watch(messageSourcesProvider)
                .value
                ?.where((source) => source.slug == slug)
                .firstOrNull
                ?.nameFor(context) ??
            slug,
      null => null,
    };
    final linkLabel = [
      sourceName ??
          (wallet.captureSender == null ? null : inlineName(wallet.name)),
      for (final digits in wallet.allDigits) ltrIsolate('••$digits'),
      if (wallet.captureMark != null) inlineName(wallet.captureMark!),
    ].nonNulls.join(' · ');

    Future<void> edit() async {
      if (await showWalletForm(context, wallet: wallet) && context.mounted) {
        showSmartSpendNotice(context, l10n.walletSaved);
      }
    }

    return StaggeredReveal(
      children: [
        if (wallet.isCredit && wallet.creditPosition)
          HeroFigure(
            label: '${l10n.walletCreditOwed} · $label',
            amount: wallet.owed ?? 0,
            story: wallet.owed == null
                ? l10n.walletCreditOwedUnknown
                : wallet.available != null && wallet.creditLimit != null
                ? l10n.walletCreditAvailableOf(
                    moneyText(context, wallet.available!),
                    moneyText(context, wallet.creditLimit!),
                  )
                : l10n.walletCreditNoLimit,
            wash: true,
          )
        else
          HeroFigure(
            label: wallet.isCredit
                ? '${l10n.walletCreditAvailable} · $label'
                : label,
            amount: wallet.current,
            story: !wallet.balanceKnown
                ? l10n.walletBalanceFromMessages
                : when == null
                ? l10n.walletBalanceStoryUnknown
                : wallet.balanceMoved != 0
                ? l10n.walletBalanceStoryMoved(when)
                : l10n.walletBalanceStory(when),
            wash: true,
          ),
        if (staleWallets([wallet], clock.now()).isNotEmpty)
          InlineMessage(
            l10n.walletDetailStaleNotice,
            tone: MessageTone.warning,
            action: TextButton(
              onPressed: () async {
                if (await showQuickBalanceUpdateSheet(
                      context,
                      wallets: [wallet],
                    ) &&
                    context.mounted) {
                  showSmartSpendNotice(context, l10n.walletQuickUpdateDone);
                }
              },
              child: Text(l10n.walletsUpdateNow),
            ),
          ),
        if (wallet.fromMessages == WalletFromMessages.unseen)
          _MadeFromMessages(
            wallet: wallet,
            sourceName: sourceName ?? inlineName(wallet.name),
            onEdit: edit,
            onMerge: others.isEmpty
                ? null
                : () => _merge(context, ref, wallet, others),
          ),
        if (detail.isPartial) ...[
          const SizedBox(height: SmartSpendSpacing.sm),
          InlineMessage(l10n.walletOfflinePartial),
          const SizedBox(height: SmartSpendSpacing.sm),
        ] else
          StatTileRow(
            children: [
              StatTile(
                label: l10n.walletMonthIn,
                amount: detail.month.moneyIn,
                kind: AmountKind.income,
              ),
              StatTile(
                label: l10n.walletMonthOut,
                amount: detail.month.moneyOut,
              ),
            ],
          ),
        GroupedSection(
          children: [
            if (capture != null &&
                capture.automatic &&
                capture.enabled &&
                capture.consented) ...[
              GroupedRow(
                icon: Icons.sms_outlined,
                title: l10n.walletCaptureLog,
                subtitle: l10n.walletCaptureLogBody,
                onTap: () => context.push(CaptureReviewScreen.path),
              ),
              // How this card's messages are told apart; untied, an invitation to tie it.
              GroupedRow(
                icon: Icons.link_rounded,
                title: linkLabel.isEmpty
                    ? l10n.walletLinkMessages
                    : l10n.walletLinkedMessages,
                subtitle: linkLabel.isEmpty
                    ? l10n.walletLinkMessagesBody
                    : linkLabel,
                trailing: const SizedBox.shrink(),
                onTap: edit,
              ),
              // A family member's or a work card on this phone: its messages are ignored (decision 0084).
              if (linkLabel.isNotEmpty)
                GroupedRow(
                  key: const ValueKey('wallet-not-mine'),
                  icon: Icons.visibility_off_outlined,
                  title: l10n.walletNotMine,
                  subtitle: l10n.walletNotMineBody,
                  trailing: const SizedBox.shrink(),
                  onTap: () => _notMine(context, ref, wallet),
                ),
            ],
            GroupedRow(
              icon: Icons.edit_rounded,
              title: l10n.walletEdit,
              // It opens a sheet over this screen, not another screen.
              trailing: const SizedBox.shrink(),
              onTap: edit,
            ),
            if (others.isNotEmpty)
              GroupedRow(
                icon: Icons.merge_rounded,
                title: l10n.walletMerge,
                subtitle: l10n.walletMergeBody,
                trailing: const SizedBox.shrink(),
                onTap: () => _merge(context, ref, wallet, others),
              ),
            GroupedRow(
              icon: Icons.delete_outline_rounded,
              title: l10n.walletDelete,
              destructive: true,
              onTap: () => _confirmDelete(context, wallet),
            ),
          ],
        ),
        Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Semantics(
              header: true,
              child: Text(
                l10n.walletRecent,
                style: textTheme.titleMedium?.copyWith(
                  color: colors.foreground,
                ),
              ),
            ),
            if (detail.transactions.isEmpty)
              Padding(
                padding: const EdgeInsets.only(top: SmartSpendSpacing.sm),
                child: Text(
                  l10n.walletNoTransactions,
                  style: textTheme.bodyMedium?.copyWith(
                    color: colors.mutedForeground,
                  ),
                ),
              )
            else
              LedgerDayList(entries: detail.transactions),
            if (detail.nextCursor != null)
              OlderEntriesFooter(
                label: l10n.showOlderAction,
                busy: detail.loadingMore,
                error: detail.moreFailed ? l10n.ledgerLoadFailed : null,
                onPressed: () => ref
                    .read(walletDetailProvider(wallet.id).notifier)
                    .loadMore(),
              ),
          ],
        ),
      ],
    );
  }
}

/// An account made from the person's messages (decision 0069), until they look at it: where it came from, and the
/// four things they may want to do with it.
class _MadeFromMessages extends ConsumerStatefulWidget {
  const _MadeFromMessages({
    required this.wallet,
    required this.sourceName,
    required this.onEdit,
    required this.onMerge,
  });

  final Wallet wallet;
  final String sourceName;
  final Future<void> Function() onEdit;
  final VoidCallback? onMerge;

  @override
  ConsumerState<_MadeFromMessages> createState() => _MadeFromMessagesState();
}

class _MadeFromMessagesState extends ConsumerState<_MadeFromMessages> {
  bool _busy = false;

  Future<void> _seen() async {
    setState(() => _busy = true);
    try {
      await ref.read(walletsRepositoryProvider).review(widget.wallet.id);
      ref.invalidate(walletsProvider);
      ref.invalidate(walletDetailProvider(widget.wallet.id));
    } on Object {
      if (mounted) {
        showSmartSpendNotice(
          context,
          AppLocalizations.of(context).walletReviewFailed,
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    return GroupedCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            l10n.walletFromMessagesTitle(widget.sourceName),
            style: textTheme.titleSmall,
          ),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(
            accountKindOf(widget.wallet) == null
                ? l10n.walletFromMessagesKindUnknown
                : l10n.walletFromMessagesBody(
                    accountKindName(l10n, widget.wallet),
                  ),
            style: textTheme.bodySmall?.copyWith(
              color: context.smartSpendColors.mutedForeground,
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          SmartSpendButton(
            label: l10n.walletFromMessagesOk,
            busy: _busy,
            onPressed: _seen,
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            label: l10n.walletFromMessagesFix,
            variant: ButtonVariant.secondary,
            onPressed: _busy ? null : widget.onEdit,
          ),
          if (widget.onMerge != null) ...[
            const SizedBox(height: SmartSpendSpacing.sm),
            SmartSpendButton(
              label: l10n.walletMerge,
              variant: ButtonVariant.quiet,
              onPressed: _busy ? null : widget.onMerge,
            ),
          ],
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            label: l10n.walletFromMessagesNotMine,
            variant: ButtonVariant.quiet,
            onPressed: _busy
                ? null
                : () => _notMine(context, ref, widget.wallet),
          ),
        ],
      ),
    );
  }
}

/// «مش بتاعي» (decision 0084): this account's messages are ignored from today, and what it recorded goes or stays, as
/// the person answers once.
Future<void> _notMine(
  BuildContext context,
  WidgetRef ref,
  Wallet wallet,
) async {
  final l10n = AppLocalizations.of(context);
  final router = GoRouter.of(context);
  final result = await showNotMineSheet(
    context,
    NotMineTarget.account(wallet.id),
  );
  if (result == null || !context.mounted) return;
  showSmartSpendNotice(context, notMineNotice(l10n, result));
  if (result.walletRemoved) {
    router.go(WalletsScreen.path);
  } else {
    ref.invalidate(walletDetailProvider(wallet.id));
  }
}

/// Joins this account into another: the person picks which, sees what happens, and confirms.
Future<void> _merge(
  BuildContext context,
  WidgetRef ref,
  Wallet wallet,
  List<Wallet> others,
) async {
  final l10n = AppLocalizations.of(context);
  final router = GoRouter.of(context);
  final into = await showSmartSpendSheet<Wallet>(
    context: context,
    scrollable: true,
    builder: (sheetContext) => Padding(
      padding: const EdgeInsets.fromLTRB(
        SmartSpendSpacing.screen,
        0,
        SmartSpendSpacing.screen,
        SmartSpendSpacing.xl,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            l10n.walletMergeTitle(inlineName(wallet.name)),
            style: Theme.of(sheetContext).textTheme.titleLarge,
          ),
          const SizedBox(height: SmartSpendSpacing.xs),
          Text(l10n.walletMergeExplain),
          const SizedBox(height: SmartSpendSpacing.md),
          GroupedSection(
            children: [
              for (final other in others)
                GroupedRow(
                  key: ValueKey('merge-into-${other.id}'),
                  icon: other.kind.icon,
                  title: inlineName(other.name),
                  subtitle: accountKindName(l10n, other),
                  onTap: () => Navigator.of(sheetContext).pop(other),
                ),
            ],
          ),
        ],
      ),
    ),
  );
  if (into == null || !context.mounted) return;
  try {
    await ref
        .read(walletsRepositoryProvider)
        .merge(fromId: wallet.id, intoId: into.id);
    ref.invalidate(walletsProvider);
    refreshLedger(ref);
    if (context.mounted) {
      showSmartSpendNotice(context, l10n.walletMerged(inlineName(into.name)));
    }
    router.go(WalletDetailScreen.pathFor(into.id));
  } on ApiException catch (error) {
    if (context.mounted) showSmartSpendNotice(context, error.message);
  } on ApiNetworkException catch (error) {
    if (context.mounted) showSmartSpendNotice(context, error.message);
  }
}

/// Asks before deleting: the sheet ends only in a choice, and deleting cannot be undone.
Future<void> _confirmDelete(BuildContext context, Wallet wallet) async {
  final l10n = AppLocalizations.of(context);
  final router = GoRouter.of(context);
  final deleted = await showSmartSpendSheet<bool>(
    context: context,
    isDismissible: false,
    builder: (_) => _DeleteSheet(wallet: wallet),
  );
  if ((deleted ?? false) && context.mounted) {
    showSmartSpendNotice(context, l10n.walletDeleted);
    router.go(WalletsScreen.path);
  }
}

class _DeleteSheet extends ConsumerStatefulWidget {
  const _DeleteSheet({required this.wallet});

  final Wallet wallet;

  @override
  ConsumerState<_DeleteSheet> createState() => _DeleteSheetState();
}

class _DeleteSheetState extends ConsumerState<_DeleteSheet> {
  bool _busy = false;
  String? _error;

  Future<void> _delete() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(walletsRepositoryProvider).delete(widget.wallet.id);
      unawaited(SmartSpendHaptics.success());
      ref.invalidate(walletsProvider);
      // Its transactions now belong to no wallet.
      refreshLedger(ref);
      if (mounted) Navigator.of(context).pop(true);
    } on ApiException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } on ApiNetworkException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final textTheme = Theme.of(context).textTheme;
    final error = _error;
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(
        SmartSpendSpacing.screen,
        0,
        SmartSpendSpacing.screen,
        SmartSpendSpacing.xl,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            l10n.walletDeleteTitle(inlineName(widget.wallet.name)),
            style: textTheme.titleLarge,
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          Text(
            l10n.walletDeleteBody,
            style: textTheme.bodyMedium?.copyWith(
              color: context.smartSpendColors.foreground,
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          if (error != null) ...[
            InlineMessage(error),
            const SizedBox(height: SmartSpendSpacing.md),
          ],
          SmartSpendButton(
            label: l10n.walletDeleteConfirm,
            variant: ButtonVariant.destructive,
            busy: _busy,
            onPressed: _delete,
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            label: l10n.walletDeleteKeep,
            variant: ButtonVariant.secondary,
            onPressed: _busy ? null : () => Navigator.of(context).pop(false),
          ),
        ],
      ),
    );
  }
}

/// A skeleton of the filled detail: the hero, two tiles and the actions.
class _Loading extends StatelessWidget {
  const _Loading();

  @override
  Widget build(BuildContext context) => const WalletsScrolling(
    children: [
      Skeleton(height: 148, radius: SmartSpendRadii.lg),
      SizedBox(height: SmartSpendSpacing.lg),
      Row(
        children: [
          Expanded(child: Skeleton(height: 84, radius: SmartSpendRadii.lg)),
          SizedBox(width: SmartSpendSpacing.sm),
          Expanded(child: Skeleton(height: 84, radius: SmartSpendRadii.lg)),
        ],
      ),
      SizedBox(height: SmartSpendSpacing.lg),
      Skeleton(height: 120, radius: SmartSpendRadii.lg),
      SizedBox(height: SmartSpendSpacing.lg),
      LedgerSkeleton(rows: 3),
    ],
  );
}
