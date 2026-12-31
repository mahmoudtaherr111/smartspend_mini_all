import 'package:flutter/material.dart';

import 'motion.dart';
import 'theme.dart';
import 'tokens.dart';

/// What the call's orb shows. One colour per meaning (docs/guides/mobile-design.md rule 1.3): emerald while the
/// phone listens to the person, indigo (the AI's colour) while the assistant thinks or speaks, amber while the call
/// waits (connecting, reconnecting, a draft to confirm), grey when it is over. The icon differs too, so colour is
/// never the only signal (rule 6.2).
enum CallOrbMood {
  /// Dialling: the call is not live yet.
  connecting,

  /// Live, waiting for the person to speak.
  listening,

  /// The person is speaking.
  userSpeaking,

  /// The assistant is working on an answer.
  thinking,

  /// The assistant is talking.
  speaking,

  /// A draft waits for the person's «تأكيد» or «إلغاء».
  awaitingConfirmation,

  /// The line dropped and is coming back.
  reconnecting,

  /// Another call or app holds the phone's audio; the meter is paused.
  paused,

  ended,
}

/// The call's centre piece: a circle that breathes with the voice. [level] (0 to 1) is how loud the person (while
/// [CallOrbMood.userSpeaking]) or the assistant (while [CallOrbMood.speaking]) is; it only widens the halo, and
/// under reduced motion the orb is still.
class CallOrb extends StatelessWidget {
  const CallOrb({
    super.key,
    required this.mood,
    required this.semanticLabel,
    this.level = 0,
    this.size = 200,
  });

  final CallOrbMood mood;
  final double level;

  /// What a screen reader says: the state in words («بيسمعك»).
  final String semanticLabel;
  final double size;

  static IconData iconOf(CallOrbMood mood) => switch (mood) {
    CallOrbMood.connecting || CallOrbMood.reconnecting => Icons.sync,
    CallOrbMood.paused => Icons.pause_rounded,
    CallOrbMood.listening || CallOrbMood.userSpeaking => Icons.mic,
    CallOrbMood.thinking => Icons.auto_awesome,
    CallOrbMood.speaking => Icons.graphic_eq,
    CallOrbMood.awaitingConfirmation => Icons.touch_app,
    CallOrbMood.ended => Icons.call_end,
  };

  static Color colorOf(SmartSpendColors colors, CallOrbMood mood) =>
      switch (mood) {
        CallOrbMood.listening || CallOrbMood.userSpeaking => colors.accent,
        CallOrbMood.thinking || CallOrbMood.speaking => colors.ai,
        CallOrbMood.connecting ||
        CallOrbMood.reconnecting ||
        CallOrbMood.paused ||
        CallOrbMood.awaitingConfirmation => colors.warning,
        CallOrbMood.ended => colors.mutedForeground,
      };

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final color = colorOf(colors, mood);
    final animated = SmartSpendMotion.enabledOf(context);
    final clamped = level.clamp(0.0, 1.0);
    final breathing =
        animated &&
        (mood == CallOrbMood.userSpeaking || mood == CallOrbMood.speaking);
    final halo = size * (0.62 + (breathing ? 0.38 * clamped : 0.0));
    final ring = size * (0.5 + (breathing ? 0.12 * clamped : 0.0));
    final core = size * 0.4;
    final duration = SmartSpendMotion.of(context, SmartSpendMotion.medium);

    return Semantics(
      label: semanticLabel,
      liveRegion: true,
      excludeSemantics: true,
      child: SizedBox(
        width: size,
        height: size,
        child: Stack(
          alignment: Alignment.center,
          children: [
            AnimatedContainer(
              duration: duration,
              curve: SmartSpendMotion.curve,
              width: halo,
              height: halo,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: color.withValues(alpha: 0.12),
              ),
            ),
            AnimatedContainer(
              duration: duration,
              curve: SmartSpendMotion.curve,
              width: ring,
              height: ring,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: color.withValues(alpha: 0.22),
              ),
            ),
            AnimatedContainer(
              duration: duration,
              curve: SmartSpendMotion.curve,
              width: core,
              height: core,
              decoration: BoxDecoration(shape: BoxShape.circle, color: color),
              child: Icon(
                iconOf(mood),
                size: core * 0.5,
                color: colors.background,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// One round control of the call (mute, speaker, end), 64 wide with its Arabic label under it. [selected] marks a
/// control that is on («الميكروفون مقفول»); [destructive] is the end-call button, the one red thing on the screen.
class CallControlButton extends StatelessWidget {
  const CallControlButton({
    super.key,
    required this.icon,
    required this.label,
    required this.onPressed,
    this.selected = false,
    this.destructive = false,
  });

  final IconData icon;

  /// Shown under the button and read by a screen reader.
  final String label;
  final VoidCallback? onPressed;
  final bool selected;
  final bool destructive;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final Color background;
    final Color foreground;
    if (destructive) {
      background = colors.danger;
      foreground = colors.background;
    } else if (selected) {
      background = colors.foreground;
      foreground = colors.background;
    } else {
      background = colors.surfaceRaised;
      foreground = colors.foreground;
    }
    final enabled = onPressed != null;
    return Semantics(
      button: true,
      enabled: enabled,
      selected: selected,
      label: label,
      excludeSemantics: true,
      onTap: onPressed,
      child: Material(
        type: MaterialType.transparency,
        // The label is part of the target: a tap on the words presses the button too.
        child: InkWell(
          borderRadius: BorderRadius.circular(SmartSpendRadii.md),
          onTap: onPressed,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minWidth: 72, minHeight: 48),
            child: Padding(
              padding: const EdgeInsets.all(SmartSpendSpacing.xs),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 64,
                    height: 64,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: enabled ? background : colors.surface,
                      // A plain control needs an outline to be seen against the screen (WCAG 1.4.11).
                      border: destructive || selected
                          ? null
                          : Border.all(color: colors.mutedForeground),
                    ),
                    child: Icon(
                      icon,
                      size: 28,
                      color: enabled ? foreground : colors.mutedForeground,
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.xs),
                  Text(
                    label,
                    textAlign: TextAlign.center,
                    maxLines: 2,
                    style: textTheme.labelMedium?.copyWith(
                      color: colors.mutedForeground,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
