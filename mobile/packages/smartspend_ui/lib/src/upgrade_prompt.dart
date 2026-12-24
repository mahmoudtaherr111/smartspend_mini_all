import 'package:flutter/material.dart';

import 'bottom_sheet.dart';
import 'buttons.dart';
import 'haptics.dart';
import 'theme.dart';
import 'tokens.dart';
import 'typography.dart';

/// Global configuration for [UpgradePromptSheet] and [showUpgradePromptSheet].
///
/// Configure [defaultOnUpgrade] once during app bootstrap (for example navigating
/// to `/more/plan`) so tapping the primary CTA navigates cleanly even when a caller
/// does not pass an explicit `onUpgrade` callback.
abstract final class SmartSpendUpgradePrompt {
  static void Function(BuildContext context)? defaultOnUpgrade;

  /// What Pro includes, in lines the server wrote from the limits it applies, the one about the reason first. The
  /// sheet lists nothing until they come, and never a figure of its own.
  static Future<List<String>> Function(
    BuildContext context,
    UpgradeLimitReason reason,
  )?
  highlights;
}

/// Which quota or feature boundary triggered the upgrade prompt.
enum UpgradeLimitReason {
  voiceSeconds,
  receipts,
  goals,
  dailyEntries,
  aiTokens,
  export,
  general,
}

/// Details for displaying a specific limit prompt.
final class _LimitCopy {
  const _LimitCopy({
    required this.title,
    required this.message,
    required this.icon,
  });

  final String title;
  final String message;
  final IconData icon;
}

bool _isEnglish(BuildContext context) =>
    Localizations.maybeLocaleOf(context)?.languageCode == 'en';

_LimitCopy _defaultCopyFor(UpgradeLimitReason reason, {required bool english}) {
  if (english) {
    return switch (reason) {
      UpgradeLimitReason.voiceSeconds => const _LimitCopy(
        title: 'More voice recording with Pro',
        message: "You've used this month's voice recording time. You can type, or get more time with Pro.",
        icon: Icons.mic_rounded,
      ),
      UpgradeLimitReason.receipts => const _LimitCopy(
        title: 'Scan your receipts with Pro',
        message: 'Take a photo of a receipt and Pro reads its items for you.',
        icon: Icons.receipt_long_rounded,
      ),
      UpgradeLimitReason.goals => const _LimitCopy(
        title: 'More savings goals with Pro',
        message: "You've reached the number of goals on the Free plan. Pro lets you have more.",
        icon: Icons.flag_rounded,
      ),
      UpgradeLimitReason.dailyEntries => const _LimitCopy(
        title: 'More smart recordings with Pro',
        message: "You've used today's smart recordings. You can add by hand, or get more each day with Pro.",
        icon: Icons.bolt_rounded,
      ),
      UpgradeLimitReason.aiTokens => const _LimitCopy(
        title: 'More of the assistant with Pro',
        message: "You've used this month's share of the assistant. Pro gives you a bigger one.",
        icon: Icons.auto_awesome_rounded,
      ),
      UpgradeLimitReason.export => const _LimitCopy(
        title: 'The detailed report to print',
        message: 'The detailed report you can print comes with Pro.',
        icon: Icons.file_download_rounded,
      ),
      UpgradeLimitReason.general => const _LimitCopy(
        title: 'Upgrade to SmartSpend Pro',
        message: 'Higher limits, and more features.',
        icon: Icons.workspace_premium_rounded,
      ),
    };
  }

  return switch (reason) {
    UpgradeLimitReason.voiceSeconds => const _LimitCopy(
      title: 'وقت أطول للتسجيل بالصوت مع برو',
      message: 'خلّصت وقت التسجيل بالصوت للشهر ده. تقدر تكتب، أو تشترك في برو وتاخد وقت أطول.',
      icon: Icons.mic_rounded,
    ),
    UpgradeLimitReason.receipts => const _LimitCopy(
      title: 'صوّر فواتيرك مع برو',
      message: 'صوّر الفاتورة، وبرو يقرا بنودها بدالك.',
      icon: Icons.receipt_long_rounded,
    ),
    UpgradeLimitReason.goals => const _LimitCopy(
      title: 'أهداف أكتر مع برو',
      message: 'وصلت لعدد الأهداف في الباقة المجانية. مع برو تقدر تعمل أكتر.',
      icon: Icons.flag_rounded,
    ),
    UpgradeLimitReason.dailyEntries => const _LimitCopy(
      title: 'تسجيلات ذكية أكتر مع برو',
      message: 'خلّصت تسجيلاتك الذكية النهارده. تقدر تسجل يدوي، أو تشترك في برو وتاخد عدد أكبر كل يوم.',
      icon: Icons.bolt_rounded,
    ),
    UpgradeLimitReason.aiTokens => const _LimitCopy(
      title: 'رصيد أكبر للمساعد مع برو',
      message: 'خلّصت رصيد المساعد للشهر ده. برو بيديك رصيد أكبر.',
      icon: Icons.auto_awesome_rounded,
    ),
    UpgradeLimitReason.export => const _LimitCopy(
      title: 'التقرير المفصّل للطباعة',
      message: 'التقرير المفصّل اللي تقدر تطبعه موجود في باقة برو.',
      icon: Icons.file_download_rounded,
    ),
    UpgradeLimitReason.general => const _LimitCopy(
      title: 'اشترك في سمارت سبند برو',
      message: 'حدود أعلى ومميزات أكتر.',
      icon: Icons.workspace_premium_rounded,
    ),
  };
}

/// A modal sheet presenting an upgrade prompt when a plan limit is reached (PLN-06).
///
/// It never blocks what was typed, can be swiped down or dismissed, supports full
/// localization overrides (with Arabic and English defaults), omits hardcoded prices
/// unless [priceText] is provided, and delegates to [SmartSpendUpgradePrompt.defaultOnUpgrade]
/// when [onUpgrade] is omitted.
class UpgradePromptSheet extends StatefulWidget {
  const UpgradePromptSheet({
    super.key,
    required this.reason,
    this.title,
    this.customMessage,
    this.highlights,
    this.priceText,
    this.upgradeLabel,
    this.dismissLabel,
    this.onUpgrade,
    this.invokeDefaultOnPop = true,
  });

  final UpgradeLimitReason reason;
  final String? title;
  final String? customMessage;
  final List<String>? highlights;

  /// Optional live store/server price label. Hidden when null or empty.
  final String? priceText;
  final String? upgradeLabel;
  final String? dismissLabel;
  final VoidCallback? onUpgrade;

  /// Internal coordination flag: when opened via [showUpgradePromptSheet], the host
  /// invokes [SmartSpendUpgradePrompt.defaultOnUpgrade] with the mounted caller context
  /// right after pop. When mounted directly, the button calls it with this context.
  final bool invokeDefaultOnPop;

  @override
  State<UpgradePromptSheet> createState() => _UpgradePromptSheetState();
}

class _UpgradePromptSheetState extends State<UpgradePromptSheet> {
  late List<String> _highlights = widget.highlights ?? const [];

  @override
  void initState() {
    super.initState();
    if (widget.highlights == null) _loadHighlights();
  }

  Future<void> _loadHighlights() async {
    try {
      final lines = await SmartSpendUpgradePrompt.highlights?.call(
        context,
        widget.reason,
      );
      if (mounted && lines != null) setState(() => _highlights = lines);
    } on Object {
      // Offline, the sheet stands without the list.
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final english = _isEnglish(context);
    final copy = _defaultCopyFor(widget.reason, english: english);
    final resolvedTitle = widget.title ?? copy.title;
    final resolvedMessage = widget.customMessage ?? copy.message;
    final resolvedUpgradeLabel =
        widget.upgradeLabel ?? (english ? 'Upgrade to Pro' : 'اشترك في برو');
    final resolvedDismissLabel =
        widget.dismissLabel ?? (english ? 'Maybe later' : 'بعدين');
    final displayedPrice = widget.priceText?.trim();
    final hasPrice = displayedPrice != null && displayedPrice.isNotEmpty;

    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(
        SmartSpendSpacing.xl,
        SmartSpendSpacing.sm,
        SmartSpendSpacing.xl,
        SmartSpendSpacing.xl,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Center(
            child: Container(
              width: 56,
              height: 56,
              decoration: BoxDecoration(
                color: colors.accent.withValues(alpha: 0.15),
                shape: BoxShape.circle,
                border: Border.all(
                  color: colors.accent.withValues(alpha: 0.3),
                  width: 1.5,
                ),
              ),
              child: Icon(copy.icon, color: colors.accent, size: 28),
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.md),

          Text(
            resolvedTitle,
            textAlign: TextAlign.center,
            style: SmartSpendTypography.style(
              18,
              FontWeight.w700,
            ).copyWith(color: colors.foreground),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),

          Text(
            resolvedMessage,
            textAlign: TextAlign.center,
            style: SmartSpendTypography.style(
              14,
              FontWeight.w400,
            ).copyWith(color: colors.mutedForeground, height: 1.5),
          ),
          const SizedBox(height: SmartSpendSpacing.lg),

          if (_highlights.isNotEmpty) ...[
            Container(
              padding: const EdgeInsets.all(SmartSpendSpacing.md),
              decoration: BoxDecoration(
                color: colors.surfaceRaised,
                borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                border: Border.all(color: colors.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  for (final item in _highlights)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Row(
                        children: [
                          Icon(
                            Icons.check_circle_rounded,
                            size: 16,
                            color: colors.accent,
                          ),
                          const SizedBox(width: SmartSpendSpacing.sm),
                          Expanded(
                            child: Text(
                              item,
                              style: SmartSpendTypography.style(
                                13,
                                FontWeight.w500,
                              ).copyWith(color: colors.foreground),
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.lg),
          ],

          if (hasPrice) ...[
            Center(
              child: Text(
                displayedPrice,
                style: SmartSpendTypography.style(
                  15,
                  FontWeight.w600,
                ).copyWith(color: colors.accent),
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
          ],

          SmartSpendButton(
            label: resolvedUpgradeLabel,
            onPressed: () {
              SmartSpendHaptics.selection();
              Navigator.of(context).pop(true);
              if (widget.onUpgrade != null) {
                widget.onUpgrade!();
              } else if (widget.invokeDefaultOnPop) {
                SmartSpendUpgradePrompt.defaultOnUpgrade?.call(context);
              }
            },
          ),
          const SizedBox(height: SmartSpendSpacing.xs),

          SmartSpendButton(
            label: resolvedDismissLabel,
            variant: ButtonVariant.quiet,
            onPressed: () {
              Navigator.of(context).pop(false);
            },
          ),
        ],
      ),
    );
  }
}

/// Opens the standard upgrade prompt sheet for [reason].
///
/// Returns `true` if the user chose to upgrade, `false` or `null` if dismissed.
/// When [onUpgrade] is omitted and the user taps upgrade, invokes
/// [SmartSpendUpgradePrompt.defaultOnUpgrade] with the mounted caller [context].
Future<bool?> showUpgradePromptSheet({
  required BuildContext context,
  required UpgradeLimitReason reason,
  String? title,
  String? customMessage,
  List<String>? highlights,
  String? priceText,
  String? upgradeLabel,
  String? dismissLabel,
  VoidCallback? onUpgrade,
}) async {
  final result = await showSmartSpendSheet<bool>(
    context: context,
    isDismissible: true,
    builder: (sheetContext) => UpgradePromptSheet(
      reason: reason,
      title: title,
      customMessage: customMessage,
      highlights: highlights,
      priceText: priceText,
      upgradeLabel: upgradeLabel,
      dismissLabel: dismissLabel,
      onUpgrade: onUpgrade,
      invokeDefaultOnPop: false,
    ),
  );
  if (result == true && onUpgrade == null && context.mounted) {
    SmartSpendUpgradePrompt.defaultOnUpgrade?.call(context);
  }
  return result;
}
