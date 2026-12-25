import 'dart:async';
import 'dart:convert';

import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../l10n/app_localizations.dart';
import '../infrastructure/remote_config.dart';
import '../limits/limits_api.dart';
import '../limits/limits_models.dart';
import '../notifications/push_permission_offer.dart';
import '../plans/plan_providers.dart';
import '../privacy/ai_consent.dart';
import 'category_names.dart';
import 'category_style.dart';
import 'ledger_providers.dart';
import 'offline/offline_rules.dart';
import 'offline/outbox.dart';
import 'receipts/receipt_flow.dart';
import 'record_flow.dart';
import 'voice/audio_recorder_service.dart';
import 'voice/voice_permission_sheet.dart';
import 'voice/voice_providers.dart';

/// Where a sentence is typed or recorded, at the bottom of the record tab within thumb's reach (rule 3.3).
/// Supports text, quick manual record, and hold-to-record / tap-to-record voice entry (REC-05).
class RecordComposer extends ConsumerStatefulWidget {
  const RecordComposer({super.key});

  @override
  ConsumerState<RecordComposer> createState() => _RecordComposerState();
}

class _RecordComposerState extends ConsumerState<RecordComposer> {
  AppLocalizations get _l10n => AppLocalizations.of(context);

  final _text = TextEditingController();
  final _focusNode = FocusNode();
  Timer? _debounceTimer;
  String _debouncedQuery = '';
  bool _busy = false;

  // Voice recording state
  bool _isRecording = false;

  /// Between the tap on the mic and the recording: a second tap must not start another.
  bool _startingRecording = false;

  /// Whether a finger is still on the mic in hold mode. A release that comes while the permission sheet is open or
  /// the recorder is starting must not leave the microphone on with nothing to send it.
  bool _holding = false;

  /// One-shot tap-to-record triggered from the voice recovery sheet so hold-mode users can tap
  /// "Record again" without keeping a finger on the mic button.
  bool _oneShotTapRecording = false;
  DateTime? _recordingStartedAt;

  /// The longest single recording the plan accepts, from `ai.getUserLimits`; null when not known yet.
  int? _maxSeconds;
  int _recordingSeconds = 0;
  double _currentAmplitude = 0.0;
  StreamSubscription<double>? _amplitudeSub;
  Timer? _recordTimer;

  /// The recorder of the recording under way, kept so [dispose] can turn the microphone off without `ref`.
  AudioRecorderService? _activeRecorder;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    warmAiConsent(ref);
    _text.addListener(_onTextChanged);
    _focusNode.addListener(_onFocusChanged);
    // A tap-mode recording has no finger on the mic to end it: leaving the app cancels it rather than send half a
    // sentence that auto-save could store.
    _lifecycle = AppLifecycleListener(
      onHide: () => unawaited(_cancelVoiceRecording()),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // The tab shell keeps this screen alive behind another tab and only stops its tickers; a recording left running
    // there would go on unseen, so moving to another tab cancels it.
    if (_isRecording && !TickerMode.valuesOf(context).enabled) {
      unawaited(_cancelVoiceRecording());
    }
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    if (_isRecording) unawaited(_activeRecorder?.cancelRecording());
    _debounceTimer?.cancel();
    _recordTimer?.cancel();
    unawaited(_amplitudeSub?.cancel());
    _text.removeListener(_onTextChanged);
    _focusNode.removeListener(_onFocusChanged);
    _text.dispose();
    _focusNode.dispose();
    super.dispose();
  }

  void _onFocusChanged() {
    if (!mounted) return;
    ref.read(composerFocusedProvider.notifier).setFocused(_focusNode.hasFocus);
  }

  void _onTextChanged() {
    setState(() {});
    _debounceTimer?.cancel();
    final raw = _text.text.trim();
    if (!RegExp(r'[0-9٠-٩]').hasMatch(raw) || raw.length < 2) {
      if (_debouncedQuery.isNotEmpty) {
        setState(() => _debouncedQuery = '');
      }
      return;
    }
    _debounceTimer = Timer(const Duration(milliseconds: 400), () {
      if (mounted) {
        final current = _text.text.trim();
        if (current != _debouncedQuery) {
          setState(() => _debouncedQuery = current);
        }
      }
    });
  }

  /// What is left of the plan, asked again when it is unknown or says no: a limit read yesterday may have been renewed.
  /// Null when the server does not say in time; it then decides on the recording itself.
  Future<UserLimits?> _currentLimits() async {
    final known = ref.read(userLimitsProvider);
    if (known.value case final UserLimits limits when !limits.stopsVoiceNotes) {
      return limits;
    }
    try {
      return await (known.isLoading
              ? ref.read(userLimitsProvider.future)
              : ref.refresh(userLimitsProvider.future))
          .timeout(const Duration(seconds: 2));
    } on Object {
      return null;
    }
  }

  Future<void> _startVoiceRecording({bool oneShotTap = false}) async {
    if (_busy || _isRecording || _startingRecording) return;
    _startingRecording = true;
    try {
      await _prepareVoiceRecording(oneShotTap: oneShotTap);
    } finally {
      _startingRecording = false;
    }
  }

  Future<void> _prepareVoiceRecording({required bool oneShotTap}) async {
    FocusScope.of(context).unfocus();
    final isOnline = ref.read(networkStatusProvider);
    if (!isOnline) {
      _tell(_l10n.monVoiceRecordingNeedsInternetYou);
      return;
    }

    if (!await ensureAiConsent(context, ref) || !mounted) return;

    // Check both recording counts and voice seconds before opening the microphone.
    final limits = await _currentLimits();
    if (!mounted) return;
    final recording = limits?.recording;
    if (recording != null) {
      if (recording.dailyExhausted) {
        _tell(_l10n.recordingDailyLimitReached(recording.dailyLimit));
        return;
      }
      if (recording.monthlyExhausted) {
        _tell(_l10n.recordingMonthlyLimitReached(recording.monthlyLimit));
        return;
      }
      if (recording.tokensExhausted) {
        _tell(_l10n.recordingTokensLimitReached);
        return;
      }
    }
    final voice = limits?.voice;
    if (voice != null && voice.isExhausted) {
      final offersPro = ref.read(offersProProvider);
      if (offersPro) {
        await showUpgradePromptSheet(
          context: context,
          reason: UpgradeLimitReason.voiceSeconds,
        );
      } else {
        _tell(_l10n.voiceSecondsMonthExhausted);
      }
      return;
    }
    _maxSeconds = voice == null || voice.maxPerRequest <= 0
        ? null
        : (voice.isUnlimited
              ? voice.maxPerRequest
              : voice.maxPerRequest.clamp(1, voice.remaining));

    final recorder = ref.read(audioRecorderServiceProvider);
    final hasPerm = await recorder.hasPermission();
    if (!hasPerm) {
      if (!mounted) return;
      final allowed = await showVoicePermissionSheet(context);
      if (!allowed || !mounted) return;
      final granted = await recorder.requestPermission();
      if (!granted || !mounted) {
        _tell(_l10n.monWeNeedMicrophoneAccessTo);
        return;
      }
    }

    try {
      await recorder.startRecording();
      if (!mounted ||
          (!oneShotTap && !ref.read(tapToRecordModeProvider) && !_holding)) {
        // Released before the microphone was ready (often the first time, while the permission was asked).
        await recorder.cancelRecording();
        if (mounted) _tell(_l10n.monHoldTheMicToRecord);
        return;
      }
      _oneShotTapRecording = oneShotTap;
      _activeRecorder = recorder;
      _recordingStartedAt = clock.now();
      await _amplitudeSub?.cancel();
      _amplitudeSub = recorder.amplitudeStream.listen((amp) {
        if (mounted) setState(() => _currentAmplitude = amp);
      });
      _recordingSeconds = 0;
      _recordTimer?.cancel();
      _recordTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
        if (!mounted) return;
        setState(() => _recordingSeconds = timer.tick);
        final max = _maxSeconds;
        if (max != null && timer.tick >= max) {
          // The server refuses a longer recording, so it is sent at the limit instead of being lost.
          _tell(_l10n.monRecordingStoppedAtLimit);
          unawaited(_stopAndProcessVoice());
        }
      });
      unawaited(SmartSpendHaptics.selection());
      setState(() {
        _isRecording = true;
      });
    } catch (_) {
      _tell(_l10n.monWeCouldnTStartRecording);
    }
  }

  Future<void> _cancelVoiceRecording() async {
    if (!_isRecording) return;
    _recordTimer?.cancel();
    setState(() {
      _isRecording = false;
      _oneShotTapRecording = false;
      _recordingSeconds = 0;
      _currentAmplitude = 0.0;
    });
    unawaited(_amplitudeSub?.cancel());
    _amplitudeSub = null;
    final recorder = ref.read(audioRecorderServiceProvider);
    await recorder.cancelRecording();
    unawaited(SmartSpendHaptics.warning());
    if (mounted) {
      showSmartSpendNotice(context, _l10n.monRecordingCancelled);
    }
  }

  Future<void> _stopAndProcessVoice() async {
    if (!_isRecording) return;
    _recordTimer?.cancel();
    final startedAt = _recordingStartedAt ?? clock.now();
    final elapsed = clock.now().difference(startedAt);
    if (elapsed < const Duration(seconds: 1)) {
      // A tap held for a moment: nothing worth paying to transcribe, and the server refuses it as a bad length.
      final tapped = _oneShotTapRecording || ref.read(tapToRecordModeProvider);
      setState(() {
        _isRecording = false;
        _oneShotTapRecording = false;
        _recordingSeconds = 0;
        _currentAmplitude = 0.0;
      });
      unawaited(_amplitudeSub?.cancel());
      _amplitudeSub = null;
      await ref.read(audioRecorderServiceProvider).cancelRecording();
      _tell(tapped ? _l10n.monTapLonger : _l10n.monHoldLonger);
      return;
    }
    // Whole seconds started, as the server bills them.
    final duration = (elapsed.inMilliseconds / 1000).ceil();
    setState(() {
      _isRecording = false;
      _oneShotTapRecording = false;
      _recordingSeconds = 0;
      _currentAmplitude = 0.0;
    });
    unawaited(_amplitudeSub?.cancel());
    _amplitudeSub = null;

    final l10n = _l10n;
    final recorder = ref.read(audioRecorderServiceProvider);
    final outbox = ref.read(outboxProvider.notifier);
    final outboxReady = ref.read(outboxProvider.future);
    String? errorMessage;

    final outcome = await _working(() async {
      final RecordingResult? result;
      try {
        result = await recorder.stopRecording();
      } on Object {
        errorMessage = l10n.monWeCouldnTProcessThe;
        return null;
      }
      if (result == null || result.audioBase64.trim().isEmpty) {
        return const SubmitEmpty();
      }
      final bytes = base64Decode(result.audioBase64.trim());
      if (bytes.isEmpty) return const SubmitEmpty();
      await outboxReady;
      if (!mounted) return null;
      return outbox.submitVoiceAudio(
        label: l10n.monVoiceRecording,
        audioBytes: bytes,
        mimeType: result.mimeType,
        durationSeconds: duration,
      );
    });

    if (!mounted) return;

    if (errorMessage != null) {
      _tell(errorMessage!);
      return;
    }

    if (outcome != null) await _finish(outcome, isVoice: true);
  }

  /// A receipt ends like a voice note: the same review card, and nothing typed to put back in the box.
  Future<void> _startReceipt() async {
    final outcome = await startReceiptIntake(context: context, ref: ref);
    if (outcome != null && mounted) await _finish(outcome, isVoice: true);
  }

  /// Whether AI may read is being settled: a second tap asks nothing twice.
  bool _asking = false;

  Future<void> _submit() async {
    _debounceTimer?.cancel();
    if (_debouncedQuery.isNotEmpty) {
      setState(() => _debouncedQuery = '');
    }
    final sentence = _text.text.trim();
    if (sentence.isEmpty || _busy || _asking) return;
    // Without the yes the sentence stays in the box.
    _asking = true;
    final allowed = await ensureAiConsent(
      context,
      ref,
      whileAsking: _working,
    ).whenComplete(() => _asking = false);
    if (!allowed || !mounted) return;
    final outbox = ref.read(outboxProvider.notifier);
    final outcome = await _working(() async {
      await ref.read(outboxProvider.future);
      return outbox.submit(sentence);
    });
    if (!mounted) return;
    await _finish(outcome);
  }

  Future<void> _finish(SubmitOutcome outcome, {bool isVoice = false}) async {
    final l10n = _l10n;
    final outbox = ref.read(outboxProvider.notifier);
    switch (outcome) {
      case SubmitSaved(
        :final items,
        :final ids,
        :final automatic,
        :final partial,
        :final news,
      ):
        if (!isVoice) _text.clear();
        if (partial == null || ids.isNotEmpty) {
          announceSaved(
            context,
            ref,
            items,
            ids,
            automatic: automatic,
            partial: partial != null,
            news: news,
          );
        }
        final firstQuestion = partial?.questions.firstOrNull;
        if (firstQuestion != null) {
          await answerPartialQuestion(context, ref, firstQuestion);
        }
        // Right after something was saved is when reminders and budget alerts make sense: offer them once.
        if (ids.isNotEmpty && mounted) {
          unawaited(offerPushAfterSave(context, ref));
        }
      case SubmitNeedsReview(:final item):
        final saved = await reviewAndSave(context, ref, item);
        if (saved == false) {
          await outbox.discard(item);
        } else if (mounted && !isVoice) {
          _text.clear();
        }
      case SubmitNeedsAnswer(:final item):
        if (!isVoice) _text.clear();
        await answerAndSave(context, ref, item);
      case SubmitNeedsRestatement(
        :final question,
        :final isVoice,
        :final noticeOnly,
        :final originalText,
        :final transcript,
      ):
        if (noticeOnly) {
          if (!isVoice) _text.clear();
          _tell(question ?? l10n.nothingToSave);
        } else if (isVoice) {
          unawaited(SmartSpendHaptics.warning());
          final action = await showVoiceRestatementSheet(
            context,
            question: question,
            transcript: transcript,
          );
          if (!mounted) return;
          switch (action) {
            case VoiceRestatementAction.recordAgain:
              await _startVoiceRecording(oneShotTap: true);
            case VoiceRestatementAction.editWords:
              final draft = transcript?.trim();
              if (draft != null && draft.isNotEmpty) {
                _text.text = draft;
                _text.selection = TextSelection.collapsed(
                  offset: _text.text.length,
                );
                _focusNode.requestFocus();
              }
            case VoiceRestatementAction.dismiss:
              break;
          }
        } else {
          // Keep the user's exact typed sentence in the composer so they can fix it directly.
          if (originalText != null && _text.text.trim().isEmpty) {
            _text.text = originalText;
            _text.selection = TextSelection.collapsed(
              offset: _text.text.length,
            );
          }
          _focusNode.requestFocus();
          _tell(question ?? l10n.clarifyDefault);
        }
      case SubmitQueued(:final message):
        if (!isVoice) _text.clear();
        _tell(message ?? l10n.queuedOffline);
      case SubmitRefused(:final reason, :final fullAt):
        _tell(switch ((reason, fullAt)) {
          (OfflineRefusal.tooShort, _) => l10n.offlineTooShort,
          (OfflineRefusal.unreadable, _) => l10n.offlineUnreadable,
          (OfflineRefusal.noAmount, _) => l10n.offlineNoAmount,
          (_, final int limit) => l10n.offlineFull(limit),
          _ => l10n.offlineNoAmount,
        });
      case SubmitFailed(
        :final message,
        :final kept,
        :final code,
        :final limitKind,
      ):
        if (isVoice) {
          final offersPro = ref.read(offersProProvider);
          final isVoiceSecondsLimit =
              limitKind == 'voice_seconds' ||
              (limitKind == null &&
                  code == 'FORBIDDEN' &&
                  (message.contains(l10n.monSeconds) ||
                      message.toLowerCase().contains('voice')));
          if (isVoiceSecondsLimit && offersPro) {
            await showUpgradePromptSheet(
              context: context,
              reason: UpgradeLimitReason.voiceSeconds,
            );
            break;
          }
        }
        if (kept && !isVoice) _text.clear();
        _tell(message);
      case SubmitEmpty():
        _tell(isVoice ? l10n.monWeCouldnTHearAny : l10n.nothingToSave);
    }
  }

  Future<T> _working<T>(Future<T> Function() task) async {
    setState(() => _busy = true);
    try {
      return await task();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _tell(String message) {
    if (!mounted) return;
    SmartSpendHaptics.warning();
    showSmartSpendNotice(context, message);
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(outboxProvider, (previous, current) {
      final receipt = current.value?.recoveredBooking;
      if (receipt == null || receipt == previous?.value?.recoveredBooking) {
        return;
      }
      announceSaved(
        context,
        ref,
        receipt.items,
        receipt.ids,
        automatic: true,
        partial: true,
        news: receipt.news,
      );
    });
    final stopped = ref.watch(remoteConfigProvider).value?.aiOff ?? const {};
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final isTapToRecord = ref.watch(tapToRecordModeProvider);
    final effectiveTapToRecord = isTapToRecord || _oneShotTapRecording;

    // Loaded with the tab and kept fresh, so the first tap on the mic already knows what is left.
    ref.listen(userLimitsProvider, (_, _) {});
    ref.listen(userPlanProvider, (_, _) {});

    ref.listen(composerDraftProvider, (_, draft) {
      if (draft == null) return;
      _text.text = draft;
      _text.selection = TextSelection.collapsed(offset: _text.text.length);
      _focusNode.requestFocus();
      ref.read(composerDraftProvider.notifier).taken();
    });

    final previewAsync = _debouncedQuery.isNotEmpty
        ? ref.watch(categoryPreviewProvider(_debouncedQuery))
        : null;
    final preview = previewAsync?.asData?.value;

    return SmartSpendGlassDock(
      safeAreaBottom: false,
      padding: const EdgeInsets.fromLTRB(
        SmartSpendSpacing.md,
        SmartSpendSpacing.sm,
        SmartSpendSpacing.md,
        SmartSpendSpacing.sm,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (preview != null && !_isRecording)
            Padding(
              padding: const EdgeInsets.only(bottom: SmartSpendSpacing.xs),
              child: ExcludeSemantics(
                child: Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: Container(
                    key: const Key('category-hint'),
                    padding: const EdgeInsets.symmetric(
                      horizontal: SmartSpendSpacing.sm,
                      vertical: SmartSpendSpacing.xs,
                    ),
                    decoration: BoxDecoration(
                      color: colors.accent.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(SmartSpendRadii.pill),
                      border: Border.all(
                        color: colors.accent.withValues(alpha: 0.25),
                      ),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          categoryIcon(preview.category),
                          size: 14,
                          color: colors.accent,
                        ),
                        const SizedBox(width: SmartSpendSpacing.xs),
                        Flexible(
                          child: Text(
                            context.filingText(
                              preview.category,
                              preview.subCategory,
                              separator: ' / ',
                            ),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: Theme.of(context).textTheme.labelMedium!
                                .copyWith(color: colors.accent),
                          ),
                        ),
                        if (preview.amount > 0) ...[
                          const SizedBox(width: SmartSpendSpacing.xs),
                          Text(
                            '· ${moneyText(context, preview.amount)}',
                            style: Theme.of(context).textTheme.bodySmall!
                                .copyWith(color: colors.mutedForeground),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),
              ),
            ),
          if (_busy && _text.text.isEmpty && !_isRecording)
            _buildProcessingBar(colors)
          else
            Row(
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                Expanded(
                  child: _isRecording
                      ? _buildRecordingStatus(colors, effectiveTapToRecord)
                      : TextField(
                          controller: _text,
                          focusNode: _focusNode,
                          minLines: 1,
                          maxLines: 4,
                          enabled: !_busy,
                          textInputAction: TextInputAction.send,
                          keyboardType: TextInputType.text,
                          onSubmitted: (_) => _submit(),
                          decoration: InputDecoration(
                            hintText: l10n.composerHint,
                            hintMaxLines: 1,
                            contentPadding: const EdgeInsets.symmetric(
                              horizontal: SmartSpendSpacing.md,
                              vertical: SmartSpendSpacing.md,
                            ),
                            suffixIconConstraints: const BoxConstraints(
                              minWidth: 36,
                              minHeight: 36,
                            ),
                            suffixIcon: IconButton(
                              visualDensity: VisualDensity.compact,
                              padding: EdgeInsets.zero,
                              tooltip: isTapToRecord
                                  ? _l10n.monModeSingleTap
                                  : _l10n.monModeHold,
                              icon: Icon(
                                isTapToRecord
                                    ? Icons.touch_app_rounded
                                    : Icons.gesture_rounded,
                                size: 18,
                                color: colors.mutedForeground,
                              ),
                              onPressed: () {
                                ref
                                    .read(tapToRecordModeProvider.notifier)
                                    .toggle();
                              },
                            ),
                          ),
                        ),
                ),
                if (!_isRecording && !stopped.contains('image')) ...[
                  const SizedBox(width: SmartSpendSpacing.xs),
                  SizedBox.square(
                    dimension: 48,
                    child: IconButton(
                      tooltip: _l10n.monPhotographAReceipt,
                      onPressed: _busy
                          ? null
                          : () => unawaited(_startReceipt()),
                      icon: Icon(
                        Icons.camera_alt_outlined,
                        color: colors.foreground,
                        size: 22,
                      ),
                    ),
                  ),
                ],
                if (!stopped.contains('speech')) ...[
                  const SizedBox(width: SmartSpendSpacing.xs),
                  _buildMicButton(
                    colors,
                    effectiveTapToRecord,
                    isRecording: _isRecording,
                  ),
                ],
                if (!_isRecording) ...[
                  const SizedBox(width: SmartSpendSpacing.xs),
                  SizedBox.square(
                    dimension: 48,
                    child: IconButton.filled(
                      tooltip: l10n.composerSend,
                      onPressed: _busy ? null : _submit,
                      icon: _busy
                          ? SizedBox.square(
                              dimension: 20,
                              child: CircularProgressIndicator(
                                strokeWidth: 2.5,
                                color: colors.foreground,
                              ),
                            )
                          : const Icon(Icons.arrow_upward),
                    ),
                  ),
                ],
              ],
            ),
        ],
      ),
    );
  }

  Widget _buildRecordingStatus(SmartSpendColors colors, bool isTapToRecord) {
    return Container(
      height: 48,
      padding: const EdgeInsetsDirectional.only(
        start: SmartSpendSpacing.md,
        end: SmartSpendSpacing.xs,
      ),
      decoration: BoxDecoration(
        color: colors.surfaceRaised,
        borderRadius: BorderRadius.circular(SmartSpendRadii.pill),
        border: Border.all(color: colors.accent.withValues(alpha: 0.3)),
      ),
      child: Row(
        children: [
          Container(
            width: 10,
            height: 10,
            decoration: BoxDecoration(
              color: context.smartSpendColors.danger,
              shape: BoxShape.circle,
            ),
          ),
          const SizedBox(width: SmartSpendSpacing.xs),
          Text(
            '${(_recordingSeconds ~/ 60).toString().padLeft(2, '0')}:${(_recordingSeconds % 60).toString().padLeft(2, '0')}',
            style: Theme.of(context).textTheme.titleSmall!
                .copyWith(color: colors.foreground),
          ),
          const SizedBox(width: SmartSpendSpacing.sm),
          Expanded(
            child: Center(child: VoiceLevelMeter(level: _currentAmplitude)),
          ),
          const SizedBox(width: SmartSpendSpacing.xs),
          Flexible(
            child: Text(
              isTapToRecord ? _l10n.monCancel : _l10n.monSlideToCancel,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodySmall!
                  .copyWith(color: colors.mutedForeground),
            ),
          ),
          IconButton(
            key: const Key('voice-cancel-button'),
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.close_rounded, size: 20),
            tooltip: _l10n.monCancelRecording,
            onPressed: () => unawaited(_cancelVoiceRecording()),
          ),
        ],
      ),
    );
  }

  Widget _buildProcessingBar(SmartSpendColors colors) {
    return Container(
      height: 48,
      padding: const EdgeInsets.symmetric(horizontal: SmartSpendSpacing.lg),
      decoration: BoxDecoration(
        color: colors.surfaceRaised,
        borderRadius: BorderRadius.circular(SmartSpendRadii.pill),
      ),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          SizedBox.square(
            dimension: 18,
            child: CircularProgressIndicator(
              strokeWidth: 2,
              color: colors.accent,
            ),
          ),
          const SizedBox(width: SmartSpendSpacing.md),
          Flexible(
            child: Text(
              _l10n.monListeningToTheRecording,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodyMedium!
                  .copyWith(color: colors.mutedForeground),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildMicButton(
    SmartSpendColors colors,
    bool isTapToRecord, {
    bool isRecording = false,
  }) {
    final keyName = isRecording && isTapToRecord
        ? 'voice-stop-button'
        : 'voice-mic-button';

    return SizedBox.square(
      key: const ValueKey('voice-mic-slot'),
      dimension: 48,
      child: Tooltip(
        message: isTapToRecord
            ? (isRecording
                  ? _l10n.monStopRecording
                  : _l10n.monRecordByVoiceTapTo)
            : _l10n.monRecordByVoiceHold,
        child: GestureDetector(
          key: Key(keyName),
          behavior: HitTestBehavior.opaque,
          onTap: isTapToRecord
              ? (isRecording
                    ? () => unawaited(_stopAndProcessVoice())
                    : () => unawaited(_startVoiceRecording()))
              : () {
                  SmartSpendHaptics.selection();
                  showSmartSpendNotice(context, _l10n.monHoldTheMicToRecord);
                },
          onLongPressStart: isTapToRecord
              ? null
              : (details) {
                  _holding = true;
                  unawaited(_startVoiceRecording());
                },
          onLongPressEnd: isTapToRecord
              ? null
              : (details) {
                  _holding = false;
                  unawaited(_stopAndProcessVoice());
                },
          onLongPressUp: isTapToRecord
              ? null
              : () {
                  _holding = false;
                  unawaited(_stopAndProcessVoice());
                },
          onLongPressCancel: isTapToRecord ? null : () => _holding = false,
          onLongPressMoveUpdate: isTapToRecord
              ? null
              : (details) {
                  if (details.offsetFromOrigin.dx.abs() > 60 ||
                      details.offsetFromOrigin.dy < -50) {
                    unawaited(_cancelVoiceRecording());
                  }
                },
          child: Container(
            decoration: BoxDecoration(
              color: isRecording ? colors.danger : colors.surfaceRaised,
              shape: BoxShape.circle,
              border: Border.all(
                color: isRecording ? colors.danger : colors.border,
              ),
            ),
            child: Center(
              child: Icon(
                isRecording && isTapToRecord
                    ? Icons.stop_rounded
                    : Icons.mic_rounded,
                color: isRecording ? colors.onAccent : colors.accent,
                size: 22,
              ),
            ),
          ),
        ),
      ),
    );
  }
}
