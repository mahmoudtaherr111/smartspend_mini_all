import 'test_app.dart';

/// Budgets, goals, people, installments and the AI Center as an Egyptian user might have them, so the screens the
/// render loop draws show real content.
void answerSampleMoney(FakeApi api) {
  api.answer(
    'budget.list',
    (_) => {
      'budgets': [
        {
          'id': 1,
          'title': 'الأكل',
          'category': 'أكل وشرب',
          'purposeCategoryId': null,
          'purposeCategory': null,
          'linkedGoalId': null,
          'monthlyLimit': '4000',
          'currentSpent': 3400.0,
          'percentage': 85,
          'isExceeded': false,
          'isNearLimit': true,
        },
        {
          'id': 2,
          'title': 'المواصلات',
          'category': 'مواصلات',
          'purposeCategoryId': null,
          'purposeCategory': null,
          'linkedGoalId': null,
          'monthlyLimit': '1500',
          'currentSpent': 1650.0,
          'percentage': 110,
          'isExceeded': true,
          'isNearLimit': true,
        },
        {
          'id': 3,
          'title': 'الخروج',
          'category': 'ترفيه',
          'purposeCategoryId': null,
          'purposeCategory': null,
          'linkedGoalId': null,
          'monthlyLimit': '2000',
          'currentSpent': 600.0,
          'percentage': 30,
          'isExceeded': false,
          'isNearLimit': false,
        },
      ],
    },
  );
  final goals = [
    {
      'id': 1,
      'title': 'مقدم عربية',
      'description': 'نحوش من المرتب كل شهر',
      'targetAmount': '120000',
      'targetDate': '2027-06-01T00:00:00.000Z',
      'status': 'active',
      'savedAmount': 0,
      'remainingAmount': 120000,
      'monthlyNeeded': 7000,
      'aiPlan': {
        'progressPercent': 35,
        'insight': 'لو حوشت 7,000 ج.م كل شهر هتوصل قبل ميعادك بشهر.',
        'weeklyActions': ['قلل الدليفري مرة في الأسبوع'],
      },
      'lastAnalyzedAt': '2026-10-20T10:00:00.000Z',
      'createdAt': '2026-05-01T10:00:00.000Z',
    },
    {
      'id': 2,
      'title': 'رحلة الساحل',
      'description': null,
      'targetAmount': '15000',
      'targetDate': null,
      'status': 'active',
      'savedAmount': 0,
      'remainingAmount': 15000,
      'monthlyNeeded': null,
      'createdAt': '2026-07-01T10:00:00.000Z',
    },
  ];
  api.answer('goals.list', (_) => {'goals': goals, 'isPro': true});
  final people = [
    {
      'id': 11,
      'contactId': 11,
      'name': 'أحمد',
      'relation': 'صاحبي',
      'balance': 1250,
      'lent': 2000,
      'received': 750,
      'count': 4,
      'lastDate': '2026-10-28T10:00:00.000Z',
    },
    {
      'id': 12,
      'contactId': 12,
      'name': 'سارة',
      'relation': null,
      'balance': -400,
      'lent': 0,
      'received': 400,
      'count': 1,
      'lastDate': '2026-10-12T10:00:00.000Z',
    },
  ];
  api.answer('profile.listContacts', (_) => {'contacts': people});
  api.answer(
    'expense.getDebtBalances',
    (_) => {'balances': people, 'owedToYou': 1250, 'youOwe': 400},
  );
  api.answer(
    'expense.listInstallmentPlans',
    (_) => [
      {
        'id': 1,
        'title': 'موبايل سامسونج',
        'keyword': 'فاليو',
        'monthlyAmount': 1500,
        'totalInstallments': 12,
        'paid': 5,
        'remaining': 7,
        'remainingAmount': 10500,
        'countedBy': 'expense',
      },
    ],
  );
  api.answer(
    'ai.getCachedMonthlyInsights',
    (_) => {
      'insights': {
        'response_text':
            'صرفت الشهر ده 12,430 ج.م، أقل من الشهر اللي فات بـ 900. أكبر بند كان الأكل والشرب، '
            'وأغلبه دليفري في آخر الأسبوع.',
        'alerts': ['⚠️ المواصلات عدّت ميزانيتها بـ 150 ج.م'],
        'data_table': [
          {'category': 'أكل وشرب', 'amount': 3400, 'percent': 27},
          {'category': 'مواصلات', 'amount': 1650, 'percent': 13},
        ],
      },
    },
  );
  api.answer(
    'chat.getQuickActions',
    // The server's shapes (`contracts/chat-starters.ts`, `api/ai-router.ts` compareMonths).
    (_) => sampleStarters(),
  );
  api.answer(
    'ai.compareMonths',
    (_) => {
      'comparison': 'مقارنة الشهرين.',
      'data': {
        'month1': {
          'totalExpense': 12430,
          'totalIncome': 18000,
          'netFlow': 5570,
          'transactionCount': 41,
        },
        'month2': {
          'totalExpense': 13330,
          'totalIncome': 18000,
          'netFlow': 4670,
          'transactionCount': 44,
        },
      },
    },
  );
  api.answer(
    'ai.generateYearlyInsights',
    (_) => {'insights': 'السنة دي صرفت أكتر على الأكل والمواصلات.'},
  );
  api.answer(
    'expense.getSeasonSpending',
    (_) => {
      'season': 'ramadan',
      'label': 'رمضان',
      'startDay': '2026-02-18',
      'endDay': '2026-03-19',
      'total': 8400,
      'count': 31,
      'byCategory': [
        {'category': 'أكل وشرب', 'amount': 5200, 'count': 20},
      ],
      'previous': null,
    },
  );
  api.answer(
    'profile.getInAppNotifications',
    (_) => [
      {
        'id': 1,
        'type': 'budget',
        'title': 'قربت من ميزانية الأكل',
        'body': 'صرفت 85% من ميزانية الأكل الشهر ده.',
        'isRead': false,
        'createdAt': '2026-10-28T10:00:00.000Z',
      },
    ],
  );
  api.answer('session.listMine', (_) => <Object?>[]);
  api.answer('referral.myCode', (_) => {'code': 'MONA25'});
  api.answer('support.listMine', (_) => <Object?>[]);
  api.answer('capture.pending', (_) => <Object?>[]);
  api.answer('chat.getConversations', (_) => <Object?>[]);
  api.answer('chat.listMemories', (_) => <Object?>[]);
}

/// Four suggested questions as `chat.getQuickActions` answers them.
List<Map<String, Object?>> sampleStarters({bool arabic = true}) => [
  for (final (id, icon, ar, en) in const [
    ('till_payday', 'pulse', 'هكمّل لحد القبض؟', 'Will I make it to payday?'),
    ('where_money', 'pie', 'فلوسي بتروح فين؟', 'Where does my money go?'),
    (
      'cut_category',
      'trim',
      'إزاي أقلل صرفي على الأكل والشرب؟',
      'How can I spend less on food and drink?',
    ),
    (
      'save_amount',
      'save',
      'عايز أوفر 1500 في الشهر، أبدأ منين؟',
      'I want to save 1500 a month. Where do I start?',
    ),
  ])
    {
      'id': id,
      'icon': icon,
      'label': arabic ? ar : en,
      'prompt': arabic ? ar : en,
    },
];
