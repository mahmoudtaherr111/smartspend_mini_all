import 'dart:math' as math;
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/features/ai/voice/speech_detector.dart';

/// A 20 ms frame whose loudness is [db] dBFS (a square-ish wave of that RMS).
Int16List frame(double db) {
  final amplitude = (math.pow(10, db / 20) * 32768).round().clamp(0, 32767);
  final samples = Int16List(speechFrameSamples);
  for (var i = 0; i < samples.length; i++) {
    samples[i] = i.isEven ? amplitude : -amplitude;
  }
  return samples;
}

const quiet = -70.0;
const voice = -25.0;

/// Pushes [count] frames of [db] and returns every step.
List<DetectorStep> run(
  SpeechDetector detector,
  double db,
  int count, {
  bool assistantSpeaking = false,
}) => [
  for (var i = 0; i < count; i++)
    detector.push(frame(db), assistantSpeaking: assistantSpeaking),
];

void main() {
  test('loudness is measured in dBFS', () {
    expect(frameDbfs(frame(-20)), closeTo(-20, 0.2));
    expect(frameDbfs(Int16List(speechFrameSamples)), -96);
    expect(frameDbfs(Int16List(0)), -96);
  });

  test('silence sends nothing', () {
    final detector = SpeechDetector();
    final steps = run(detector, quiet, 100);
    expect(
      steps.every((s) => s.send.isEmpty && !s.speechStart && !s.speechEnd),
      isTrue,
    );
    expect(detector.speaking, isFalse);
  });

  test(
    'speech starts after three loud frames and brings the 300 ms before it',
    () {
      final detector = SpeechDetector();
      run(detector, quiet, 40);
      final steps = run(detector, voice, 3);
      expect(steps[0].speechStart, isFalse);
      expect(steps[1].speechStart, isFalse);
      expect(steps[2].speechStart, isTrue);
      // 15 frames of pre-roll are the last three loud ones and the quiet ones before them: 300 ms in all.
      expect(steps[2].send, hasLength(15));
      expect(detector.speaking, isTrue);
    },
  );

  test('while speaking every frame is sent', () {
    final detector = SpeechDetector();
    run(detector, quiet, 40);
    run(detector, voice, 3);
    final steps = run(detector, voice, 10);
    expect(steps.every((s) => s.send.length == 1), isTrue);
  });

  test('a short answer ends 460 ms after it stops, with 200 ms of the silence sent', () {
    final detector = SpeechDetector();
    run(detector, quiet, 40);
    run(detector, voice, 10); // 200 ms: a short utterance
    final steps = run(detector, quiet, 30);
    final sentSilence = steps.where((s) => s.send.isNotEmpty).length;
    expect(
      sentSilence,
      10,
      reason: 'only the first 200 ms of a pause go to the server',
    );
    final endAt = steps.indexWhere((s) => s.speechEnd);
    expect(endAt + 1, 23, reason: '23 frames of 20 ms');
    expect(detector.speaking, isFalse);
  });

  test('a long sentence waits 700 ms before it is called finished', () {
    final detector = SpeechDetector();
    run(detector, quiet, 40);
    run(detector, voice, 80); // 1.6 s
    final steps = run(detector, quiet, 40);
    expect(steps.indexWhere((s) => s.speechEnd) + 1, 35);
  });

  test('a pause inside a sentence does not end it', () {
    final detector = SpeechDetector();
    run(detector, quiet, 40);
    run(detector, voice, 80);
    final pause = run(detector, quiet, 20);
    expect(pause.any((s) => s.speechEnd), isFalse);
    final resumed = run(detector, voice, 5);
    expect(resumed.every((s) => s.send.length == 1 && !s.speechStart), isTrue);
    expect(detector.speaking, isTrue);
  });

  test('the assistant\'s own voice at the speaker does not interrupt it', () {
    final detector = SpeechDetector();
    run(detector, quiet, 40);
    // Leaking out of the speaker: louder than room noise, quieter than a person speaking over it.
    final steps = run(detector, -40, 20, assistantSpeaking: true);
    expect(steps.any((s) => s.speechStart), isFalse);
  });

  test('a loud voice held for 100 ms interrupts the assistant', () {
    final detector = SpeechDetector();
    run(detector, quiet, 40);
    final steps = run(detector, voice, 5, assistantSpeaking: true);
    expect(steps.map((s) => s.speechStart), [false, false, false, false, true]);
  });

  test('a phone without echo cancellation asks for a louder and longer interruption', () {
    final strict = SpeechDetector(
      const SpeechDetectorOptions.withoutEchoCancellation(),
    );
    run(strict, quiet, 40);
    expect(
      run(strict, -33, 20, assistantSpeaking: true).any((s) => s.speechStart),
      isFalse,
    );
    expect(
      run(strict, voice, 8, assistantSpeaking: true).last.speechStart,
      isTrue,
    );
  });

  test('the noise floor follows a noisy room, so a fan is not speech', () {
    final detector = SpeechDetector();
    run(detector, -50, 160);
    expect(detector.noiseFloorDb, closeTo(-50, 0.5));
    expect(run(detector, -48, 30).any((s) => s.speechStart), isFalse);
    expect(run(detector, -30, 3).last.speechStart, isTrue);
  });

  test(
    'flush ends an utterance at once and says whether the server must be told',
    () {
      final detector = SpeechDetector();
      run(detector, quiet, 40);
      expect(detector.flush(), isFalse);
      run(detector, voice, 5);
      expect(detector.flush(), isTrue);
      expect(detector.speaking, isFalse);
    },
  );

  test(
    'keeps echo protection briefly after playback drains so speaker tail does not trigger speech',
    () {
      final detector = SpeechDetector(const SpeechDetectorOptions.speaker());
      run(detector, quiet, 40);
      run(detector, -35, 10, assistantSpeaking: true);
      // Playback just drained: echo tail at -34 dBFS stays blocked during the 400 ms cooldown.
      final tail = run(detector, -34, 15, assistantSpeaking: false);
      expect(tail.any((s) => s.speechStart), isFalse);
      // After the cooldown passes, normal speech at -34 dBFS starts after 3 frames.
      run(detector, quiet, 10, assistantSpeaking: false);
      final speech = run(detector, -34, 3, assistantSpeaking: false);
      expect(speech.last.speechStart, isTrue);
    },
  );

  test(
    'speaker route asks for a louder, longer barge-in and updateOptions keeps the noise floor',
    () {
      final detector = SpeechDetector(const SpeechDetectorOptions.speaker());
      run(detector, -55, 40);
      // Echo leakage at -33 dBFS is ignored on loudspeaker.
      final leaked = run(detector, -33, 15, assistantSpeaking: true);
      expect(leaked.any((s) => s.speechStart), isFalse);
      // Clear human barge-in at -25 dBFS starts on frame 7 (140 ms).
      final barge = run(detector, voice, 7, assistantSpeaking: true);
      expect(barge.last.speechStart, isTrue);
      detector.flush();
      detector.updateOptions(const SpeechDetectorOptions());
      expect(detector.noiseFloorDb, closeTo(-55, 0.5));
    },
  );
}
