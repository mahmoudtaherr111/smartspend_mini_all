import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:ios_liquid_glass/ios_liquid_glass.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../features/ai/voice/voice_call_bar.dart';
import '../features/commitments/due_prompt.dart';
import '../features/ledger/offline/outbox.dart';
import '../features/limits/limits_api.dart';
import '../features/more/more_screen.dart';
import '../features/notifications/notification_providers.dart';
import '../features/plans/plan_providers.dart';
import '../l10n/app_localizations.dart';
import 'app_router.dart';

/// SF Symbols of the five tabs on iOS, in the order of [appTabs].
const _tabSfSymbols = <String>[
  'plus.circle.fill',
  'chart.pie.fill',
  'sparkles',
  'calendar',
  'ellipsis.circle.fill',
];

/// The frame around every tab: the screen, and the bottom bar under it; it also asks about commitment dates that
/// passed (CommitmentPromptHost).
class AppShell extends ConsumerWidget {
  const AppShell({super.key, required this.navigationShell});

  final StatefulNavigationShell navigationShell;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    // A limit prompt without its own action sends the person to the plan screen.
    SmartSpendUpgradePrompt.defaultOnUpgrade = (ctx) =>
        openAppRoute(GoRouter.of(ctx), '/more/plan');
    SmartSpendUpgradePrompt.highlights = (ctx, reason) async => proHighlights(
      await ProviderScope.containerOf(
        ctx,
        listen: false,
      ).read(planCatalogProvider.future),
      reason,
    );
    void onSelected(int index) {
      // Calls and bank payments use up the plan while this tab is kept in the background.
      if (appTabs[index].path == MoreScreen.path) {
        ref.invalidate(planAllowancesProvider);
        ref.invalidate(inAppNotificationsProvider);
      }
      navigationShell.goBranch(
        index,
        // Tapping the open tab again takes it back to its first screen.
        initialLocation: index == navigationShell.currentIndex,
      );
    }

    // System back on another tab's first screen returns to the record tab, as Android's tab apps do; only there
    // does it leave the app. A screen inside a tab is popped by its own navigator before this is asked.
    return PopScope(
      canPop: navigationShell.currentIndex == 0,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) navigationShell.goBranch(0);
      },
      child: _scaffold(context, l10n, onSelected),
    );
  }

  Widget _scaffold(
    BuildContext context,
    AppLocalizations l10n,
    void Function(int) onSelected,
  ) {
    return Scaffold(
      body: _OutboxSwitchNotice(
        child: CommitmentPromptHost(child: navigationShell),
      ),
      // A call the person went back from stays on a bar above the tabs.
      bottomNavigationBar: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const VoiceCallBar(),
          SmartSpendNavigationBar(
            selectedIndex: navigationShell.currentIndex,
            destinations: [
              for (final tab in appTabs)
                SmartSpendDestination(
                  icon: tab.icon,
                  selectedIcon: tab.selectedIcon,
                  label: tab.label(l10n),
                ),
            ],
            onSelected: onSelected,
            // On iOS the bar is the native Liquid Glass one; everywhere else it falls back to the Flutter bar.
            iosNativeBarBuilder:
                (context, destinations, selectedIndex, onSelected, fallback) =>
                    IosLiquidGlassTabBar(
                      items: [
                        for (var i = 0; i < destinations.length; i++)
                          IosLiquidGlassTabItem(
                            id: appTabs[i].path,
                            label: destinations[i].label,
                            sfSymbol: _tabSfSymbols[i],
                          ),
                      ],
                      selectedIndex: selectedIndex,
                      onSelected: onSelected,
                      fallback: (_) => fallback,
                    ),
          ),
        ],
      ),
    );
  }
}

/// Shows a one-time notice when signing in to a different account cleared unsent entries left by the previous one.
class _OutboxSwitchNotice extends ConsumerStatefulWidget {
  const _OutboxSwitchNotice({required this.child});

  final Widget child;

  @override
  ConsumerState<_OutboxSwitchNotice> createState() =>
      _OutboxSwitchNoticeState();
}

class _OutboxSwitchNoticeState extends ConsumerState<_OutboxSwitchNotice> {
  int _shownCount = 0;

  void _maybeShow(OutboxView? view) {
    final dropped = view?.discardedFromOtherAccount ?? 0;
    if (dropped <= 0 || dropped == _shownCount) return;
    _shownCount = dropped;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final l10n = AppLocalizations.of(context);
      showSmartSpendNotice(context, l10n.outboxDiscardedOtherAccount(dropped));
      ref.read(outboxProvider.notifier).acknowledgeDiscardedOtherAccount();
      _shownCount = 0;
    });
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(outboxProvider, (_, next) => _maybeShow(next.value));
    final current = ref.watch(outboxProvider).value;
    if ((current?.discardedFromOtherAccount ?? 0) > 0) _maybeShow(current);
    return widget.child;
  }
}
