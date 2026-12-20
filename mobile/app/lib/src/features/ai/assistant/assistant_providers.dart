import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../auth/session_controller.dart';
import '../ai_providers.dart';
import 'assistant_models.dart';

/// The person's assistant, Loji or Hazem (decision 0085), from `assistant.get`; [AssistantChoiceNotifier.choose]
/// saves a new choice on the server, so the call, the chat and WhatsApp all follow it.
class AssistantChoiceNotifier extends AsyncNotifier<AssistantChoice> {
  @override
  Future<AssistantChoice> build() async {
    ref.watch(sessionProvider);
    return ref.watch(aiApiProvider).getAssistant();
  }

  Future<void> choose(String persona) async {
    await ref.read(aiApiProvider).setAssistant(persona);
    final current = state.value;
    state = AsyncData(
      current?.withChosen(persona) ??
          AssistantChoice(
            personas: const [],
            chosen: persona,
            current: persona,
          ),
    );
  }

  /// After the chat switched assistants by words («عايز أكلم حازم»): the server already saved it.
  void answeredBy(String persona) {
    final current = state.value;
    if (current == null || current.current == persona) return;
    state = AsyncData(current.withChosen(persona));
  }
}

final assistantChoiceProvider =
    AsyncNotifierProvider<AssistantChoiceNotifier, AssistantChoice>(
      AssistantChoiceNotifier.new,
    );
