import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:smartspend_call_audio/smartspend_call_audio.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../../l10n/app_localizations.dart';
import '../../../routing/app_router.dart';
import '../assistant/assistant_providers.dart';
import 'voice_call_cards.dart';
import 'voice_call_controller.dart';
import 'voice_call_state.dart';
import 'voice_protocol.dart';

/// Opens the call screen above everything, tabs included. The call goes on behind it when the person goes back.
Future<void> openVoiceCallScreen(BuildContext context) {
  return Navigator.of(context, rootNavigator: true).push(
    MaterialPageRoute<void>(
      builder: (_) => const VoiceCallScreen(),
      fullscreenDialog: true,
    ),
  );
}

/// Whether the Flutter router has a screen at [route], so a guide's button never leads to a missing page.
bool routerHasRoute(BuildContext context, String route) {
  final router = GoRouter.maybeOf(context);
  if (router == null || !route.startsWith('/') || route.startsWith('//')) {
    return false;
  }
  final uri = Uri.tryParse(route);
  if (uri == null) return false;
  try {
    return !router.configuration.findMatch(uri).isError;
  } on Object {
    return false;
  }
}

String waitText(AppLocalizations l10n, VoiceWaitDetail? detail) =>
    switch (detail) {
      VoiceWaitDetail.records => l10n.callWaitRecords,
      VoiceWaitDetail.report => l10n.callWaitReport,
      VoiceWaitDetail.memory => l10n.callWaitMemory,
      VoiceWaitDetail.price => l10n.callWaitPrice,
      VoiceWaitDetail.guide => l10n.callWaitGuide,
      VoiceWaitDetail.saving => l10n.callWaitSaving,
      VoiceWaitDetail.analysis => l10n.callWaitAnalysis,
      VoiceWaitDetail.market => l10n.callWaitMarket,
      VoiceWaitDetail.search => l10n.callWaitSearch,
      // `thinking`, a code a newer server added, or none: the generic text.
      _ => l10n.callStatusThinking,
    };

/// The assistant on the call (decision 0085), for the words that name it: its name in the interface language and
/// whether its verbs are feminine («لوجي بتتكلم») or masculine («حازم بيتكلم»).
({String name, bool female}) callAssistant(
  BuildContext context,
  WidgetRef ref,
) {
  final arabic = Localizations.localeOf(context).languageCode == 'ar';
  final persona = ref.watch(assistantChoiceProvider).value?.currentPersona;
  return (
    name:
        persona?.name(arabic: arabic) ??
        AppLocalizations.of(context).assistantDefaultName,
    female: persona?.isFemale ?? true,
  );
}

String callStatusText(
  AppLocalizations l10n,
  VoiceCallState call, {
  String name = '',
  bool female = true,
}) => switch (call.status) {
  VoiceCallStatus.idle ||
  VoiceCallStatus.connecting => l10n.callStatusConnecting,
  VoiceCallStatus.listening =>
    !call.micAvailable
        ? l10n.callStatusListeningText
        : call.userSpeaking
        ? l10n.callStatusUserSpeaking
        : l10n.callStatusListening,
  VoiceCallStatus.thinking => waitText(l10n, call.waitDetail),
  VoiceCallStatus.speaking =>
    female
        ? l10n.callStatusSpeakingFemale(name)
        : l10n.callStatusSpeaking(name),
  VoiceCallStatus.awaitingConfirmation => l10n.callStatusAwaiting,
  VoiceCallStatus.paused => l10n.callStatusPaused,
  VoiceCallStatus.reconnecting => l10n.callStatusReconnecting,
  VoiceCallStatus.ended => l10n.aiCallEnded,
};

CallOrbMood callOrbMood(VoiceCallState call) {
  if (call.userSpeaking && call.isLive) return CallOrbMood.userSpeaking;
  return switch (call.status) {
    VoiceCallStatus.idle ||
    VoiceCallStatus.connecting => CallOrbMood.connecting,
    VoiceCallStatus.listening => CallOrbMood.listening,
    VoiceCallStatus.thinking => CallOrbMood.thinking,
    VoiceCallStatus.speaking => CallOrbMood.speaking,
    VoiceCallStatus.awaitingConfirmation => CallOrbMood.awaitingConfirmation,
    VoiceCallStatus.paused => CallOrbMood.paused,
    VoiceCallStatus.reconnecting => CallOrbMood.reconnecting,
    VoiceCallStatus.ended => CallOrbMood.ended,
  };
}

String callNoticeText(AppLocalizations l10n, CallNotice notice) {
  final server = notice.serverText;
  if (server != null) return server;
  return switch (notice.local) {
    CallLocalNotice.microphoneDenied => l10n.callNoticeMicDenied,
    CallLocalNotice.audioUnavailable => l10n.callNoticeAudioUnavailable,
    CallLocalNotice.audioInterrupted => l10n.callNoticeInterrupted,
    CallLocalNotice.reconnecting || null => l10n.callStatusReconnecting,
  };
}

/// Why a call ended, in words; null when the person hung up (nothing to explain).
String? endReasonText(AppLocalizations l10n, VoiceEndReason reason) =>
    switch (reason) {
      VoiceEndReason.timeLimit => l10n.callEndTimeLimit,
      VoiceEndReason.monthUsed => l10n.callEndMonthUsed,
      VoiceEndReason.dailyCostCap => l10n.callEndDailyCap,
      VoiceEndReason.inactive => l10n.callEndInactive,
      VoiceEndReason.provider => l10n.callEndProvider,
      VoiceEndReason.network => l10n.callEndNetwork,
      VoiceEndReason.server => l10n.callEndServer,
      VoiceEndReason.user || VoiceEndReason.unknown => null,
    };

String callClock(int seconds) {
  final minutes = (seconds ~/ 60).toString().padLeft(2, '0');
  return '$minutes:${(seconds % 60).toString().padLeft(2, '0')}';
}

String routeLabel(AppLocalizations l10n, CallAudioRoute route) =>
    switch (route) {
      CallAudioRoute.speaker => l10n.callRouteSpeaker,
      CallAudioRoute.earpiece => l10n.callRouteEarpiece,
      CallAudioRoute.bluetooth => l10n.callRouteBluetooth,
      CallAudioRoute.wired => l10n.callRouteWired,
    };

IconData routeIcon(CallAudioRoute route) => switch (route) {
  CallAudioRoute.speaker => Icons.volume_up,
  CallAudioRoute.earpiece => Icons.phone_in_talk,
  CallAudioRoute.bluetooth => Icons.bluetooth_audio,
  CallAudioRoute.wired => Icons.headphones,
};

/// The live call: the orb, the captions, the cards, a typing line and the controls. Back minimises the call to a bar
/// instead of hanging up; «إنهاء» ends it.
class VoiceCallScreen extends ConsumerStatefulWidget {
  const VoiceCallScreen({super.key});

  @override
  ConsumerState<VoiceCallScreen> createState() => _VoiceCallScreenState();
}

class _VoiceCallScreenState extends ConsumerState<VoiceCallScreen> {
  final _text = TextEditingController();
  final _focus = FocusNode();
  bool _typing = false;
  bool _captions = true;

  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      if (mounted) {
        ref.read(voiceCallControllerProvider.notifier).setMinimized(false);
      }
    });
  }

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  VoiceCallController get _controller =>
      ref.read(voiceCallControllerProvider.notifier);

  /// Leaves the screen. A plain pop: `maybePop` would ask this screen's own PopScope again.
  void _leave() {
    final navigator = Navigator.of(context);
    if (navigator.canPop()) navigator.pop();
  }

  void _minimize() {
    _controller.setMinimized(true);
    _leave();
  }

  void _close() {
    _controller.reset();
    _leave();
  }

  void _send() {
    if (_controller.sendText(_text.text)) _text.clear();
  }

  Future<void> _pickRoute(VoiceCallState call) async {
    final l10n = AppLocalizations.of(context);
    final controller = _controller;
    await showSmartSpendSheet<void>(
      context: context,
      builder: (sheet) => Padding(
        padding: const EdgeInsets.fromLTRB(
          SmartSpendSpacing.screen,
          0,
          SmartSpendSpacing.screen,
          SmartSpendSpacing.lg,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Semantics(
              header: true,
              child: Text(
                l10n.callRoutePickerTitle,
                style: Theme.of(sheet).textTheme.titleLarge,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.sm),
            for (final route in call.availableRoutes)
              ListTile(
                minTileHeight: 48,
                leading: Icon(routeIcon(route)),
                title: Text(routeLabel(l10n, route)),
                trailing: route == call.route ? const Icon(Icons.check) : null,
                onTap: () {
                  controller.setRoute(route);
                  Navigator.of(sheet).pop();
                },
              ),
            if (call.bluetoothNeedsPermission)
              ListTile(
                minTileHeight: 48,
                leading: const Icon(Icons.bluetooth),
                title: Text(l10n.callRouteBluetoothAllow),
                onTap: () {
                  Navigator.of(sheet).pop();
                  unawaited(controller.allowBluetooth());
                },
              ),
          ],
        ),
      ),
    );
  }

  void _openRoute(String route) {
    final router = GoRouter.maybeOf(context);
    if (router == null) return;
    _controller.setMinimized(true);
    _leave();
    openAppRoute(router, route);
  }

  @override
  Widget build(BuildContext context) {
    final call = ref.watch(voiceCallControllerProvider);
    ref.listen(voiceCallControllerProvider.select((state) => state.status), (
      previous,
      next,
    ) {
      // A call hung up before it connected leaves nothing to show.
      if (next == VoiceCallStatus.idle &&
          previous != VoiceCallStatus.idle &&
          mounted) {
        _leave();
      }
    });
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final finished =
        call.status == VoiceCallStatus.ended || call.failure != null;

    return PopScope(
      canPop: !call.isActive,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _minimize();
      },
      child: Scaffold(
        backgroundColor: colors.background,
        appBar: AppBar(
          backgroundColor: colors.background,
          leading: IconButton(
            iconSize: 28,
            icon: Icon(finished ? Icons.close : Icons.keyboard_arrow_down),
            tooltip: finished ? l10n.callClose : l10n.callMinimize,
            onPressed: finished ? _close : _minimize,
          ),
          title: Text(finished ? l10n.aiCallEnded : l10n.aiLiveCall2),
          centerTitle: true,
          actions: [
            if (!finished)
              IconButton(
                icon: Icon(
                  _captions
                      ? Icons.closed_caption
                      : Icons.closed_caption_disabled,
                ),
                tooltip: l10n.callCaptionsOf,
                isSelected: _captions,
                onPressed: () => setState(() => _captions = !_captions),
              ),
          ],
        ),
        body: SafeArea(
          child: call.failure != null
              ? _FailedView(failure: call.failure!, onClose: _close)
              : call.status == VoiceCallStatus.ended
              ? _EndedView(call: call, onClose: _close)
              : _LiveView(
                  call: call,
                  captions: _captions,
                  typing: _typing || !call.micAvailable,
                  text: _text,
                  focus: _focus,
                  onSend: _send,
                  onToggleTyping: () {
                    setState(() => _typing = !_typing);
                    if (_typing) _focus.requestFocus();
                  },
                  onPickRoute: () => _pickRoute(call),
                  onOpenRoute: _openRoute,
                ),
        ),
      ),
    );
  }
}

class _LiveView extends ConsumerWidget {
  const _LiveView({
    required this.call,
    required this.captions,
    required this.typing,
    required this.text,
    required this.focus,
    required this.onSend,
    required this.onToggleTyping,
    required this.onPickRoute,
    required this.onOpenRoute,
  });

  final VoiceCallState call;
  final bool captions;
  final bool typing;
  final TextEditingController text;
  final FocusNode focus;
  final VoidCallback onSend;
  final VoidCallback onToggleTyping;
  final VoidCallback onPickRoute;
  final void Function(String route) onOpenRoute;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final controller = ref.read(voiceCallControllerProvider.notifier);
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final assistant = callAssistant(context, ref);
    final status = callStatusText(
      l10n,
      call,
      name: assistant.name,
      female: assistant.female,
    );
    final compact =
        MediaQuery.sizeOf(context).height < 640 || call.cards.isNotEmpty;
    final keyboardOpen = MediaQuery.viewInsetsOf(context).bottom > 0;
    // A small phone, large text or the keyboard: the orb gives its room to the words and the cards.
    final scale = MediaQuery.textScalerOf(context).scale(14) / 14;
    // A draft waiting for an answer needs the room more than the orb does.
    final draftWaiting = call.cards.any(
      (entry) =>
          entry.card is VoiceDraftCard &&
          (entry.card as VoiceDraftCard).status == VoiceDraftStatus.pending,
    );
    final cramped =
        keyboardOpen ||
        draftWaiting ||
        MediaQuery.sizeOf(context).height / scale < 560;

    return Column(
      children: [
        const SizedBox(height: SmartSpendSpacing.sm),
        Semantics(
          label: l10n.callDurationLabel(callClock(call.durationSeconds)),
          excludeSemantics: true,
          child: Text(
            callClock(call.durationSeconds),
            style: textTheme.titleMedium?.copyWith(
              color: colors.mutedForeground,
            ),
          ),
        ),
        if (call.notice != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(
              SmartSpendSpacing.screen,
              SmartSpendSpacing.sm,
              SmartSpendSpacing.screen,
              0,
            ),
            child: _NoticeBanner(
              text: callNoticeText(l10n, call.notice!),
              urgent: call.notice!.isTimeWarning,
            ),
          ),
        Expanded(
          child: Column(
            children: [
              if (!cramped)
                Expanded(
                  flex: 2,
                  child: Center(
                    child: call.status == VoiceCallStatus.paused
                        ? GestureDetector(
                            onTap: () =>
                                unawaited(controller.resumeAfterInterruption()),
                            child: CallOrb(
                              mood: callOrbMood(call),
                              level: call.inputLevel,
                              size: compact ? 140 : 200,
                              semanticLabel: status,
                            ),
                          )
                        : CallOrb(
                            mood: callOrbMood(call),
                            level: call.inputLevel,
                            size: compact ? 140 : 200,
                            semanticLabel: status,
                          ),
                  ),
                ),
              Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: SmartSpendSpacing.screen,
                ),
                child: Text(
                  status,
                  textAlign: TextAlign.center,
                  style: textTheme.titleMedium?.copyWith(
                    color: colors.foreground,
                  ),
                ),
              ),
              if (captions)
                Expanded(
                  flex: 2,
                  child: SingleChildScrollView(
                    reverse: true,
                    padding: const EdgeInsets.all(SmartSpendSpacing.screen),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (call.userCaption.isNotEmpty)
                          Text(
                            call.userCaption,
                            textAlign: TextAlign.center,
                            style: textTheme.bodyMedium?.copyWith(
                              color: colors.mutedForeground,
                            ),
                          ),
                        if (call.assistantCaption.isNotEmpty) ...[
                          const SizedBox(height: SmartSpendSpacing.sm),
                          Text(
                            call.assistantCaption,
                            textAlign: TextAlign.center,
                            style: textTheme.bodyLarge?.copyWith(
                              color: colors.foreground,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                )
              else
                const Spacer(),
              if (call.cards.isNotEmpty)
                Flexible(
                  flex: 3,
                  child: ConstrainedBox(
                    constraints: BoxConstraints(
                      maxHeight: MediaQuery.sizeOf(context).height * 0.34,
                    ),
                    child: ListView.separated(
                      shrinkWrap: true,
                      reverse: true,
                      padding: const EdgeInsets.symmetric(
                        horizontal: SmartSpendSpacing.screen,
                      ),
                      itemCount: call.cards.length,
                      separatorBuilder: (_, _) =>
                          const SizedBox(height: SmartSpendSpacing.sm),
                      itemBuilder: (context, index) {
                        final entry = call.cards[call.cards.length - 1 - index];
                        return CallCardView(
                          key: ValueKey(entry.key),
                          entry: entry,
                          actionsEnabled: call.isLive,
                          onConfirm: controller.confirmDraft,
                          onCancel: controller.cancelDraft,
                          routeExists: (route) =>
                              routerHasRoute(context, route),
                          onOpenRoute: onOpenRoute,
                        );
                      },
                    ),
                  ),
                ),
            ],
          ),
        ),
        if (typing)
          Padding(
            padding: const EdgeInsets.fromLTRB(
              SmartSpendSpacing.screen,
              SmartSpendSpacing.sm,
              SmartSpendSpacing.screen,
              0,
            ),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: text,
                    focusNode: focus,
                    maxLength: voiceTextMaxLength,
                    buildCounter: (
                      _, {
                      required currentLength,
                      required isFocused,
                      maxLength,
                    }) => null,
                    textInputAction: TextInputAction.send,
                    enabled: call.isLive,
                    onSubmitted: (_) => onSend(),
                    decoration: InputDecoration(
                      hintText: l10n.callTypeHint(assistant.name),
                    ),
                  ),
                ),
                const SizedBox(width: SmartSpendSpacing.sm),
                IconButton.filled(
                  constraints: const BoxConstraints(
                    minWidth: 48,
                    minHeight: 48,
                  ),
                  icon: const Icon(Icons.send),
                  tooltip: l10n.callSend,
                  onPressed: call.isLive ? onSend : null,
                ),
              ],
            ),
          ),
        const SizedBox(height: SmartSpendSpacing.lg),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: SmartSpendSpacing.lg),
          // A wrap, not a row: at twice the text size the labels take two lines and the buttons need two rows.
          child: Wrap(
            alignment: WrapAlignment.spaceEvenly,
            crossAxisAlignment: WrapCrossAlignment.start,
            spacing: SmartSpendSpacing.lg,
            runSpacing: SmartSpendSpacing.md,
            children: [
              if (call.status == VoiceCallStatus.paused)
                CallControlButton(
                  icon: Icons.play_arrow_rounded,
                  label: l10n.callResume,
                  selected: true,
                  onPressed: () =>
                      unawaited(controller.resumeAfterInterruption()),
                ),
              if (call.micAvailable)
                CallControlButton(
                  icon: call.muted ? Icons.mic_off : Icons.mic,
                  label: call.muted ? l10n.callMicOff : l10n.callMicOn,
                  selected: call.muted,
                  onPressed:
                      call.isLive || call.status == VoiceCallStatus.reconnecting
                      ? controller.toggleMute
                      : null,
                ),
              if (call.micAvailable)
                CallControlButton(
                  icon: Icons.keyboard,
                  label: l10n.callTypeToggle,
                  selected: typing,
                  onPressed: onToggleTyping,
                ),
              if (call.canChooseRoute)
                CallControlButton(
                  icon: routeIcon(call.route),
                  label: routeLabel(l10n, call.route),
                  onPressed: onPickRoute,
                ),
              CallControlButton(
                icon: Icons.call_end,
                label: l10n.callEnd,
                destructive: true,
                onPressed: controller.end,
              ),
            ],
          ),
        ),
        const SizedBox(height: SmartSpendSpacing.lg),
      ],
    );
  }
}

class _NoticeBanner extends StatelessWidget {
  const _NoticeBanner({required this.text, required this.urgent});

  final String text;
  final bool urgent;

  @override
  Widget build(BuildContext context) {
    final colors = context.smartSpendColors;
    return Semantics(
      liveRegion: true,
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.all(SmartSpendSpacing.md),
        decoration: BoxDecoration(
          color: colors.warning.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(SmartSpendRadii.md),
          border: Border.all(color: colors.warning),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(
              urgent ? Icons.timer_outlined : Icons.info_outline,
              size: 20,
              color: colors.warning,
            ),
            const SizedBox(width: SmartSpendSpacing.sm),
            Expanded(
              child: Text(
                text,
                style: Theme.of(context).textTheme.bodyMedium
                    ?.copyWith(color: colors.foreground),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _FailedView extends StatelessWidget {
  const _FailedView({required this.failure, required this.onClose});

  final CallFailure failure;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final message =
        failure.serverMessage ??
        switch (failure.local) {
          CallLocalFailure.couldNotReach => l10n.callFailedCouldNotReach,
          _ => l10n.callFailedCouldNotStart,
        };
    return Padding(
      padding: const EdgeInsets.all(SmartSpendSpacing.screen),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const CallOrb(mood: CallOrbMood.ended, size: 140, semanticLabel: ''),
          const SizedBox(height: SmartSpendSpacing.xl),
          Semantics(
            liveRegion: true,
            child: Text(
              message,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.titleMedium,
            ),
          ),
          const SizedBox(height: SmartSpendSpacing.xl),
          SmartSpendButton(
            label: failure.fallbackToChat
                ? l10n.callFailedUseChat
                : l10n.callClose,
            onPressed: onClose,
          ),
        ],
      ),
    );
  }
}

class _EndedView extends StatelessWidget {
  const _EndedView({required this.call, required this.onClose});

  final VoiceCallState call;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final summary = call.ending?.summary;
    final reason = call.ending == null
        ? null
        : endReasonText(l10n, call.ending!.reason);
    final nothing =
        summary == null || (summary.done.isEmpty && summary.notDone.isEmpty);

    Widget section(
      String title,
      List<String> lines,
      IconData icon,
      Color color,
    ) => Padding(
      padding: const EdgeInsets.only(top: SmartSpendSpacing.lg),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            title,
            style: textTheme.titleSmall?.copyWith(color: colors.foreground),
          ),
          const SizedBox(height: SmartSpendSpacing.xs),
          for (final line in lines)
            Padding(
              padding: const EdgeInsets.symmetric(
                vertical: SmartSpendSpacing.xs / 2,
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(icon, size: 18, color: color),
                  const SizedBox(width: SmartSpendSpacing.sm),
                  Expanded(
                    child: Text(
                      line,
                      style: textTheme.bodyMedium?.copyWith(
                        color: colors.foreground,
                      ),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );

    return Padding(
      padding: const EdgeInsets.all(SmartSpendSpacing.screen),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const SizedBox(height: SmartSpendSpacing.lg),
                  const Center(
                    child: CallOrb(
                      mood: CallOrbMood.ended,
                      size: 120,
                      semanticLabel: '',
                    ),
                  ),
                  const SizedBox(height: SmartSpendSpacing.lg),
                  Text(
                    l10n.aiCallEnded,
                    textAlign: TextAlign.center,
                    style: textTheme.headlineSmall,
                  ),
                  if (reason != null) ...[
                    const SizedBox(height: SmartSpendSpacing.sm),
                    Text(
                      reason,
                      textAlign: TextAlign.center,
                      style: textTheme.bodyMedium?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                  ],
                  if (summary != null && summary.billedSeconds > 0) ...[
                    const SizedBox(height: SmartSpendSpacing.sm),
                    Text(
                      l10n.aiDurationP0(callClock(summary.billedSeconds)),
                      textAlign: TextAlign.center,
                      style: textTheme.bodySmall?.copyWith(
                        color: colors.mutedForeground,
                      ),
                    ),
                  ],
                  if (summary != null && summary.done.isNotEmpty)
                    section(
                      l10n.callSummaryDone,
                      summary.done,
                      Icons.check_circle,
                      colors.accent,
                    ),
                  if (summary != null && summary.notDone.isNotEmpty)
                    section(
                      l10n.callSummaryNotDone,
                      summary.notDone,
                      Icons.remove_circle_outline,
                      colors.mutedForeground,
                    ),
                  if (nothing && call.ending?.lost != true)
                    Padding(
                      padding: const EdgeInsets.only(top: SmartSpendSpacing.lg),
                      child: Text(
                        l10n.callSummaryNothing,
                        textAlign: TextAlign.center,
                        style: textTheme.bodyMedium?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
          SmartSpendButton(label: l10n.callClose, onPressed: onClose),
        ],
      ),
    );
  }
}
