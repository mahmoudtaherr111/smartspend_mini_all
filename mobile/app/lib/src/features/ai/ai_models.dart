/// Models for AI Center, chat, reports, and voice calls (AI-01..AI-11).
library;

import 'package:smartspend_api/smartspend_api.dart';

import 'agent_blocks.dart';

/// Represents a single chat message (AI-01).
final class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.role,
    required this.content,
    required this.createdAt,
    this.actionDraft,
    this.clarification,
    this.isPending = false,
    this.agent,
    this.status,
  });

  factory ChatMessage.fromJson(Map<String, Object?> json) {
    AiActionDraft? draft;
    AiClarification? clarification;

    final toolResults = json['toolResults'] as Map<String, Object?>?;
    final structured =
        (toolResults?['structured'] as Map<String, Object?>?) ??
        (json['structured'] as Map<String, Object?>?);

    if (structured != null) {
      final actionData = chatActionData(structured);
      if (actionData != null) {
        draft = AiActionDraft.fromJson(actionData);
      }
      final clarificationData =
          structured['clarification'] as Map<String, Object?>?;
      if (clarificationData != null) {
        clarification = AiClarification.fromJson(clarificationData);
      }
    }

    final createdAtRaw = json['createdAt'] as String?;
    final createdAt = createdAtRaw != null
        ? DateTime.tryParse(createdAtRaw) ?? DateTime.now()
        : DateTime.now();

    return ChatMessage(
      id: (json['id'] as num?)?.toInt() ?? 0,
      role: (json['role'] as String?) ?? 'assistant',
      content: (json['content'] as String?) ?? '',
      createdAt: createdAt,
      actionDraft: draft,
      clarification: clarification,
      isPending: json['isPending'] == true,
      agent: AgentPayload.fromJson(json['agent']),
    );
  }

  final int id;
  final String role; // 'user' | 'assistant'
  final String content;
  final DateTime createdAt;
  final AiActionDraft? actionDraft;
  final AiClarification? clarification;
  final bool isPending;

  /// The new assistant's cards, receipts, tables, charts and suggested replies (decision 0077).
  final AgentPayload? agent;

  /// While an answer streams: what the assistant is doing (`looking_up`, `analyzing`, `saving`…).
  final String? status;

  ChatMessage copyWith({
    int? id,
    String? role,
    String? content,
    DateTime? createdAt,
    AiActionDraft? actionDraft,
    AiClarification? clarification,
    bool? isPending,
    AgentPayload? agent,
    String? status,
    bool clearStatus = false,
  }) {
    return ChatMessage(
      id: id ?? this.id,
      role: role ?? this.role,
      content: content ?? this.content,
      createdAt: createdAt ?? this.createdAt,
      actionDraft: actionDraft ?? this.actionDraft,
      clarification: clarification ?? this.clarification,
      isPending: isPending ?? this.isPending,
      agent: agent ?? this.agent,
      status: clearStatus ? null : (status ?? this.status),
    );
  }
}

Map<String, Object?>? chatActionData(Map<String, Object?> structured) {
  final actions = structured['actions'] as List?;
  final action =
      structured['action'] ??
      (actions == null || actions.isEmpty ? null : actions.first);
  if (action is Map<String, Object?>) return action;
  final artifacts = structured['artifacts'];
  if (artifacts is List<Object?>) {
    for (final artifact in artifacts.whereType<Map<String, Object?>>()) {
      final payload = artifact['payload'];
      if (artifact['type'] == 'action_confirmation' &&
          payload is Map<String, Object?>) {
        return payload;
      }
    }
  }
  return null;
}

/// An action draft proposed by the AI requiring user confirmation (AI-02).
final class AiActionDraft {
  const AiActionDraft({
    required this.id,
    required this.actionName,
    required this.actionId,
    required this.summary,
    this.amounts = const [],
    this.date,
    this.status = 'pending',
    this.isHighRisk = false,
    this.confirmationPhrase,
    this.expiresAt,
  });

  factory AiActionDraft.fromJson(Map<String, Object?> json) {
    final rawAmounts = json['amounts'] as List<Object?>? ?? const [];
    final amounts = <double>[
      for (final a in rawAmounts)
        if (a is num) a.toDouble(),
    ];

    final actionName =
        (json['actionName'] as String?) ??
        (json['name'] as String?) ??
        (json['action'] as String?) ??
        'record.expense';
    final isHighRisk =
        json['isHighRisk'] == true ||
        actionName == 'goal.stop' ||
        actionName == 'action.undo' ||
        json['risk'] == 'high';

    String? phrase = json['confirmationPhrase'] as String?;
    if (isHighRisk && (phrase == null || phrase.isEmpty)) {
      if (actionName == 'goal.stop') {
        phrase = 'أوقف الهدف';
      } else if (actionName == 'action.undo') {
        phrase = 'تراجع عن العملية';
      } else {
        phrase = 'أكد العملية'; // The phrase the server compares; it is not translated.
      }
    }

    DateTime? expiresAt;
    final expiresRaw = json['expiresAt'] as String?;
    if (expiresRaw != null) {
      expiresAt = DateTime.tryParse(expiresRaw);
    }
    final actionId =
        int.tryParse((json['actionId'] ?? json['id']).toString()) ?? 0;
    final status = json['status'] as String?;

    return AiActionDraft(
      id:
          (json['id'] as String?) ??
          (json['actionId'] != null ? 'act_${json['actionId']}' : 'act_0'),
      actionName: actionName,
      actionId: actionId,
      summary:
          (json['summary'] as String?) ??
          (json['title'] as String?) ??
          'إجراء مقترح',
      amounts: amounts,
      date: json['date'] as String?,
      status: status == 'executed' ? 'confirmed' : status ?? 'pending',
      isHighRisk: isHighRisk,
      confirmationPhrase: phrase,
      expiresAt: expiresAt,
    );
  }

  final String id;
  final String actionName;
  final int actionId;
  final String summary;
  final List<double> amounts;
  final String? date;
  final String status; // 'pending' | 'confirmed' | 'cancelled' | 'expired'
  final bool isHighRisk;
  final String? confirmationPhrase;
  final DateTime? expiresAt;

  bool get isExpired {
    if (status == 'expired') return true;
    if (expiresAt != null && DateTime.now().isAfter(expiresAt!)) return true;
    return false;
  }

  AiActionDraft copyWith({
    String? id,
    String? actionName,
    int? actionId,
    String? summary,
    List<double>? amounts,
    String? date,
    String? status,
    bool? isHighRisk,
    String? confirmationPhrase,
    DateTime? expiresAt,
  }) {
    return AiActionDraft(
      id: id ?? this.id,
      actionName: actionName ?? this.actionName,
      actionId: actionId ?? this.actionId,
      summary: summary ?? this.summary,
      amounts: amounts ?? this.amounts,
      date: date ?? this.date,
      status: status ?? this.status,
      isHighRisk: isHighRisk ?? this.isHighRisk,
      confirmationPhrase: confirmationPhrase ?? this.confirmationPhrase,
      expiresAt: expiresAt ?? this.expiresAt,
    );
  }
}

/// Clarification question when user request has ambiguous details.
final class AiClarification {
  const AiClarification({
    required this.question,
    this.replies = const [],
    this.missing = const [],
  });

  factory AiClarification.fromJson(Map<String, Object?> json) {
    final rawReplies = json['replies'] as List<Object?>? ?? const [];
    final rawMissing = json['missing'] as List<Object?>? ?? const [];
    return AiClarification(
      question: (json['question'] as String?) ?? '',
      replies: [
        for (final r in rawReplies)
          if (r is String) r,
      ],
      missing: [
        for (final m in rawMissing)
          if (m is String) m,
      ],
    );
  }

  final String question;
  final List<String> replies;
  final List<String> missing;
}

/// A question the server suggests before the first word (AI-04, `contracts/chat-starters.ts`). [label] is what the
/// person reads and [prompt] what the assistant is asked, both in the app's language.
final class QuickQuestion {
  const QuickQuestion({required this.label, required this.prompt, this.icon});

  static QuickQuestion? fromJson(Object? json) => switch (json) {
    {'label': final String label} when label.trim().isNotEmpty => QuickQuestion(
      label: label,
      prompt: switch (json['prompt']) {
        final String prompt when prompt.trim().isNotEmpty => prompt,
        _ => label,
      },
      icon: switch (json['icon']) {
        final String icon => icon,
        _ => null,
      },
    ),
    _ => null,
  };

  final String label;
  final String prompt;

  /// The server's name for the mark beside the question.
  final String? icon;
}

/// A conversation thread (AI-03).
final class ChatConversation {
  const ChatConversation({
    required this.id,
    required this.title,
    this.messageCount = 0,
    this.lastMessageAt,
    this.isWhatsApp = false,
  });

  factory ChatConversation.fromJson(Map<String, Object?> json) {
    DateTime? lastMsg;
    final rawDate = json['lastMessageAt'] as String?;
    if (rawDate != null) {
      lastMsg = DateTime.tryParse(rawDate);
    }
    return ChatConversation(
      id: (json['id'] as num?)?.toInt() ?? 0,
      title: (json['title'] as String?) ?? '',
      messageCount: (json['messageCount'] as num?)?.toInt() ?? 0,
      lastMessageAt: lastMsg,
      isWhatsApp: json['channel'] == 'whatsapp',
    );
  }

  final int id;
  final String title;
  final int messageCount;
  final DateTime? lastMessageAt;

  /// The account's WhatsApp conversation with the assistant (decision 0078).
  final bool isWhatsApp;
}

/// A piece of long-term memory about the user (AI-05).
final class AiMemory {
  const AiMemory({
    required this.id,
    required this.text,
    this.category = 'fact',
    this.createdAt,
  });

  factory AiMemory.fromJson(Map<String, Object?> json) {
    DateTime? createdAt;
    final rawDate = json['createdAt'] as String?;
    if (rawDate != null) {
      createdAt = DateTime.tryParse(rawDate);
    }
    return AiMemory(
      id: (json['id'] as num?)?.toInt() ?? 0,
      text:
          (json['content'] as String?) ??
          (json['memoryText'] as String?) ??
          (json['text'] as String?) ??
          (json['fact'] as String?) ??
          '',
      category: (json['category'] as String?) ?? 'fact',
      createdAt: createdAt,
    );
  }

  final int id;
  final String text;
  final String category;
  final DateTime? createdAt;
}

/// Monthly insights report result (AI-06).
final class MonthlyInsights {
  const MonthlyInsights({
    required this.month,
    required this.responseText,
    this.alerts = const [],
    this.personalityFlag = 'balanced',
    this.hasLowData = false,
    this.dataTable = const [],
    this.cached = false,
    this.persisted = true,
    this.isPreCloseDraft = false,
    this.totals,
    this.writtenDay,
    this.changedSinceWritten = false,
  });

  factory MonthlyInsights.fromJson(
    Map<String, Object?> json, {
    required String month,
    bool persisted = true,
    bool isPreCloseDraft = false,
  }) {
    final alertsRaw = json['alerts'] as List<Object?>? ?? const [];
    final alerts = <String>[
      for (final a in alertsRaw)
        if (a is String) a,
    ];

    final tableRaw = json['data_table'] as List<Object?>? ?? const [];
    final dataTable = <Map<String, Object?>>[
      for (final t in tableRaw)
        if (t is Map<String, Object?>) t,
    ];

    final text = (json['response_text'] as String?) ?? '';
    final hasLowData =
        text.contains('مفيش مصاريف مسجلة') ||
        text.contains('لسه مسجلتش') ||
        text.contains('بيانات غير كافية');

    final rawFigures = optionalObject(json, 'figures', type: 'MonthlyInsights');
    final written = json['written'];
    return MonthlyInsights(
      month: month,
      responseText: text,
      alerts: alerts,
      personalityFlag: (json['personality_flag'] as String?) ?? 'balanced',
      hasLowData: hasLowData,
      dataTable: dataTable,
      cached: json['cached'] == true,
      persisted: persisted,
      isPreCloseDraft: isPreCloseDraft,
      totals: rawFigures != null ? MonthTotals.fromJson(rawFigures) : null,
      writtenDay: written is Map<String, Object?>
          ? written['day'] as String?
          : null,
      changedSinceWritten:
          written is Map<String, Object?> && written['changed'] == true,
    );
  }

  final String month;
  final String responseText;
  final List<String> alerts;
  final String personalityFlag;
  final bool hasLowData;
  final List<Map<String, Object?>> dataTable;
  final bool cached;

  /// False for unpersisted fallback or replaced reports returned directly by `generateMonthlyInsights`.
  final bool persisted;

  /// True when a closed month's cached report was written before the cycle ended, so a final report is free.
  final bool isPreCloseDraft;

  /// The month's figures from the ledger now, whenever the text was written.
  final MonthTotals? totals;

  /// The Cairo day the text was written on («2026-12-12»).
  final String? writtenDay;

  /// The ledger changed after the text was written, so a figure inside it may be older than [totals].
  final bool changedSinceWritten;
}

/// One month's totals in a comparison (`ai.compareMonths`, `data.month1` / `data.month2`).
final class MonthTotals {
  const MonthTotals({
    required this.expense,
    required this.income,
    required this.net,
    required this.count,
  });

  factory MonthTotals.fromDto(MonthTotalsDto dto) => MonthTotals(
    expense: dto.totalExpense,
    income: dto.totalIncome,
    net: dto.netFlow,
    count: dto.transactionCount,
  );

  factory MonthTotals.fromJson(Map<String, Object?> json) =>
      MonthTotals.fromDto(MonthTotalsDto.fromJson(json));

  final num expense;
  final num income;
  final num net;
  final int count;
}

/// Month-over-month comparison (AI-07): the server's figures for both months, computed from the ledger without a
/// model, and its written comparison as a fallback when the figures are missing.
final class MonthComparison {
  const MonthComparison({
    required this.firstMonth,
    required this.secondMonth,
    this.first,
    this.second,
    this.responseText = '',
  });

  factory MonthComparison.fromDto(
    CompareMonthsDto dto, {
    required String firstMonth,
    required String secondMonth,
  }) => MonthComparison(
    firstMonth: firstMonth,
    secondMonth: secondMonth,
    first: MonthTotals.fromDto(dto.data.month1),
    second: MonthTotals.fromDto(dto.data.month2),
    responseText: dto.comparison,
  );

  factory MonthComparison.fromJson(
    Map<String, Object?> json, {
    required String firstMonth,
    required String secondMonth,
  }) => MonthComparison.fromDto(
    CompareMonthsDto.fromJson(json),
    firstMonth: firstMonth,
    secondMonth: secondMonth,
  );

  final String firstMonth;
  final String secondMonth;
  final MonthTotals? first;
  final MonthTotals? second;
  final String responseText;

  bool get hasFigures => first != null && second != null;
}
