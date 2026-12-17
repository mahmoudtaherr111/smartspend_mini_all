import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../ledger/ledger_providers.dart';
import 'quick_balance_sheet.dart';
import 'wallet_detail_screen.dart';
import 'wallet_form.dart';
import 'wallet_models.dart';
import 'wallet_providers.dart';
import 'wallet_style.dart';

/// The wallets and cards (MON-01 in .agents/mobile-program/features.json): what is in them together as the hero,
/// then each one with its balance and when that balance was given. A row opens the wallet; the last row adds one.
class WalletsScreen extends ConsumerWidget {
  const WalletsScreen({super.key});

  static const path = '/more/wallets';

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final online = ref.watch(networkStatusProvider);
    final wallets = ref.watch(walletsProvider);

    Future<void> refresh() async {
      try {
        ref.invalidate(walletsProvider);
        await ref.read(walletsProvider.future);
      } catch (_) {
        if (context.mounted) {
          showSmartSpendNotice(context, l10n.refreshFailedNotice);
        }
      }
    }

    Future<void> add() async {
      if (await showWalletForm(context) && context.mounted) {
        showSmartSpendNotice(context, l10n.walletSaved);
      }
    }

    return Scaffold(
      appBar: AppBar(title: Text(l10n.walletsTitle)),
      body: Column(
        children: [
          if (!online) OfflineBanner(l10n.offlineBanner),
          Expanded(
            child: RefreshIndicator(
              onRefresh: refresh,
              child: () {
                final List<Wallet>? list = wallets.value;
                if (list != null) {
                  if (list.isEmpty) {
                    return WalletsScrolling(
                      children: [
                        EmptyState(
                          icon: Icons.account_balance_wallet_rounded,
                          title: l10n.walletsEmptyTitle,
                          message: l10n.walletsEmptyBody,
                          actionLabel: l10n.walletsAdd,
                          onAction: add,
                        ),
                      ],
                    );
                  }
                  final stale = staleWallets(list, clock.now());
                  final staleIds = {for (final wallet in stale) wallet.id};
                  return WalletsScrolling(
                    children: [
                      StaggeredReveal(
                        children: [
                          HeroFigure(
                            label: l10n.walletsTotal,
                            amount: list.fold<num>(
                              0,
                              (num sum, Wallet wallet) =>
                                  sum +
                                  (wallet.cashBalanceIncluded
                                      ? wallet.current
                                      : 0),
                            ),
                            story: l10n.walletsTotalStory,
                            wash: true,
                          ),
                          if (stale.isNotEmpty)
                            InlineMessage(
                              l10n.walletsStale('${stale.length}'),
                              tone: MessageTone.warning,
                              action: TextButton(
                                onPressed: () async {
                                  if (await showQuickBalanceUpdateSheet(
                                        context,
                                        wallets: stale,
                                      ) &&
                                      context.mounted) {
                                    showSmartSpendNotice(
                                      context,
                                      l10n.walletQuickUpdateDone,
                                    );
                                  }
                                },
                                child: Text(l10n.walletsUpdateNow),
                              ),
                            ),
                          if (list.any(
                            (wallet) =>
                                wallet.fromMessages ==
                                WalletFromMessages.unseen,
                          ))
                            InlineMessage(
                              l10n.walletsFromMessagesNew(
                                '${list.where((wallet) => wallet.fromMessages == WalletFromMessages.unseen).length}',
                              ),
                              tone: MessageTone.info,
                            ),
                          // Grouped by what they are: cash, banks and cards, mobile wallets (decision 0069).
                          for (final (title, group) in [
                            (
                              l10n.walletsGroupCash,
                              list.where((wallet) => wallet.isHandCash),
                            ),
                            (
                              l10n.walletsGroupBanks,
                              list.where(
                                (wallet) =>
                                    !wallet.isHandCash &&
                                    wallet.balanceKind != 'cash',
                              ),
                            ),
                            (
                              l10n.walletsGroupWallets,
                              list.where(
                                (wallet) =>
                                    !wallet.isHandCash &&
                                    wallet.balanceKind == 'cash',
                              ),
                            ),
                          ])
                            if (group.isNotEmpty)
                              GroupedSection(
                                title: title,
                                children: [
                                  for (final wallet in group)
                                    _WalletRow(
                                      wallet: wallet,
                                      isStale: staleIds.contains(wallet.id),
                                    ),
                                ],
                              ),
                          GroupedSection(
                            children: [
                              GroupedRow(
                                icon: Icons.add_rounded,
                                title: l10n.walletsAdd,
                                trailing: const SizedBox.shrink(),
                                onTap: add,
                              ),
                            ],
                          ),
                          Text(
                            l10n.walletsWaysToPay,
                            style: Theme.of(context).textTheme.bodySmall
                                ?.copyWith(
                                  color:
                                      context.smartSpendColors.mutedForeground,
                                ),
                          ),
                        ],
                      ),
                    ],
                  );
                }
                if (wallets.hasError) {
                  return WalletsScrolling(
                    children: [
                      ErrorState(
                        message: switch (wallets.error) {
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

class _WalletRow extends StatelessWidget {
  const _WalletRow({required this.wallet, this.isStale = false});

  final Wallet wallet;
  final bool isStale;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final observed = wallet.balanceObservedAt;
    final textTheme = Theme.of(context).textTheme;
    final credit = wallet.isCredit && wallet.creditPosition;
    final details = [
      if (wallet.fromMessages == WalletFromMessages.unseen) l10n.walletsNewTag,
      if (isStale) l10n.walletStaleTag,
      accountKindName(l10n, wallet),
      if (wallet.lastFour != null)
        l10n.walletsLastFour(ltrIsolate(wallet.lastFour!)),
      if (credit && wallet.available != null)
        l10n.walletCreditAvailableShort(moneyText(context, wallet.available!))
      else if (!wallet.balanceKnown)
        l10n.walletBalanceFromMessagesShort
      else if (observed != null)
        l10n.walletUpdated(
          DateWords.of(context).day(observed, now: clock.now()),
        )
      else
        l10n.walletUpdatedUnknown,
    ];
    return GroupedRow(
      icon: wallet.kind.icon,
      tint: walletKindColor(context, wallet.kind),
      title: inlineName(wallet.name),
      subtitle: details.join(' · '),
      // A credit card shows what it owes; a balance never given shows nothing rather than a zero.
      value: credit
          ? (wallet.owed == null
                ? null
                : AmountText(
                    wallet.owed!,
                    style: textTheme.titleMedium?.copyWith(
                      color: context.smartSpendColors.danger,
                    ),
                  ))
          : wallet.balanceKnown
          ? AmountText(wallet.current, style: textTheme.titleMedium)
          : null,
      onTap: () => context.go(WalletDetailScreen.pathFor(wallet.id)),
    );
  }
}

/// The wallet screens' content scrolls, and can always be pulled to refresh, even when it is short.
class WalletsScrolling extends StatelessWidget {
  const WalletsScrolling({super.key, required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) => ListView(
    physics: const AlwaysScrollableScrollPhysics(),
    padding: const EdgeInsets.fromLTRB(
      SmartSpendSpacing.screen,
      SmartSpendSpacing.sm,
      SmartSpendSpacing.screen,
      SmartSpendSpacing.xxl,
    ),
    children: children,
  );
}

/// A skeleton of the filled list: the hero and three rows.
class _Loading extends StatelessWidget {
  const _Loading();

  @override
  Widget build(BuildContext context) => const WalletsScrolling(
    children: [
      Skeleton(height: 148, radius: SmartSpendRadii.lg),
      SizedBox(height: SmartSpendSpacing.lg),
      Skeleton(height: 200, radius: SmartSpendRadii.lg),
    ],
  );
}
