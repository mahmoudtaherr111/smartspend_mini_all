import 'package:smartspend_api/smartspend_api.dart';
import 'package:test/test.dart';

void main() {
  group('json_parse strict decoders', () {
    test('requireAmount parses numbers and MySQL decimal strings, rejects missing/null/bad', () {
      expect(requireAmount({'a': 185}, 'a', type: 'T'), 185);
      expect(requireAmount({'a': '185.50'}, 'a', type: 'T'), 185.5);
      expect(requireAmount({'a': '-30.00'}, 'a', type: 'T'), -30);

      expect(
        () => requireAmount({}, 'a', type: 'T'),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.typeName, 'typeName', 'T')
              .having((e) => e.field, 'field', 'a')
              .having((e) => e.actual, 'actual', 'missing'),
        ),
      );
      expect(
        () => requireAmount({'a': null}, 'a', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );
      expect(
        () => requireAmount({'a': 'not-a-number'}, 'a', type: 'T'),
        throwsA(
          isA<ApiContractException>().having(
            (e) => e.message,
            'message never leaks raw value',
            isNot(contains('not-a-number')),
          ),
        ),
      );
      expect(
        () => requireAmount({'a': double.nan}, 'a', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );
    });

    test('optionalAmount returns null for absent/null and rejects malformed non-null', () {
      expect(optionalAmount({}, 'a', type: 'T'), isNull);
      expect(optionalAmount({'a': null}, 'a', type: 'T'), isNull);
      expect(optionalAmount({'a': '42.5'}, 'a', type: 'T'), 42.5);
      expect(
        () => optionalAmount({'a': 'bad'}, 'a', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );
    });
  });

  group('generated contracts.g.dart DTOs', () {
    test('CommitmentsOverviewDto fails loudly when summary.leftThisMonth is renamed', () {
      expect(
        () => CommitmentsOverviewDto.fromJson(const {
          'today': '2026-11-09',
          'items': <Object?>[],
          'due': <Object?>[],
          'summary': {
            'dueThisMonth': 3200,
            'paidThisMonth': 1000,
            'remainingThisMonth': 2200,
            'overdue': 0,
            'installmentsLeft': 24000,
          },
        }),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.typeName, 'typeName', 'CommitmentsSummaryDto')
              .having((e) => e.field, 'field', 'leftThisMonth'),
        ),
      );
    });

    test('LedgerEntryDto decodes shared entry fields and fails loudly on missing amount', () {
      final dto = LedgerEntryDto.fromJson(const {
        'id': 1,
        'amount': '185.00',
        'type': 'expense',
        'category': 'أكل وشرب',
        'placeHint': 'كشري التحرير',
        'paymentMethod': 'card',
        'date': '2026-10-19T14:20:00.000Z',
      });
      expect(dto.amount, 185);
      expect(dto.placeHint, 'كشري التحرير');
      expect(dto.paymentMethod, 'card');

      expect(
        () => LedgerEntryDto.fromJson(const {
          'id': 1,
          'value': '185.00',
          'type': 'expense',
          'category': 'أكل وشرب',
          'date': '2026-10-19T14:20:00.000Z',
        }),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.typeName, 'typeName', 'LedgerEntryDto')
              .having((e) => e.field, 'field', 'amount'),
        ),
      );
    });
  });
}
