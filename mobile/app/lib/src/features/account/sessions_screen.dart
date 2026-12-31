import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/cairo_time.dart';
import '../../l10n/app_localizations.dart';
import 'account_providers.dart';

/// Simple active-devices screen: shows how many devices are signed in, separates this phone from other devices,
/// and offers one-tap sign-out of all other devices.
class SessionsScreen extends ConsumerStatefulWidget {
  const SessionsScreen({super.key});

  static const path = '/more/sessions';

  @override
  ConsumerState<SessionsScreen> createState() => _SessionsScreenState();
}

class _SessionsScreenState extends ConsumerState<SessionsScreen> {
  bool _revokingAll = false;
  bool _answering = false;

  IconData _deviceIcon(String? userAgent) {
    final ua = userAgent?.toLowerCase() ?? '';
    if (ua.contains('iphone') || ua.contains('ipad') || ua.contains('ios')) {
      return Icons.phone_iphone_rounded;
    }
    if (ua.contains('android')) {
      return Icons.phone_android_rounded;
    }
    if (ua.contains('macintosh') ||
        ua.contains('windows') ||
        ua.contains('linux') ||
        ua.contains('mozilla')) {
      return Icons.computer_rounded;
    }
    return Icons.devices_other_rounded;
  }

  static final _mobileModelPattern = RegExp(
    r'^SmartSpend-Mobile \([^)]+\)\s+(.+)$',
    caseSensitive: false,
  );

  String _deviceName(
    String? userAgent,
    AppLocalizations l10n, {
    required bool isCurrent,
  }) {
    final raw = userAgent?.trim() ?? '';
    final ua = raw.toLowerCase();
    final model = _mobileModelPattern.firstMatch(raw)?.group(1)?.trim();
    String withModel(String label) => model != null && model.isNotEmpty
        ? '$label · ${inlineName(model)}'
        : label;
    if (ua.contains('iphone') || ua.contains('ipad') || ua.contains('ios')) {
      return withModel(l10n.sessionsDeviceIos);
    }
    if (ua.contains('android')) {
      return withModel(l10n.sessionsDeviceAndroid);
    }
    if (ua.contains('macintosh') ||
        ua.contains('windows') ||
        ua.contains('linux') ||
        ua.contains('mozilla')) {
      final browser = ua.contains('edg/')
          ? 'Edge'
          : ua.contains('firefox')
          ? 'Firefox'
          : ua.contains('chrome') || ua.contains('crios')
          ? 'Chrome'
          : ua.contains('safari')
          ? 'Safari'
          : null;
      final os = ua.contains('windows')
          ? 'Windows'
          : ua.contains('macintosh')
          ? 'Mac'
          : ua.contains('linux')
          ? 'Linux'
          : null;
      if (browser != null && os != null) {
        return inlineName(l10n.sessionsDeviceBrowserNamed(browser, os));
      }
      return l10n.sessionsDeviceWeb;
    }
    if (isCurrent) {
      return l10n.sessionsDeviceCurrent;
    }
    return l10n.sessionsDeviceUnknown;
  }

  Future<void> _revokeOne(UserSession session) async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await confirmInSheet(
      context: context,
      title: l10n.sessionsRevoke,
      message: l10n.sessionsRevokeConfirm,
      confirmLabel: l10n.sessionsRevoke,
      cancelLabel: l10n.signOutCancel,
    );
    if (!confirmed || !mounted) return;

    try {
      await ref.read(accountRepositoryProvider).revokeSession(session.id);
      if (!mounted) return;
      ref.invalidate(userSessionsProvider);
      showSmartSpendNotice(context, l10n.appSignedOutOfThatDevice);
    } on ApiException catch (e) {
      if (mounted) showSmartSpendNotice(context, e.message);
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    }
  }

  Future<void> _revokeOthers() async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await confirmInSheet(
      context: context,
      title: l10n.sessionsRevokeOthers,
      message: l10n.sessionsRevokeOthersConfirm,
      confirmLabel: l10n.sessionsRevokeOthers,
      cancelLabel: l10n.signOutCancel,
    );
    if (!confirmed || !mounted) return;

    setState(() => _revokingAll = true);
    try {
      await ref.read(accountRepositoryProvider).revokeOtherSessions();
      if (!mounted) return;
      ref
        ..invalidate(userSessionsProvider)
        ..invalidate(passwordResetWaitingProvider);
      showSmartSpendNotice(context, l10n.sessionsRevokeOthersDone);
    } on ApiException catch (e) {
      if (mounted) showSmartSpendNotice(context, e.message);
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    } finally {
      if (mounted) setState(() => _revokingAll = false);
    }
  }

  Future<void> _answerReset({required bool mine}) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _answering = true);
    try {
      await ref.read(accountRepositoryProvider).answerPasswordReset(mine: mine);
      if (!mounted) return;
      showSmartSpendNotice(
        context,
        mine ? l10n.passwordResetApproved : l10n.passwordResetRefused,
      );
    } on ApiException catch (e) {
      if (mounted) showSmartSpendNotice(context, e.message);
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    } finally {
      if (mounted) {
        setState(() => _answering = false);
        ref.invalidate(passwordResetWaitingProvider);
      }
    }
  }

  Widget _resetQuestion(AppLocalizations l10n, TextTheme textTheme) {
    return Padding(
      padding: const EdgeInsets.only(bottom: SmartSpendSpacing.xl),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.passwordResetAskedTitle, style: textTheme.titleMedium),
          const SizedBox(height: SmartSpendSpacing.sm),
          Text(l10n.passwordResetAskedBody, style: textTheme.bodyMedium),
          const SizedBox(height: SmartSpendSpacing.md),
          SmartSpendButton(
            label: l10n.passwordResetNotMine,
            busy: _answering,
            onPressed: () => _answerReset(mine: false),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            label: l10n.passwordResetMine,
            variant: ButtonVariant.secondary,
            onPressed: _answering ? null : () => _answerReset(mine: true),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final words = DateWords.of(context);

    final sessionsAsync = ref.watch(userSessionsProvider);
    final resetWaiting = ref.watch(passwordResetWaitingProvider).value ?? false;

    return Scaffold(
      appBar: AppBar(title: Text(l10n.sessionsTitle)),
      body: sessionsAsync.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (err, stack) => Center(
          child: ErrorState(
            message: l10n.genericActionFailed,
            retryLabel: l10n.retry,
            onRetry: () => ref.invalidate(userSessionsProvider),
          ),
        ),
        data: (sessions) {
          if (sessions.isEmpty) {
            return Center(child: Text(l10n.appNoSessionsRecorded));
          }

          final currentSession = sessions.where((s) => s.isCurrent).firstOrNull;
          final otherSessions = sessions.where((s) => !s.isCurrent).toList();

          return RefreshIndicator(
            onRefresh: () {
              ref.invalidate(passwordResetWaitingProvider);
              return ref.refresh(userSessionsProvider.future);
            },
            child: ListView(
              padding: const EdgeInsets.all(SmartSpendSpacing.screen),
              children: [
                if (resetWaiting) _resetQuestion(l10n, textTheme),
                Padding(
                  padding: const EdgeInsets.only(bottom: SmartSpendSpacing.md),
                  child: Text(
                    sessions.length == 1
                        ? l10n.sessionsCountSingle
                        : l10n.sessionsCountMultiple(sessions.length),
                    style: textTheme.bodyMedium?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                ),
                if (currentSession != null) ...[
                  GroupedSection(
                    title: l10n.sessionsSectionCurrent,
                    children: [
                      _SessionRow(
                        icon: _deviceIcon(currentSession.userAgent),
                        name: _deviceName(
                          currentSession.userAgent,
                          l10n,
                          isCurrent: true,
                        ),
                        subtitle: currentSession.createdAt != null
                            ? l10n.appActiveSince(
                                words.day(
                                  currentSession.createdAt!.toLocal(),
                                  now: cairoNow(),
                                ),
                              )
                            : null,
                        badge: l10n.sessionsCurrentDevice,
                      ),
                    ],
                  ),
                ],
                if (otherSessions.isNotEmpty) ...[
                  GroupedSection(
                    title: l10n.sessionsSectionOthers,
                    children: [
                      for (final s in otherSessions)
                        _SessionRow(
                          icon: _deviceIcon(s.userAgent),
                          name: _deviceName(
                            s.userAgent,
                            l10n,
                            isCurrent: false,
                          ),
                          subtitle: s.createdAt != null
                              ? l10n.appActiveSince(
                                  words.day(
                                    s.createdAt!.toLocal(),
                                    now: cairoNow(),
                                  ),
                                )
                              : null,
                          actionLabel: l10n.sessionsRevoke,
                          onAction: _revokingAll ? null : () => _revokeOne(s),
                        ),
                    ],
                  ),
                  if (currentSession != null) ...[
                    const SizedBox(height: SmartSpendSpacing.md),
                    SmartSpendButton(
                      label: l10n.sessionsRevokeOthers,
                      variant: ButtonVariant.secondary,
                      busy: _revokingAll,
                      onPressed: _revokingAll ? null : _revokeOthers,
                    ),
                  ],
                ],
              ],
            ),
          );
        },
      ),
    );
  }
}

class _SessionRow extends StatelessWidget {
  const _SessionRow({
    required this.icon,
    required this.name,
    this.subtitle,
    this.badge,
    this.actionLabel,
    this.onAction,
  });

  final IconData icon;
  final String name;
  final String? subtitle;
  final String? badge;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final stackTrailing = MediaQuery.textScalerOf(context).scale(1) > 1.3;

    final trailing = badge != null
        ? StatusTag(badge!)
        : actionLabel != null
        ? TextButton(
            style: TextButton.styleFrom(
              foregroundColor: colors.danger,
              visualDensity: VisualDensity.compact,
            ),
            onPressed: onAction,
            child: Text(actionLabel!),
          )
        : null;

    final iconBox = Container(
      width: 40,
      height: 40,
      decoration: BoxDecoration(
        color: badge != null
            ? colors.accent.withValues(alpha: 0.14)
            : colors.surfaceRaised,
        borderRadius: BorderRadius.circular(SmartSpendRadii.md),
      ),
      child: Icon(
        icon,
        size: 20,
        color: badge != null ? colors.accent : colors.mutedForeground,
      ),
    );

    final details = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(name, style: textTheme.titleSmall),
        if (subtitle != null) ...[
          const SizedBox(height: SmartSpendSpacing.xs / 2),
          Text(
            subtitle!,
            style: textTheme.bodySmall?.copyWith(color: colors.mutedForeground),
          ),
        ],
      ],
    );

    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: SmartSpendSpacing.md,
        vertical: SmartSpendSpacing.md,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              iconBox,
              const SizedBox(width: SmartSpendSpacing.md),
              Expanded(child: details),
              if (!stackTrailing && trailing != null) trailing,
            ],
          ),
          if (stackTrailing && trailing != null) ...[
            const SizedBox(height: SmartSpendSpacing.xs),
            Align(alignment: AlignmentDirectional.centerEnd, child: trailing),
          ],
        ],
      ),
    );
  }
}
