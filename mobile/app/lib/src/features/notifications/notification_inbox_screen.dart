import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/cairo_time.dart';
import '../../core/deep_links.dart';
import '../../l10n/app_localizations.dart';
import '../../routing/app_router.dart';
import 'notification_providers.dart';

enum _InboxFilter { all, unread, admin }

/// Notification Inbox Screen with read/unread/admin filtering, date grouping, timestamps, and deep link navigation.
class NotificationInboxScreen extends ConsumerStatefulWidget {
  const NotificationInboxScreen({super.key});

  static const path = '/notifications';

  @override
  ConsumerState<NotificationInboxScreen> createState() =>
      _NotificationInboxScreenState();
}

class _NotificationInboxScreenState
    extends ConsumerState<NotificationInboxScreen> {
  _InboxFilter _filter = _InboxFilter.all;

  static bool _isAdminAlert(InAppNotificationItem item) =>
      item.actionUrl?.trim() == '/admin';

  String _dateGroupKey(DateTime dt, AppLocalizations l10n) {
    final now = cairoNow();
    final itemTime = cairoNow(dt);
    final today = DateTime.utc(now.year, now.month, now.day);
    final target = DateTime.utc(itemTime.year, itemTime.month, itemTime.day);
    final diff = today.difference(target).inDays;

    if (diff <= 0) return l10n.notificationsToday;
    if (diff == 1) return l10n.notificationsYesterday;
    if (diff <= 7) return l10n.notificationsThisWeek;
    return l10n.notificationsOlder;
  }

  Future<void> _markReadInBackground(
    NotificationsRepository repo,
    ProviderContainer container,
    int id,
  ) async {
    try {
      await repo.markRead(id);
      container.invalidate(inAppNotificationsProvider);
    } on Object {
      // Offline or transient failure: navigation already happened, and the item stays unread for the next tap.
    }
  }

  void _handleTap(InAppNotificationItem item) {
    final repo = ref.read(notificationsRepositoryProvider);
    final container = ProviderScope.containerOf(context, listen: false);
    final targetRoute = resolveAppRoute(item.actionUrl);
    if (targetRoute != null) {
      openAppRoute(GoRouter.of(context), targetRoute);
    }
    if (!item.isRead) {
      unawaited(_markReadInBackground(repo, container, item.id));
    }
  }

  Future<void> _markAllRead() async {
    final l10n = AppLocalizations.of(context);
    try {
      await ref.read(notificationsRepositoryProvider).markAllRead();
      if (mounted) ref.invalidate(inAppNotificationsProvider);
    } on ApiNetworkException catch (e) {
      if (mounted) showSmartSpendNotice(context, e.message);
    } on ApiException catch (e) {
      if (mounted) {
        showSmartSpendNotice(
          context,
          e.message.isNotEmpty ? e.message : l10n.genericActionFailed,
        );
      }
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final words = DateWords.of(context);

    final notifsAsync = ref.watch(inAppNotificationsProvider);
    final allItems = notifsAsync.value ?? const <InAppNotificationItem>[];
    final hasAdminAlerts = allItems.any(_isAdminAlert);
    final effectiveFilter = !hasAdminAlerts && _filter == _InboxFilter.admin
        ? _InboxFilter.all
        : _filter;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.notificationsTitle),
        actions: [
          IconButton(
            tooltip: l10n.notificationsMarkAllRead,
            icon: const Icon(Icons.done_all_rounded),
            onPressed: _markAllRead,
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(
              horizontal: SmartSpendSpacing.screen,
              vertical: SmartSpendSpacing.sm,
            ),
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  ChoiceChip(
                    label: Text(l10n.notificationsFilterAll),
                    selected: effectiveFilter == _InboxFilter.all,
                    onSelected: (_) =>
                        setState(() => _filter = _InboxFilter.all),
                  ),
                  const SizedBox(width: SmartSpendSpacing.sm),
                  ChoiceChip(
                    label: Text(l10n.notificationsFilterUnread),
                    selected: effectiveFilter == _InboxFilter.unread,
                    onSelected: (_) =>
                        setState(() => _filter = _InboxFilter.unread),
                  ),
                  if (hasAdminAlerts) ...[
                    const SizedBox(width: SmartSpendSpacing.sm),
                    ChoiceChip(
                      label: Text(l10n.notificationsFilterAdmin),
                      selected: effectiveFilter == _InboxFilter.admin,
                      onSelected: (_) =>
                          setState(() => _filter = _InboxFilter.admin),
                    ),
                  ],
                ],
              ),
            ),
          ),
          Expanded(
            child: notifsAsync.when(
              loading: () => const Center(child: CircularProgressIndicator()),
              error: (err, stack) => Center(
                child: ErrorState(
                  message: l10n.genericActionFailed,
                  retryLabel: l10n.retry,
                  onRetry: () => ref.invalidate(inAppNotificationsProvider),
                ),
              ),
              data: (items) {
                final filtered = switch (effectiveFilter) {
                  _InboxFilter.all => items,
                  _InboxFilter.unread =>
                    items.where((item) => !item.isRead).toList(),
                  _InboxFilter.admin => items.where(_isAdminAlert).toList(),
                };

                if (filtered.isEmpty) {
                  return Center(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          Icons.notifications_none_rounded,
                          size: 64,
                          color: colors.mutedForeground,
                        ),
                        const SizedBox(height: SmartSpendSpacing.md),
                        Text(
                          l10n.notificationsEmpty,
                          style: textTheme.bodyLarge?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                      ],
                    ),
                  );
                }

                final groups = <String, List<InAppNotificationItem>>{};
                for (final item in filtered) {
                  final group = _dateGroupKey(item.createdAt, l10n);
                  groups.putIfAbsent(group, () => []).add(item);
                }

                return RefreshIndicator(
                  onRefresh: () =>
                      ref.refresh(inAppNotificationsProvider.future),
                  child: ListView.builder(
                    padding: const EdgeInsets.all(SmartSpendSpacing.screen),
                    itemCount: groups.length,
                    itemBuilder: (ctx, index) {
                      final groupTitle = groups.keys.elementAt(index);
                      final groupItems = groups[groupTitle]!;

                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Padding(
                            padding: const EdgeInsets.symmetric(
                              vertical: SmartSpendSpacing.sm,
                            ),
                            child: Text(
                              groupTitle,
                              style: textTheme.labelLarge?.copyWith(
                                color: colors.accent,
                              ),
                            ),
                          ),
                          Card(
                            elevation: 0,
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(
                                SmartSpendRadii.md,
                              ),
                              side: BorderSide(color: colors.border),
                            ),
                            child: ListView.separated(
                              shrinkWrap: true,
                              physics: const NeverScrollableScrollPhysics(),
                              itemCount: groupItems.length,
                              separatorBuilder: (ctx, i) =>
                                  const Divider(height: 1),
                              itemBuilder: (ctx, i) {
                                final item = groupItems[i];
                                final isAdmin = _isAdminAlert(item);
                                final targetRoute = resolveAppRoute(
                                  item.actionUrl,
                                );
                                final clockLabel = words.clock(
                                  cairoNow(item.createdAt),
                                );

                                return ListTile(
                                  onTap: () => _handleTap(item),
                                  leading: isAdmin
                                      ? Icon(
                                          Icons.admin_panel_settings_outlined,
                                          size: 20,
                                          color: item.isRead
                                              ? colors.mutedForeground
                                              : colors.warning,
                                        )
                                      : Padding(
                                          padding: const EdgeInsets.only(
                                            top: SmartSpendSpacing.xs,
                                          ),
                                          child: Container(
                                            width: 10,
                                            height: 10,
                                            decoration: BoxDecoration(
                                              shape: BoxShape.circle,
                                              color: item.isRead
                                                  ? Colors.transparent
                                                  : colors.accent,
                                            ),
                                          ),
                                        ),
                                  title: Row(
                                    children: [
                                      Expanded(
                                        child: Text(
                                          item.title,
                                          style: item.isRead
                                              ? textTheme.bodyMedium
                                              : textTheme.titleSmall,
                                        ),
                                      ),
                                      const SizedBox(
                                        width: SmartSpendSpacing.xs,
                                      ),
                                      Text(
                                        clockLabel,
                                        style: textTheme.labelSmall?.copyWith(
                                          color: colors.mutedForeground,
                                        ),
                                      ),
                                    ],
                                  ),
                                  subtitle: Padding(
                                    padding: const EdgeInsets.only(
                                      top: SmartSpendSpacing.xs,
                                    ),
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          item.body,
                                          style: textTheme.bodySmall?.copyWith(
                                            color: colors.mutedForeground,
                                          ),
                                        ),
                                        if (isAdmin) ...[
                                          const SizedBox(
                                            height: SmartSpendSpacing.xs,
                                          ),
                                          Text(
                                            l10n.notificationsAdminBadge,
                                            style: textTheme.labelSmall
                                                ?.copyWith(
                                                  color: colors.warning,
                                                ),
                                          ),
                                        ],
                                      ],
                                    ),
                                  ),
                                  trailing: targetRoute != null
                                      ? const Icon(
                                          Icons.chevron_right,
                                          size: 20,
                                        )
                                      : null,
                                );
                              },
                            ),
                          ),
                          const SizedBox(height: SmartSpendSpacing.md),
                        ],
                      );
                    },
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}
