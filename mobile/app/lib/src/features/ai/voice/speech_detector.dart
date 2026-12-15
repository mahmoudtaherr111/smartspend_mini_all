/// Decides, 20 ms at a time, whether the user is speaking, so the call sends audio only while they are. Google bills
/// every second of audio it listens to, and it answers as soon as the app says the user stopped, instead of waiting
/// to hear enough silence on its own.
///
/// A port of the web app's `src/lib/voice/speech-detector.ts`, with the same numbers. The noise floor is the
/// quietest frame of the last three seconds, which follows a street or a fan without a calibration step. Speech
/// starts [SpeechDetectorOptions.onsetDb] above it and keeps going until it falls [SpeechDetectorOptions.offsetDb]
/// above it. While the assistant is talking, interrupting it takes [SpeechDetectorOptions.playbackOnsetDb] above the
/// floor and a clearly spoken voice, held for 100 ms, so its own voice leaking from the speaker does not cut it off.
/// The 300 ms before the start are sent too, so the first syllable is not clipped. A pause inside a sentence is sent
/// for its first 200 ms; after that the app waits (460 ms for a short answer ("آه", "لأ"), 700 ms after a longer
/// sentence, where people stop to remember an amount) before it tells the server the user finished.
library;

import 'dart:math' as math;
import 'dart:typed_data';

/// Samples in one frame: 20 ms at 16 kHz.
const speechFrameSamples = 320;

const _silentDbfs = -96.0;

final class SpeechDetectorOptions {
  const SpeechDetectorOptions({
    this.preRollFrames = 15,
    this.tailFrames = 10,
    this.shortHangoverFrames = 23,
    this.longHangoverFrames = 35,
    this.shortUtteranceFrames = 60,
    this.floorWindowFrames = 150,
    this.onsetDb = 10,
    this.onsetFrames = 3,
    this.playbackOnsetDb = 18,
    this.playbackOnsetFrames = 5,
    this.offsetDb = 8,
    this.minSpeechDbfs = -44,
    this.minBargeInDbfs = -36,
    this.echoHoldFrames = 20,
  });

  /// For loudspeaker output with echo cancellation: speaker-to-mic leakage is stronger than on earpiece or headphones,
  /// so interrupting requires a clearer, slightly longer voice and echo protection holds briefly after playback drains.
  const SpeechDetectorOptions.speaker()
    : preRollFrames = 15,
      tailFrames = 10,
      shortHangoverFrames = 23,
      longHangoverFrames = 35,
      shortUtteranceFrames = 60,
      floorWindowFrames = 150,
      onsetDb = 10,
      onsetFrames = 3,
      playbackOnsetDb = 22,
      playbackOnsetFrames = 7,
      offsetDb = 8,
      minSpeechDbfs = -44,
      minBargeInDbfs = -31,
      echoHoldFrames = 20;

  /// For a phone without echo cancellation: the assistant's voice leaks into the microphone louder, so interrupting
  /// it takes a louder, longer voice.
  const SpeechDetectorOptions.withoutEchoCancellation()
    : preRollFrames = 15,
      tailFrames = 10,
      shortHangoverFrames = 23,
      longHangoverFrames = 35,
      shortUtteranceFrames = 60,
      floorWindowFrames = 150,
      onsetDb = 10,
      onsetFrames = 3,
      playbackOnsetDb = 24,
      playbackOnsetFrames = 8,
      offsetDb = 8,
      minSpeechDbfs = -44,
      minBargeInDbfs = -30,
      echoHoldFrames = 25;

  final int preRollFrames;
  final int tailFrames;
  final int shortHangoverFrames;
  final int longHangoverFrames;
  final int shortUtteranceFrames;
  final int floorWindowFrames;
  final double onsetDb;
  final int onsetFrames;
  final double playbackOnsetDb;
  final int playbackOnsetFrames;
  final double offsetDb;
  final double minSpeechDbfs;
  final double minBargeInDbfs;

  /// Frames after assistant playback drains to keep barge-in protection active while room echo decays.
  final int echoHoldFrames;
}

/// What one frame changed.
final class DetectorStep {
  const DetectorStep({
    this.send = const [],
    this.speechStart = false,
    this.speechEnd = false,
  });

  /// Frames to send now, oldest first; the pre-roll comes with the frame that starts the speech.
  final List<Int16List> send;
  final bool speechStart;
  final bool speechEnd;
}

/// Loudness of one frame in dB below full scale; -96 for silence.
double frameDbfs(Int16List frame) {
  if (frame.isEmpty) return _silentDbfs;
  var sum = 0.0;
  for (final sample in frame) {
    sum += sample * sample;
  }
  final rms = math.sqrt(sum / frame.length) / 32768;
  if (rms <= 0) return _silentDbfs;
  return math.max(_silentDbfs, 20 * math.log(rms) / math.ln10);
}

enum _Phase { idle, speech, pause }

class SpeechDetector {
  SpeechDetector([this._options = const SpeechDetectorOptions()]);

  SpeechDetectorOptions _options;

  SpeechDetectorOptions get options => _options;

  /// Updates thresholds when the audio route changes (speaker vs headset) without resetting the noise floor.
  void updateOptions(SpeechDetectorOptions next) {
    _options = next;
  }

  _Phase _phase = _Phase.idle;
  final List<Int16List> _preRoll = [];
  final List<double> _energies = [];
  int _energyIndex = 0;
  int _onsetCount = 0;
  int _speechFrames = 0;
  int _silentFrames = 0;
  int _echoHoldLeft = 0;
  double _lastDb = _silentDbfs;

  bool get speaking => _phase != _Phase.idle;

  /// The last frame's loudness.
  double get levelDb => _lastDb;

  double get noiseFloorDb {
    if (_energies.isEmpty) return _silentDbfs;
    return _energies.reduce(math.min);
  }

  void _remember(double db) {
    final size = options.floorWindowFrames;
    if (_energies.length < size) {
      _energies.add(db);
    } else {
      _energies[_energyIndex] = db;
    }
    _energyIndex = (_energyIndex + 1) % size;
  }

  void _keepPreRoll(Int16List frame) {
    _preRoll.add(frame);
    if (_preRoll.length > options.preRollFrames) _preRoll.removeAt(0);
  }

  /// One 20 ms frame of 16 kHz audio. [assistantSpeaking] raises the bar for starting to speak, so the assistant's
  /// voice from the speaker does not count as the user interrupting it.
  DetectorStep push(Int16List frame, {bool assistantSpeaking = false}) {
    final o = _options;
    final db = frameDbfs(frame);
    _lastDb = db;
    // The floor is judged on what came before this frame, so a loud first frame of speech cannot raise it.
    final floor = _energies.isNotEmpty ? noiseFloorDb : db;
    _remember(db);
    if (assistantSpeaking) {
      _echoHoldLeft = o.echoHoldFrames;
    } else if (_echoHoldLeft > 0) {
      _echoHoldLeft -= 1;
    }
    final guardEcho = assistantSpeaking || _echoHoldLeft > 0;
    final onset = math.max(floor + o.onsetDb, o.minSpeechDbfs);
    final bargeIn = math.max(floor + o.playbackOnsetDb, o.minBargeInDbfs);
    final offset = math.max(floor + o.offsetDb, o.minSpeechDbfs);

    if (_phase == _Phase.idle) {
      _keepPreRoll(frame);
      final threshold = guardEcho ? bargeIn : onset;
      final needed = guardEcho ? o.playbackOnsetFrames : o.onsetFrames;
      _onsetCount = db >= threshold ? _onsetCount + 1 : 0;
      if (_onsetCount >= needed) {
        _phase = _Phase.speech;
        _speechFrames = _onsetCount;
        _onsetCount = 0;
        final send = List<Int16List>.of(_preRoll);
        _preRoll.clear();
        return DetectorStep(send: send, speechStart: true);
      }
      return const DetectorStep();
    }

    if (_phase == _Phase.speech) {
      _speechFrames += 1;
      if (db < offset) {
        _phase = _Phase.pause;
        _silentFrames = 1;
      }
      return DetectorStep(send: [frame]);
    }

    // A pause inside the utterance: speech again, or long enough to call it finished.
    if (db >= onset) {
      _phase = _Phase.speech;
      _speechFrames += 1;
      return DetectorStep(send: [frame]);
    }
    _silentFrames += 1;
    final send = _silentFrames <= o.tailFrames ? [frame] : const <Int16List>[];
    final hangover = _speechFrames < o.shortUtteranceFrames
        ? o.shortHangoverFrames
        : o.longHangoverFrames;
    if (_silentFrames >= hangover) {
      _phase = _Phase.idle;
      _speechFrames = 0;
      _silentFrames = 0;
      return DetectorStep(send: send, speechEnd: true);
    }
    return DetectorStep(send: send);
  }

  /// Ends an utterance at once (the microphone was muted); true when the server must be told the user stopped.
  bool flush() {
    final wasSpeaking = _phase != _Phase.idle;
    _phase = _Phase.idle;
    _speechFrames = 0;
    _silentFrames = 0;
    _onsetCount = 0;
    _echoHoldLeft = 0;
    _preRoll.clear();
    return wasSpeaking;
  }
}
