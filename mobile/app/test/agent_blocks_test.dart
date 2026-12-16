import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/core/deep_links.dart';
import 'package:smartspend_app/src/features/ai/agent_blocks.dart';
import 'package:smartspend_app/src/features/ai/ai_models.dart';
import 'package:smartspend_app/src/features/whatsapp/whatsapp_api.dart';

void main() {
  group('AgentPayload', () {
    test('parses version 1 blocks and skips unknown kinds', () {
      final payload = AgentPayload.fromJson({
        'version': 1,
        'ledgerChanged': true,
        'recordedExpenseIds': [10, 11],
        'blocks': [
          {
            'kind': 'receipt',
            'title': 'اتسجل مصروفين',
            'items': [
              {'label': 'قهوة', 'amount': 45, 'category': 'أكل وشرب'},
              {'label': 'أوبر', 'amount': 80},
            ],
            'expenseIds': [10, 11],
            'undoUntil': '2099-01-01T00:00:00.000Z',
          },
          {
            'kind': 'table',
            'title': 'مصاريف الأسبوع',
            'columns': ['الفئة', 'المبلغ'],
            'rows': [
              ['أكل', '450 ج.م'],
            ],
          },
          {
            'kind': 'chart',
            'title': 'أكبر البنود',
            'unit': 'ج.م',
            'points': [
              {'label': 'أكل', 'value': 450},
              {'label': 'مواصلات', 'value': 200},
            ],
          },
          {
            'kind': 'quick_replies',
            'replies': ['تفاصيل الأكل', 'كام باقي؟'],
          },
          {'kind': 'future_block_v2', 'foo': 'bar'},
        ],
      });

      expect(payload, isNotNull);
      expect(payload!.ledgerChanged, isTrue);
      expect(payload.recordedExpenseIds, [10, 11]);
      expect(payload.receipts, hasLength(1));
      expect(payload.receipts.first.items, hasLength(2));
      expect(
        payload.receipts.first.canUndo(DateTime.utc(2026, 12, 16)),
        isTrue,
      );
      expect(
        payload.receipts.first.asUndone().canUndo(DateTime.utc(2026, 12, 16)),
        isFalse,
      );
      expect(payload.tables, hasLength(1));
      expect(payload.charts, hasLength(1));
      expect(payload.charts.first.points, hasLength(2));
      expect(payload.quickReplies, ['تفاصيل الأكل', 'كام باقي؟']);
    });

    test('returns null for unsupported version', () {
      expect(
        AgentPayload.fromJson({'version': 99, 'blocks': <Object?>[]}),
        isNull,
      );
    });

    test('withBlock appends streamed blocks without losing previous ones', () {
      const initial = AgentPayload();
      final next = initial
          .withBlock({
            'kind': 'quick_replies',
            'replies': ['قارن بالشهر اللي فات'],
          })
          .withBlock({
            'kind': 'chart',
            'title': 'ملخص',
            'points': [
              {'label': 'أكل', 'value': 100},
            ],
          });
      expect(next.quickReplies, ['قارن بالشهر اللي فات']);
      expect(next.charts, hasLength(1));
    });
  });

  group('WhatsApp and deep links', () {
    test('ChatConversation reads whatsapp channel', () {
      final conv = ChatConversation.fromJson({
        'id': 7,
        'title': 'واتساب',
        'channel': 'whatsapp',
        'messageCount': 3,
      });
      expect(conv.isWhatsApp, isTrue);
    });

    test(
      'resolveAppRoute preserves conversation id on /ai and resolves /whatsapp',
      () {
        expect(resolveAppRoute('/ai?conversation=42'), '/ai?conversation=42');
        expect(resolveAppRoute('/ai?conversation=abc'), '/ai');
        expect(
          resolveAppRoute('smartspend://ai?conversation=9'),
          '/ai?conversation=9',
        );
        expect(resolveAppRoute('/whatsapp'), '/more/whatsapp');
        expect(resolveAppRoute('/more/whatsapp'), '/more/whatsapp');
      },
    );

    test('WhatsAppStatus parses consents and linked status', () {
      final status = WhatsAppStatus.fromJson({
        'available': true,
        'linked': true,
        'reachableByPhone': false,
        'number': '•••• 5678',
        'consents': {'reports': true, 'reminders': false, 'marketing': false},
      });
      expect(status.available, isTrue);
      expect(status.linked, isTrue);
      expect(status.number, '•••• 5678');
      expect(status.reportsConsent, isTrue);
      expect(status.remindersConsent, isFalse);
    });
  });
}
