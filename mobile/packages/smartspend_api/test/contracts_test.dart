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

    test('requireNullable* rejects missing keys, accepts explicit null, and validates non-null values', () {
      expect(requireNullableAmount({'a': null}, 'a', type: 'T'), isNull);
      expect(requireNullableAmount({'a': '42.50'}, 'a', type: 'T'), 42.5);
      expect(
        () => requireNullableAmount({}, 'a', type: 'T'),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.field, 'field', 'a')
              .having((e) => e.actual, 'actual', 'missing'),
        ),
      );
      expect(
        () => requireNullableAmount({'a': 'bad'}, 'a', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );

      expect(requireNullableString({'s': null}, 's', type: 'T'), isNull);
      expect(requireNullableString({'s': 'ok'}, 's', type: 'T'), 'ok');
      expect(
        () => requireNullableString({}, 's', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );
      expect(
        () => requireNullableString({'s': 123}, 's', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );

      expect(requireNullableInt({'n': null}, 'n', type: 'T'), isNull);
      expect(requireNullableInt({'n': 7}, 'n', type: 'T'), 7);
      expect(requireNullableInt({'n': 7.0}, 'n', type: 'T'), 7);
      expect(
        () => requireNullableInt({}, 'n', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );
      expect(
        () => requireNullableInt({'n': 10.5}, 'n', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );

      expect(requireNullableObject({'o': null}, 'o', type: 'T'), isNull);
      expect(
        requireNullableObject(
          {
            'o': {'x': 1},
          },
          'o',
          type: 'T',
        ),
        {'x': 1},
      );
      expect(
        () => requireNullableObject({}, 'o', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );

      expect(requireNullableList({'l': null}, 'l', type: 'T'), isNull);
      expect(
        requireNullableList(
          {
            'l': [1, 2],
          },
          'l',
          type: 'T',
        ),
        [1, 2],
      );
      expect(
        () => requireNullableList({}, 'l', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );
    });

    test('requireInt and optionalInt reject fractional doubles like 10.5', () {
      expect(requireInt({'n': 10}, 'n', type: 'T'), 10);
      expect(requireInt({'n': 10.0}, 'n', type: 'T'), 10);
      expect(optionalInt({'n': null}, 'n', type: 'T'), isNull);
      expect(optionalInt({}, 'n', type: 'T'), isNull);
      expect(optionalInt({'n': 10.0}, 'n', type: 'T'), 10);

      expect(
        () => requireInt({'n': 10.5}, 'n', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );
      expect(
        () => optionalInt({'n': 10.5}, 'n', type: 'T'),
        throwsA(isA<ApiContractException>()),
      );
      expect(
        () => requireInt({'n': double.infinity}, 'n', type: 'T'),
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

    test('requirePayloadObject validates top-level map', () {
      expect(requirePayloadObject({'ok': true}, type: 'T'), {'ok': true});
      expect(
        () => requirePayloadObject(null, type: 'T'),
        throwsA(
          isA<ApiContractException>().having((e) => e.field, 'field', '<root>'),
        ),
      );
      expect(
        () => requirePayloadObject(const <Object?>[], type: 'T'),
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

    test('GoalDto fails loudly when a required-but-nullable money field is missing', () {
      const valid = <String, Object?>{
        'id': 1,
        'title': 'لابتوب',
        'description': null,
        'targetAmount': '30000.00',
        'targetDate': null,
        'status': 'active',
        'savedAmount': 5000,
        'remainingAmount': 25000,
        'monthlyNeeded': null,
      };
      final decoded = GoalDto.fromJson(valid);
      expect(decoded.targetAmount, 30000);
      expect(decoded.monthlyNeeded, isNull);

      for (final field in [
        'targetAmount',
        'remainingAmount',
        'monthlyNeeded',
      ]) {
        final missing = Map<String, Object?>.from(valid)..remove(field);
        expect(
          () => GoalDto.fromJson(missing),
          throwsA(
            isA<ApiContractException>()
                .having((e) => e.typeName, 'typeName', 'GoalDto')
                .having((e) => e.field, 'field', field)
                .having((e) => e.actual, 'actual', 'missing'),
          ),
          reason: 'GoalDto must throw when required-nullable $field is absent',
        );
      }
    });

    test(
      'WalletDto fails loudly when currentBalance or balanceMoved is missing',
      () {
        const valid = <String, Object?>{
          'id': 1,
          'name': 'CIB',
          'provider': 'CIB',
          'balance': '5000.00',
          'currentBalance': 4815,
          'balanceMoved': -185,
          'lastFourDigits': '4321',
          'balanceObservedAt': '2026-10-19T12:00:00.000Z',
          'balanceKind': 'debit',
          'cashBalanceIncluded': true,
          'captureSourceSlug': null,
          'captureMark': null,
          'captureSender': null,
          'extraDigits': <String>[],
          'fromMessages': null,
          'creditLimit': null,
          'creditPosition': false,
          'owed': null,
          'available': null,
        };
        expect(WalletDto.fromJson(valid).currentBalance, 4815);

        for (final field in ['currentBalance', 'balanceMoved', 'owed']) {
          final missing = Map<String, Object?>.from(valid)..remove(field);
          expect(
            () => WalletDto.fromJson(missing),
            throwsA(
              isA<ApiContractException>()
                  .having((e) => e.typeName, 'typeName', 'WalletDto')
                  .having((e) => e.field, 'field', field),
            ),
          );
        }
      },
    );

    test('LedgerEntryDto decodes shared entry fields and fails loudly on missing amount or required-nullable keys', () {
      const valid = <String, Object?>{
        'id': 1,
        'amount': '185.00',
        'type': 'expense',
        'category': 'أكل وشرب',
        'subCategory': 'مطاعم',
        'description': 'غدا',
        'rawText': 'غدا 185',
        'placeHint': 'كشري التحرير',
        'paymentMethod': 'card',
        'source': 'manual',
        'walletId': 1,
        'contactId': null,
        'businessId': null,
        'parentExpenseId': null,
        'movementKind': 'spending',
        'movement': 'out',
        'status': 'confirmed',
        'clientRequestId': 'req-1',
        'date': '2026-10-19T14:20:00.000Z',
      };
      final dto = LedgerEntryDto.fromJson(valid);
      expect(dto.amount, 185);
      expect(dto.placeHint, 'كشري التحرير');
      expect(dto.paymentMethod, 'card');

      final renamedAmount = Map<String, Object?>.from(valid)
        ..remove('amount')
        ..['value'] = '185.00';
      expect(
        () => LedgerEntryDto.fromJson(renamedAmount),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.typeName, 'typeName', 'LedgerEntryDto')
              .having((e) => e.field, 'field', 'amount'),
        ),
      );

      final missingPlace = Map<String, Object?>.from(valid)
        ..remove('placeHint');
      expect(
        () => LedgerEntryDto.fromJson(missingPlace),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.typeName, 'typeName', 'LedgerEntryDto')
              .having((e) => e.field, 'field', 'placeHint')
              .having((e) => e.actual, 'actual', 'missing'),
        ),
      );
    });

    test('Newly contracted DTOs (ParsedItem, SeasonSpending, ReceiptTotals, MonthTotals, NotMinePreview, SmartProfile) fail loudly on missing money fields', () {
      expect(
        () => ParsedItemDto.fromJson(const {
          'type': 'expense',
          'category': 'أكل وشرب',
        }),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.typeName, 'typeName', 'ParsedItemDto')
              .having((e) => e.field, 'field', 'amount'),
        ),
      );

      expect(
        () => SeasonSpendingDto.fromJson(const {
          'season': 'ramadan',
          'label': 'رمضان',
          'startDay': '2026-02-18',
          'endDay': '2026-03-19',
          'count': 1,
          'byCategory': <Object?>[],
          'previous': null,
        }),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.typeName, 'typeName', 'SeasonSpendingDto')
              .having((e) => e.field, 'field', 'total'),
        ),
      );

      expect(
        () => ReceiptTotalsDto.fromJson(const {
          'finalTotal': 120,
          'tax': 0,
          'serviceCharge': 0,
          'deliveryFee': 0,
          'discount': 0,
          'adjustment': 0,
        }),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.typeName, 'typeName', 'ReceiptTotalsDto')
              .having((e) => e.field, 'field', 'subtotal')
              .having((e) => e.actual, 'actual', 'missing'),
        ),
      );

      expect(
        () => MonthTotalsDto.fromJson(const {
          'totalExpense': 1000,
          'totalIncome': 5000,
          'transactionCount': 4,
        }),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.typeName, 'typeName', 'MonthTotalsDto')
              .having((e) => e.field, 'field', 'netFlow'),
        ),
      );

      expect(
        () => NotMinePreviewDto.fromJson(const {
          'walletId': null,
          'walletName': null,
          'sourceSlug': 'cib',
          'sender': null,
          'digits': <String>['4321'],
          'mark': null,
          'wholeSender': false,
          'past': {'count': 2, 'moneyIn': '0.00'},
        }),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.typeName, 'typeName', 'NotMinePastDto')
              .having((e) => e.field, 'field', 'moneyOut'),
        ),
      );

      expect(
        () => SmartProfileDto.fromJson(const {
          'financialInfo': <String, Object?>{},
          'profileCompleted': true,
          'legacy': {'financialGoal': null, 'financialPersonality': null},
          'gamification': {'currentStreak': 3, 'highestStreak': 5},
        }),
        throwsA(
          isA<ApiContractException>()
              .having((e) => e.typeName, 'typeName', 'SmartProfileLegacyDto')
              .having((e) => e.field, 'field', 'monthlyIncome'),
        ),
      );
    });

    test(
      'requirePayloadList and requireDynamic reject wrong shapes loudly',
      () {
        expect(
          requirePayloadList(const [
            {'id': 1},
          ], type: 'ItemDto'),
          [
            {'id': 1},
          ],
        );
        expect(
          () =>
              requirePayloadList(const {'items': <Object?>[]}, type: 'ItemDto'),
          throwsA(
            isA<ApiContractException>()
                .having((e) => e.typeName, 'typeName', 'ItemDto')
                .having((e) => e.field, 'field', '<root>')
                .having((e) => e.expected, 'expected', 'List'),
          ),
        );
        expect(
          () => requirePayloadList(null, type: 'ItemDto'),
          throwsA(isA<ApiContractException>()),
        );

        expect(requireDynamic(const {'x': null}, 'x', type: 'T'), isNull);
        expect(requireDynamic(const {'x': 42}, 'x', type: 'T'), 42);
        expect(
          () => requireDynamic(const <String, Object?>{}, 'x', type: 'T'),
          throwsA(
            isA<ApiContractException>()
                .having((e) => e.typeName, 'typeName', 'T')
                .having((e) => e.field, 'field', 'x')
                .having((e) => e.actual, 'actual', 'missing'),
          ),
        );
      },
    );
  });
}
