/// What an assistant answer shows besides its words (`contracts/agent-blocks.ts`, version 1): the call's own cards
/// (a figure, a draft, a guide, a price) and the chat's receipt, table, chart and suggested replies. A newer version or
/// an unknown kind is skipped, so an old app still shows the words.
library;

import 'voice/voice_protocol.dart';

const agentBlocksVersion = 1;

final class AgentReceiptItem {
  const AgentReceiptItem({
    required this.label,
    required this.amount,
    this.category,
  });

  final String label;
  final double amount;
  final String? category;
}

/// What the assistant just recorded, or [deleted], with an undo that works until [undoUntil].
final class AgentReceipt {
  const AgentReceipt({
    required this.title,
    required this.items,
    required this.expenseIds,
    this.undoUntil,
    this.deleted = false,
    this.undone = false,
  });

  final String title;
  final List<AgentReceiptItem> items;
  final List<int> expenseIds;
  final DateTime? undoUntil;

  /// The entry was deleted: undoing brings it back.
  final bool deleted;
  final bool undone;

  bool canUndo(DateTime now) =>
      !undone &&
      expenseIds.isNotEmpty &&
      undoUntil != null &&
      now.isBefore(undoUntil!);

  AgentReceipt asUndone() => AgentReceipt(
    title: title,
    items: items,
    expenseIds: expenseIds,
    undoUntil: undoUntil,
    deleted: deleted,
    undone: true,
  );
}

final class AgentTable {
  const AgentTable({
    required this.title,
    required this.columns,
    required this.rows,
  });

  final String title;
  final List<String> columns;
  final List<List<String>> rows;
}

final class AgentChartPoint {
  const AgentChartPoint(this.label, this.value);

  final String label;
  final double value;
}

final class AgentChart {
  const AgentChart({required this.title, required this.points, this.unit});

  final String title;
  final List<AgentChartPoint> points;
  final String? unit;
}

/// The structured part of one assistant message.
final class AgentPayload {
  const AgentPayload({
    this.cards = const [],
    this.receipts = const [],
    this.tables = const [],
    this.charts = const [],
    this.quickReplies = const [],
    this.recordedExpenseIds = const [],
    this.ledgerChanged = false,
  });

  final List<VoiceCard> cards;
  final List<AgentReceipt> receipts;
  final List<AgentTable> tables;
  final List<AgentChart> charts;
  final List<String> quickReplies;
  final List<int> recordedExpenseIds;
  final bool ledgerChanged;

  bool get isEmpty =>
      cards.isEmpty &&
      receipts.isEmpty &&
      tables.isEmpty &&
      charts.isEmpty &&
      quickReplies.isEmpty;

  /// The payload with one more block, as a streamed answer adds them.
  AgentPayload withBlock(Object? json) {
    final parsed = AgentPayload.fromBlocks([json]);
    return AgentPayload(
      cards: [...cards, ...parsed.cards],
      receipts: [...receipts, ...parsed.receipts],
      tables: [...tables, ...parsed.tables],
      charts: [...charts, ...parsed.charts],
      quickReplies: [...quickReplies, ...parsed.quickReplies],
      recordedExpenseIds: recordedExpenseIds,
      ledgerChanged: ledgerChanged,
    );
  }

  AgentPayload copyWith({
    List<VoiceCard>? cards,
    List<AgentReceipt>? receipts,
  }) => AgentPayload(
    cards: cards ?? this.cards,
    receipts: receipts ?? this.receipts,
    tables: tables,
    charts: charts,
    quickReplies: quickReplies,
    recordedExpenseIds: recordedExpenseIds,
    ledgerChanged: ledgerChanged,
  );

  /// `{version, blocks, recordedExpenseIds, ledgerChanged}`; null when absent or of a version this build cannot read.
  static AgentPayload? fromJson(Object? json) {
    if (json is! Map) return null;
    if (json['version'] != agentBlocksVersion) return null;
    final blocks = json['blocks'];
    final parsed = AgentPayload.fromBlocks(blocks is List ? blocks : const []);
    return AgentPayload(
      cards: parsed.cards,
      receipts: parsed.receipts,
      tables: parsed.tables,
      charts: parsed.charts,
      quickReplies: parsed.quickReplies,
      recordedExpenseIds: [
        for (final id
            in (json['recordedExpenseIds'] is List
                ? json['recordedExpenseIds'] as List
                : const []))
          if (id is num) id.toInt(),
      ],
      ledgerChanged: json['ledgerChanged'] == true,
    );
  }

  factory AgentPayload.fromBlocks(List<Object?> blocks) {
    final cards = <VoiceCard>[];
    final receipts = <AgentReceipt>[];
    final tables = <AgentTable>[];
    final charts = <AgentChart>[];
    final replies = <String>[];
    for (final block in blocks) {
      if (block is! Map) continue;
      switch (block['kind']) {
        case 'fact' || 'draft' || 'guide' || 'price':
          final card = parseVoiceCard(block);
          if (card != null) cards.add(card);
        case 'receipt':
          final items = [
            for (final item
                in (block['items'] is List ? block['items'] as List : const []))
              if (item is Map &&
                  item['label'] is String &&
                  item['amount'] is num)
                AgentReceiptItem(
                  label: item['label'] as String,
                  amount: (item['amount'] as num).toDouble(),
                  category: item['category'] is String
                      ? item['category'] as String
                      : null,
                ),
          ];
          receipts.add(
            AgentReceipt(
              title: block['title'] is String ? block['title'] as String : '',
              items: items,
              expenseIds: [
                for (final id
                    in (block['expenseIds'] is List
                        ? block['expenseIds'] as List
                        : const []))
                  if (id is num) id.toInt(),
              ],
              undoUntil: block['undoUntil'] is String
                  ? DateTime.tryParse(block['undoUntil'] as String)
                  : null,
              deleted: block['deleted'] == true,
              undone: block['undone'] == true,
            ),
          );
        case 'table':
          final columns = [
            for (final c
                in (block['columns'] is List
                    ? block['columns'] as List
                    : const []))
              '$c',
          ];
          final rows = [
            for (final row
                in (block['rows'] is List ? block['rows'] as List : const []))
              if (row is List) [for (final cell in row) '$cell'],
          ];
          if (columns.isNotEmpty && rows.isNotEmpty) {
            tables.add(
              AgentTable(
                title: block['title'] is String ? block['title'] as String : '',
                columns: columns,
                rows: rows,
              ),
            );
          }
        case 'chart':
          final points = [
            for (final point
                in (block['points'] is List
                    ? block['points'] as List
                    : const []))
              if (point is Map &&
                  point['label'] is String &&
                  point['value'] is num)
                AgentChartPoint(
                  point['label'] as String,
                  (point['value'] as num).toDouble(),
                ),
          ];
          if (points.isNotEmpty) {
            charts.add(
              AgentChart(
                title: block['title'] is String ? block['title'] as String : '',
                points: points,
                unit: block['unit'] is String ? block['unit'] as String : null,
              ),
            );
          }
        case 'quick_replies':
          for (final reply
              in (block['replies'] is List
                  ? block['replies'] as List
                  : const [])) {
            if (reply is String && reply.trim().isNotEmpty) replies.add(reply);
          }
      }
    }
    return AgentPayload(
      cards: cards,
      receipts: receipts,
      tables: tables,
      charts: charts,
      quickReplies: replies,
    );
  }
}
