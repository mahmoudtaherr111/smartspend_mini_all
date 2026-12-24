/// Every component of the design system on one scrolling page, with Egyptian sample data, for reviewing the
/// design: the screenshot workflow photographs it in both themes on both platforms. Not part of the app's screens;
/// import it only from tests and tools.
library;

import 'package:flutter/material.dart';

import 'smartspend_ui.dart';

class ComponentGallery extends StatelessWidget {
  const ComponentGallery({super.key});

  @override
  Widget build(BuildContext context) {
    final textTheme = Theme.of(context).textTheme;
    final colors = context.smartSpendColors;
    return Scaffold(
      appBar: const SmartSpendGlassAppBar(title: Text('مكوّنات SmartSpend')),
      body: ListView(
        padding: const EdgeInsets.all(SmartSpendSpacing.screen),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.all(SmartSpendSpacing.lg),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'صرفت الشهر ده',
                    style: textTheme.bodyMedium?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.xs),
                  AmountText(12480.75, style: textTheme.displaySmall),
                  const SizedBox(height: SmartSpendSpacing.xs),
                  Text(
                    'أقل من الشهر اللي فات بـ 1,320 ج.م',
                    style: textTheme.bodySmall?.copyWith(color: colors.accent),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          const Row(
            children: [
              LogoBadge(label: 'Netflix', color: Color(0xFFE50914)),
              SizedBox(width: SmartSpendSpacing.sm),
              LogoBadge(label: 'شاهد', color: Color(0xFF13A88A)),
              SizedBox(width: SmartSpendSpacing.sm),
              LogoBadge(label: 'Spotify', color: Color(0xFF1DB954), size: 28),
            ],
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          MonthSwitcher(
            label: 'أكتوبر 2026',
            previousTooltip: 'الشهر اللي قبله',
            nextTooltip: 'الشهر اللي بعده',
            onPrevious: () {},
            onNext: null,
            onPickMonth: () {},
          ),
          const HeroFigure(
            label: 'صرفت في أكتوبر',
            amount: 4251,
            story: 'أقل من الشهر اللي فات بـ 12%.',
            // Without the wash here: the gradient fools the text contrast guideline, which samples it as text and
            // background. Its colours are held to 4.5:1 against every text colour in test/contrast_test.dart.
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          const StatTileRow(
            children: [
              StatTile(label: 'متوسط يومي', amount: 152),
              StatTile(label: 'دخل', amount: 15000, kind: AmountKind.income),
            ],
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          const GroupedCard(
            title: 'صرفت على إيه',
            child: ProportionBar(
              otherLabel: 'حاجات تانية',
              parts: [
                ProportionPart(
                  label: 'أكل وشرب',
                  amount: 1680,
                  color: Color(0xFFF97316),
                ),
                ProportionPart(
                  label: 'فواتير',
                  amount: 1250,
                  color: Color(0xFFEAB308),
                ),
                ProportionPart(
                  label: 'مواصلات',
                  amount: 540,
                  color: Color(0xFF3B82F6),
                ),
              ],
            ),
          ),
          const SectionHeader('الرسوم البيانية (FND-04)'),
          const Card(
            child: Padding(
              padding: EdgeInsets.all(SmartSpendSpacing.md),
              child: SmartSpendBarChart(
                title: 'صرف الأسبوع: 2,450 ج.م',
                spokenSummary: 'رسم بياني يوضح صرف أيام الأسبوع. أعلى صرف كان يوم الخميس 800 ج.م.',
                data: [
                  BarDataPoint(label: 'س', value: 300),
                  BarDataPoint(label: 'ح', value: 150),
                  BarDataPoint(label: 'ن', value: 450),
                  BarDataPoint(label: 'ث', value: 200),
                  BarDataPoint(label: 'ر', value: 350),
                  BarDataPoint(label: 'خ', value: 800, isHighlighted: true),
                  BarDataPoint(label: 'ج', value: 200),
                ],
              ),
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          const Card(
            child: Padding(
              padding: EdgeInsets.all(SmartSpendSpacing.md),
              child: SmartSpendLineChart(
                title: 'تطور الصرف عبر الشهور',
                spokenSummary:
                    'رسم بياني لتطور الصرف الشهري، أغسطس بدون بيانات',
                data: [
                  LineDataPoint(label: 'مايو', value: 4200),
                  LineDataPoint(label: 'يونيو', value: 3900),
                  LineDataPoint(label: 'يوليو', value: 5100),
                  LineDataPoint(label: 'أغسطس', value: null),
                  LineDataPoint(label: 'سبتمبر', value: 4600),
                  LineDataPoint(label: 'أكتوبر', value: 4250),
                ],
              ),
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          const Card(
            child: Padding(
              padding: EdgeInsets.all(SmartSpendSpacing.md),
              child: SmartSpendProportionChart(
                title: 'التوزيع بالنسبة المئوية',
                parts: [
                  ProportionPart(
                    label: 'أكل وشرب',
                    amount: 1680,
                    color: Color(0xFF10B981),
                  ),
                  ProportionPart(
                    label: 'سكن وفواتير',
                    amount: 1250,
                    color: Color(0xFFEAB308),
                  ),
                  ProportionPart(
                    label: 'مواصلات',
                    amount: 540,
                    color: Color(0xFF3B82F6),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          const SectionHeader('التصنيفات'),
          const Wrap(
            spacing: SmartSpendSpacing.md,
            runSpacing: SmartSpendSpacing.sm,
            children: [
              CategoryTile(category: 'أكل وشرب', showLabel: true),
              CategoryTile(category: 'مواصلات', showLabel: true),
              CategoryTile(category: 'فواتير', showLabel: true),
              CategoryTile(category: 'مرتب', showLabel: true),
              CategoryTile(category: 'تصنيف خاص', showLabel: true),
            ],
          ),
          GroupedSection(
            title: 'المحافظ',
            children: [
              GroupedRow(
                icon: Icons.account_balance_rounded,
                tint: const Color(0xFF3B82F6),
                title: 'كارت CIB',
                subtitle: 'آخره 4821 · اتحدّث النهارده',
                value: const AmountText(24350),
                onTap: () {},
              ),
            ],
          ),
          GroupedSection(
            title: 'الحساب',
            children: [
              GroupedRow(
                icon: Icons.shield_outlined,
                title: 'الأمان والخصوصية',
                subtitle: 'القفل والبصمة وإخفاء المبالغ',
                onTap: () {},
              ),
              GroupedRow(
                icon: Icons.logout_rounded,
                title: 'تسجيل الخروج',
                destructive: true,
                onTap: () {},
              ),
            ],
          ),
          SectionHeader('النهارده', actionLabel: 'الكل', onAction: () {}),
          const TransactionRow(
            icon: Icons.restaurant_rounded,
            title: 'Talabat',
            subtitle: 'أكل وشرب · 9:41 م',
            amount: 185,
          ),
          const TransactionRow(
            icon: Icons.directions_car_rounded,
            title: 'UBER *TRIP',
            subtitle: 'مواصلات · لسه بيتسجّل',
            amount: 96,
            kind: AmountKind.pending,
          ),
          const TransactionRow(
            icon: Icons.payments_rounded,
            title: 'مرتب',
            subtitle: 'دخل · CIB',
            amount: 15000,
            kind: AmountKind.income,
          ),
          const SectionHeader('الأزرار'),
          SmartSpendButton(label: 'سجّل مصروف', onPressed: () {}),
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            label: 'تعديل',
            variant: ButtonVariant.secondary,
            icon: Icons.edit_outlined,
            onPressed: () {},
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          const SmartSpendButton(label: 'بيتحفظ', busy: true, onPressed: null),
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendButton(
            label: 'امسح الحساب',
            variant: ButtonVariant.destructive,
            onPressed: () {},
          ),
          SmartSpendButton(
            label: 'اعرف أكتر',
            variant: ButtonVariant.quiet,
            onPressed: () {},
          ),
          const SectionHeader('أسطح Liquid Glass المتكيفة'),
          SmartSpendGlassSurface(
            padding: const EdgeInsets.all(SmartSpendSpacing.lg),
            elevated: true,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'سطح زجاجي على iOS وصلب سريع على أندرويد',
                  style: textTheme.titleSmall,
                ),
                const SizedBox(height: SmartSpendSpacing.xs),
                Text(
                  'يحترم وضع التباين العالي بدون استهلاك بطارية.',
                  style: textTheme.bodySmall?.copyWith(
                    color: colors.mutedForeground,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          SmartSpendGlassDock(
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    'شريط التسجيل السريع',
                    style: textTheme.bodyMedium?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                ),
                IconButton(
                  tooltip: 'إرسال',
                  onPressed: () {},
                  icon: Icon(Icons.send_rounded, color: colors.accent),
                ),
              ],
            ),
          ),
          const SectionHeader('الرسائل'),
          const InlineMessage('اكتب المبلغ.'),
          const SizedBox(height: SmartSpendSpacing.sm),
          const InlineMessage(
            'فاضل 3 تسجيلات تلقائية الشهر ده.',
            tone: MessageTone.warning,
          ),
          const SizedBox(height: SmartSpendSpacing.sm),
          const OfflineBanner('النت فاصل. هنحفظ وهنبعت لما يرجع.'),
          const SectionHeader('بيحمّل'),
          const _SkeletonRow(),
          const _SkeletonRow(),
          const SectionHeader('فاضي'),
          EmptyState(
            icon: Icons.receipt_long_rounded,
            title: 'لسه مفيش مصاريف',
            message: 'اكتب أول مصروف بالعامية وهنصنّفه لوحدنا.',
            actionLabel: 'سجّل مصروف',
            onAction: () {},
          ),
          const SectionHeader('حصلت مشكلة'),
          ErrorState(
            message: 'مش قادرين نوصل للسيرفر. اتأكد من النت وجرّب تاني.',
            retryLabel: 'جرّب تاني',
            onRetry: () {},
          ),
          const SectionHeader('المبالغ مخفية'),
          const MoneyPrivacy(
            hidden: true,
            child: TransactionRow(
              icon: Icons.restaurant_rounded,
              title: 'Talabat',
              subtitle: 'أكل وشرب · 9:41 م',
              amount: 185,
              kind: AmountKind.expense,
            ),
          ),
          const SectionHeader('اختيار يوم'),
          Builder(
            builder: (context) => SmartSpendButton(
              label: 'اختار اليوم',
              variant: ButtonVariant.secondary,
              // The iPhone's wheel in a sheet on iOS, the calendar dialog on Android.
              onPressed: () => showSmartSpendDatePicker(
                context: context,
                initialDate: DateTime(2026, 10, 19),
                firstDate: DateTime(2026),
                lastDate: DateTime(2026, 12, 31),
                doneLabel: 'تم',
              ),
            ),
          ),
          const SectionHeader('المكالمة'),
          const Center(
            child: CallOrb(
              mood: CallOrbMood.speaking,
              level: 0.6,
              size: 160,
              semanticLabel: 'سمارت بيتكلم',
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.md),
          Wrap(
            alignment: WrapAlignment.center,
            spacing: SmartSpendSpacing.lg,
            runSpacing: SmartSpendSpacing.md,
            children: [
              CallControlButton(
                icon: Icons.mic_off,
                label: 'الميكروفون مقفول',
                selected: true,
                onPressed: () {},
              ),
              CallControlButton(
                icon: Icons.call_end,
                label: 'إنهاء',
                destructive: true,
                onPressed: () {},
              ),
              CallControlButton(
                icon: Icons.volume_up,
                label: 'السماعة',
                onPressed: () {},
              ),
            ],
          ),
          const SectionHeader('الرمز السري'),
          const Center(
            child: PinDots(
              length: 6,
              filled: 2,
              semanticsLabel: 'اتكتب 2 من 6',
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.lg),
          PinPad(
            onDigit: (_) {},
            onDelete: () {},
            deleteLabel: 'امسح رقم',
            leading: IconButton(
              onPressed: () {},
              tooltip: 'افتح بالبصمة',
              icon: const Icon(Icons.fingerprint, size: 32),
            ),
          ),
        ],
      ),
    );
  }
}

class _SkeletonRow extends StatelessWidget {
  const _SkeletonRow();

  @override
  Widget build(BuildContext context) {
    return const Padding(
      padding: EdgeInsets.symmetric(vertical: SmartSpendSpacing.sm),
      child: Row(
        children: [
          Skeleton(width: 44, height: 44),
          SizedBox(width: SmartSpendSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Skeleton(width: 140),
                SizedBox(height: SmartSpendSpacing.xs),
                Skeleton(width: 90, height: 12),
              ],
            ),
          ),
          Skeleton(width: 64, height: 18),
        ],
      ),
    );
  }
}
