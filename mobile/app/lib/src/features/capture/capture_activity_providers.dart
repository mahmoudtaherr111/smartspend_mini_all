import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';
import '../auth/session_controller.dart';
import 'capture_activity_api.dart';
import 'capture_controller.dart';

final captureActivityApiProvider = Provider<CaptureActivityApi>((ref) {
  ref.watch(sessionProvider);
  return CaptureActivityApi(ref.watch(trpcClientProvider));
});

/// The newest bank messages of an account that has them on; `CaptureActivityWatcher` says when to ask again.
final captureActivityProvider =
    FutureProvider.autoDispose<List<CaptureActivityItem>>((ref) async {
      if (ref.watch(sessionProvider) is! SignedIn) return const [];
      final status = await ref.watch(captureServerStatusProvider.future);
      if (!ref.mounted ||
          !status.automatic ||
          !status.enabled ||
          !status.consented) {
        return const [];
      }
      return ref.watch(captureActivityApiProvider).activity();
    });

/// Whether what was recorded from bank messages changed since an earlier answer. The first answer is no change: the
/// ledger is loaded beside it.
bool recordedSince(
  List<CaptureActivityItem>? before,
  List<CaptureActivityItem> now,
) {
  String recorded(List<CaptureActivityItem> items) => [
    for (final item in items)
      if (item.state == 'recorded') item.key,
  ].join('|');
  return before != null && recorded(before) != recorded(now);
}
