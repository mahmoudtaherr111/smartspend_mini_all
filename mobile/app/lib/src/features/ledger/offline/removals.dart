import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';

import '../../auth/session_controller.dart';
import '../ledger_providers.dart';
import 'ledger_store.dart';
import 'outbox.dart';

/// What the person removed: hidden from every list from that moment on.
final removalQueueProvider = NotifierProvider<RemovalQueue, Set<Removal>>(
  RemovalQueue.new,
);

/// Entry ids that no list shows: the person deleted them.
final hiddenEntryIdsProvider = Provider<Set<int>>(
  (ref) => _idsOf(ref.watch(removalQueueProvider), RemovalKind.entry),
);

/// Questions that no list shows: the person dismissed them.
final hiddenClarificationIdsProvider = Provider<Set<int>>(
  (ref) => _idsOf(ref.watch(removalQueueProvider), RemovalKind.question),
);

Set<int> _idsOf(Set<Removal> removals, RemovalKind kind) => {
  for (final removal in removals)
    if (removal.kind == kind) removal.id,
};

/// One removal as the notice that offers to undo it follows it.
final class RemovalTicket {
  final _undoOver = Completer<void>();
  final _outcome = Completer<bool>();

  /// Completes when it can no longer be undone.
  Future<void> get undoOver => _undoOver.future;

  /// True once the server did it, false when the server refused and the row is back.
  Future<bool> get outcome => _outcome.future;
}

/// Every deletion the person can undo goes through here, whatever screen it came from.
///
/// The removal is written to the phone's file at once, so closing the app, leaving the screen or losing the network
/// never loses it. The server hears of it when the time to undo ends: after a few seconds, when the notice closes, or
/// when the app goes to the background. Without a network it waits and is sent when the network returns, the app
/// comes back or starts, or the next retry fires. An undo before that takes it out of the file again. Only a removal
/// the server refuses brings the row back.
class RemovalQueue extends Notifier<Set<Removal>> {
  final _undoable = <Removal, ({Timer timer, RemovalTicket ticket})>{};
  final _tickets = <Removal, RemovalTicket>{};
  Future<void>? _sending;
  bool _again = false;
  Timer? _retry;
  int _failures = 0;

  @override
  Set<Removal> build() {
    final lifecycle = AppLifecycleListener(
      onHide: () => unawaited(sendNow()),
      onResume: () => unawaited(flush()),
    );
    ref.onDispose(() {
      lifecycle.dispose();
      _retry?.cancel();
      for (final (:timer, ticket: _) in _undoable.values) {
        timer.cancel();
      }
    });
    ref.listen(sessionProvider, (_, session) {
      if (session is SignedIn) unawaited(_resume());
    });
    ref.listen(connectivityProvider, (_, connected) {
      if (connected.value == true) unawaited(flush());
    });
    unawaited(Future.microtask(_resume));
    return const {};
  }

  /// Hides what an earlier start of the app left unsent, and sends it.
  Future<void> _resume() async {
    if (!ref.mounted) return;
    final stored = await _own();
    if (!ref.mounted || stored.isEmpty) return;
    state = {...state, ...stored};
    await flush();
  }

  /// The removals in the phone's file, when they are the signed-in person's.
  Future<List<Removal>> _own() async {
    final session = ref.read(sessionProvider);
    if (session is! SignedIn) return const [];
    final ledger = await ref.read(localLedgerProvider).snapshot();
    final user = session.user;
    if (user != null &&
        ledger.accountKey != null &&
        ledger.accountKey != accountKeyOf(user)) {
      return const [];
    }
    return ledger.removals;
  }

  /// Removes [removal] now, with [undoFor] to change one's mind.
  RemovalTicket add(Removal removal, {required Duration undoFor}) {
    final earlier = _undoable[removal];
    if (earlier != null) return earlier.ticket;
    final ticket = _tickets[removal] = RemovalTicket();
    _undoable[removal] = (
      timer: Timer(undoFor, () => endUndo(removal)),
      ticket: ticket,
    );
    state = {...state, removal};
    unawaited(_store((removals) => {...removals, removal}));
    return ticket;
  }

  /// Takes [removal] back while its time to undo lasts; the server never heard of it.
  void undo(Removal removal) {
    final undoable = _undoable.remove(removal);
    if (undoable == null) return;
    undoable.timer.cancel();
    _tickets.remove(removal);
    _show(removal);
    unawaited(_store((removals) => removals.difference({removal})));
  }

  /// The time to undo [removal] is over: the server hears of it now.
  void endUndo(Removal removal) {
    if (_closeUndo(removal)) unawaited(flush());
  }

  bool _closeUndo(Removal removal) {
    final undoable = _undoable.remove(removal);
    if (undoable == null) return false;
    undoable.timer.cancel();
    undoable.ticket._undoOver.complete();
    return true;
  }

  /// Ends every undo and sends everything: the app is going to the background, or the person is signing out.
  Future<void> sendNow() {
    _undoable.keys.toList().forEach(_closeUndo);
    return flush();
  }

  /// Sends everything, then says how many removals the server still has not heard of: without a network they would be
  /// lost by signing out.
  Future<int> unsent() async {
    try {
      await sendNow().timeout(const Duration(seconds: 5));
    } on TimeoutException {
      // Too slow to wait for: what is still in the file counts as unsent.
    }
    return ref.mounted ? (await _own()).length : 0;
  }

  /// Sends the removals whose time to undo is over, oldest first. A call while a send is in progress waits for it.
  Future<void> flush() {
    _again = true;
    return _sending ??= _sendAll().whenComplete(() => _sending = null);
  }

  Future<void> _sendAll() async {
    // A removal that becomes due while the last one is being sent goes out in the next round.
    while (_again && ref.mounted) {
      _again = false;
      await _drain();
    }
  }

  Future<void> _drain() async {
    final api = ref.read(ledgerApiProvider);
    final refused = <Removal>{};
    final sent = <Removal>{};
    final waiting = <Removal>{};
    var offline = false;
    while (ref.mounted) {
      final next = (await _own())
          .where(
            (removal) =>
                !_undoable.containsKey(removal) && !waiting.contains(removal),
          )
          .firstOrNull;
      if (next == null || !ref.mounted) break;
      try {
        await switch (next.kind) {
          RemovalKind.entry => api.delete(next.id),
          RemovalKind.question => api.dismissClarification(next.id),
        };
        sent.add(next);
      } on ApiNetworkException {
        offline = true;
        waiting.add(next);
        break;
      } on ApiException catch (error) {
        if (error.code == 'NOT_FOUND') {
          // Gone already: a repeated send after a lost answer, or removed on another phone.
          sent.add(next);
        } else if (error.httpStatus == 500) {
          // The server failed on this one: it waits for the next retry, and the ones after it still go.
          waiting.add(next);
          continue;
        } else if (error.httpStatus > 500 ||
            error.httpStatus == 401 ||
            error.httpStatus == 429) {
          // The server is not answering this phone now, whatever the removal.
          waiting.add(next);
          break;
        } else {
          refused.add(next);
        }
      }
      if (!ref.mounted) return;
      if (next.kind == RemovalKind.entry && sent.contains(next)) {
        ref.read(deletedEntryIdsProvider.notifier).add(next.id);
      }
      await _store((removals) => removals.difference({next}));
    }
    if (!ref.mounted) return;
    if (sent.isNotEmpty) {
      _failures = 0;
      ref.read(networkStatusProvider.notifier).reached();
    }
    if (waiting.isNotEmpty) _tryLater(offline: offline);
    if (sent.isEmpty && refused.isEmpty) return;
    refused.forEach(_show);
    if ([...sent, ...refused].any((r) => r.kind == RemovalKind.entry)) {
      invalidateLedgerContainer(ref.container, pagedLists: false);
    } else {
      ref.invalidate(pendingClarificationsProvider);
    }
    for (final removal in sent) {
      _tickets.remove(removal)?._outcome.complete(true);
    }
    for (final removal in refused) {
      _tickets.remove(removal)?._outcome.complete(false);
    }
  }

  void _show(Removal removal) => state = state.difference({removal});

  void _tryLater({bool offline = false}) {
    if (offline) ref.read(networkStatusProvider.notifier).unreachable();
    final delays = ref.read(outboxRetryDelaysProvider);
    if (delays.isEmpty) return;
    _retry?.cancel();
    _retry = Timer(
      delays[_failures.clamp(0, delays.length - 1)],
      () => unawaited(flush()),
    );
    _failures++;
  }

  Future<void> _store(Set<Removal> Function(Set<Removal> removals) change) =>
      ref
          .read(localLedgerProvider)
          .update(
            (stored) => stored.copyWith(
              removals: [
                ...change({...stored.removals}),
              ],
            ),
          );
}
