import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_call_audio/smartspend_call_audio.dart';

import '../../../core/preferences.dart';
import '../../../core/providers.dart';
import '../../auth/session_controller.dart';
import '../../commitments/commitment_api.dart';
import '../../ledger/offline/outbox.dart';
import '../ai_providers.dart';
import 'speech_detector.dart';
import 'voice_call_state.dart';
import 'voice_connection.dart';
import 'voice_protocol.dart';
import 'voice_socket.dart';

/// The phone's native call audio. Tests override it with a fake (`test/support/fake_call_audio.dart`).
final callAudioProvider = Provider<CallAudio>((ref) => CallAudio());

/// Opens the call's socket. Tests override it with a fake socket.
final voiceSocketFactoryProvider = Provider<VoiceSocketFactory>(
  (ref) => IoVoiceSocket.connect,
);

/// The texts of the ongoing notification that keeps an Android call alive; the app's language, from the screen.
final class CallNotificationTexts {
  const CallNotificationTexts({
    required this.title,
    required this.text,
    required this.channelName,
    required this.endLabel,
  });

  final String title;
  final String text;
  final String channelName;
  final String endLabel;
}

/// Everything the controller needs to run a call that `voice.startCall` just allowed.
final class VoiceCallLaunch {
  const VoiceCallLaunch({
    required this.callId,
    required this.ticket,
    required this.maxSeconds,
    required this.notification,
    this.startOnSpeaker = true,
  });

  final String callId;
  final String ticket;
  final int maxSeconds;
  final CallNotificationTexts notification;
  final bool startOnSpeaker;
}

/// The one call of the app, as a state machine. It is reset for every call and ended when the person signs out.
///
/// The microphone's 20 ms frames go through the speech detector, and only while the user speaks (with 300 ms before
/// it) they are sent to the server, which answers `speech_end` when they stop. The assistant's voice is played by
/// the same native engine, so the phone's echo canceller knows it. `interrupted` from the server empties the
/// playback at once. A refused microphone does not end the call: it goes on by text.
class VoiceCallController extends Notifier<VoiceCallState>
    with WidgetsBindingObserver {
  VoiceConnection? _connection;
  StreamSubscription<CallAudioEvent>? _audioSubscription;
  Timer? _clockTimer;
  Timer? _deferredStateTimer;
  Timer? _noticeTimer;
  SpeechDetector _detector = SpeechDetector();
  final List<Int16List> _outbox = [];
  bool _audioRunning = false;
  bool _audioInterrupted = false;
  bool _assistantAudioActive = false;
  bool _openAssistantCaption = false;
  bool _openUserCaption = false;
  VoiceCallStatus? _deferredStatus;
  CallAudioCapabilities? _capabilities;
  int _cardSeq = 0;
  int _generation = 0;
  bool _observing = false;

  late CallAudio _audio;

  @override
  VoiceCallState build() {
    _audio = ref.read(callAudioProvider);
    ref.listen(sessionProvider, (previous, next) {
      if (next is! SignedIn) unawaited(_endForSignOut());
    });
    ref.listen(connectivityProvider, (previous, next) {
      if (next.value == true) _connection?.retryNow();
    });
    ref.onDispose(() {
      _generation += 1;
      _teardown();
    });
    return const VoiceCallState();
  }

  /// Starts the call that `voice.startCall` allowed. [microphoneAllowed] is the answer of the permission step.
  Future<void> start(
    VoiceCallLaunch launch, {
    required bool microphoneAllowed,
  }) async {
    _teardown();
    final generation = ++_generation;
    _detector = SpeechDetector();
    _outbox.clear();
    _cardSeq = 0;
    state = VoiceCallState(
      status: VoiceCallStatus.connecting,
      callId: launch.callId,
      maxSeconds: launch.maxSeconds,
      micAvailable: microphoneAllowed,
      notice: microphoneAllowed
          ? null
          : const CallNotice.local(CallLocalNotice.microphoneDenied),
    );

    // The audio engine first, while the app is in front: Android only lets a call service start from there.
    await _startAudio(launch, microphoneAllowed, generation);
    if (generation != _generation) return;

    final api = ref.read(appConfigProvider).apiBaseUri;
    final uri = Uri(
      scheme: api.scheme == 'https' ? 'wss' : 'ws',
      host: api.host,
      port: api.hasPort ? api.port : null,
      path: voiceSocketPath,
    );
    _connection = VoiceConnection(
      uri: uri,
      client: _clientName(),
      language: ref.read(languageProvider).code,
      socketFactory: ref.read(voiceSocketFactoryProvider),
      events: VoiceConnectionEvents(
        onReady: _onReady,
        onMessage: _onServerMessage,
        onAudio: _onAssistantAudio,
        onReconnecting: _onReconnecting,
        onClosed: _onClosed,
      ),
    )..open(launch.ticket);
    if (!_observing) {
      WidgetsBinding.instance.addObserver(this);
      _observing = true;
    }
  }

  Future<void> _startAudio(
    VoiceCallLaunch launch,
    bool microphoneAllowed,
    int generation,
  ) async {
    final audio = _audio;
    try {
      _capabilities = await audio.capabilities();
    } on Object {
      _capabilities = null;
    }
    final capabilities = _capabilities;
    final initialRoute = launch.startOnSpeaker
        ? CallAudioRoute.speaker
        : CallAudioRoute.earpiece;
    _detector = SpeechDetector(_detectorOptionsFor(initialRoute));
    if (capabilities != null) {
      state = state.copyWith(
        canChooseRoute: capabilities.canChooseRoute,
        bluetoothNeedsPermission: capabilities.bluetoothNeedsPermission,
      );
    }
    _audioSubscription = audio.events.listen(
      _onAudioEvent,
      onError: (Object _) {},
    );
    try {
      await audio.start(
        CallAudioConfig(
          // Without the microphone the same engine only plays the assistant's voice.
          captureMicrophone: microphoneAllowed,
          startOnSpeaker: launch.startOnSpeaker,
          allowBluetooth: true,
          playbackCushionMillis: 200,
          notificationTitle: launch.notification.title,
          notificationText: launch.notification.text,
          notificationChannelName: launch.notification.channelName,
          notificationEndLabel: launch.notification.endLabel,
        ),
      );
      if (generation != _generation) {
        unawaited(audio.stop());
        return;
      }
      _audioRunning = true;
      _statStartDone = true;
    } on Object catch (error) {
      _statStartFailed = true;
      // The microphone or speaker cannot start: the call goes on by text, and the server is told why.
      if (generation != _generation) return;
      _reportAudioIssue(
        error is PlatformException
            ? '${error.code}:${error.message ?? ''}'
            : 'start:${error.runtimeType}',
      );
      state = state.copyWith(
        micAvailable: false,
        notice: () => const CallNotice.local(CallLocalNotice.audioUnavailable),
      );
    }
  }

  // ─── The server's side ──────────────────────────────────────────

  /// Tells the server why the phone's audio failed, once the call is live (a failure at start comes before `ready`).
  void _reportAudioIssue(String code) {
    final message = VoiceClientMessages.audioIssue(code);
    if (_connection?.sendText(message) != true) _pendingAudioIssue = message;
  }

  String? _pendingAudioIssue;

  SpeechDetectorOptions _detectorOptionsFor(CallAudioRoute route) {
    final capabilities = _capabilities;
    if (capabilities != null && !capabilities.echoCancellation) {
      return const SpeechDetectorOptions.withoutEchoCancellation();
    }
    if (route == CallAudioRoute.speaker) {
      return const SpeechDetectorOptions.speaker();
    }
    return const SpeechDetectorOptions();
  }

  // What the phone's audio did in this call, sent to the server so a silent call can be explained (counts only).
  int _statMicFrames = 0;
  int _statSentChunks = 0;
  int _statVoiceChunks = 0;
  int _statPlayed = 0;
  int _statDropped = 0;
  int _statPlayErrors = 0;
  int _statSpeechStarts = 0;
  int _statSpeechEnds = 0;
  int _statInterrupted = 0;
  bool _statStartDone = false;
  bool _statStartFailed = false;
  Timer? _statsTimer;
  Timer? _periodicStatsTimer;

  Map<String, Object> _audioStats(String at) => {
    'at': at,
    'engineRunning': _audioRunning,
    'startDone': _statStartDone,
    'startFailed': _statStartFailed,
    'micAllowed': state.micAvailable,
    'micFrames': _statMicFrames,
    'sentChunks': _statSentChunks,
    'speechStarts': _statSpeechStarts,
    'speechEnds': _statSpeechEnds,
    'interrupted': _statInterrupted,
    'voiceChunks': _statVoiceChunks,
    'played': _statPlayed,
    'dropped': _statDropped,
    'playErrors': _statPlayErrors,
    'route': state.route.name,
    'muted': state.muted,
  };

  void _sendAudioStats(String at) {
    _connection?.sendText(VoiceClientMessages.audioStats(_audioStats(at)));
  }

  void _onReady(VoiceReady message) {
    final issue = _pendingAudioIssue;
    if (issue != null && _connection?.sendText(issue) == true) {
      _pendingAudioIssue = null;
    }
    final stale = state.notice?.local == CallLocalNotice.reconnecting;
    if (_audioInterrupted) {
      _connection?.sendText(VoiceClientMessages.pause());
    }
    state = state.copyWith(
      status: _audioInterrupted
          ? VoiceCallStatus.paused
          : VoiceCallStatus.listening,
      callId: message.callId,
      maxSeconds: message.maxSeconds > 0
          ? message.maxSeconds
          : state.maxSeconds,
      notice: _audioInterrupted
          ? () => const CallNotice.local(CallLocalNotice.audioInterrupted)
          : stale
          ? () => null
          : null,
      waitDetail: () => null,
    );
    _statsTimer ??= Timer(
      const Duration(seconds: 10),
      () => _sendAudioStats('early'),
    );
    _periodicStatsTimer ??= Timer.periodic(
      const Duration(seconds: 180),
      (_) => _sendAudioStats('periodic'),
    );
    _clockTimer ??= Timer.periodic(const Duration(seconds: 1), (_) {
      if (state.isLive) {
        state = state.copyWith(durationSeconds: state.durationSeconds + 1);
      }
    });
  }

  void _onServerMessage(VoiceServerMessage message) {
    switch (message) {
      case VoiceStateMessage():
        _onState(message);
      case VoiceCaption():
        _addCaption(fromUser: message.fromUser, text: message.text);
      case VoiceCardMessage():
        _upsertCard(message.card);
        if (message.card case VoiceDraftCard(
          status: VoiceDraftStatus.executed,
        )) {
          _refreshMoney();
        }
      case VoiceInterrupted():
        _statInterrupted++;
        unawaited(_audio.flushPlayback().catchError((Object _) {}));
        _assistantAudioActive = false;
        _openAssistantCaption = false;
      case VoiceNotice():
        _showNotice(
          CallNotice.server(message.kind, message.message),
          message.kind == VoiceNoticeKind.timeWarning ? 12 : 6,
        );
      case VoiceEnded() || VoiceError():
        // Read when the socket closes (VoiceConnection keeps the outcome).
        break;
      default:
        break;
    }
  }

  void _onState(VoiceStateMessage message) {
    final status = switch (message.state) {
      VoiceServerState.listening => VoiceCallStatus.listening,
      VoiceServerState.thinking => VoiceCallStatus.thinking,
      VoiceServerState.speaking => VoiceCallStatus.speaking,
      VoiceServerState.awaitingConfirmation =>
        VoiceCallStatus.awaitingConfirmation,
      VoiceServerState.paused => VoiceCallStatus.paused,
      VoiceServerState.connecting => VoiceCallStatus.connecting,
      VoiceServerState.reconnecting => VoiceCallStatus.reconnecting,
      VoiceServerState.unknown => null,
    };
    if (status == null) return;
    if (_audioInterrupted &&
        status != VoiceCallStatus.paused &&
        status != VoiceCallStatus.reconnecting) {
      return;
    }
    if (status == VoiceCallStatus.listening ||
        status == VoiceCallStatus.awaitingConfirmation) {
      _openAssistantCaption = false;
      _showWhenPlayed(status);
      return;
    }
    _deferredStatus = null;
    _deferredStateTimer?.cancel();
    if (status == VoiceCallStatus.thinking) _openAssistantCaption = false;
    state = state.copyWith(status: status, waitDetail: () => message.detail);
  }

  /// The server says it is listening while the phone may still be playing the end of the reply.
  void _showWhenPlayed(VoiceCallStatus status) {
    if (_assistantAudioActive) {
      _deferredStatus = status;
      _deferredStateTimer?.cancel();
      // The native engine reports when it has played everything; this is only the safety net.
      _deferredStateTimer = Timer(const Duration(seconds: 4), _applyDeferred);
      return;
    }
    _applyStatusIfNotSpeaking(status);
  }

  void _applyDeferred() {
    final status = _deferredStatus;
    _deferredStatus = null;
    _deferredStateTimer?.cancel();
    _assistantAudioActive = false;
    if (status != null) _applyStatusIfNotSpeaking(status);
  }

  void _applyStatusIfNotSpeaking(VoiceCallStatus status) {
    if (_detector.speaking) return;
    state = state.copyWith(status: status, waitDetail: () => null);
  }

  void _addCaption({required bool fromUser, required String text}) {
    if (fromUser) {
      final joined = _openUserCaption
          ? '${state.userCaption}$text'
          : text.trimLeft();
      _openUserCaption = true;
      state = state.copyWith(userCaption: _tail(joined));
      return;
    }
    final joined = _openAssistantCaption
        ? '${state.assistantCaption}$text'
        : text.trimLeft();
    if (joined.isEmpty) return;
    _openAssistantCaption = true;
    _openUserCaption = false;
    state = state.copyWith(assistantCaption: _tail(joined));
  }

  /// The server writes what the call saves, so the screens behind the call read their figures again.
  void _refreshMoney() {
    refreshLedgerViews(ref);
    ref
      ..invalidate(commitmentDetailProvider)
      ..invalidate(commitmentsMonthProvider);
  }

  static String _tail(String text) =>
      text.length > 600 ? text.substring(text.length - 600) : text;

  void _upsertCard(VoiceCard card) {
    _openAssistantCaption = false;
    final key = switch (card) {
      VoiceDraftCard() => 'draft:${card.draftId}',
      VoiceFactCard() => 'fact:${card.id}',
      VoiceGuideCard() => 'guide:${++_cardSeq}',
      VoicePriceCard() => 'price:${++_cardSeq}',
    };
    final cards = [...state.cards];
    final at = cards.indexWhere((entry) => entry.key == key);
    if (at >= 0) {
      cards[at] = cards[at].withCard(card);
    } else {
      cards.add(CallCardEntry(key: key, card: card));
    }
    state = state.copyWith(
      cards: cards.length > 12 ? cards.sublist(cards.length - 12) : cards,
    );
  }

  void _showNotice(CallNotice notice, int seconds) {
    _noticeTimer?.cancel();
    state = state.copyWith(notice: () => notice);
    _noticeTimer = Timer(Duration(seconds: seconds), () {
      if (identical(state.notice, notice)) {
        state = state.copyWith(notice: () => null);
      }
    });
  }

  void _onAssistantAudio(Uint8List pcm) {
    _statVoiceChunks++;
    if (!_audioRunning) {
      _statDropped++;
      return;
    }
    _assistantAudioActive = true;
    _statPlayed++;
    unawaited(
      _audio.play(pcm).catchError((Object _) {
        _statPlayErrors++;
      }),
    );
  }

  void _onReconnecting() {
    unawaited(_audio.flushPlayback().catchError((Object _) {}));
    _assistantAudioActive = false;
    _deferredStatus = null;
    if (_detector.flush()) _outbox.clear();
    _outbox.clear();
    _openAssistantCaption = false;
    state = state.copyWith(
      status: VoiceCallStatus.reconnecting,
      userSpeaking: false,
      notice: () => const CallNotice.local(CallLocalNotice.reconnecting),
    );
  }

  void _onClosed(VoiceConnectionClose outcome) {
    final wasLive = state.durationSeconds > 0 || _clockTimer != null;
    _teardown(keepState: true);
    if (wasLive) {
      // Something may have been saved while the connection was down, when its card could not arrive.
      _refreshMoney();
      ref
        ..invalidate(pastVoiceCallsProvider)
        ..invalidate(voiceEligibilityProvider);
    }
    switch (outcome) {
      case VoiceConnectionEnded(:final message):
        if (!wasLive) {
          state = const VoiceCallState();
          return;
        }
        state = state.copyWith(
          status: VoiceCallStatus.ended,
          userSpeaking: false,
          notice: () => null,
          ending: CallEnding(
            reason: message?.reason ?? VoiceEndReason.user,
            summary: message?.summary,
          ),
        );
      case VoiceConnectionRefused(:final error):
        if (wasLive) {
          state = state.copyWith(
            status: VoiceCallStatus.ended,
            userSpeaking: false,
            notice: () => null,
            ending: CallEnding(reason: _reasonOf(error.code)),
          );
        } else {
          _fail(
            CallFailure(
              serverMessage: error.message.isEmpty ? null : error.message,
              fallbackToChat: error.fallbackToChat,
            ),
          );
        }
      case VoiceConnectionLost():
        if (wasLive) {
          state = state.copyWith(
            status: VoiceCallStatus.ended,
            userSpeaking: false,
            notice: () => null,
            ending: const CallEnding(
              reason: VoiceEndReason.network,
              lost: true,
            ),
          );
        } else {
          _fail(
            const CallFailure(
              local: CallLocalFailure.couldNotReach,
              fallbackToChat: true,
            ),
          );
        }
    }
  }

  static VoiceEndReason _reasonOf(VoiceErrorCode code) => switch (code) {
    VoiceErrorCode.monthUsed => VoiceEndReason.monthUsed,
    VoiceErrorCode.dailyCostCap => VoiceEndReason.dailyCostCap,
    VoiceErrorCode.providerUnavailable => VoiceEndReason.provider,
    _ => VoiceEndReason.server,
  };

  void _fail(CallFailure failure) {
    state = VoiceCallState(
      status: VoiceCallStatus.ended,
      callId: state.callId,
      failure: failure,
    );
  }

  // ─── The microphone and speaker ─────────────────────────────────

  void _onAudioEvent(CallAudioEvent event) {
    switch (event) {
      case MicFrameEvent():
        _statMicFrames++;
        _onFrame(event.pcm16);
      case RouteChangedEvent():
        _detector.updateOptions(_detectorOptionsFor(event.route));
        state = state.copyWith(
          route: event.route,
          availableRoutes: event.available,
        );
      case PlaybackDrainedEvent():
        _assistantAudioActive = false;
        if (_deferredStatus != null) _applyDeferred();
      case InterruptionEvent():
        if (event.began) {
          _audioInterrupted = true;
          _assistantAudioActive = false;
          _deferredStatus = null;
          _deferredStateTimer?.cancel();
          _detector.flush();
          _outbox.clear();
          _noticeTimer?.cancel();
          _connection?.sendText(VoiceClientMessages.pause());
          state = state.copyWith(
            status: VoiceCallStatus.paused,
            userSpeaking: false,
            waitDetail: () => null,
            notice: () =>
                const CallNotice.local(CallLocalNotice.audioInterrupted),
          );
        } else if (_audioInterrupted) {
          _audioInterrupted = false;
          final clearNotice =
              state.notice?.local == CallLocalNotice.audioInterrupted;
          _connection?.sendText(VoiceClientMessages.resume());
          state = state.copyWith(
            status: state.status == VoiceCallStatus.paused
                ? VoiceCallStatus.reconnecting
                : state.status,
            notice: clearNotice ? () => null : null,
          );
        }
      case EndRequestedEvent():
        end();
      case CallAudioErrorEvent():
        _reportAudioIssue(event.code);
        state = state.copyWith(
          micAvailable: false,
          notice: () =>
              const CallNotice.local(CallLocalNotice.audioUnavailable),
        );
      case EngineRestartedEvent():
        _detector.flush();
        _outbox.clear();
    }
  }

  void _onFrame(Uint8List bytes) {
    final connection = _connection;
    if (connection == null ||
        connection.phase != VoiceConnectionPhase.live ||
        !state.isLive ||
        _audioInterrupted ||
        state.muted) {
      return;
    }
    final frame = _samples(bytes);
    final step = _detector.push(
      frame,
      assistantSpeaking: _assistantAudioActive,
    );
    if (step.speechStart) {
      _statSpeechStarts++;
      _onSpeechStart();
    }
    if (step.send.isNotEmpty) _outbox.addAll(step.send);
    if (step.speechStart || step.speechEnd || _outbox.length >= 2) {
      _flushOutbox();
    }
    if (step.speechEnd) _onSpeechEnd();
    final level = ((_detector.levelDb + 60) / 45).clamp(0.0, 1.0);
    if ((level - state.inputLevel).abs() > 0.08) {
      state = state.copyWith(inputLevel: level);
    }
  }

  static Int16List _samples(Uint8List bytes) {
    final data = ByteData.sublistView(bytes);
    final out = Int16List(bytes.length ~/ 2);
    for (var i = 0; i < out.length; i++) {
      out[i] = data.getInt16(i * 2, Endian.little);
    }
    return out;
  }

  /// Sends what is waiting as one message: 40 ms at a time while speaking, the 300 ms before the speech at once.
  void _flushOutbox() {
    if (_outbox.isEmpty) return;
    final bytes = BytesBuilder(copy: false);
    for (final frame in _outbox) {
      bytes.add(
        frame.buffer.asUint8List(frame.offsetInBytes, frame.lengthInBytes),
      );
    }
    _outbox.clear();
    _statSentChunks++;
    _connection?.sendAudio(bytes.takeBytes());
  }

  void _onSpeechStart() {
    _openUserCaption = false;
    _openAssistantCaption = false;
    state = state.copyWith(userSpeaking: true);
  }

  void _onSpeechEnd() {
    _statSpeechEnds++;
    _connection?.sendText(VoiceClientMessages.speechEnd());
    state = state.copyWith(
      userSpeaking: false,
      status: VoiceCallStatus.thinking,
      waitDetail: () => null,
    );
  }

  // ─── The person's side ──────────────────────────────────────────

  void setMuted(bool muted) {
    if (!state.micAvailable || state.muted == muted) return;
    unawaited(_audio.setMuted(muted).catchError((Object _) {}));
    if (muted && _detector.flush()) {
      _flushOutbox();
      _onSpeechEnd();
    }
    state = state.copyWith(
      muted: muted,
      userSpeaking: muted ? false : state.userSpeaking,
    );
  }

  void toggleMute() => setMuted(!state.muted);

  void setRoute(CallAudioRoute route) {
    unawaited(_audio.setRoute(route).catchError((Object _) {}));
    state = state.copyWith(route: route);
  }

  /// Asks to list Bluetooth headsets (Android 12 and newer); the route list refreshes when the engine reports it.
  Future<void> allowBluetooth() async {
    final granted = await _audio.requestBluetoothPermission();
    if (granted) state = state.copyWith(bluetoothNeedsPermission: false);
  }

  /// Typed instead of spoken, for noisy places and for a refused microphone.
  bool sendText(String text) {
    final clean = text.trim();
    if (clean.isEmpty) return false;
    final limited = clean.length > voiceTextMaxLength
        ? clean.substring(0, voiceTextMaxLength)
        : clean;
    if (_connection?.sendText(VoiceClientMessages.text(limited)) != true) {
      return false;
    }
    unawaited(_audio.flushPlayback().catchError((Object _) {}));
    _assistantAudioActive = false;
    _openAssistantCaption = false;
    _openUserCaption = false;
    state = state.copyWith(
      userCaption: limited,
      assistantCaption: '',
      status: VoiceCallStatus.thinking,
      waitDetail: () => null,
    );
    return true;
  }

  /// Reclaims audio focus after an interruption (for example when another app took permanent focus on Android).
  Future<void> resumeAfterInterruption() async {
    if (!_audioInterrupted || !state.isActive) return;
    await _audio.resumeAudio().catchError((Object _) => false);
  }

  /// A tap on «تأكيد» of a draft card.
  void confirmDraft(String draftId) => _settleDraft(draftId, confirm: true);

  /// A tap on «إلغاء» of a draft card.
  void cancelDraft(String draftId) => _settleDraft(draftId, confirm: false);

  void _settleDraft(String draftId, {required bool confirm}) {
    if (!state.isLive) return;
    // Only a draft still waiting can be settled, and only once.
    final waiting = state.cards.any(
      (entry) =>
          entry.card is VoiceDraftCard &&
          (entry.card as VoiceDraftCard).draftId == draftId &&
          (entry.card as VoiceDraftCard).status == VoiceDraftStatus.pending,
    );
    if (!waiting) return;
    final message = confirm
        ? VoiceClientMessages.confirm(draftId)
        : VoiceClientMessages.cancel(draftId);
    if (_connection?.sendText(message) != true) return;
    // The card changes at once so a second tap cannot send it twice; the server's card replaces it.
    state = state.copyWith(
      cards: [
        for (final entry in state.cards)
          if (entry.card case final VoiceDraftCard draft
              when draft.draftId == draftId &&
                  draft.status == VoiceDraftStatus.pending)
            entry.withCard(
              draft.copyWith(
                status: confirm
                    ? VoiceDraftStatus.executing
                    : VoiceDraftStatus.cancelled,
              ),
            )
          else
            entry,
      ],
    );
  }

  void setMinimized(bool minimized) {
    if (state.minimized != minimized) {
      state = state.copyWith(minimized: minimized);
    }
  }

  /// Hangs up. The server answers with its summary, or the call closes without it.
  void end() {
    final connection = _connection;
    if (connection != null && connection.phase != VoiceConnectionPhase.closed) {
      _sendAudioStats('end');
      connection.end();
      return;
    }
    if (state.status == VoiceCallStatus.connecting) {
      _teardown();
      state = const VoiceCallState();
    }
  }

  /// The end screen was closed: no call, as before.
  void reset() {
    if (state.isActive) return;
    _teardown();
    state = const VoiceCallState();
  }

  Future<void> _endForSignOut() async {
    if (state.status == VoiceCallStatus.idle) return;
    _connection?.dispose();
    _teardown();
    state = const VoiceCallState();
  }

  // ─── Lifecycle ──────────────────────────────────────────────────

  @override
  // ignore: avoid_renaming_method_parameters
  void didChangeAppLifecycleState(AppLifecycleState lifecycle) {
    if (lifecycle == AppLifecycleState.resumed) {
      _connection?.retryNow();
      if (_audioInterrupted && state.isActive) {
        unawaited(resumeAfterInterruption());
      }
    } else if (lifecycle == AppLifecycleState.paused && state.isActive) {
      // A phone whose call audio cannot run in the background ends the call rather than leave it silent.
      final capabilities = _capabilities;
      if (capabilities != null && !capabilities.keepsRunningInBackground) end();
    }
  }

  void _teardown({bool keepState = false}) {
    _clockTimer?.cancel();
    _clockTimer = null;
    _statsTimer?.cancel();
    _statsTimer = null;
    _periodicStatsTimer?.cancel();
    _periodicStatsTimer = null;
    _statMicFrames = 0;
    _statSentChunks = 0;
    _statVoiceChunks = 0;
    _statPlayed = 0;
    _statDropped = 0;
    _statPlayErrors = 0;
    _statSpeechStarts = 0;
    _statSpeechEnds = 0;
    _statInterrupted = 0;
    _statStartDone = false;
    _statStartFailed = false;
    _deferredStateTimer?.cancel();
    _noticeTimer?.cancel();
    _deferredStatus = null;
    _assistantAudioActive = false;
    _audioInterrupted = false;
    _outbox.clear();
    if (_observing) {
      WidgetsBinding.instance.removeObserver(this);
      _observing = false;
    }
    _audioSubscription?.cancel();
    _audioSubscription = null;
    if (_audioRunning || _capabilities != null) {
      _audioRunning = false;
      unawaited(_audio.stop().catchError((Object _) {}));
    }
    final connection = _connection;
    _connection = null;
    if (!keepState) connection?.dispose();
  }

  String _clientName() {
    // The platform of the build: the server records it with the call.
    return switch (defaultTargetPlatform) {
      TargetPlatform.iOS => 'ios',
      _ => 'android',
    };
  }
}

final voiceCallControllerProvider =
    NotifierProvider<VoiceCallController, VoiceCallState>(
      VoiceCallController.new,
    );
