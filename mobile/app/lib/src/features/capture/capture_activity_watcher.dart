import 'dart:async';
import 'dart:math' show pow;

import 'package:clock/clock.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';
import 'capture_activity_providers.dart';

/// Keeps the list of bank messages current while [child] is on the screen, and asks nothing while it is not: another
/// tab or page is open, or the app is behind. It looks at the phone every few seconds, which costs no network, and asks
/// the server when the phone caught a message, again while one is being read, and otherwise every [quiet] for what
/// another phone sent.
class CaptureActivityWatcher extends ConsumerStatefulWidget {
  const CaptureActivityWatcher({super.key, required this.child});

  final Widget child;

  static const look = Duration(seconds: 15);
  static const quiet = Duration(minutes: 5);

  /// How soon the server is asked again about a message it is reading; twice as long each time.
  static const reading = Duration(seconds: 20);

  @override
  ConsumerState<CaptureActivityWatcher> createState() =>
      _CaptureActivityWatcherState();
}

class _CaptureActivityWatcherState
    extends ConsumerState<CaptureActivityWatcher> {
  late final AppLifecycleListener _lifecycle;
  Timer? _timer;
  bool _shown = false;
  bool _inFront = true;
  bool _looking = false;

  /// The list is loaded as the page opens.
  late DateTime _askedAt;

  /// The last message this phone caught that was asked for, and the keys listed before it while it does not show yet.
  DateTime? _caught;
  Set<String>? _before;
  int _asks = 0;
  static const _mostAsks = 4;

  @override
  void initState() {
    super.initState();
    _askedAt = clock.now();
    _lifecycle = AppLifecycleListener(
      onShow: () => _change(inFront: true),
      onResume: () => _change(inFront: true),
      onHide: () => _change(inFront: false),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // A tab behind another and a page under another both stop their tickers.
    _change(
      shown:
          TickerMode.valuesOf(context).enabled &&
          (ModalRoute.of(context)?.isCurrent ?? true),
    );
  }

  @override
  void dispose() {
    _timer?.cancel();
    _lifecycle.dispose();
    super.dispose();
  }

  void _change({bool? shown, bool? inFront}) {
    final before = _shown && _inFront;
    _shown = shown ?? _shown;
    _inFront = inFront ?? _inFront;
    final now = _shown && _inFront;
    if (before == now) return;
    _timer?.cancel();
    _timer = null;
    if (!now) return;
    _timer = Timer.periodic(
      CaptureActivityWatcher.look,
      (_) => unawaited(_look()),
    );
    unawaited(_look());
  }

  /// When this phone last caught a message, by the notification listener or an iPhone shortcut.
  Future<DateTime?> _lastCaught() async {
    try {
      final at = (await ref.read(bankCaptureProvider).status()).lastCaptureAt;
      return at == null ? null : DateTime.fromMillisecondsSinceEpoch(at);
    } on Object {
      return null;
    }
  }

  Future<void> _look() async {
    if (_looking) return;
    _looking = true;
    try {
      final caught = await _lastCaught();
      if (!mounted || !_shown || !_inFront) return;
      final items = ref.read(captureActivityProvider).value ?? const [];
      final keys = {for (final item in items) item.key};
      final isNew =
          caught != null &&
          caught != _caught &&
          caught.isAfter(_askedAt.subtract(CaptureActivityWatcher.look * 4));
      if (isNew) {
        // On its way to the server: asked for until the list has something it did not have.
        _caught = caught;
        _before = keys;
        _asks = 0;
      } else if (_asks > _mostAsks || !(_before?.containsAll(keys) ?? true)) {
        _before = null;
      }
      final waiting =
          _before != null || items.any((item) => item.state == 'processing');
      if (!waiting) _asks = 0;
      final patience = waiting
          ? CaptureActivityWatcher.reading *
                pow(2, (_asks - 1).clamp(0, _mostAsks))
          : CaptureActivityWatcher.quiet;
      if (!isNew && clock.now().difference(_askedAt) < patience) return;
      if (waiting) _asks++;
      _askedAt = clock.now();
      ref.invalidate(captureActivityProvider);
    } finally {
      _looking = false;
    }
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
