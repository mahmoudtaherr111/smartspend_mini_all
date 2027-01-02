// ignore: unused_import
import 'package:intl/intl.dart' as intl;

import 'app_localizations.dart';

// ignore_for_file: type=lint

/// The translations for Arabic (`ar`).
class AppLocalizationsAr extends AppLocalizations {
  AppLocalizationsAr([String locale = 'ar']) : super(locale);

  @override
  String get appTitle => 'SmartSpend';

  @override
  String get navRecord => 'تسجيل';

  @override
  String get navStats => 'إحصائيات';

  @override
  String get navAi => 'مركز AI';

  @override
  String get navCalendar => 'تقويم';

  @override
  String get navMore => 'المزيد';

  @override
  String get screenInProgress => 'الشاشة دي لسه بتتبني في التطبيق الجديد.';

  @override
  String get captureAndroidTitle => 'إشعارات البنك والمحفظة';

  @override
  String get captureAndroidBody =>
      'التطبيق بيقرا إشعارات البنك والمحفظة، وكل عملية بيسألك عنها قبل ما يسجّلها.';

  @override
  String get captureIosTitle => 'رسايل البنك من الاختصارات';

  @override
  String get captureIosBody =>
      'أتمتة في تطبيق الاختصارات بتبعت رسايل البنك للتطبيق أول ما توصل.';

  @override
  String get captureOn => 'شغّالة';

  @override
  String get captureOff => 'مش شغّالة';

  @override
  String get captureOpenSettings => 'افتح الإعدادات';

  @override
  String get captureOpenShortcuts => 'افتح الاختصارات';

  @override
  String get captureStatusFailed => 'مش قادرين نعرف حالتها دلوقتي. جرّب تاني.';

  @override
  String get captureStart => 'شغّل تسجيل رسايل البنك';

  @override
  String get captureConsentTitle => 'قبل ما نبدأ';

  @override
  String get captureConsentAgree => 'موافق، كمّل';

  @override
  String get captureUnavailable =>
      'تسجيل رسايل البنك لسه مش متاح. هنقولك أول ما يبقى جاهز.';

  @override
  String get captureConnectFailed =>
      'ماقدرناش نشغّله دلوقتي. اتأكد من النت وجرّب تاني.';

  @override
  String get captureNeedsAccess =>
      'فاضل خطوة: افتح الإعدادات وفعّل قراية الإشعارات للتطبيق.';

  @override
  String get captureNotificationsOff =>
      'الإشعارات مقفولة، فمش هنقدر نسألك عن العمليات من شريط الإشعارات. هتلاقيها هنا.';

  @override
  String captureWaiting(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count رسالة مستنية الإرسال.',
      few: '$count رسايل مستنية الإرسال.',
      two: 'رسالتين مستنيين الإرسال.',
      one: 'رسالة واحدة مستنية الإرسال.',
      zero: 'مفيش رسايل مستنية الإرسال.',
    );
    return '$_temp0';
  }

  @override
  String get captureAiReadingTitle => 'قراءة الرسايل بالذكاء الاصطناعي';

  @override
  String get captureAiReadingBody =>
      'هو اللي بيفهم كل رسالة ويسجّلها لوحدها. لو قفلته، رسايل البنك مش هتتسجل.';

  @override
  String get captureAiReadingFailed => 'ماقدرناش نحفظ اختيارك. جرّب تاني.';

  @override
  String get captureQuestionsBody =>
      'لما عملية تتسجل في «عام» أو تحويل لحد، نسألك لما تفتح التطبيق صرفتها في إيه أو بعتها لمين، وإجابتك بتتحفظ للمرة الجاية.';

  @override
  String get captureQuestionsTitle => 'اسألني اتصرفت في إيه';

  @override
  String get captureSmsTitle => 'قراءة رسايل البنك SMS';

  @override
  String get captureSmsBody =>
      'الموبايل بيبص على الرسايل وهي عليه، ومابيبعتش غير رسايل البنوك والمحافظ اللي نعرفها والمرسلين اللي تختارهم.';

  @override
  String get captureSmsOn => 'شغالة: رسايل البنك بتتسجل أول ما توصل.';

  @override
  String get captureSmsAllow => 'اسمح';

  @override
  String get captureSmsImport => 'سجّل رسايل آخر 30 يوم';

  @override
  String captureSmsImported(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'بنسجّل $count رسالة',
      one: 'بنسجّل رسالة واحدة',
      zero: 'مالقيناش رسايل بنك جديدة',
    );
    return '$_temp0';
  }

  @override
  String get captureSamplesTitle => 'ساعدنا نحسّن قراءة الرسايل';

  @override
  String get captureSamplesBody =>
      'بنحتفظ برسايل البنك متخبّي منها الأسماء والأرقام، عشان نقرا الرسايل من غير ذكاء اصطناعي بعدين. لو قفلتها بنمسح اللي اتحفظ.';

  @override
  String get captureUpdateRequired =>
      'نسخة التطبيق دي قديمة على تسجيل رسايل البنك. حدّث التطبيق، والرسايل المستنية هتتبعت بعدها.';

  @override
  String get captureSettingsTitle => 'إعدادات رسايل البنك';

  @override
  String get captureSettingsFailed => 'ماقدرناش نحفظ ده. جرّب تاني.';

  @override
  String get captureDevicesTitle => 'الموبايلات اللي بتبعت';

  @override
  String get captureDevicesEmpty => 'مفيش موبايل متوصل.';

  @override
  String get captureThisPhone => 'الموبايل ده';

  @override
  String get captureOtherPhone => 'موبايل تاني';

  @override
  String get captureDeviceStop => 'وقّف';

  @override
  String get captureIgnoredTitle => 'كروت ورسايل بنتجاهلها';

  @override
  String get captureIgnoredBody =>
      'رسايلها مابتتسجلش ولا بتتحفظ، زي كارت حد من أهلك أو كارت الشغل. الفلوس اللي بتبعتها ليها أو بتستلمها منها بتفضل تتسجل.';

  @override
  String get captureIgnoredRemove => 'بطّل تتجاهله';

  @override
  String get captureIgnoreDigitsLabel => 'آخر 3 أو 4 أرقام';

  @override
  String get captureIgnoreDigitsNeeded => 'اكتب آخر 3 أو 4 أرقام من الكارت.';

  @override
  String get captureIgnoreAdd => 'تجاهله';

  @override
  String get captureDeleteTitle => 'امسح بيانات رسايل البنك';

  @override
  String get captureDeleteBody =>
      'بنمسح الرسايل اللي عندنا وكل اللي اتعلمناه منها، وبنوقف التسجيل على كل موبايلاتك. العمليات اللي في دفترك بتفضل زي ما هي.';

  @override
  String get captureDeleteButton => 'امسح بياناتي';

  @override
  String get captureDeleteConfirmTitle => 'تمسح بيانات رسايل البنك؟';

  @override
  String get captureDeleteConfirmBody =>
      'مش هتقدر ترجّعها، والتسجيل هيقف لحد ما تشغّله تاني.';

  @override
  String get captureDeleteCancel => 'رجوع';

  @override
  String get captureDeleteConfirm => 'امسح';

  @override
  String get captureDeleted => 'اتمسحت بيانات رسايل البنك.';

  @override
  String captureIgnoredCard(String digits) {
    return 'كارت آخره $digits';
  }

  @override
  String captureIgnoreThisCard(String digits) {
    return 'تجاهل كارت آخره $digits';
  }

  @override
  String captureHeldUntil(String date) {
    return 'أول عملية منهم محفوظة لحد $date.';
  }

  @override
  String get captureOffline => 'مستنيين النت عشان نبعت.';

  @override
  String get captureRevoked => 'الجهاز ده اتفصل. شغّله تاني من هنا.';

  @override
  String captureReviewEntry(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count عملية مستنية ردك',
      few: '$count عمليات مستنية ردك',
      two: 'عمليتين مستنيين ردك',
      one: 'عملية واحدة مستنية ردك',
      zero: 'مفيش عمليات مستنية ردك',
    );
    return '$_temp0';
  }

  @override
  String get captureReviewTitle => 'عمليات البنك';

  @override
  String get captureReviewFailed =>
      'مش قادرين نجيب العمليات دلوقتي. جرّب تاني.';

  @override
  String get captureRecord => 'سجّل';

  @override
  String get captureDismiss => 'مش مصروف';

  @override
  String get captureAmountLabel => 'المبلغ بالجنيه';

  @override
  String get captureAmountNeeded =>
      'الرسالة فيها مبلغ بعملة تانية. اكتب قيمته بالجنيه زي ما اتخصم.';

  @override
  String get captureCheckAmount =>
      'مش متأكدين من المبلغ ده، راجعه قبل ما تسجّل.';

  @override
  String get captureMaybeDuplicate =>
      'ممكن تكون نفس العملية اللي قبلها. لو دفعت مرتين دوس «سجّل»، ولو هي نفسها دوس «مش مصروف».';

  @override
  String captureUsage(int used, int limit) {
    return 'اتسجل $used من $limit الشهر ده.';
  }

  @override
  String captureHeld(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count عملية محفوظة، بتتسجل لو اشتركت في Pro.',
      few: '$count عمليات محفوظة، بتتسجل لو اشتركت في Pro.',
      two: 'عمليتين محفوظين، بيتسجلوا لو اشتركت في Pro.',
      one: 'عملية واحدة محفوظة، بتتسجل لو اشتركت في Pro.',
    );
    return '$_temp0';
  }

  @override
  String get captureAnswerFailed => 'ماقدرناش نحفظ ردك. جرّب تاني.';

  @override
  String get signInTitle => 'أهلاً بيك في SmartSpend';

  @override
  String get signInSubtitle => 'ادخل برقم تليفونك أو بحساب Google.';

  @override
  String get signInSubtitlePhoneOnly => 'ادخل برقم تليفونك والباسورد.';

  @override
  String get phoneLabel => 'رقم التليفون';

  @override
  String get passwordLabel => 'الباسورد';

  @override
  String get showPassword => 'اظهر الباسورد';

  @override
  String get hidePassword => 'اخفي الباسورد';

  @override
  String get signInButton => 'ادخل';

  @override
  String get orSeparator => 'أو';

  @override
  String get signInWithGoogle => 'ادخل بحساب Google';

  @override
  String get noAccountPrompt => 'معندكش حساب؟';

  @override
  String get createAccount => 'اعمل حساب جديد';

  @override
  String get sessionEnded => 'الجلسة خلصت. سجّل دخولك تاني.';

  @override
  String get enterPhoneAndPassword => 'اكتب رقم التليفون والباسورد.';

  @override
  String tryAgainIn(int seconds) {
    String _temp0 = intl.Intl.pluralLogic(
      seconds,
      locale: localeName,
      other: 'جرّب تاني بعد $seconds ثانية.',
      few: 'جرّب تاني بعد $seconds ثواني.',
      two: 'جرّب تاني بعد ثانيتين.',
      one: 'جرّب تاني بعد ثانية.',
    );
    return '$_temp0';
  }

  @override
  String get googleFailed => 'ماقدرناش نكمّل الدخول بحساب Google. جرّب تاني.';

  @override
  String get registerTitle => 'حساب جديد';

  @override
  String get registerSubtitle => 'سجّل برقم تليفونك المصري.';

  @override
  String get nameLabel => 'اسمك';

  @override
  String get passwordHint => '6 حروف على الأقل';

  @override
  String get registerButton => 'اعمل الحساب';

  @override
  String get haveAccountPrompt => 'عندك حساب؟';

  @override
  String get goToSignIn => 'ادخل';

  @override
  String get enterRegisterFields => 'اكتب اسمك ورقم التليفون والباسورد.';

  @override
  String get nameTooShort => 'الاسم لازم يكون حرفين على الأقل.';

  @override
  String get passwordTooShort => 'الباسورد لازم يكون 6 حروف على الأقل.';

  @override
  String get humanCheckPending => 'استنى لحظة لحد ما التحقق يخلص.';

  @override
  String get verifyTitle => 'أكّد رقمك';

  @override
  String get verifyBody =>
      'بعتنا كود من 6 أرقام على واتساب الرقم اللي كتبته. اكتبه هنا.';

  @override
  String get verifyCodeField => 'كود التأكيد';

  @override
  String get verifyConfirm => 'تأكيد';

  @override
  String get verifyCodeIncomplete => 'الكود 6 أرقام.';

  @override
  String get verifyResend => 'ابعت كود جديد';

  @override
  String verifyResendIn(int seconds) {
    return 'ابعت كود جديد بعد $seconds ثانية';
  }

  @override
  String get verifyResent => 'بعتنالك كود جديد.';

  @override
  String verifyTimeLeft(String time) {
    return 'الكود صالح لمدة $time';
  }

  @override
  String get verifyExpired => 'الكود انتهى. اطلب كود جديد.';

  @override
  String get verifyDone => 'الرقم اتأكد. بنجهّز حسابك…';

  @override
  String get verifyBack => 'تعديل الرقم';

  @override
  String get accountTitle => 'حسابك';

  @override
  String get signOut => 'تسجيل الخروج';

  @override
  String summarySpentIn(String month) {
    return 'صرفت في $month';
  }

  @override
  String get summaryIncome => 'دخل';

  @override
  String summaryCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count عملية',
      many: '$count عملية',
      few: '$count عمليات',
      two: 'عمليتين',
      one: 'عملية واحدة',
      zero: 'مفيش عمليات',
    );
    return '$_temp0';
  }

  @override
  String get summaryLoadFailed => 'مش قادرين نجيب ملخص الشهر دلوقتي.';

  @override
  String get recentTitle => 'آخر العمليات';

  @override
  String get seeAll => 'الكل';

  @override
  String get ledgerEmptyTitle => 'لسه مفيش عمليات';

  @override
  String get ledgerEmptyBody =>
      'اكتب أول مصروف تحت بالعامية، وإحنا هنصنّفه لوحدنا.';

  @override
  String get ledgerLoadFailed =>
      'مش قادرين نجيب العمليات دلوقتي. اتأكد من النت وجرّب تاني.';

  @override
  String get retry => 'جرّب تاني';

  @override
  String get composerHint => 'اكتب: قهوة 50 وأوبر 120';

  @override
  String get composerSend => 'ابعت';

  @override
  String savedAuto(String summary) {
    return 'اتحفظت لوحدها: $summary';
  }

  @override
  String savedManual(String summary) {
    return 'اتحفظت: $summary';
  }

  @override
  String savedItemsSummary(int count, String total) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count عملية',
      few: '$count عمليات',
      two: 'عمليتين',
    );
    return '$_temp0 · $total';
  }

  @override
  String get undo => 'تراجع';

  @override
  String get undone => 'اترجعت.';

  @override
  String get undoFailed => 'ماقدرناش نرجعها، امسحها من القايمة.';

  @override
  String get nothingToSave =>
      'مش لاقيين مبلغ في الجملة. اكتب المبلغ وجرّب تاني.';

  @override
  String get reviewTitle => 'راجع قبل ما نحفظ';

  @override
  String get reviewSave => 'احفظ';

  @override
  String get reviewEdit => 'عدّل الجملة';

  @override
  String get reviewDateAtSave => 'بتاريخ يوم الحفظ';

  @override
  String get reviewTapToFix =>
      'لو حاجة غلط، دوس عليها وصلّحها قبل ما نحفظ. التصنيف اللي تختاره هنفتكره للجمل اللي شبهها.';

  @override
  String get reviewFixTitle => 'صلّح العملية';

  @override
  String get reviewFixAmount => 'المبلغ';

  @override
  String get reviewFixCategory => 'التصنيف';

  @override
  String get reviewFixSub => 'التصنيف الفرعي';

  @override
  String get reviewFixDate => 'التاريخ';

  @override
  String get reviewFixDone => 'تمام';

  @override
  String get reviewRemoveItem => 'شيل العملية دي';

  @override
  String get reviewDirectionUnknown => 'اتجاه الفلوس مش واضح';

  @override
  String reviewFilesAs(String category) {
    return 'هتتسجّل في $category';
  }

  @override
  String reviewWithPerson(String name) {
    return 'مع $name';
  }

  @override
  String get reviewFixPersonHint => 'مثلاً: أحمد، ماما';

  @override
  String get reviewReasonAmount => 'راجع المبالغ اللي اتقرَت من الجملة.';

  @override
  String get reviewReasonDate => 'اتأكد من تاريخ العملية.';

  @override
  String get reviewReasonDirection => 'اتأكد الفلوس داخلة ولا طالعة.';

  @override
  String get reviewReasonCategory => 'اتأكد إن التصنيف مناسب للعملية.';

  @override
  String get reviewReasonPerson => 'اتأكد العملية كانت مع مين.';

  @override
  String get reviewReasonCommitment => 'اتأكد العملية تخص أنهي التزام.';

  @override
  String get reviewReasonWallet => 'اتأكد العملية تخص أنهي محفظة.';

  @override
  String get reviewReasonDuplicate =>
      'فيه عمليتين شبه بعض. اتأكد إن الاتنين حصلوا.';

  @override
  String get reviewReasonTransactions =>
      'اتأكد إن القايمة فيها كل العمليات اللي حصلت.';

  @override
  String get reviewReasonLarge =>
      'ده مبلغ كبير في تصنيف مش متعود تسجّل فيه. اتأكد منه.';

  @override
  String get reviewReasonAutoOff => 'الحفظ التلقائي مقفول دلوقتي.';

  @override
  String get reviewReasonContext =>
      'بعض بيانات الحساب ما وصلتناش. اتأكد من التفاصيل.';

  @override
  String get reviewReasonGeneral => 'راجع التفاصيل قبل الحفظ.';

  @override
  String get clarifyDefault => 'ممكن توضح أكتر؟';

  @override
  String get clarifyAnswerLabel => 'ردّك';

  @override
  String get clarifySend => 'ابعت الرد';

  @override
  String get clarifyLater => 'بعدين';

  @override
  String get transactionsTitle => 'كل العمليات';

  @override
  String get entryDeleted => 'اتمسحت العملية.';

  @override
  String get deleteFailed => 'ماقدرناش نمسحها. جرّب تاني.';

  @override
  String get deleteAction => 'امسح';

  @override
  String get queuedOffline => 'النت فاصل. حفظناها هنا وهنبعتها أول ما يرجع.';

  @override
  String get offlineBanner =>
      'النت فاصل. اللي بتسجّله بيتحفظ هنا وهيتبعت لما يرجع.';

  @override
  String offlineFull(int limit) {
    String _temp0 = intl.Intl.pluralLogic(
      limit,
      locale: localeName,
      other: '$limit عملية',
      few: '$limit عمليات',
      two: 'عمليتين',
      one: 'عملية واحدة',
    );
    return 'قايمة الأوفلاين مليانة ($_temp0 في باقتك). وصّل النت عشان تتبعت، وبعدين سجّل تاني.';
  }

  @override
  String get offlineTooShort => 'الجملة قصيرة. اكتب صرفت في إيه وبكام.';

  @override
  String get offlineUnreadable =>
      'مش فاهمين الجملة دي. اكتب صرفت في إيه وبكام.';

  @override
  String get offlineNoAmount =>
      'مش لاقيين مبلغ في الجملة. اكتبه بالأرقام أو بالكلام (مثلاً: 50 جنيه، خمسين مواصلات).';

  @override
  String get outboxTitle => 'لسه ماتسجّلتش';

  @override
  String get outboxQueued => 'مستنية النت';

  @override
  String get outboxSending => 'بتتبعت…';

  @override
  String get outboxNeedsReview => 'محتاجة مراجعة منك';

  @override
  String get outboxNeedsAnswer => 'محتاجة رد منك';

  @override
  String get outboxFailed => 'ماتبعتتش. دوس عليها عشان تبعتها تاني.';

  @override
  String get outboxSendNow => 'ابعتها دلوقتي';

  @override
  String get outboxDelete => 'امسحها';

  @override
  String get lockTitle => 'اكتب الرمز السري';

  @override
  String lockDigitsEntered(int count, int total) {
    return 'اتكتب $count من $total';
  }

  @override
  String get lockDelete => 'امسح رقم';

  @override
  String get lockWrong => 'الرمز غلط. جرّب تاني.';

  @override
  String lockWrongWarning(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count محاولة',
      few: '$count محاولات',
      two: 'محاولتين',
      one: 'محاولة واحدة',
    );
    return 'الرمز غلط. فاضل $_temp0، وبعدها هنخرجك من الحساب على الموبايل ده.';
  }

  @override
  String lockWait(String time) {
    return 'جرّب تاني بعد $time.';
  }

  @override
  String get lockBiometricsChanged =>
      'البصمات على الموبايل اتغيّرت، فوقفنا الفتح بيها. ادخل بالرمز، وشغّلها تاني من الأمان والخصوصية.';

  @override
  String get lockBiometricsLockedOut =>
      'الموبايل وقف البصمة شوية بعد محاولات كتير. ادخل بالرمز.';

  @override
  String get lockBiometricsFailed => 'ماقدرناش نتأكد منك بالبصمة. ادخل بالرمز.';

  @override
  String get lockDamaged =>
      'مش قادرين نقرأ قفل التطبيق على الموبايل ده. اخرج من الحساب وادخل تاني.';

  @override
  String get lockForgot => 'نسيت الرمز؟';

  @override
  String get lockForgotBody =>
      'هنخرجك من الحساب على الموبايل ده ونشيل القفل. ادخل تاني بحسابك وحط رمز جديد. حسابك وعملياتك محفوظين.';

  @override
  String lockForgotUnsent(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count عملية',
      few: '$count عمليات',
      two: 'عمليتين',
      one: 'عملية واحدة',
    );
    return 'فيه $_temp0 على الموبايل لسه ماتبعتتش، وهتتمسح.';
  }

  @override
  String get lockSignOut => 'اخرج من الحساب';

  @override
  String get lockBack => 'رجوع';

  @override
  String get biometricFingerprint => 'البصمة';

  @override
  String get biometricFace => 'الوش';

  @override
  String get biometricIris => 'العين';

  @override
  String lockUseBiometrics(String method) {
    return 'افتح ب$method';
  }

  @override
  String get biometricPromptTitle => 'افتح SmartSpend';

  @override
  String get biometricPromptReason => 'عشان تشوف حساباتك.';

  @override
  String get biometricPromptUsePin => 'استخدم الرمز السري';

  @override
  String get securityTitle => 'الأمان والخصوصية';

  @override
  String get securityEntryBody => 'القفل والبصمة وإخفاء المبالغ';

  @override
  String get securityLockSection => 'قفل التطبيق';

  @override
  String get securityLock => 'اقفل التطبيق';

  @override
  String get securityLockBody =>
      'يطلب رمز سري لما تفتح التطبيق، ويخفي محتواه في قايمة التطبيقات المفتوحة.';

  @override
  String securityBiometricsNotEnrolled(String method) {
    return 'سجّل $method في إعدادات الموبايل الأول.';
  }

  @override
  String get securityRelock => 'يطلب الرمز تاني بعد ما تسيب التطبيق';

  @override
  String get relockNow => 'على طول';

  @override
  String get relockMinute => 'دقيقة';

  @override
  String get relockFiveMinutes => '5 دقايق';

  @override
  String get securityChangePin => 'غيّر الرمز السري';

  @override
  String get securityConfirm => 'اكتب الرمز السري عشان تغيّر إعدادات القفل';

  @override
  String get securityPrivacySection => 'الخصوصية';

  @override
  String get hideAmounts => 'اخفي المبالغ';

  @override
  String get showAmounts => 'اظهر المبالغ';

  @override
  String get hideAmountsBody =>
      'الأرقام تبان •••• لحد ما تظهرها. زرار العين في شاشة التسجيل بيغيّرها بسرعة.';

  @override
  String get lockTurnedOn => 'القفل اشتغل.';

  @override
  String get lockTurnedOff => 'وقفنا قفل التطبيق.';

  @override
  String get pinChanged => 'الرمز السري اتغيّر.';

  @override
  String biometricsTurnedOn(String method) {
    return 'الفتح ب$method اشتغل.';
  }

  @override
  String biometricsUnavailable(String method) {
    return 'مش قادرين نستخدم $method دلوقتي. اتأكد إن الموبايل عليه رمز قفل وجرّب تاني.';
  }

  @override
  String get pinChooseTitle => 'اختار رمز سري من 6 أرقام';

  @override
  String get pinChooseBody =>
      'هتكتبه كل ما تفتح التطبيق. ماتستخدمش تاريخ ميلادك ولا رمز قفل الموبايل.';

  @override
  String get pinConfirmTitle => 'اكتبه تاني للتأكيد';

  @override
  String get pinMismatch => 'الرمزين مش زي بعض. اختار الرمز من الأول.';

  @override
  String get pinGuessable => 'الرمز ده سهل يتخمّن. اختار رمز تاني.';

  @override
  String pinOfferBiometricsTitle(String method) {
    return 'تفتح ب$method كمان؟';
  }

  @override
  String get pinOfferBiometricsBody =>
      'أسرع من الرمز، والرمز يفضل شغال لو احتجته.';

  @override
  String get pinOfferYes => 'أيوه، شغّلها';

  @override
  String get pinOfferNo => 'مش دلوقتي';

  @override
  String get languageTitle => 'لغة التطبيق';

  @override
  String get languageArabic => 'العربية';

  @override
  String get languageEnglish => 'English';

  @override
  String get languageNote =>
      'التسجيل والتصنيفات بيفضلوا بالعربي: اكتب واتكلم بالعامية زي ما انت.';

  @override
  String statsLessThanLastMonth(String percent) {
    return 'أقل من الشهر اللي فات بـ $percent.';
  }

  @override
  String statsMoreThanLastMonth(String percent) {
    return 'أكتر من الشهر اللي فات بـ $percent.';
  }

  @override
  String get statsSameAsLastMonth => 'زي الشهر اللي فات بالظبط.';

  @override
  String get statsNoComparison =>
      'مفيش مصاريف متسجلة الشهر اللي فات نقارن بيها.';

  @override
  String statsNothingSameDays(String current, String total) {
    return 'صرفت $current من أول الشهر. في نفس المدة الشهر اللي فات مفيش مصاريف متسجلة، والشهر كله كان $total.';
  }

  @override
  String get statsDailyAverage => 'متوسط يومي';

  @override
  String get statsByCategory => 'صرفت على إيه';

  @override
  String get statsOther => 'حاجات تانية';

  @override
  String get statsHabits => 'عاداتك في الشهر';

  @override
  String statsTopDay(String day, String amount) {
    return 'أكتر يوم صرفت فيه: $day، $amount.';
  }

  @override
  String statsMostRecurring(String name, int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count مرة',
      few: '$count مرات',
      two: 'مرتين',
      one: 'مرة واحدة',
    );
    return 'أكتر حاجة بتتكرر: $name، $_temp0.';
  }

  @override
  String statsEmptyTitle(String month) {
    return 'مفيش مصاريف في $month';
  }

  @override
  String get statsEmptyBody =>
      'سجّل مصاريفك من تبويب التسجيل، وهنا هتشوف صرفت على إيه وإزاي بيتغيّر من شهر لشهر.';

  @override
  String get statsEmptyAction => 'سجّل مصروف';

  @override
  String get statsLoadFailed => 'مش قادرين نجيب إحصائيات الشهر دلوقتي.';

  @override
  String get statsPreviousMonth => 'الشهر اللي قبله';

  @override
  String get statsNextMonth => 'الشهر اللي بعده';

  @override
  String get moreMoneySection => 'فلوسك';

  @override
  String get moreAppSection => 'التطبيق';

  @override
  String get walletsTitle => 'المحافظ والكروت';

  @override
  String get walletsEntry => 'الأرصدة واللي داخل وخارج كل شهر';

  @override
  String get walletsTotal => 'فلوسك في المحافظ والكروت';

  @override
  String get walletsTotalStory => 'مجموع الأرصدة اللي إنت كاتبها.';

  @override
  String get walletsEmptyTitle => 'مفيش محافظ ولا كروت لسه';

  @override
  String get walletsEmptyBody =>
      'ضيف كارتك أو محفظتك علشان تعرف رصيدها واللي داخل وخارج منها كل شهر.';

  @override
  String get walletsAdd => 'ضيف محفظة أو كارت';

  @override
  String get walletsLoadFailed => 'مش قادرين نجيب المحافظ دلوقتي.';

  @override
  String walletUpdated(String date) {
    return 'اتحدّث $date';
  }

  @override
  String get walletUpdatedUnknown => 'مش معروف اتحدّث إمتى';

  @override
  String walletBalanceStory(String date) {
    return 'الرصيد ده من $date، وبيتحرك لوحده مع كل عملية على الكارت.';
  }

  @override
  String walletBalanceStoryMoved(String date) {
    return 'آخر رصيد عرفناه كان $date، واتحسب عليه كل اللي اتسجل على الكارت بعده.';
  }

  @override
  String get walletBalanceStoryUnknown =>
      'الرصيد ده مش معروف من إمتى، فالعمليات مش بتحركه. اكتبه من «تعديل» علشان يتحرك لوحده بعد كده.';

  @override
  String get walletMonthIn => 'دخل الشهر ده';

  @override
  String get walletMonthOut => 'خرج الشهر ده';

  @override
  String get walletRecent => 'آخر العمليات';

  @override
  String get walletNoTransactions =>
      'مفيش عمليات على المحفظة دي لسه. لما تسجّل مصروف وتقول دفعته منها، هيظهر هنا.';

  @override
  String get walletEdit => 'تعديل الرصيد والاسم';

  @override
  String get walletDelete => 'مسح المحفظة';

  @override
  String walletDeleteTitle(String name) {
    return 'تمسح $name؟';
  }

  @override
  String get walletDeleteBody =>
      'المحفظة هتتمسح. العمليات اللي كانت عليها هتفضل في سجلك من غير محفظة. المسح مابيترجعش.';

  @override
  String get walletDeleteConfirm => 'امسحها';

  @override
  String get walletDeleteKeep => 'لأ، سيبها';

  @override
  String get walletDeleted => 'المحفظة اتمسحت.';

  @override
  String get walletFormAddTitle => 'محفظة أو كارت جديد';

  @override
  String walletFormEditTitle(String name) {
    return 'تعديل $name';
  }

  @override
  String get walletKindLabel => 'النوع';

  @override
  String get walletNameLabel => 'الاسم';

  @override
  String get walletNameHint => 'زي: كارت CIB أو فودافون كاش بتاعي';

  @override
  String get walletNameRequired => 'اكتب اسم للمحفظة.';

  @override
  String get walletLastFourLabel => 'آخر 4 أرقام من الكارت';

  @override
  String get walletLastFourInvalid => 'اكتب آخر 3 أو 4 أرقام.';

  @override
  String get walletMessagesTitle => 'رسايل البنك للكارت ده';

  @override
  String get walletMessagesHelp =>
      'عشان كل رسالة تروح للكارت الصح: اختار مين بيبعتها، واكتب آخر 4 أرقام لو البنك بيكتبها، أو كلمة بتيجي في رسايل الكارت ده بس.';

  @override
  String get walletSourceLabel => 'رسايله بتيجي من';

  @override
  String get walletSourceNone => 'مش متحدد';

  @override
  String get walletSourceNoneOption => 'مفيش رسايل (كاش، أو مش عايز أربطه)';

  @override
  String get walletSourceSearch => 'دوّر على بنك أو محفظة';

  @override
  String get walletSourceWallets => 'محافظ وتطبيقات دفع';

  @override
  String get walletSourceBanks => 'بنوك';

  @override
  String get walletSourceApps => 'تقسيط وكروت';

  @override
  String get walletSourcesFailed => 'ماقدرناش نجيب قايمة البنوك. جرّب تاني.';

  @override
  String get walletLastFourHelp => 'لو البنك بيكتبها في الرسالة';

  @override
  String get walletMarkLabel => 'كلمة بتيجي في رسايله بس (اختياري)';

  @override
  String get walletMarkHint => 'زي Platinum أو Credit';

  @override
  String get walletLinkMessages => 'اربطه برسايل البنك';

  @override
  String get walletLinkMessagesBody => 'عشان رسايله تتسجل عليه لوحده';

  @override
  String get walletLinkedMessages => 'مربوط برسايل البنك';

  @override
  String get walletBalanceLabel => 'الرصيد دلوقتي';

  @override
  String get walletBalanceInvalid =>
      'الرصيد لازم يكون رقم، زي 1500 أو 1500.50.';

  @override
  String get walletSave => 'حفظ';

  @override
  String get walletSaved => 'اتحفظ.';

  @override
  String get walletNotFound => 'المحفظة دي مش موجودة';

  @override
  String get walletKindCard => 'كارت بنكي';

  @override
  String get walletKindVodafoneCash => 'فودافون كاش';

  @override
  String get walletKindInstaPay => 'إنستاباي';

  @override
  String get walletKindCib => 'البنك التجاري الدولي';

  @override
  String get walletKindNbe => 'البنك الأهلي';

  @override
  String get walletKindBanqueMisr => 'بنك مصر';

  @override
  String get walletKindQnb => 'QNB';

  @override
  String get walletKindFawry => 'فوري';

  @override
  String get walletKindOrangeCash => 'أورنج كاش';

  @override
  String get walletKindEtisalatCash => 'اتصالات كاش';

  @override
  String get walletNotFoundBody => 'يمكن اتمسحت من جهاز تاني أو من الموقع.';

  @override
  String get walletsBack => 'ارجع للمحافظ';

  @override
  String walletsLastFour(String digits) {
    return 'آخره $digits';
  }

  @override
  String get statsRefund => 'مرتجع';

  @override
  String statsCategoryInMonth(String month) {
    return 'في $month';
  }

  @override
  String statsCategoryRefundInMonth(String month) {
    return 'صافي مرتجع في $month';
  }

  @override
  String get statsCategoryEmptyTitle => 'مفيش عمليات في التصنيف ده';

  @override
  String statsCategoryEmptyBody(String category, String month) {
    return 'مفيش مصاريف متسجّلة تحت «$category» في $month.';
  }

  @override
  String get transactionTitle => 'تفاصيل العملية';

  @override
  String get transactionKindExpense => 'مصروف';

  @override
  String get transactionKindRefund => 'مرتجع';

  @override
  String get transactionKindIncome => 'دخل';

  @override
  String get transactionKindTransfer => 'تحويل';

  @override
  String get transactionKindInvestment => 'استثمار';

  @override
  String get transactionDetailsSection => 'التفاصيل';

  @override
  String get transactionCategoryLabel => 'التصنيف';

  @override
  String get transactionDateLabel => 'التاريخ والوقت';

  @override
  String get transactionWalletLabel => 'المحفظة أو الكارت';

  @override
  String get transactionPersonLabel => 'الشخص';

  @override
  String get transactionNoteLabel => 'ملاحظة';

  @override
  String get transactionSourceLabel => 'اتسجّلت إزاي';

  @override
  String get transactionSourceTyped => 'بجملة كتبتها';

  @override
  String get transactionSourceManual => 'بإيدك';

  @override
  String get transactionSourceVoice => 'بالصوت';

  @override
  String get transactionSourceSms => 'رسالة بنك أو محفظة';

  @override
  String get transactionSourceImage => 'صورة فاتورة';

  @override
  String get transactionSentenceLabel => 'الجملة الأصلية';

  @override
  String get transactionEditAction => 'تعديل العملية';

  @override
  String get transactionEditOffline => 'وصّل النت عشان تعدّل العملية.';

  @override
  String get transactionDeleteAction => 'مسح العملية';

  @override
  String get transactionDeleteOffline => 'وصّل النت عشان تمسح العملية.';

  @override
  String get transactionLoadFailed =>
      'مش قادرين نجيب تفاصيل العملية دلوقتي. اتأكد من النت وجرّب تاني.';

  @override
  String get transactionNotFoundTitle => 'العملية دي مش موجودة';

  @override
  String get transactionNotFoundBody =>
      'يمكن اتمسحت من جهاز تاني أو من الموقع.';

  @override
  String get transactionBack => 'ارجع';

  @override
  String personTransactionsTitle(String name) {
    return 'عمليات $name';
  }

  @override
  String get personTransactionsEmpty => 'مفيش عمليات معروضة للشخص ده دلوقتي.';

  @override
  String get editDirectionOut => 'فلوس خارجة';

  @override
  String get editDirectionIn => 'فلوس داخلة';

  @override
  String editCurrentFiling(String name) {
    return 'التصنيف الحالي: $name. اختار تصنيف من تحت لو عايز تغيّره.';
  }

  @override
  String get editRefundSwitch => 'دي فلوس رجعتلي من حاجة اشتريتها';

  @override
  String get editPurposesUnavailable =>
      'قايمة التصنيفات مش متاحة دلوقتي. افتح النت مرة عشان تتحمّل.';

  @override
  String editRefundHint(String category) {
    return 'هتتسجل مرتجع من $category.';
  }

  @override
  String get purposePickerCategory => 'التصنيف';

  @override
  String purposePickerSub(String category) {
    return 'التصنيف الفرعي في $category';
  }

  @override
  String get captureNeedsPurpose => 'حدد التصنيف';

  @override
  String captureToFile(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count عملية محتاجة تصنيف: افتح كل واحدة واختار.',
      few: '$count عمليات محتاجة تصنيف: افتح كل واحدة واختار.',
      two: 'عمليتين محتاجين تصنيف: افتح كل واحدة واختار.',
      one: 'عملية واحدة محتاجة تصنيف: افتحها واختار.',
    );
    return '$_temp0';
  }

  @override
  String get transactionPickPurpose => 'الفلوس دي كانت في إيه؟';

  @override
  String get purposeSaved => 'اتحفظ التصنيف، وهنفتكره المرة الجاية.';

  @override
  String cmPriceMoved(String title, String from, String to) {
    return 'اتحسبت على $title، والسعر اتغير من $from لـ $to.';
  }

  @override
  String get cmUseNewPrice => 'خليه السعر الجديد';

  @override
  String get cmPriceUpdated =>
      'اتحدّث السعر من الميعاد الجاي. الشهور اللي فاتت زي ما هي.';

  @override
  String get cmWhichCommitment => 'الدفعة دي ممكن تكون لالتزام من التزاماتك.';

  @override
  String get cmChoose => 'اختار';

  @override
  String get captureNeedsWallet => 'من أنهي حساب؟';

  @override
  String get transactionPickWallet => 'العملية دي كانت من أنهي حساب؟';

  @override
  String transactionWalletLearned(String wallet) {
    return 'اتسجلت على $wallet، والمرة الجاية هتتسجل عليه لوحدها.';
  }

  @override
  String get captureNeedsOwnPair => 'بين حساباتك؟';

  @override
  String get transactionOwnPairQuestion => 'ده تحويل بين حساباتك؟';

  @override
  String get transactionOwnPairBody =>
      'لقينا فلوس خرجت من حساب ودخلت حساب تاني بنفس المبلغ في نفس الساعة.';

  @override
  String get transactionOwnPairYes => 'آه، بين حساباتي';

  @override
  String get transactionOwnPairNo => 'لأ، دي عمليتين مختلفين';

  @override
  String get transactionOwnPairYesDone =>
      'اتسجلت كنقل بين حساباتك، وبقت برا الصرف والدخل. والمرة الجاية هتتعرف لوحدها.';

  @override
  String get transactionOwnPairNoDone => 'تمام، العمليتين هيفضلوا زي ما هم.';

  @override
  String get captureNeedsSameCheck => 'نفس العملية؟';

  @override
  String get captureNeedsConfirm => 'مستنية ردك';

  @override
  String get captureDirectionNeeded => 'الفلوس دي دخلت لك ولا خرجت منك؟';

  @override
  String get captureDirectionIn => 'دخلت لي';

  @override
  String get captureDirectionOut => 'خرجت مني';

  @override
  String savedSamePayment(String amount) {
    return 'رسالة البنك كانت مسجلة $amount قبلها. نفس العملية؟';
  }

  @override
  String get transactionSameQuestion => 'دي نفس العملية اللي سجلتها بإيدك؟';

  @override
  String get transactionSameBody =>
      'جت رسالة بنك بنفس المبلغ في خلال 3 أيام من عملية انت كاتبها.';

  @override
  String get transactionSameYes => 'آه، نفس العملية';

  @override
  String get transactionSameNo => 'لأ، دي عملية تانية';

  @override
  String get transactionSameYesDone =>
      'بقت عملية واحدة: سيبنا سطر البنك، ومعاه التصنيف والالتزام اللي كنت مختارهم.';

  @override
  String get transactionSameNoDone => 'تمام، العمليتين هيفضلوا.';

  @override
  String get transactionMakeCommitment => 'ضيفه لالتزاماتي';

  @override
  String get editTransactionTitle => 'تعديل العملية';

  @override
  String get editTransactionSubtitle =>
      'لو غيّرت التصنيف، التطبيق هيفتكر اختيارك للجمل اللي شبهها.';

  @override
  String get editKindLabel => 'النوع';

  @override
  String get editAmountLabel => 'المبلغ';

  @override
  String get editAmountInvalid => 'اكتب مبلغ أكبر من صفر، زي 150 أو 150.50.';

  @override
  String get editCategoryLabel => 'التصنيف';

  @override
  String get editSubCategoryLabel => 'التصنيف الفرعي';

  @override
  String get editDateLabel => 'التاريخ';

  @override
  String get editNoteLabel => 'ملاحظة';

  @override
  String get editWalletLabel => 'المحفظة أو الكارت';

  @override
  String get editWalletNone => 'من غير محفظة';

  @override
  String get editPersonLabel => 'الشخص';

  @override
  String get editPersonNone => 'من غير شخص';

  @override
  String get editSave => 'احفظ التعديل';

  @override
  String get editCancel => 'رجوع';

  @override
  String get editSaved => 'اتعدّلت العملية.';

  @override
  String get editFailed => 'ماقدرناش نحفظ التعديل. جرّب تاني.';

  @override
  String get pendingQuestionsTitle => 'محتاج ردّك';

  @override
  String get pendingQuestionsSubtitle => 'جمل وقفت عند سؤال ولسه ماتسجّلتش.';

  @override
  String get pendingQuestionsReply => 'رد';

  @override
  String get pendingQuestionsDismiss => 'شيلها';

  @override
  String get pendingQuestionsNext => 'تمام، فاضل سؤال كمان.';

  @override
  String get pendingQuestionDismissed => 'اتشال السؤال.';

  @override
  String get pendingQuestionsFailed => 'ماقدرناش نسجّلها دلوقتي. جرّب تاني.';

  @override
  String get transactionWalletUnknown => 'محفظة غير معروفة';

  @override
  String get transactionPersonUnknown => 'شخص غير معروف';

  @override
  String signOutPendingOutboxWarning(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other:
          'عندك $count عملية متسجلة بدون نت ولسه ماتحفظتش. لو خرجت دلوقتي هيروحوا.',
      many:
          'عندك $count عملية متسجلة بدون نت ولسه ماتحفظتش. لو خرجت دلوقتي هيروحوا.',
      few:
          'عندك $count عمليات متسجلة بدون نت ولسه ماتحفظتش. لو خرجت دلوقتي هيروحوا.',
      one: 'عندك عملية واحدة متسجلة بدون نت ولسه ماتحفظتش. لو خرجت دلوقتي هتروح.',
    );
    return '$_temp0';
  }

  @override
  String signOutPendingRemovalsWarning(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other:
          'مسحت $count عملية بدون نت ولسه ما اتمسحوش من حسابك. لو خرجت دلوقتي هيرجعوا.',
      many:
          'مسحت $count عملية بدون نت ولسه ما اتمسحوش من حسابك. لو خرجت دلوقتي هيرجعوا.',
      few:
          'مسحت $count عمليات بدون نت ولسه ما اتمسحوش من حسابك. لو خرجت دلوقتي هيرجعوا.',
      one: 'مسحت عملية بدون نت ولسه ما اتمسحتش من حسابك. لو خرجت دلوقتي هترجع.',
    );
    return '$_temp0';
  }

  @override
  String get signOutConfirmAnyway => 'اخرج على أي حال';

  @override
  String get signOutCancel => 'استنى';

  @override
  String get refreshFailedNotice =>
      'ماقدرناش نحدّث البيانات دلوقتي. البيانات المعروضة هي آخر نسخة محفوظة.';

  @override
  String get discardChangesTitle => 'تجاهل التعديلات؟';

  @override
  String get discardChangesBody =>
      'لو رجعت دلوقتي، التعديلات اللي كتبتها مش هتتحفظ.';

  @override
  String get discardChangesConfirm => 'تجاهل';

  @override
  String get discardChangesCancel => 'كمّل تعديل';

  @override
  String get walletOfflinePartial =>
      'المعاملات وملخص الشهر مش متوفرين أوفلاين.';

  @override
  String get manualRecordTitle => 'تسجيل يدوي';

  @override
  String get manualRecordAmountHint => '0';

  @override
  String get manualRecordTypeExpense => 'مصروف';

  @override
  String get manualRecordTypeIncome => 'دخل';

  @override
  String get manualRecordTypeTransfer => 'تحويل';

  @override
  String get manualRecordSelectCategory => 'اختر التصنيف';

  @override
  String get manualRecordNoWallet => 'بدون محفظة';

  @override
  String get manualRecordNoteHint => 'تفاصيل إضافية...';

  @override
  String get manualRecordSave => 'حفظ العملية';

  @override
  String get manualRecordAmountRequired => 'اكتب المبلغ الأول';

  @override
  String get manualRecordCategoryRequired => 'اختر تصنيف للعملية';

  @override
  String get manualRecordSavedNotice => 'اتسجلت العملية بنجاح';

  @override
  String get manualRecordQueuedNotice =>
      'اتحفظت على الموبايل وهتتبعت أول ما النت يرجع';

  @override
  String get searchTitle => 'بحث في العمليات';

  @override
  String get searchHint => 'ابحث بالاسم، الفئة أو المحل...';

  @override
  String searchEmptyTitle(String query) {
    return 'مفيش نتائج لـ \"$query\"';
  }

  @override
  String get searchEmptyBody => 'جرّب تبحث بكلمة تانية أو اتأكد من الحروف.';

  @override
  String get searchOfflineNotice =>
      'البحث دلوقتي شغال على العمليات المحفوظة على جهازك بس.';

  @override
  String get deleteAccountTitle => 'حذف الحساب';

  @override
  String get deleteAccountBody =>
      'هنمسح حسابك وكل بياناته من السيرفر على طول: عملياتك ومحافظك وأهدافك ومحادثاتك ورسايل البنك. المسح ده مالوش رجوع. النسخ الاحتياطية اللي بنعملها للطوارئ بتفضل فيها بياناتك لحد 30 يوم، وبعدها بتتمسح هي كمان.';

  @override
  String deleteAccountStoreCharges(String store) {
    return 'اشتراكك من $store لسه شغال، ومسح الحساب مش بيوقفه: هيفضل ياخد منك الفلوس لحد ما تلغيه من هناك. الغيه الأول، وبعدين امسح حسابك.';
  }

  @override
  String get deleteAccountStoreUnknown =>
      'لو مشترك من Google Play أو App Store، الغي الاشتراك من هناك الأول. مسح الحساب مش بيوقفه.';

  @override
  String deleteAccountStoreOpen(String store) {
    return 'افتح اشتراكاتك في $store';
  }

  @override
  String get deleteAccountPhrase => 'احذف حسابي';

  @override
  String get deleteAccountPhraseInstruction => 'عشان تأكد، اكتب «احذف حسابي»:';

  @override
  String get deleteAccountPasswordLabel => 'الباسورد';

  @override
  String get deleteAccountPasswordHint => 'اكتب الباسورد عشان نتأكد إنه إنت.';

  @override
  String get deleteAccountConfirmButton => 'احذف حسابي';

  @override
  String get deleteAccountCancelButton => 'رجوع';

  @override
  String get deleteAccountSuccess => 'اتمسح حسابك.';

  @override
  String get deleteAccountFailed =>
      'ماقدرناش نمسح الحساب. جرّب تاني، أو كلّم الدعم.';

  @override
  String get deleteAccountContactSupport => 'تواصل مع الدعم';

  @override
  String get profileTitle => 'الملف الشخصي';

  @override
  String get profileName => 'الاسم';

  @override
  String get profilePhone => 'رقم التليفون';

  @override
  String get profileEmail => 'الإيميل';

  @override
  String get profileChangePhone => 'تغيير الرقم';

  @override
  String get profileSave => 'احفظ';

  @override
  String get profileSaved => 'اتحفظت بياناتك.';

  @override
  String get phoneChangeTitle => 'غيّر رقم التليفون';

  @override
  String get phoneChangeBody => 'هنبعت كود على واتساب للرقم الجديد.';

  @override
  String get phoneChangeNewNumber => 'الرقم الجديد';

  @override
  String get phoneChangeSendCode => 'ابعت الكود';

  @override
  String get phoneChangeEnterCode => 'اكتب الكود اللي وصلك';

  @override
  String get phoneChangeSuccess => 'اتغيّر رقمك.';

  @override
  String get moneyPrefsTitle => 'تفضيلات الفلوس';

  @override
  String get moneyPrefsSalaryDay => 'يوم نزول المرتب (أول شهرك)';

  @override
  String get moneyPrefsSalaryDayBody =>
      'من اليوم ده بيبدأ حساب صرفك وميزانيتك كل شهر. لو الشهر أقصر من اليوم ده، زي فبراير، بنبدأ من آخر يوم فيه.';

  @override
  String get moneyPrefsSaved => 'اتحفظ يوم المرتب.';

  @override
  String get onboardingQuestionsTitle => 'أسئلة التخصيص';

  @override
  String get onboardingSkip => 'بعدين';

  @override
  String get onboardingSubmit => 'احفظ وكمّل';

  @override
  String get onboardingDone => 'شكرًا على إجاباتك!';

  @override
  String get sessionsTitle => 'الأجهزة اللي داخل منها';

  @override
  String get sessionsCurrentDevice => 'الموبايل ده';

  @override
  String get sessionsRevoke => 'اخرج منه';

  @override
  String get sessionsRevokeConfirm => 'تخرج من الجهاز ده؟';

  @override
  String get sessionsRevokeCurrentWarning =>
      'لو خرجت من الجلسة دي، هتخرج من الموبايل ده على طول.';

  @override
  String get notificationsTitle => 'الإشعارات';

  @override
  String get notificationsEmpty => 'مفيش إشعارات دلوقتي.';

  @override
  String get notificationsMarkAllRead => 'علّم الكل مقروء';

  @override
  String get notificationsFilterAll => 'الكل';

  @override
  String get notificationsFilterUnread => 'مش مقروءة';

  @override
  String get notificationsToday => 'اليوم';

  @override
  String get notificationsYesterday => 'امبارح';

  @override
  String get notificationsThisWeek => 'الأسبوع ده';

  @override
  String get notificationsOlder => 'أقدم';

  @override
  String get notificationSettingsTitle => 'إعدادات الإشعارات';

  @override
  String get notificationSettingsBudgets => 'تنبيهات الميزانية';

  @override
  String get notificationSettingsBudgetsHint =>
      'لما ميزانية تقرب من حدها أو تعدّيه.';

  @override
  String get notificationSettingsPayments => 'تذكير المواعيد';

  @override
  String get notificationSettingsPaymentsHint =>
      'مواعيد الالتزامات وخطوات خطتك.';

  @override
  String get notificationSettingsDaily => 'تذكير التسجيل';

  @override
  String get notificationSettingsDailyHint => 'لو نسيت تسجّل، أو بقالك فترة.';

  @override
  String get notificationSettingsOffers => 'العروض والأخبار';

  @override
  String get notificationSettingsOffersHint =>
      'عروض الباقات وأخبار SmartSpend. مقفولة لحد ما تفعّلها.';

  @override
  String get notificationSettingsAlways =>
      'اللي يخص حسابك بيوصلك دايمًا: قرب انتهاء الاشتراك، واللي اتسجل من الواتساب، ووقوف قراءة رسايل البنك، وتنبيهات الخدمة.';

  @override
  String get notificationPermissionOff =>
      'الإشعارات مقفولة على الموبايل ده. عشان توصلك تنبيهات الميزانية والتذكير، الموبايل هيسألك عن الإشعارات.';

  @override
  String get notificationPermissionContinue => 'متابعة';

  @override
  String get notificationPermissionStillOff =>
      'الإشعارات لسه مقفولة. فعّلها لـ SmartSpend من إعدادات الموبايل.';

  @override
  String get notificationPermissionOpenSettings => 'افتح إعدادات الإشعارات';

  @override
  String get helpCenterTitle => 'المساعدة والدعم';

  @override
  String get helpFaqSection => 'الأسئلة الشائعة';

  @override
  String get helpTicketSection => 'كلّم الدعم';

  @override
  String get helpTicketSubject => 'الموضوع';

  @override
  String get helpTicketMessage => 'اكتب المشكلة أو سؤالك';

  @override
  String get helpTicketSubmit => 'ابعت';

  @override
  String get helpMyTickets => 'رسايلك للدعم';

  @override
  String get planTitle => 'الباقة';

  @override
  String get planCurrent => 'باقتك الحالية';

  @override
  String get planFree => 'الباقة المجانية';

  @override
  String get planPro => 'باقة Pro';

  @override
  String get planUltra => 'باقة Ultra';

  @override
  String get planFeaturesTitle => 'مميزات Pro';

  @override
  String get cancelPlanTitle => 'إلغاء الاشتراك';

  @override
  String get cancelPlanRetainNotice =>
      'باقتك هتفضل شغالة لحد آخر الفترة اللي دفعتها.';

  @override
  String get appearanceTitle => 'المظهر';

  @override
  String get appearanceSystem => 'زي الموبايل';

  @override
  String get appearanceLight => 'فاتح';

  @override
  String get appearanceDark => 'غامق';

  @override
  String get termsTitle => 'شروط الخدمة';

  @override
  String get dataStoredTitle => 'البيانات والخصوصية';

  @override
  String get forgotPassword => 'نسيت الباسورد؟';

  @override
  String get resetPasswordTitle => 'باسورد جديد';

  @override
  String get resetPasswordNew => 'الباسورد الجديد';

  @override
  String get resetPasswordConfirm => 'اكتب الباسورد تاني';

  @override
  String get resetPasswordSubmit => 'غيّر الباسورد وادخل';

  @override
  String get resetPasswordSuccess => 'اتغيّر الباسورد.';

  @override
  String get planStoreSoon => 'الاشتراك من جوه التطبيق هيتاح قريب.';

  @override
  String get planActivated => 'اشتراك Pro اتفعّل.';

  @override
  String get planPurchasePending =>
      'عملية الدفع لسه بتتراجع. هنفعّل الاشتراك أول ما تتأكد.';

  @override
  String get planPurchaseFailed => 'الاشتراك ما اتمّش. جرّب تاني.';

  @override
  String get planRestored => 'اشتراكك رجع.';

  @override
  String get planNothingToRestore =>
      'مش لاقيين اشتراك سابق على الحساب ده في المتجر.';

  @override
  String get exportShare => 'شارك الملف';

  @override
  String get calendarLoadFailed => 'مش قادرين نجيب خطتك دلوقتي.';

  @override
  String calTransactionsOfDayP0(String p0) {
    return 'عمليات يوم $p0';
  }

  @override
  String calTransactionsOfDayP02(String p0) {
    return 'عمليات يوم $p0';
  }

  @override
  String get calPayday => '· يوم القبض';

  @override
  String get calNoSpending => 'مفيش صرف';

  @override
  String get calAddACommitmentOrIncome => 'ضيف التزام أو دخل';

  @override
  String calYourFinancialMonthStartsOn(String p0, String p1) {
    return 'شهرك المالي بيبدأ يوم $p0 وبيخلص يوم $p1.';
  }

  @override
  String calP0DaysToPaydayDay(String p0, String p1) {
    return 'الأيام الباقية على القبض (يوم $p1): $p0. بعد التزاماتك فاضل معاك:';
  }

  @override
  String calP0DaysToTheEnd(String p0) {
    return 'الأيام الباقية في شهرك المالي: $p0. بعد التزاماتك فاضل معاك:';
  }

  @override
  String get calDueUntilPayday => 'اللي عليك لحد القبض';

  @override
  String calDaysToPaydayDues(String p0, String p1) {
    return 'الأيام الباقية على القبض (يوم $p1): $p0. اللي عليك لحد ساعتها:';
  }

  @override
  String calDaysToMonthEndDues(String p0) {
    return 'الأيام الباقية في شهرك المالي: $p0. اللي عليك لحد ساعتها:';
  }

  @override
  String get calNoBalanceYet =>
      'سجّل رصيد محفظة أو كارت، وهنقولك هيفضل معاك كام.';

  @override
  String get calAddBalance => 'سجّل رصيدك';

  @override
  String calUnmarkedDates(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'فيه $count ميعاد قديم مش متعلّم اتدفعوا ولا لأ، ومش محسوبين هنا.',
      few: 'فيه $count مواعيد قديمة مش متعلّم اتدفعت ولا لأ، ومش محسوبة هنا.',
      two: 'فيه ميعادين من زمان مش متعلّم اتدفعوا ولا لأ، ومش محسوبين هنا.',
      one: 'فيه ميعاد قديم مش متعلّم اتدفع ولا لأ، ومش محسوب هنا.',
    );
    return '$_temp0';
  }

  @override
  String get calUnmarkedOpen => 'راجعهم';

  @override
  String get calLastPlanSeen => 'دي آخر خطة وصلتنا. حدّث الصفحة لما النت يرجع.';

  @override
  String get calMonthNotLoaded =>
      'مش قادرين نجيب مصروف الشهر ده ومواعيده دلوقتي.';

  @override
  String get cfItemPaidLocked => 'عليها سداد. فكّ ربطه لو عايز تغيّرها.';

  @override
  String get cfPersonStays =>
      'الشخص مش بيتغيّر بعد الإضافة. لو غلط، وقّف الالتزام وضيفه من جديد.';

  @override
  String get cfTurnStays =>
      'دورك في القبض وصاحب الجمعية مش بيتغيّروا بعد الإضافة.';

  @override
  String get calLeftUntilPayday => 'المتاح لحد القبض';

  @override
  String get calOneBalanceHasNoKnown =>
      'فيه رصيد مش معروف اتسجل امتى؛ حدّثه من المحافظ.';

  @override
  String calCommitmentsWithNoKnownAmount(String p0) {
    return 'التزامات مبلغها مش معروف: $p0.';
  }

  @override
  String calCommitmentsWithNoDateSo(String p0) {
    return 'التزامات ميعادها مش معروف فمش محسوبة: $p0.';
  }

  @override
  String get calTotalCommitments => 'إجمالي الالتزامات';

  @override
  String get calWalletBalances => 'رصيد المحافظ';

  @override
  String get calNotRecorded => 'مش متسجل';

  @override
  String get calThisMonthSSpending => 'صرفك في الشهر';

  @override
  String get calTapADayToSee => 'دوس على أي يوم تشوف صرفت إيه.';

  @override
  String get calCommitmentsAndExpectedIncome => 'الالتزامات والدخل المتوقع';

  @override
  String get calAdd => 'ضيف';

  @override
  String get calNoCommitmentsThisMonthAdd =>
      'مفيش التزامات الشهر ده.\nضيف فواتيرك وأقساطك علشان تعرف اللي هيفضل لحد القبض.';

  @override
  String calDueOnDayP0(String p0) {
    return 'ميعاده يوم $p0';
  }

  @override
  String get calPaidTapToUndo => 'اتدفع (دوس للإلغاء)';

  @override
  String get calWeCouldnTUndoIt => 'ماقدرناش نلغي الدفع. جرّب تاني.';

  @override
  String get calMoreOptions => 'اختيارات تانية';

  @override
  String get calStopThisCommitment => 'وقّف الالتزام ده';

  @override
  String calStopCommitmentP0Explained(String p0) {
    return '«$p0» مش هيظهر في مواعيدك تاني ومش هيتخصم من المتاح. اللي اتدفع قبل كده هيفضل متسجل زي ما هو.';
  }

  @override
  String get calStop => 'وقّف';

  @override
  String get calWeCouldnTStopIt => 'ماقدرناش نوقفه. جرّب تاني.';

  @override
  String get calActiveSavingPlan => 'خطة التوفير الحالية';

  @override
  String get calEndThePlan => 'خلّص الخطة';

  @override
  String get calPlanSteps => 'خطوات الخطة:';

  @override
  String get calReminderOn => 'التذكير شغال';

  @override
  String get calTurnOnAReminder => 'شغّل تذكير';

  @override
  String get calReminderCancelled => 'التذكير اتلغى';

  @override
  String get calReminderSetCairoTime => 'التذكير اتظبط بتوقيت القاهرة';

  @override
  String get calSkipThisStep => 'سيب الخطوة دي';

  @override
  String get calRent => 'إيجار';

  @override
  String get calBill => 'فاتورة';

  @override
  String get calSubscription => 'اشتراك';

  @override
  String get calSchoolFees => 'مصاريف مدارس';

  @override
  String get calInstallment => 'قسط';

  @override
  String get calDebtOrLoan => 'دين أو سلفة';

  @override
  String get calSavingsCircle => 'جمعية';

  @override
  String get calSalary => 'مرتب';

  @override
  String get calFreelance => 'شغل حر';

  @override
  String get calSomethingElse => 'حاجة تانية';

  @override
  String get calEveryMonth => 'كل شهر';

  @override
  String get calEveryWeek => 'كل أسبوع';

  @override
  String get calEveryYear => 'كل سنة';

  @override
  String get calOnce => 'مرة واحدة';

  @override
  String get calEnterAName => 'اكتب اسم';

  @override
  String get calWeCouldnTAddIt => 'ما عرفناش نضيفه. جرّب تاني.';

  @override
  String get calAddACommitmentOrExpected => 'ضيف التزام أو دخل متوقع';

  @override
  String get calCommitment => 'التزام / مصروف';

  @override
  String get calExpectedIncome => 'دخل متوقع';

  @override
  String get calNameLikeTheRent => 'الاسم (زي: إيجار الشقة)';

  @override
  String get calAmountOptionalIfItChanges => 'المبلغ (اختياري لو بيتغير)';

  @override
  String get calKind => 'النوع';

  @override
  String get calDueDay => 'يوم الميعاد';

  @override
  String get calRepeats => 'التكرار';

  @override
  String get calSave => 'احفظ';

  @override
  String get calClose => 'اقفل';

  @override
  String get calWeCouldnTLoadThis => 'ما عرفناش نجيب عمليات اليوم ده.';

  @override
  String get calNothingRecordedOnThisDay => 'مفيش حاجة متسجلة في اليوم ده.';

  @override
  String get calWorkAccount => 'حساب الشغل';

  @override
  String get calKeepWorkSpendingApartFrom =>
      'فصل مصاريف الشغل عن المصاريف الشخصية';

  @override
  String get calPeopleAndDebts => 'الناس والديون';

  @override
  String get calWhoOwesYouAndWho => 'مين ليك عنده ومين عليك ليه';

  @override
  String get calMonthlyBudgets => 'الميزانيات الشهرية';

  @override
  String get calSetALimitAndSee =>
      'حدد سقف لمصاريفك وتابع اللي باقي لك أول بأول';

  @override
  String get calSavingGoals => 'أهداف التوفير';

  @override
  String get calPlanWhatYouAreSaving =>
      'خطط لمستقبلك وتابع وصولك لأهدافك بالذكاء الاصطناعي';

  @override
  String get calInstallments => 'الأقساط';

  @override
  String get calMonthlyInstallmentsAndWhatIs =>
      'متابعة الأقساط الشهرية والباقي منها';

  @override
  String get calSeasons => 'مواسم الصرف';

  @override
  String get calRamadanFeastsSchoolAndSummer =>
      'رمضان، الأعياد، المدارس ومصاريف الصيف';

  @override
  String get calExportMyData => 'تصدير البيانات';

  @override
  String get calDownloadACopyOfYour => 'نزّل نسخة من عملياتك';

  @override
  String get calAccount => 'إعدادات الحساب';

  @override
  String get calProfile => 'الملف الشخصي';

  @override
  String get calYourNameAndPhoneNumber => 'اسمك ورقم موبايلك';

  @override
  String get calMoneyPreferences => 'تفضيلات الفلوس';

  @override
  String get calWhenYourFinancialMonthStarts => 'يوم بداية شهرك المالي';

  @override
  String get calSignedInDevices => 'الأجهزة اللي داخل منها';

  @override
  String get calSeeAndSignOutYour => 'شوف أجهزتك واخرج منها';

  @override
  String get calPersonalQuestions => 'أسئلة عنك';

  @override
  String get calHelpTheAssistantUnderstandYou => 'تساعد المساعد يفهمك أكتر';

  @override
  String get calDeleteMyAccount => 'امسح حسابي';

  @override
  String get calDeleteYourDataForGood => 'امسح بياناتك نهائيًا';

  @override
  String get calPlanAndRewards => 'الباقة والدعوات';

  @override
  String get calMyPlan => 'باقتي';

  @override
  String get calComparePlansAndManageYour => 'قارن الباقات واتحكم في اشتراكك';

  @override
  String get calShareYourInviteCode => 'شارك كود الدعوة بتاعك';

  @override
  String get calYourDataAndYourRights => 'بياناتك وحقوقك';

  @override
  String get calTermsAndPrivacy => 'الشروط والخصوصية';

  @override
  String get calTermsOfUseAndPrivacy => 'شروط الاستخدام وسياسة الخصوصية';

  @override
  String get calNotificationsAndAppearance => 'الإشعارات والشكل';

  @override
  String get calNotifications => 'الإشعارات';

  @override
  String get calAlertsAboutYourTransactionsAnd => 'تنبيهات عملياتك وميزانياتك';

  @override
  String get calNotificationSettings => 'إعدادات الإشعارات';

  @override
  String get calChooseWhatReachesYou => 'اختار اللي يوصلك';

  @override
  String get calAppearance => 'الشكل';

  @override
  String get calLightDarkOrLikeYour => 'فاتح، غامق، أو زي موبايلك';

  @override
  String get calHelp => 'المساعدة';

  @override
  String get calHelpCenter => 'مركز المساعدة';

  @override
  String get calCommonQuestionsAndSupportTickets =>
      'أسئلة شائعة وتواصل مع الدعم';

  @override
  String get calAboutSmartspend => 'عن SmartSpend';

  @override
  String get calVersionAndLicenses => 'الإصدار والتراخيص';

  @override
  String get monMonthlyBudgets => 'الميزانيات الشهرية';

  @override
  String get monAddABudget => 'ضيف ميزانية';

  @override
  String get monWeCanTLoadYour => 'مش قادرين نجيب ميزانياتك';

  @override
  String get monCheckYourConnectionAndTry => 'اتأكد من النت وجرّب تاني';

  @override
  String get monTryAgain => 'جرّب تاني';

  @override
  String get monNoBudgetsYet => 'لسه مفيش ميزانيات';

  @override
  String get monSetAMonthlyLimitFor =>
      'حدد سقف شهري لمصاريفك أو لفئة معينة، وتابع اللي فاضل أول بأول.';

  @override
  String get monAddAMonthlyBudget => 'ضيف ميزانية شهرية';

  @override
  String get monAllBudgets => 'إجمالي الميزانيات';

  @override
  String monSpentP0(String p0) {
    return 'صرفت: $p0';
  }

  @override
  String monOverByP0(String p0) {
    return 'زدت بـ $p0';
  }

  @override
  String monLeftP0(String p0) {
    return 'فاضل: $p0';
  }

  @override
  String get monBudgetDetails => 'تفاصيل الميزانيات';

  @override
  String get monEdit => 'عدّل';

  @override
  String get monDelete => 'امسح';

  @override
  String get monDeleteTheBudget => 'امسح الميزانية';

  @override
  String monDeleteTheBudgetP0(String p0) {
    return 'تمسح ميزانية \"$p0\"؟';
  }

  @override
  String get monCancel => 'إلغاء';

  @override
  String monBudgetP0Deleted(String p0) {
    return 'ميزانية \"$p0\" اتمسحت';
  }

  @override
  String get monUndo => 'تراجع';

  @override
  String monSpentP0OfP1(String p0, String p1) {
    return 'صرفت $p0 من $p1';
  }

  @override
  String monOverBudgetP0(String p0) {
    return 'زدت عن الميزانية ($p0%)';
  }

  @override
  String monAlmostUsedP0(String p0) {
    return 'قربت تخلص ($p0%)';
  }

  @override
  String monLeftP02(String p0) {
    return 'فاضل: $p0';
  }

  @override
  String get monOverallBudget => 'الميزانية العامة';

  @override
  String get monEnterTheMonthlyAmount => 'اكتب المبلغ الشهري';

  @override
  String get monWeCouldnTSaveIt => 'ما عرفناش نحفظ. جرّب تاني كمان شوية.';

  @override
  String get monEditTheBudget => 'عدّل الميزانية';

  @override
  String get monNewMonthlyBudget => 'ميزانية شهرية جديدة';

  @override
  String get monClose => 'اقفل';

  @override
  String get monCategory => 'الفئة';

  @override
  String get monOverallBudgetAllSpending => 'الميزانية العامة (كل المصاريف)';

  @override
  String get monBudgetName => 'اسم الميزانية';

  @override
  String get monLikeFoodAndDrink => 'زي: الأكل والشرب';

  @override
  String get monMonthlyLimit => 'الحد الشهري';

  @override
  String get monAlertMeAt => 'نبهني عند';

  @override
  String get monSaving => 'بنحفظ...';

  @override
  String get monSaveChanges => 'احفظ التعديلات';

  @override
  String get monAddTheBudget => 'ضيف الميزانية';

  @override
  String get monSavingGoals => 'أهداف التوفير';

  @override
  String get monNewGoal => 'هدف جديد';

  @override
  String get monWeCanTLoadYour2 => 'مش قادرين نجيب أهدافك';

  @override
  String get monNoSavingGoalsYet => 'لسه مفيش أهداف';

  @override
  String get monSetAGoalLikeUmrah =>
      'حدد هدف، زي عمرة أو لابتوب جديد أو فلوس للطوارئ، وتابعه خطوة بخطوة.';

  @override
  String get monCreateASavingGoal => 'اعمل هدف جديد';

  @override
  String get monCurrentGoals => 'أهدافك الحالية';

  @override
  String get monGoalsReached => 'أهداف حققتها';

  @override
  String get monPausedGoals => 'أهداف متوقفة';

  @override
  String monTargetP0(String p0) {
    return 'الهدف: $p0';
  }

  @override
  String get monSmartPlan => 'خطة ذكية';

  @override
  String monTargetDateP0P1P2(String p0) {
    return 'الميعاد: $p0';
  }

  @override
  String get monWeCouldnTRunThe =>
      'ما عرفناش نعمل التحليل. اتأكد من النت وجرّب تاني.';

  @override
  String get monCongratulations => 'ألف مبروك!';

  @override
  String monYouReachedYourGoalP0(String p0) {
    return 'حققت هدف \"$p0\". خطوة كبيرة لقدام!';
  }

  @override
  String get monReached => 'اتحقق';

  @override
  String get monActive => 'شغال';

  @override
  String get monPaused => 'متوقف';

  @override
  String monDateP0P1P2(String p0) {
    return 'الميعاد: $p0';
  }

  @override
  String get monGoalAnalysis => 'تحليل الهدف';

  @override
  String get monRefresh => 'حدّث';

  @override
  String get monStepsToYourGoal => 'خطوات الوصول للهدف:';

  @override
  String get monSuggestedWeeklyActions => 'حاجات تعملها كل أسبوع:';

  @override
  String monLastAnalysisP0P1P2(String p0) {
    return 'آخر تحليل: $p0';
  }

  @override
  String get monRunTheAnalysisToGet =>
      'شغّل التحليل وهتاخد خطة مبنية على مصاريفك.';

  @override
  String get monGoalAnalysisComesWithPro => 'تحليل الأهداف متاح في باقة Pro.';

  @override
  String get monAnalyzing => 'بنحلل الهدف...';

  @override
  String get monAnalyzeThisGoal => 'حلل الهدف';

  @override
  String get monUpgradeToProForThe => 'اشترك في Pro للتحليل';

  @override
  String get monGoalReached => 'الهدف اتحقق!';

  @override
  String get monPause => 'وقّف مؤقتًا';

  @override
  String get monResumeTheGoal => 'كمّل الهدف';

  @override
  String get monDeleteTheGoal => 'امسح الهدف';

  @override
  String get monEnterANameForThe => 'اكتب اسم الهدف';

  @override
  String get monEnterTheTargetAmount => 'اكتب المبلغ المستهدف';

  @override
  String get monWeCouldnTCreateThe =>
      'ما عرفناش نعمل الهدف. اتأكد من النت وجرّب تاني.';

  @override
  String get monNewSavingGoal => 'هدف جديد';

  @override
  String get monGoalName => 'اسم الهدف';

  @override
  String get monLikeUmrahANewLaptop => 'زي: عمرة، لابتوب جديد، صيانة العربية';

  @override
  String get monTargetAmountRequired => 'المبلغ المستهدف (مطلوب)';

  @override
  String get monLike25000 => 'زي: 25000';

  @override
  String get monTargetDateOptional => 'ميعاد الهدف (اختياري)';

  @override
  String get monChooseADate => 'اختار ميعاد';

  @override
  String get monNotesOptional => 'ملاحظات (اختياري)';

  @override
  String get monAnythingThatHelpsYouRemember => 'أي حاجة تفكرك بخطتك...';

  @override
  String get monCreating => 'بنعمل الهدف...';

  @override
  String get monCreateTheGoal => 'اعمل الهدف';

  @override
  String get monClear => 'امسح';

  @override
  String get monVoiceRecordingNeedsInternetYou =>
      'التسجيل بالصوت محتاج نت. تقدر تكتب الجملة دلوقتي.';

  @override
  String get monWeNeedMicrophoneAccessTo =>
      'محتاجين إذن المايك علشان تسجل بصوتك.';

  @override
  String get monWeCouldnTStartRecording => 'ما عرفناش نبدأ التسجيل. جرّب تاني.';

  @override
  String get monRecordingCancelled => 'التسجيل اتلغى';

  @override
  String get monBalance => 'رصيد';

  @override
  String get monSeconds => 'ثانية';

  @override
  String get monPlan => 'باقة';

  @override
  String get monWeCouldnTProcessThe => 'ما عرفناش نقرا التسجيل. جرّب تاني.';

  @override
  String get monWeCouldnTHearAny => 'ما سمعناش مصروف في التسجيل.';

  @override
  String get monVoiceRecording => 'تسجيل صوتي';

  @override
  String get monModeSingleTap => 'الوضع: ضغطة واحدة';

  @override
  String get monModeHold => 'الوضع: ضغطة طويلة';

  @override
  String get monPhotographAReceipt => 'صوّر فاتورة';

  @override
  String get monSlideToCancel => 'اسحب للإلغاء';

  @override
  String get monCancelRecording => 'ألغي التسجيل';

  @override
  String get monListeningToTheRecording => 'بنسمع التسجيل...';

  @override
  String get monStopRecording => 'وقّف التسجيل';

  @override
  String get monRecordByVoiceTapTo => 'سجّل بصوتك (دوس للبدء)';

  @override
  String get monRecordByVoiceHold => 'سجّل بصوتك (دوس مطوّل)';

  @override
  String get monHoldTheMicToRecord => 'دوس مطوّل على المايك علشان تسجل';

  @override
  String get monHoldLonger =>
      'التسجيل كان قصير قوي. دوس مطوّل على المايك واتكلم، وسيبه لما تخلص.';

  @override
  String get monTapLonger =>
      'التسجيل كان قصير قوي. دوس على المايك واتكلم، ودوس عليه تاني لما تخلص.';

  @override
  String get monRecordingStoppedAtLimit =>
      'وصلت لأطول مدة للتسجيل الواحد، وبعتناه.';

  @override
  String get monReadingReceiptsNeedsInternet => 'قراءة الفواتير محتاجة نت.';

  @override
  String get monWeCanTOpenThe =>
      'مش قادرين نفتح الكاميرا. اسمح بالوصول من إعدادات الموبايل، أو اختار صورة من المعرض.';

  @override
  String get monThisPhotoIsTooLarge =>
      'الصورة كبيرة قوي. جرّب صورة تانية أقرب للفاتورة.';

  @override
  String get monThePhotoIsnTClear =>
      'الصورة مش واضحة أو مش قادرين نقرا المبلغ. جرّب في نور أحسن.';

  @override
  String get monReceipt => 'فاتورة';

  @override
  String get monThePhotoIsnTClear2 =>
      'الصورة مش واضحة. جرّب صورة أوضح في نور أحسن.';

  @override
  String get monReadingTheReceipt => 'بنقرا الفاتورة...';

  @override
  String get monFindingTheAmountAndDetails => 'بنطلع المبلغ والتفاصيل';

  @override
  String get monPhotographTheReceipt => 'صوّر الفاتورة';

  @override
  String get monTakeAPhotoOfThe =>
      'صوّر الفاتورة أو اختار صورتها من المعرض، وإحنا هنقراها لك.';

  @override
  String get monCamera => 'الكاميرا';

  @override
  String get monTakeAClearPhotoOf => 'صوّر الفاتورة صورة واضحة';

  @override
  String get monChooseFromTheGallery => 'اختار من المعرض';

  @override
  String get monPickAPhotoSavedOn => 'اختار صورة من موبايلك';

  @override
  String get monRecordByVoice => 'سجّل مصاريفك بصوتك';

  @override
  String get monToRecordYourSpendingBy =>
      'علشان تسجل بصوتك محتاجين إذن المايك. صوتك بيتحول لنص وما بيتحفظش.';

  @override
  String get monAllowTheMicrophone => 'اسمح بالمايك';

  @override
  String get monNotNow => 'مش دلوقتي';

  @override
  String get monHowYouSpend => 'طريقة صرفك';

  @override
  String get monRecordMoreThisMonthTo =>
      'سجّل مصاريف أكتر الشهر ده علشان طريقتك تبان بوضوح.';

  @override
  String monYourBiggestSpendingDayP0(String p0, String p1) {
    return 'أكتر يوم بتصرف فيه: $p0 ($p1)';
  }

  @override
  String get monYourSpendingByWeekday => 'مصاريفك حسب أيام الأسبوع';

  @override
  String get monSpendingDays => 'أيام الصرف';

  @override
  String monChartOfSpendingByWeekday(String p0, String p1) {
    return 'رسم مصاريف أيام الأسبوع. أعلى يوم $p0 بمبلغ $p1.';
  }

  @override
  String get monChartOfSpendingByWeekday2 => 'رسم مصاريف أيام الأسبوع.';

  @override
  String get monRecordMoreToSeeYour => 'سجّل مصاريف أكتر علشان تعرف أيام صرفك.';

  @override
  String get monMonthlyBudget => 'الميزانية الشهرية';

  @override
  String get monSetAMonthlyBudgetTo =>
      'حدد ميزانية شهرية علشان تعرف فاضل معاك كام أول بأول.';

  @override
  String get monSetABudget => 'حدد ميزانية';

  @override
  String get monOverallMonthlyBudget => 'الميزانية الشهرية العامة';

  @override
  String get monComparedWithYourRecordedMonthly =>
      'مقارنة بدخلك الشهري المسجل (مفيش ميزانية)';

  @override
  String get monBudgetAndSpending => 'الميزانية والصرف';

  @override
  String monSpentP02(String p0) {
    return 'صرفت: $p0';
  }

  @override
  String monOverBudgetByP0(String p0) {
    return 'زدت عن الميزانية بـ $p0';
  }

  @override
  String monLeftP03(String p0) {
    return 'فاضل: $p0';
  }

  @override
  String get monRecordedAutomatically => 'اللي اتسجل تلقائيًا';

  @override
  String get monFromBanksAndWallets => 'من البنوك والمحافظ';

  @override
  String get monByHandOrCash => 'يدوي أو كاش';

  @override
  String get monTheseCameFromYourBank => 'دول جايين من رسايل البنك والمحفظة.';

  @override
  String get monMoneyWithPeople => 'فلوس مع الناس';

  @override
  String get monNoDebtsOrLoansYet =>
      'لسه مفيش ديون أو سلف. قول أو اكتب: \"سلفت أحمد 200 جنيه\".';

  @override
  String get monMoneyWithPeopleDebtsAnd => 'فلوس مع الناس (ديون وسلف)';

  @override
  String get monOwedToYou => 'ليك برّه';

  @override
  String get monYouOwe => 'عليك للناس';

  @override
  String monOwesYouP0(String p0) {
    return 'ليك $p0';
  }

  @override
  String monYouOweP0(String p0) {
    return 'عليك $p0';
  }

  @override
  String get monSeeAllPeopleAndDebts => 'شوف كل الناس والديون';

  @override
  String monThisYearYourHighestMonth(String p0, String p1) {
    return 'السنة دي: أعلى شهر صرف كان $p0 ($p1)';
  }

  @override
  String monYourSpendingInP0(String p0) {
    return 'مصاريفك في $p0';
  }

  @override
  String monThisYearP0(String p0) {
    return 'السنة دي ($p0)';
  }

  @override
  String monChartOfTheYearS(String p0) {
    return 'رسم مصاريف السنة. الإجمالي $p0.';
  }

  @override
  String get monYourSmartProfileAndPrivacy => 'ملفك الذكي وخصوصيتك';

  @override
  String get monWhatTheAppLearnedAbout =>
      'اللي التطبيق اتعلمه عنك بيستخدم لخدمتك بس، وتقدر تغيره من هنا.';

  @override
  String monYourSavedPaydayDayP0(String p0) {
    return 'يوم القبض المحفوظ: يوم $p0 من كل شهر.';
  }

  @override
  String monYourSavedIncomeP0(String p0) {
    return 'دخلك الشهري المحفوظ: $p0.';
  }

  @override
  String get aiWeCanTRunThe => 'ما عرفناش نعمل التحليل السنوي دلوقتي.';

  @override
  String get aiConfirmIt => 'أكد العملية';

  @override
  String get aiDone => 'اتعملت';

  @override
  String get aiItDidnTGoThrough => 'ما اتعملتش. جرّب تاني.';

  @override
  String get aiConfirmASensitiveAction => 'تأكيد لعملية حساسة';

  @override
  String aiThisActionP0CanT(String p0) {
    return 'العملية دي ($p0) مش سهل ترجع فيها.';
  }

  @override
  String aiToConfirmTypeExactlyP0(String p0) {
    return 'علشان تأكد، اكتب بالظبط:\n«$p0»';
  }

  @override
  String get aiCancel => 'إلغاء';

  @override
  String get aiConfirm => 'أكد';

  @override
  String get aiSensitive => 'حساسة';

  @override
  String aiDateP0(String p0) {
    return 'التاريخ: $p0';
  }

  @override
  String get aiDoneAndYourRecordsAre => 'اتعملت وحساباتك اتحدثت.';

  @override
  String get aiCancelled => 'اتلغت.';

  @override
  String get aiThisHasExpiredAndCan => 'المدة انتهت، ومش هينفع تتنفذ.';

  @override
  String get aiContinue => 'كمّل التأكيد';

  @override
  String get aiConfirm2 => 'أكد';

  @override
  String get aiLiveCall => 'المكالمة المباشرة';

  @override
  String get aiTheLiveCallComesWith => 'المكالمة المباشرة متاحة في باقة Pro.';

  @override
  String get aiUpgrade => 'رقّي باقتك';

  @override
  String get aiStartALiveCall => 'ابدأ مكالمة مباشرة';

  @override
  String get aiWeLlUseTheMicrophone => 'هنستخدم المايك علشان تكلم المساعد.';

  @override
  String get aiCall => 'اتصل';

  @override
  String get aiWeCouldnTStartThe => 'ما عرفناش نبدأ المكالمة.';

  @override
  String get aiAiCenter => 'مركز AI';

  @override
  String get aiLiveCall2 => 'مكالمة مباشرة';

  @override
  String get aiWhatTheAssistantRemembers => 'ذاكرة المساعد';

  @override
  String get aiPastConversations => 'المحادثات اللي فاتت';

  @override
  String get aiChat => 'المحادثة';

  @override
  String get aiMonthlyReport => 'الشهر';

  @override
  String get aiCompareMonths => 'قارن';

  @override
  String get aiCalls => 'المكالمات';

  @override
  String get aiYearlyReport => 'السنة';

  @override
  String get aiWeNeedInternetToAnswer =>
      'محتاجين نت علشان نرد عليك. اللي كتبته محفوظ.';

  @override
  String get aiNoAnswer => 'المساعد ما ردّش المرة دي. جرّب تاني.';

  @override
  String get aiConnectionLostChecking => 'الاتصال قطع. بنجيب باقي الرد...';

  @override
  String get aiAnswerUnfinished =>
      'الاتصال قطع قبل ما الرد يكمل. رسالتك وصلت، والرد هيظهر هنا أول ما النت يرجع.';

  @override
  String get aiStillAnswering =>
      'المساعد لسه بيرد على رسالتك اللي قبلها. كلامك محفوظ.';

  @override
  String get aiEarlierMessageArrived =>
      'رسالتك اللي قبلها كانت وصلت، وردها ظاهر دلوقتي. كلامك الجديد لسه ما اتبعتش.';

  @override
  String get aiYouReOfflineYourDraft =>
      'إنت من غير نت. اللي كتبته محفوظ، وابعته لما النت يرجع.';

  @override
  String get aiUpgradeToPro => 'اشترك في Pro';

  @override
  String get aiWeCanTLoadYour => 'مش قادرين نجيب رسايلك.';

  @override
  String get aiAskAboutYourSpending => 'اسأل عن مصاريفك...';

  @override
  String get aiSendingNeedsInternet => 'الإرسال محتاج نت...';

  @override
  String aiHiName(String name) {
    return 'أهلًا يا $name';
  }

  @override
  String get aiHiThere => 'أهلًا بيك';

  @override
  String aiFigurePerDay(String amount) {
    return '$amount في اليوم';
  }

  @override
  String aiFigurePerMonth(String amount) {
    return '$amount في الشهر';
  }

  @override
  String aiFigureMonths(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count شهر',
      few: '$count شهور',
      two: 'شهرين',
      one: 'شهر واحد',
    );
    return '$_temp0';
  }

  @override
  String aiFigureTimes(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count مرة',
      few: '$count مرات',
      two: 'مرتين',
      one: 'مرة واحدة',
    );
    return '$_temp0';
  }

  @override
  String get aiAskAboutYourSpendingOr =>
      'اسألني عن مصاريفك أو ميزانيتك، أو قولّي أسجل حاجة.';

  @override
  String get aiTryAsking => 'جرّب تسأل';

  @override
  String get aiThinking => 'بيفكر...';

  @override
  String get aiCompareTwoMonths => 'قارن شهرين';

  @override
  String get aiPickTwoDifferentMonthsTo =>
      'اختار شهرين مختلفين تشوف إيه اللي اتغير وليه.';

  @override
  String get aiFirstMonth => 'الشهر الأول:';

  @override
  String get aiSecondMonth => 'الشهر التاني:';

  @override
  String get aiPickTwoDifferentMonths => 'اختار شهرين مختلفين.';

  @override
  String get aiWeCouldnTCompareThem => 'ما عرفناش نقارن.';

  @override
  String aiComparisonP0AndP1(String p0, String p1) {
    return 'المقارنة ($p0 و$p1)';
  }

  @override
  String aiCompareSpentLess(String p0, String p1, String p2, String p3) {
    return 'صرفت في $p0 $p1، أقل من $p2 بـ $p3.';
  }

  @override
  String aiCompareSpentMore(String p0, String p1, String p2, String p3) {
    return 'صرفت في $p0 $p1، أكتر من $p2 بـ $p3.';
  }

  @override
  String aiCompareSpentSame(String p0, String p1, String p2) {
    return 'صرفت في $p0 زي $p1 بالظبط: $p2.';
  }

  @override
  String get aiCompareNothing =>
      'مفيش عمليات متسجلة في الشهرين دول. سجّل مصاريفك وارجع قارن.';

  @override
  String aiCompareBoth(String p0, String p1, String p2, String p3) {
    return '$p0: $p1 · $p2: $p3';
  }

  @override
  String get aiCompareSpending => 'المصاريف';

  @override
  String get aiCompareIncome => 'الدخل';

  @override
  String get aiCompareNet => 'الصافي (الدخل ناقص المصاريف)';

  @override
  String get aiNewChat => 'محادثة جديدة';

  @override
  String get aiWeCanTLoadYour2 => 'مش قادرين نجيب محادثاتك.';

  @override
  String get aiNoPastConversations => 'مفيش محادثات قبل كده';

  @override
  String get aiStartANewChatWith => 'ابدأ محادثة جديدة مع المساعد';

  @override
  String get aiConversation => 'محادثة';

  @override
  String aiP0P1Messages(String p0, int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count رسالة',
      few: '$count رسايل',
      two: 'رسالتين',
      one: 'رسالة واحدة',
      zero: 'مفيش رسايل',
    );
    return '$p0 • $_temp0';
  }

  @override
  String get aiDeleteTheConversation => 'امسح المحادثة';

  @override
  String aiDeleteTheConversationP0(String p0) {
    return 'تمسح محادثة «$p0»؟';
  }

  @override
  String get aiDelete => 'امسح';

  @override
  String get aiWhatTheAssistantRemembers2 => 'ذاكرة المساعد';

  @override
  String get aiClearAll => 'امسح الكل';

  @override
  String get aiTheAssistantKeepsAFew =>
      'المساعد بيحفظ شوية حاجات أساسية عن عاداتك وأولوياتك علشان ردوده تناسبك، وتقدر تمسح أي حاجة منها هنا.';

  @override
  String get aiWeCanTLoadThe => 'مش قادرين نجيب الذاكرة.';

  @override
  String get aiTheAssistantDoesnTKnow => 'المساعد لسه ما يعرفش تفاصيل عنك';

  @override
  String get aiTheMoreYouTalkThe => 'كل ما تتكلم معاه أكتر، هيفتكر أكتر.';

  @override
  String get aiForgetThis => 'انسى المعلومة دي';

  @override
  String get aiRemovedFromTheAssistantS => 'اتمسحت من ذاكرة المساعد.';

  @override
  String get aiClearAllMemories => 'امسح كل الذاكرة';

  @override
  String get aiDeleteEverythingSavedTheAssistant =>
      'تمسح كل اللي اتحفظ؟ المساعد هيبدأ يتعلمك من الأول.';

  @override
  String get aiWeCouldnTUpdateThe => 'ما عرفناش نحدث التقرير.';

  @override
  String aiReportNotMadeTitle(String p0) {
    return 'تقرير $p0 لسه ما اتعملش';
  }

  @override
  String get aiReportNotMadeBody =>
      'التقرير بيقرا عمليات الشهر ويقولك إيه اللي حصل وتعمل إيه بعد كده. بياخد ثواني.';

  @override
  String aiReportWrittenOn(String day) {
    return 'التحليل اتكتب يوم $day.';
  }

  @override
  String aiReportWrittenBeforeChanges(String day) {
    return 'التحليل اتكتب يوم $day، وسجلاتك اتغيرت بعده. الأرقام اللي فوق هي الحالية.';
  }

  @override
  String get aiMakeTheReport => 'اعمل التقرير';

  @override
  String get aiExportTheReport => 'صدّر التقرير';

  @override
  String get aiWeCouldnTExportThe => 'ما عرفناش نصدر التقرير.';

  @override
  String get aiPreviousMonth => 'الشهر اللي فات';

  @override
  String get aiNextMonth => 'الشهر الجاي';

  @override
  String get aiAnalyzeAgain => 'حلل تاني';

  @override
  String get aiWeCanTLoadThe2 => 'مش قادرين نجيب التقرير.';

  @override
  String get aiLimitedDataRecordMoreThis =>
      'بيانات قليلة: سجّل عمليات أكتر الشهر ده علشان التقرير يبقى أوضح.';

  @override
  String get aiThisMonthSAnalysis => 'تحليل الشهر';

  @override
  String get aiTopConfirmedSpending => 'أعلى بنود الصرف:';

  @override
  String get aiGeneral => 'عام';

  @override
  String get aiYearlyReport2 => 'التقرير السنوي';

  @override
  String aiP0Summary(String p0) {
    return 'ملخص $p0';
  }

  @override
  String get aiNotEnoughDataForThis => 'مفيش بيانات كفاية للسنة دي.';

  @override
  String get aiWeCanTLoadYour3 => 'مش قادرين نجيب مكالماتك.';

  @override
  String get aiTryAgain => 'جرّب تاني';

  @override
  String get aiNoPastCalls => 'مفيش مكالمات قبل كده';

  @override
  String get aiTalkToTheAssistantIn => 'اتكلم مع المساعد بطريقتك عن فلوسك.';

  @override
  String get aiStartANewCall => 'ابدأ مكالمة جديدة';

  @override
  String aiP0MinP1Sec(String p0, String p1) {
    return '$p0 دقيقة و$p1 ثانية';
  }

  @override
  String aiP0Sec(String p0) {
    return '$p0 ثانية';
  }

  @override
  String get aiVoiceCall => 'مكالمة صوتية';

  @override
  String aiDurationP0(String p0) {
    return 'المدة: $p0';
  }

  @override
  String get aiNewCall => 'مكالمة جديدة';

  @override
  String get aiYourPrivacyNeitherTheAudio =>
      'خصوصيتك: إحنا مش بنحفظ صوتك ولا نص المكالمة.';

  @override
  String get aiCallEnded => 'المكالمة خلصت';

  @override
  String get aiTheAudioIsNotRecorded =>
      'الصوت مش بيتسجل ولا بيتحفظ بعد المكالمة.';

  @override
  String get aiReady => 'جاهز';

  @override
  String get aiConnecting => 'بنوصل...';

  @override
  String get aiListeningGoAhead => 'سامعينك، اتكلم...';

  @override
  String get aiThinking2 => 'بيفكر...';

  @override
  String get aiTheAssistantIsSpeaking => 'المساعد بيتكلم...';

  @override
  String get aiPleaseConfirmTheSuggestedAction => 'أكد العملية المقترحة';

  @override
  String get aiReconnecting => 'بنوصل تاني...';

  @override
  String get aiDone2 => 'اتعملت';

  @override
  String get aiCancelled2 => 'اتلغت';

  @override
  String get aiAddACategory => 'ضيف فئة للمشروع';

  @override
  String get aiCategoryNameLikeStockShop =>
      'اسم الفئة (زي: بضاعة، إيجار المحل)';

  @override
  String get aiExpense => 'مصروف';

  @override
  String get aiIncomeOrSales => 'إيراد أو مبيعات';

  @override
  String get aiIcon => 'الأيقونة';

  @override
  String get aiAddTheCategory => 'ضيف الفئة';

  @override
  String get aiEnterTheBusinessNameFirst => 'اكتب اسم المشروع الأول';

  @override
  String get aiWeCouldnTSuggestCategories => 'ما عرفناش نقترح فئات. جرّب تاني.';

  @override
  String get aiYourWorkAccountIsOn => 'حساب الشغل اتفعّل';

  @override
  String get aiWeCouldnTCreateThe => 'ما عرفناش نعمل المشروع.';

  @override
  String get aiDeleteTheWorkAccount => 'تمسح حساب الشغل؟';

  @override
  String get aiIfYouDeleteTheWork =>
      'لو مسحت حساب الشغل:\n• عملياتك هتفضل محفوظة وهتتنقل لحسابك الشخصي.\n• فئاته وقواعده هتتمسح.\n• المسح مابيترجعش.';

  @override
  String get aiConfirmDelete => 'أكد المسح';

  @override
  String get aiWorkAccountDeletedAndIts =>
      'حساب الشغل اتمسح وعملياته اتنقلت للشخصي';

  @override
  String get aiWeCanTDeleteThe => 'مش قادرين نمسح المشروع دلوقتي.';

  @override
  String get aiWorkAccount => 'حساب الشغل';

  @override
  String get aiTheWorkAccountComesWith => 'حساب الشغل متاح في باقة Pro';

  @override
  String get aiKeepYourBusinessSSpending =>
      'افصل مصاريف وإيرادات مشروعك عن مصاريف بيتك.';

  @override
  String get aiUpgradingFromTheAppIs => 'الاشتراك من التطبيق هيتاح قريب';

  @override
  String get aiUpgradeToPro2 => 'اشترك في Pro';

  @override
  String get aiRestaurantsAndFood => 'مطاعم وأكل';

  @override
  String get aiTradeAndRetail => 'تجارة وقطاعي';

  @override
  String get aiServicesAndWorkshops => 'خدمات وورش';

  @override
  String get aiFreelanceAndCompanies => 'شغل حر وشركات';

  @override
  String get aiSomethingElse => 'نوع تاني';

  @override
  String get aiSetUpTheWorkAccount => 'جهز حساب الشغل';

  @override
  String get aiMakeASeparateAccountFor => 'اعمل حساب منفصل لشغلك أو محلك.';

  @override
  String get aiBusinessOrShopName => 'اسم المشروع أو المحل';

  @override
  String get aiField => 'مجال المشروع';

  @override
  String get aiShortDescriptionOptional => 'وصف قصير (اختياري)';

  @override
  String get aiSuggestCategories => 'اقترح فئات';

  @override
  String get aiSuggestedCategoriesReviewThem => 'فئات مقترحة (راجعها)';

  @override
  String get aiChooseTheOnesThatFit => 'اختار اللي يناسب شغلك:';

  @override
  String get aiIncomeAndSales => 'إيراد ومبيعات';

  @override
  String get aiExpenses => 'مصروفات';

  @override
  String get aiCreateTheWorkAccount => 'اعمل حساب الشغل';

  @override
  String get aiCurrentWorkAccount => 'حساب الشغل الحالي';

  @override
  String get aiSwitchedToTheWorkAccount => 'اتحولت لحساب الشغل';

  @override
  String get aiSwitchedToPersonal => 'اتحولت للشخصي';

  @override
  String get aiYouReInTheWork =>
      'إنت دلوقتي في حساب الشغل. المصاريف والدخل اللي بتسجّلهم هيروحوا له، والسلف والتحويلات والعمليات اللي بتيجي من رسايل البنك بتفضل في حسابك الشخصي. ولو بتسجّل مع المساعد، قوله إنها للشغل.';

  @override
  String get aiYouReInPersonalMode =>
      'إنت في الوضع الشخصي. شغّل المفتاح علشان تسجل لشغلك.';

  @override
  String aiBusinessCategoriesP0(String p0) {
    return 'فئات المشروع ($p0)';
  }

  @override
  String get aiIncome => 'إيراد';

  @override
  String get aiDeleteTheCategory => 'امسح الفئة';

  @override
  String get aiAddANewCategory => 'ضيف فئة جديدة';

  @override
  String get aiBusinessPeopleAndSuppliers => 'ناس وموردين المشروع';

  @override
  String aiSuppliersAndCustomersP0(String p0) {
    return 'عدد الموردين والعملاء: $p0';
  }

  @override
  String get aiLinkAnyoneToTheBusiness =>
      'تقدر تربط أي شخص بالمشروع علشان تتابع المستحقات.';

  @override
  String get aiManageContactsAndSuppliers => 'ظبط الناس والموردين';

  @override
  String get aiDeleteTheWorkAccount2 => 'امسح حساب الشغل';

  @override
  String get aiEnterThePersonSName => 'اكتب اسم الشخص الأول';

  @override
  String get aiWeCouldnTAddThem => 'ما عرفناش نضيفه. اتأكد من النت وجرّب تاني.';

  @override
  String get aiAddANewPerson => 'ضيف شخص جديد';

  @override
  String get aiSoYouCanRecordSpending =>
      'علشان تسجل معاه مصاريف أو سلف أو ديون بسهولة.';

  @override
  String get aiName => 'اسم الشخص *';

  @override
  String get aiLikeMohamedIbrahimOrAhmed =>
      'زي: محمد إبراهيم أو أحمد الكهربائي';

  @override
  String get aiRelationOptional => 'صلة القرابة أو الوصف (اختياري)';

  @override
  String get aiLikeColleagueFriendBrother => 'زي: زميل شغل، صاحبي، أخويا...';

  @override
  String get aiSaving => 'بنحفظ...';

  @override
  String get aiSaveThePerson => 'احفظ الشخص';

  @override
  String get aiPeopleAndDebts => 'الناس والديون';

  @override
  String get aiAddAPerson => 'ضيف شخص';

  @override
  String get aiWeCanTLoadYour4 => 'مش قادرين نجيب الناس والديون.';

  @override
  String get aiSearchByNameOrRelation => 'دوّر بالاسم أو صلة القرابة...';

  @override
  String get aiOpenBalances => 'حسابات مفتوحة';

  @override
  String get aiNoResults => 'مفيش نتايج';

  @override
  String get aiNoOpenDebtsAllSettled => 'مفيش ديون مفتوحة، كله متصفي.';

  @override
  String get aiSettled => 'حسابات متصفية';

  @override
  String get aiNoResults2 => 'مفيش نتايج';

  @override
  String get aiNoSettledAccountsYet => 'لسه مفيش حسابات متصفية.';

  @override
  String get aiNetMoneyOut => 'صافي الفلوس برّه';

  @override
  String get aiOwedToYou => 'ليك برّه';

  @override
  String get aiYouOwe => 'عليك برّه';

  @override
  String get aiMergeWithADuplicate => 'ادمج مع شخص مكرر';

  @override
  String get aiDeleteThePerson => 'امسح الشخص';

  @override
  String aiDeleteP0(String p0) {
    return 'تمسح \"$p0\"؟';
  }

  @override
  String get aiTheirRecordedTransactionsStayOnly =>
      'العمليات المسجلة معاه هتفضل. ولو بينكم حساب لسه مفتوح، هيفضل ظاهر باسمه لحد ما يتقفل.';

  @override
  String get aiDeleting => 'بنمسح...';

  @override
  String get aiDelete2 => 'امسح';

  @override
  String get aiMergeDuplicates => 'ادمج المكررين';

  @override
  String get aiChooseTheNameToKeep =>
      'اختار الاسم اللي هيفضل، وكل العمليات هتتنقل عليه.';

  @override
  String get aiNoOtherContactsToMerge => 'مفيش حد تاني تدمج معاه.';

  @override
  String aiChooseWhoToMergeWith(String p0) {
    return 'اختار الشخص اللي هيتدمج مع \"$p0\":';
  }

  @override
  String get aiChooseAContact => 'اختار شخص';

  @override
  String get aiWhichNameStays => 'أنهي اسم يفضل؟';

  @override
  String get aiThisNameStaysAndAll => 'الاسم ده هيفضل وكل العمليات هتتنقل عليه';

  @override
  String get aiMerging => 'بندمج...';

  @override
  String get aiConfirmMerge => 'أكد الدمج';

  @override
  String get aiWeCouldnTMergeThem => 'ما عرفناش ندمج. جرّب تاني.';

  @override
  String appDayP0OfTheMonth(String p0) {
    return 'يوم $p0 في الشهر';
  }

  @override
  String get appStartOfMonth => 'أول الشهر';

  @override
  String get appEndOfMonth => 'آخر الشهر';

  @override
  String get appWeCouldnTSaveYour => 'ما عرفناش نحفظ إجابتك.';

  @override
  String get appBack => 'رجوع';

  @override
  String get appWriteYourAnswerHere => 'اكتب إجابتك هنا...';

  @override
  String get appEnterAValidEgyptianMobile =>
      'اكتب رقم موبايل مصري صحيح: 11 رقم بيبدأ بـ 01';

  @override
  String get appEnterThe6DigitCode => 'اكتب الكود المكون من 6 أرقام';

  @override
  String appYouCanAskForA(String p0) {
    return 'تقدر تطلب كود جديد بعد $p0 ثانية';
  }

  @override
  String get appSignedOutOfThatDevice => 'الجهاز ده خرج من حسابك';

  @override
  String get appTryAgain => 'جرّب تاني';

  @override
  String get appNoSessionsRecorded => 'مفيش أجهزة متسجلة';

  @override
  String get appEnterAValidEgyptianMobile2 =>
      'اكتب رقم موبايل مصري صحيح بيبدأ بـ 01';

  @override
  String get appWeCanTSendA =>
      'مش قادرين نبعت كود دلوقتي. تأكد من النت وجرّب تاني.';

  @override
  String get appEnterThe6DigitCode2 => 'اكتب الكود المكون من 6 أرقام';

  @override
  String get appThatCodeDidnTWork => 'الكود ده ما نفعش.';

  @override
  String get appThePasswordMustBeAt => 'الباسورد لازم يكون 6 حروف على الأقل';

  @override
  String get appTheTwoPasswordsDonT => 'الباسوردين مش زي بعض';

  @override
  String get appWeCouldnTChangeThe => 'ما عرفناش نغير الباسورد.';

  @override
  String get appEnterYourRegisteredNumberAnd =>
      'اكتب رقمك المسجل وهنبعتلك كود على واتساب:';

  @override
  String get appEnterThe6DigitCode3 => 'اكتب الكود اللي وصلك على واتساب:';

  @override
  String get appConfirmTheCode => 'أكد الكود';

  @override
  String get appChooseANewPassword => 'اختار باسورد جديد:';

  @override
  String get appThisMonth => 'الشهر ده';

  @override
  String get appLast3Months => 'آخر 3 شهور';

  @override
  String get exportSpecificYear => 'سنة معينة';

  @override
  String get exportScopeTitle => 'نطاق التصدير';

  @override
  String get exportScopeAll => 'كل العمليات (شخصي وشغل)';

  @override
  String get exportScopePersonal => 'شخصي بس';

  @override
  String get exportScopeBusiness => 'الشغل الحالي بس';

  @override
  String get appEverythingFromTheStart => 'كل العمليات من الأول';

  @override
  String get appCsvFileSpreadsheet => 'ملف CSV (جداول)';

  @override
  String get appExcelFileXlsx => 'ملف Excel (.xlsx)';

  @override
  String get appJsonFile => 'ملف JSON';

  @override
  String get appWeCouldnTPrepareThe =>
      'مقدرناش نجهز الملف دلوقتي. اتأكد من النت وجرّب تاني.';

  @override
  String get appExportMyData => 'صدّر بياناتك';

  @override
  String get appYourDataIsAlwaysYours => 'بياناتك بتاعتك دايمًا';

  @override
  String get appDownloadEverythingYouRecordedIn =>
      'نزّل كل اللي سجلته في ملف تقدر تفتحه على الكمبيوتر.';

  @override
  String get appPeriod => 'الفترة';

  @override
  String get appFileType => 'نوع الملف';

  @override
  String get appYouHaveTheRightTo =>
      'من حقك توصل لبياناتك طبقًا لقانون 151 لسنة 2020.';

  @override
  String get appTheFileIsReady => 'الملف جاهز';

  @override
  String get appPreparingTheFile => 'بنجهز الملف...';

  @override
  String get appExportTheFile => 'صدّر الملف';

  @override
  String get appTermsOfService => 'شروط الخدمة';

  @override
  String get appDataAndPrivacy => 'البيانات والخصوصية';

  @override
  String get app2026SmartspendAiEgypt => '© 2026 SmartSpend AI، مصر';

  @override
  String appPleaseUpdateTheAppFrom(String p0) {
    return 'حدّث التطبيق من المتجر: $p0';
  }

  @override
  String get appPleaseUpdateTheApp => 'لازم تحدّث التطبيق';

  @override
  String get appThisVersionIsNoLonger =>
      'النسخة دي ما بقتش مدعومة. حدّث علشان بياناتك تفضل في أمان.';

  @override
  String appMinimumVersionP0(String p0) {
    return 'أقل نسخة مطلوبة: $p0';
  }

  @override
  String get appYouReOfflineYourSaved =>
      'إنت من غير نت. بياناتك المحفوظة موجودة.';

  @override
  String get appUpdateNow2 => 'حدّث دلوقتي';

  @override
  String get appContinueOffline => 'كمّل من غير نت';

  @override
  String get appThisPageExplainsWhatThe =>
      'الصفحة دي بتقولك التطبيق بيحتفظ بإيه عنك، ومين بيقراه، وتوقفه إزاي.';

  @override
  String get appYouReOfflineChangesSave =>
      'إنت من غير نت. التغييرات بتتحفظ هنا وبتتبعت بعدين.';

  @override
  String get appConnectionError => 'مشكلة في الاتصال.';

  @override
  String get appHaveMonthlyInstallmentsFollowThem =>
      'عندك أقساط شهرية؟ تابعها من هنا';

  @override
  String get appAddAnInstallment => 'ضيف قسط';

  @override
  String appInstallmentsP0(String p0) {
    return 'الأقساط ($p0)';
  }

  @override
  String appP0Month(String p0) {
    return '$p0 / شهر';
  }

  @override
  String get appInstallments => 'الأقساط';

  @override
  String get appWeCanTLoadYour => 'مش قادرين نجيب الأقساط دلوقتي.';

  @override
  String get appNoInstallmentsYet => 'لسه مفيش أقساط';

  @override
  String get appAddAnInstallmentAndWhenever =>
      'ضيف القسط، وكل ما تسجل «دفعت قسط فاليو 800» هنحسبه.';

  @override
  String get appAddYourFirstInstallment => 'ضيف أول قسط';

  @override
  String get appTotalMonthlyInstallments => 'إجمالي الأقساط الشهرية';

  @override
  String appP0ActiveInstallmentsP1Left(String p0, String p1) {
    return 'عندك $p0 أقساط شغالة · الباقي منها $p1';
  }

  @override
  String get appAllYourInstallmentsAreFinished =>
      'خلّصت كل الأقساط. مفيش حاجة شغالة دلوقتي.';

  @override
  String appActiveInstallmentsP0(String p0) {
    return 'الأقساط الشغالة ($p0)';
  }

  @override
  String appFinishedInstallmentsP0(String p0) {
    return 'الأقساط اللي خلصت ($p0)';
  }

  @override
  String get appDeleteTheInstallment => 'امسح القسط';

  @override
  String appDeleteP0ThisCanT(String p0) {
    return 'تمسح قسط «$p0»؟ المسح مابيترجعش.';
  }

  @override
  String get appCancel => 'إلغاء';

  @override
  String get appDelete => 'امسح';

  @override
  String get appWeCouldnTDeleteIt => 'ما عرفناش نمسح القسط. جرّب تاني.';

  @override
  String appTrackingWordP0(String p0) {
    return 'كلمة التتبع: «$p0»';
  }

  @override
  String appP0Month2(String p0) {
    return '$p0 / شهر';
  }

  @override
  String appAllPaidP0OfP1(String p0, String p1) {
    return 'خلصت كلها ($p0 من $p1)';
  }

  @override
  String appPaidP0OfP1(String p0, String p1) {
    return 'اتدفع $p0 من $p1';
  }

  @override
  String appP0Left(String p0) {
    return 'فاضل $p0';
  }

  @override
  String get appPaymentsShareANameWith =>
      'الدفعات اسمها شبه خطة تانية. اربطها بمواعيد القسط علشان تفرق بينهم.';

  @override
  String appAllPaidYouPaidP0(String p0) {
    return 'خلصت الأقساط كلها. دفعت $p0 في المجموع.';
  }

  @override
  String get appEnterANameAtLeast => 'اكتب اسم القسط (حرفين على الأقل)';

  @override
  String get appEnterTheMonthlyAmount => 'اكتب قيمة القسط الشهري';

  @override
  String get appEnterTheNumberOfInstallments =>
      'اكتب عدد الأقساط (قسط واحد على الأقل)';

  @override
  String get appPaidInstallmentsMustBeBetween =>
      'المدفوع لازم يكون بين 0 وإجمالي الأقساط';

  @override
  String get appWeCouldnTAddIt =>
      'ما عرفناش نضيف القسط. اتأكد من النت وجرّب تاني.';

  @override
  String get appSomethingWentWrongTryAgain => 'حصلت مشكلة. جرّب تاني.';

  @override
  String get appNewInstallment => 'قسط جديد';

  @override
  String get appClose => 'اقفل';

  @override
  String get appWheneverYouRecordSpendingWith =>
      'كل ما تسجل مصروف فيه كلمة القسط (زي «دفعت قسط فاليو 800») هنعدّه.';

  @override
  String get appName => 'اسم القسط *';

  @override
  String get appLikeValuPhoneOrThe => 'زي: موبايل فاليو أو قسط التكييف';

  @override
  String get appPaymentWordOptional => 'كلمة الدفع (اختياري)';

  @override
  String get appLikeValuEmptyUsesThe =>
      'زي: فاليو (لو سبتها فاضية هناخد اسم القسط)';

  @override
  String get appMonthlyAmount => 'القسط كام في الشهر *';

  @override
  String get appLike850 => 'زي: 850';

  @override
  String get appTotalInstallments => 'إجمالي الأقساط *';

  @override
  String get appLike12 => 'زي: 12';

  @override
  String get appAlreadyPaid => 'مدفوع منه كام';

  @override
  String get appSave => 'احفظ القسط';

  @override
  String get appLimitReached => 'وصلت للحد';

  @override
  String get appAlmostUsed => 'قربت تخلص';

  @override
  String get appUnlimited => 'من غير حد';

  @override
  String get appUpgradeToPro => 'اشترك في Pro';

  @override
  String get appNotificationSettingsSaved => 'إعدادات الإشعارات اتحفظت';

  @override
  String get appWeCanTCancelRight => 'مش قادرين نلغي دلوقتي.';

  @override
  String get appKeepMyPlan => 'سيب باقتي';

  @override
  String get appShareSmartspendWithYourFriends => 'شارك SmartSpend مع أصحابك';

  @override
  String get appInviteYourFriendsAndFamily =>
      'ادعي أصحابك وأهلك ينظموا مصاريفهم.';

  @override
  String get appLoading => 'بنحمّل...';

  @override
  String get appReadReceiptsWithTheCamera => 'قراءة الفواتير بالكاميرا';

  @override
  String get appKeepWorkApartFromPersonal =>
      'فصل حساب الشغل عن مصاريفك الشخصية';

  @override
  String get appGoalAnalysisAndTheDetailed => 'تحليل الأهداف والتقرير المفصل';

  @override
  String get appNoSponsoredCards => 'من غير إعلانات';

  @override
  String get appYourMonthlyReportOnWhatsapp => 'تقريرك الشهري على واتساب';

  @override
  String get appYouHaveAllOfPro => 'إنت معاك كل مميزات Pro.';

  @override
  String get appYouReOnTheFree => 'إنت على الباقة المجانية.';

  @override
  String get appSeasons => 'مواسم الصرف';

  @override
  String get appWeCanTLoadThis => 'مش قادرين نجيب الموسم دلوقتي.';

  @override
  String appP0ToP1P2More(String p0, String p1, String p2, String p3) {
    return 'من $p0 إلى $p1 · أكتر من السنة اللي فاتت بـ $p2%';
  }

  @override
  String appP0ToP1P2Less(String p0, String p1, String p2, String p3) {
    return 'من $p0 إلى $p1 · أقل من السنة اللي فاتت بـ $p2%';
  }

  @override
  String appP0ToP1SameAs(String p0, String p1, String p2) {
    return 'من $p0 إلى $p1 · نفس السنة اللي فاتت';
  }

  @override
  String appP0ToP1(String p0, String p1) {
    return 'من $p0 إلى $p1';
  }

  @override
  String appWhatP0CostYou(String p0) {
    return '$p0 كلفك كام';
  }

  @override
  String appNoSpendingInP0(String p0) {
    return 'مفيش مصاريف في $p0';
  }

  @override
  String appNothingRecordedFromP0To(String p0, String p1) {
    return 'مفيش حاجة متسجلة من $p0 إلى $p1.';
  }

  @override
  String get appByCategory => 'حسب الفئة';

  @override
  String appP0Transactions(String p0) {
    return '$p0 عملية';
  }

  @override
  String get appDaysInARow => 'يوم ورا بعض';

  @override
  String get appDaysInARow2 => 'يوم ورا بعض';

  @override
  String get appDaysInARow3 => 'يوم ورا بعض';

  @override
  String appYouRecordedP0P1(String p0, String p1) {
    return 'سجلت $p0 $p1';
  }

  @override
  String get appHowDoIRecordMy => 'إزاي أسجّل مصاريفي بسرعة؟';

  @override
  String get appTypeASentenceRecordYour =>
      'من شاشة «تسجيل»، اكتب أو سجّل بصوتك بالمصري عادي زي «قهوة 50 وأوبر 120»، أو صوّر الفاتورة. تقدر تقول أكتر من عملية في نفس الجملة والتطبيق بيقسّمهم ويصنّفهم لوحده.';

  @override
  String get appIsMyFinancialDataSafe =>
      'بياناتي في أمان؟ وإزاي أصدّرها أو أحذف حسابي؟';

  @override
  String get appOnlyYourAccountCanReach =>
      'بياناتك مربوطة بحسابك بس، وتقدر تقفل التطبيق ببصمة أو رمز وتخفي المبالغ من «الإعدادات ← الأمان والخصوصية»، ومن نفس الإعدادات تقدر تصدّر نسخة من بياناتك أو تحذف حسابك بالكامل.';

  @override
  String get appHowDoIChangeWhen => 'إزاي أغيّر يوم القبض وبداية شهري المالي؟';

  @override
  String get appFromMoreMoneyPreferencesChoose =>
      'من «المزيد» ← «الإعدادات» ← «تفضيلات الفلوس»، فعّل يوم القبض واختار اليوم. التقويم والإحصائيات وشاشة التسجيل هيتحسبوا تلقائيًا من يوم قبضك لحد القبض اللي بعده.';

  @override
  String get appWhenWillSupportAnswer => 'الدعم بيرد إمتى؟';

  @override
  String get appOurTeamReadsEveryTicket =>
      'الفريق بيقرا كل طلب وبيرد في أقرب وقت.';

  @override
  String get appYourTicketWasSent => 'طلبك اتبعت';

  @override
  String get appWeCouldnTSendYour => 'ما عرفناش نبعت طلبك.';

  @override
  String get appWeCanTLoadYour2 => 'مش قادرين نجيب طلباتك.';

  @override
  String get appNoPastTickets => 'مفيش طلبات قبل كده';

  @override
  String get appPageNotFound => 'الصفحة مش موجودة';

  @override
  String get appThisPageIsnTHere => 'الصفحة اللي بتدور عليها مش موجودة';

  @override
  String get appTheLinkMayHaveChanged =>
      'الرابط ممكن يكون اتغير أو الصفحة اتمسحت.';

  @override
  String get appBackToHome => 'ارجع للرئيسية';

  @override
  String appActiveSince(String p0) {
    return 'نشط من $p0';
  }

  @override
  String appInstallmentLeft(String p0, String p1, String p2) {
    return '$p0: باقي $p1 من $p2';
  }

  @override
  String get aiSend => 'ابعت';

  @override
  String get cancelPlanAtStore =>
      'الاشتراك بيتلغي من المتجر اللي اشتركت منه، مش من التطبيق. هنفتحلك صفحة اشتراكاتك هناك، ودوس إلغاء على SmartSpend.';

  @override
  String get cancelPlanOpenStore => 'افتح اشتراكاتي في المتجر';

  @override
  String get settingsTitle => 'الإعدادات';

  @override
  String get settingsEntry => 'الإشعارات والشكل والأمان وبياناتك';

  @override
  String aiOpeningMonth(String p0, String p1) {
    return 'صرفت $p0 الشهر ده، وأكبر بند عندك $p1.';
  }

  @override
  String walletsStale(String p0) {
    return '$p0 من أرصدتك ما اتحدثتش من أكتر من أسبوع. حدّثها عشان حساباتك تفضل صح.';
  }

  @override
  String get calOldBalances => 'رقم المتاح مبني على رصيد قديم.';

  @override
  String get calUpdateBalances => 'حدّث';

  @override
  String get statsNextTitle => 'الخطوة الجاية';

  @override
  String statsNextBudget(String p0, String p1) {
    return 'ميزانية $p0 وصلت $p1%. راجعها قبل ما الشهر يخلص.';
  }

  @override
  String get statsNextBudgetAction => 'افتح الميزانيات';

  @override
  String statsNextFirstBudget(String p0) {
    return 'أكبر بند عندك $p0. حط له حد شهري ونبهك قبل ما تعدّيه.';
  }

  @override
  String get statsNextFirstBudgetAction => 'حط ميزانية';

  @override
  String statsNextAsk(String p0) {
    return 'أكبر بند عندك $p0. اسأل المساعد إزاي تقلله.';
  }

  @override
  String get statsNextAskAction => 'اسأل المساعد';

  @override
  String get aiOneQuestion => 'سؤال واحد يخليني أفهمك أحسن';

  @override
  String get aiOneQuestionBody => 'إجابتك بتخلي نصايحي على مقاسك.';

  @override
  String get aiChatStopped => 'المساعد متوقف مؤقتًا. تقدر تسجل مصاريفك عادي.';

  @override
  String get adLabel => 'إعلان';

  @override
  String get helpTicketAnswered => 'اترد عليها';

  @override
  String get helpTicketInProgress => 'بنراجعها';

  @override
  String get helpTicketWaiting => 'مستنية رد';

  @override
  String get helpTicketReply => 'رد فريق الدعم';

  @override
  String get captureAutomaticTitle => 'رسايل البنك';

  @override
  String get captureAutomaticBody =>
      'عملياتك بتتسجل تلقائيًا أول ما توصل رسالة من البنك.';

  @override
  String get captureAutomaticBodyOff =>
      'لما تشغّلها، العمليات اللي في رسايل البنك والمحفظة هتتسجل لوحدها، واللي ناقصه بيانات هيستنى لحد ما تبان.';

  @override
  String captureNoticeRecorded(String what) {
    return 'اتسجلت من رسالة البنك: $what';
  }

  @override
  String get captureNoticeRecordedBare => 'اتسجلت عملية من رسالة البنك.';

  @override
  String get captureNoticeNeedsAnswer => 'محتاجة منك اختيار واحد.';

  @override
  String captureNoticeMore(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'ومعاها $count عملية كمان.',
      few: 'ومعاها $count عمليات كمان.',
      two: 'ومعاها عمليتين كمان.',
      one: 'ومعاها عملية تانية.',
    );
    return '$_temp0';
  }

  @override
  String get captureNoticeOpen => 'افتح';

  @override
  String get captureProblemFailed =>
      'في رسالة بنك ماقدرناش نقراها. افتحها وسجّلها بإيدك.';

  @override
  String get captureProblemDelayed =>
      'رسايل البنك متأخرة شوية، وهنكمّلها لوحدنا.';

  @override
  String get captureOnRow => 'بتتسجل لوحدها. اضغط تشوف الرسايل والإعدادات.';

  @override
  String get walletCaptureLog => 'رسايل البنك';

  @override
  String get walletCaptureLogBody => 'كل رسالة وصلت: اللي اتسجلت واللي اتشالت.';

  @override
  String get captureStateRecorded => 'اتسجلت';

  @override
  String get captureStateProcessing => 'بنقرأ الرسالة';

  @override
  String get captureStateWaiting => 'منتظرين بيانات تكمل العملية';

  @override
  String get captureStateDelayed => 'اتأخرت · هنكمّل لوحدنا';

  @override
  String get captureStateDelayedUpgrade => 'السيرفر بيتحدّث · هنكمّل لوحدنا';

  @override
  String get captureStateDelayedBudget =>
      'قراية الرسايل وصلت حدها · هنكمّل بعدين';

  @override
  String get captureStateDelayedConsent =>
      'مستنية موافقتك على نص الموافقة الجديد';

  @override
  String get captureStateFailed => 'ماقدرناش نقراها · سجّلها بإيدك';

  @override
  String get captureStateHeld => 'محجوزة بسبب حد الباقة';

  @override
  String get captureStateRemoved => 'اتشالت';

  @override
  String get capturePurposeQuestion => 'تحب تحدد كانت في إيه؟';

  @override
  String get capturePurposeOptional => 'اختياري. العملية اتسجلت بالفعل.';

  @override
  String get capturePurposeCategory => 'الفئة';

  @override
  String get capturePurposeSubcategory => 'الفئة الفرعية';

  @override
  String get capturePurposeLabel => 'أو اكتب الغرض، زي مصاريف حضانة';

  @override
  String get capturePurposeSave => 'احفظ التصنيف';

  @override
  String get capturePurposeOwn => 'بين حساباتي';

  @override
  String get capturePurposeCardPayment => 'سداد بطاقتي';

  @override
  String get capturePurposeKeep => 'سيب التصنيف زي ما هو';

  @override
  String get capturePurposeSkip => 'تخطي';

  @override
  String get captureChangeFailed => 'ماقدرناش نحفظ التغيير، جرّب تاني.';

  @override
  String get captureFeeInvalid => 'اكتب رسوم صحيحة أو صفر.';

  @override
  String get capturePrincipalLabel => 'المبلغ قبل الرسوم';

  @override
  String get captureFeeLabel => 'الرسوم';

  @override
  String get captureRenewConsent =>
      'كلام الموافقة على رسايل البنك اتغيّر. اقراه ووافق عشان التسجيل يكمّل.';

  @override
  String get captureAutomaticAiTitle => 'قراءة الذكاء الاصطناعي';

  @override
  String get captureAutomaticAiBody =>
      'كل رسالة بنك بتتقري بالذكاء الاصطناعي بعد ما نخفي الأرقام اللي بنتعرّف عليها. لو قفلته، التسجيل التلقائي بيقف.';

  @override
  String get walletBalanceKindGuessed =>
      'على حسب نوع الكارت. غيّره لو مش مظبوط.';

  @override
  String get walletKindFailed => 'ماقدرناش نحفظ نوع الرصيد، جرّب تاني.';

  @override
  String get walletKindUnknown => 'مش محدد';

  @override
  String get walletKindCash => 'نقدي أو محفظة إلكترونية';

  @override
  String get walletKindBank => 'حساب بنكي';

  @override
  String get walletKindDebit => 'بطاقة خصم مباشر';

  @override
  String get walletKindCredit => 'بطاقة ائتمان';

  @override
  String get walletBalanceKindTitle => 'نوع الرصيد';

  @override
  String get walletBalanceKindBody =>
      'متاح الائتمان مش فلوس نقدية. تحديد النوع بيخلّي الرصيد وحساب المتاح أدق.';

  @override
  String get walletCreditAvailable => 'متاح الائتمان';

  @override
  String get capturePurposePerson => 'الشخص (اختياري)';

  @override
  String get captureAutomaticStopped =>
      'التسجيل التلقائي متوقف لحد ما توافق على القراءة. عملياتك المحفوظة موجودة وتقدر تعدّلها.';

  @override
  String cmPaidOn(String day) {
    return 'اتدفع يوم $day';
  }

  @override
  String cmReceivedOn(String day) {
    return 'اتقبض يوم $day';
  }

  @override
  String get cmReceived => 'اتقبض';

  @override
  String get cmPaid => 'اتدفع';

  @override
  String get cmPartlyPaid => 'اتدفع جزء';

  @override
  String get cmOverdue => 'فات ميعاده';

  @override
  String get cmSkipped => 'اتخطى المرة دي';

  @override
  String get cmPaidOrNot => 'اتدفع؟';

  @override
  String get cmOpen => 'مفتوح';

  @override
  String get cmDue => 'مستني';

  @override
  String get cmNoDate => 'من غير ميعاد';

  @override
  String cmInstallmentOf(String p0, String p1) {
    return '$p0 من $p1';
  }

  @override
  String get cmAmountUnknown => 'المبلغ مش معروف';

  @override
  String get cmAbout => 'حوالي';

  @override
  String get cmGotIt => 'قبضته';

  @override
  String get cmPaidIt => 'دفعته';

  @override
  String get cmEnterAmount => 'اكتب المبلغ اللي اتدفع.';

  @override
  String get cmPayFailed => 'ماقدرناش نسجل الدفع، جرّب تاني.';

  @override
  String get cmPayUnsure =>
      'النت قطع قبل ما نتأكد إن الدفعة اتسجلت. دوس تاني، ومش هتتسجل مرتين.';

  @override
  String cmPayDone(String p0, String p1) {
    return 'تمام، $p0 اتحسبت على $p1.';
  }

  @override
  String cmReceivedTitle(String p0) {
    return 'قبضت $p0';
  }

  @override
  String cmPaidTitle(String p0) {
    return 'دفعت $p0';
  }

  @override
  String cmDueOn(String p0) {
    return 'ميعاده $p0';
  }

  @override
  String get cmAmountPaid => 'المبلغ';

  @override
  String get cmRecordInSpending => 'سجّله في مصاريفي';

  @override
  String get cmRecordInSpendingHint => 'هيتسجل في مكانه ويتحسب على الميعاد ده.';

  @override
  String get cmOffRecordsHint =>
      'حد تاني دفعه أو اتسجل قبل كده: هيتعلّم إنه اتدفع من غير ما يتسجل تاني.';

  @override
  String get cmPaidAlready => 'مسجلة عندك قبل كده؟';

  @override
  String get cmPaidAlreadyHint =>
      'لو الدفعة واحدة من دول اختارها، ومش هتتسجل مرتين.';

  @override
  String get cmRecordNew => 'لأ، سجّلها دلوقتي';

  @override
  String get cmThisIsIt => 'هي دي';

  @override
  String get cmPaidWhen => 'اتدفعت يوم';

  @override
  String get cmReceivedWhen => 'اتقبضت يوم';

  @override
  String get cmPaidFrom => 'من أنهي حساب؟';

  @override
  String get cmReceivedIn => 'على أنهي حساب؟';

  @override
  String get cmNoAccount => 'مش محدد';

  @override
  String cmAboutAmount(String p0) {
    return 'المتوقع حوالي $p0. اكتب اللي اتدفع فعلًا.';
  }

  @override
  String get cmMoreTitle => 'المبلغ أكبر من المطلوب';

  @override
  String cmMoreBody(String p0, String p1) {
    return 'المطلوب $p0، وانت كاتب $p1.';
  }

  @override
  String get cmMoreConfirm => 'أيوه، صح';

  @override
  String get cmMoreFix => 'أعدّل المبلغ';

  @override
  String get cmPastTitle => 'أنهي دول اتدفع؟';

  @override
  String get cmPastBody =>
      'المواعيد دي عدّت. علّم على اللي اتدفع، والباقي هيفضل مفتوح.';

  @override
  String get cmPastAll => 'اتدفعوا كلهم';

  @override
  String cmShowMoreDates(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'كمان $count ميعاد',
      few: 'كمان $count مواعيد',
      two: 'كمان ميعادين',
      one: 'كمان ميعاد',
    );
    return '$_temp0';
  }

  @override
  String get cfName => 'الاسم';

  @override
  String get cfAllInstallments => 'الأقساط كلها كام';

  @override
  String get cfDates => 'المواعيد والمبالغ';

  @override
  String cfPaidAndLeft(String p0, String p1) {
    return 'اتدفع $p0، وفاضل $p1';
  }

  @override
  String get cfNeedAllCount => 'اكتب العدد كله كام.';

  @override
  String cfNeedCountAbovePaid(String p0) {
    return 'العدد كله مينفعش يقل عن اللي اتدفع ($p0).';
  }

  @override
  String personFromCommitments(String p0) {
    return 'منهم $p0 من التزاماتك، مش من عمليات متسجلة.';
  }

  @override
  String cmLeftAmount(String p0) {
    return 'فاضل $p0';
  }

  @override
  String cmCountedAs(String p0) {
    return 'اتحسبت على: $p0';
  }

  @override
  String cmWhichOneAmount(String p0) {
    return 'الـ $p0 دي لأنهي واحد؟';
  }

  @override
  String get cmWhichOne => 'الدفعة دي لأنهي واحد؟';

  @override
  String get cmNoneOfThem => 'مش منهم';

  @override
  String get cmTitle => 'التزاماتي';

  @override
  String get cmAdd => 'ضيف التزام';

  @override
  String get cmLoadFailed => 'ماقدرناش نجيب التزاماتك.';

  @override
  String get cmEmptyTitle => 'سجّل اللي عليك كل شهر';

  @override
  String get cmEmptyBody =>
      'الأقساط والاشتراكات والمدارس والديون والجمعيات في مكان واحد. هنفكرك قبل كل ميعاد، ولما تقول «دفعت قسط التلاجة» هنحسبه لوحده.';

  @override
  String get cmAddFirst => 'ضيف أول التزام';

  @override
  String get cmLeftThisMonth => 'فاضل عليك الشهر ده';

  @override
  String cmPaidOfMonth(String p0, String p1) {
    return 'دفعت $p0 من $p1';
  }

  @override
  String get cmNothingThisMonth => 'مفيش مواعيد الشهر ده';

  @override
  String get cmInstallmentsLeft => 'فاضل في الأقساط';

  @override
  String get cmPaidThisMonth => 'دفعت الشهر ده';

  @override
  String get cmNeedsYou => 'محتاجة رد منك';

  @override
  String get cmComingUp => 'الجاي';

  @override
  String get cmAll => 'كل الالتزامات';

  @override
  String get cmAllGroups => 'الكل';

  @override
  String get cmSayItHint =>
      'لما تدفع، سجّل زي ما بتسجل أي حاجة: «دفعت قسط التلاجة» أو «دفعت نتفليكس». لو متأكدين هنحسبه لوحده، ولو لأ هنسألك.';

  @override
  String get cmGroupInstallments => 'أقساط وقروض';

  @override
  String get cmGroupBills => 'فواتير واشتراكات';

  @override
  String get cmGroupEducation => 'تعليم';

  @override
  String get cmGroupDebts => 'ديون وسلف';

  @override
  String get cmGroupGam3eya => 'جمعيات';

  @override
  String get cmGroupIncome => 'دخل';

  @override
  String get cmGroupEnded => 'منتهية';

  @override
  String get cmPaused => 'متوقف مؤقتًا';

  @override
  String get cmPausedNote =>
      'الالتزام ده متوقف مؤقتًا، ومش هنفكرك بمواعيده لحد ما ترجّعه.';

  @override
  String get cmEnded => 'منتهي';

  @override
  String get cmEndedNote =>
      'الالتزام ده منتهي، ومش بيتحسب في مواعيدك. تقدر ترجّعه في أي وقت.';

  @override
  String get cmNothingOpen => 'مفيش مواعيد مفتوحة';

  @override
  String cmNextOn(String p0) {
    return 'الجاي $p0';
  }

  @override
  String cmOverdueCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count ميعاد فات',
      few: '$count مواعيد فاتت',
      two: 'ميعادين فاتوا',
      one: 'ميعاد فات',
    );
    return '$_temp0';
  }

  @override
  String cmPaidCount(String p0, String p1) {
    return 'دفعت $p0 من $p1';
  }

  @override
  String get cmMoreEntry => 'أقساط، اشتراكات، مدارس، ديون وجمعيات';

  @override
  String get cmSeeAll => 'كل الالتزامات';

  @override
  String get cmQuickEmpty => 'عندك أقساط أو اشتراكات؟ سجّلها ونفكرك بيها';

  @override
  String get cmQuickNothingDue => 'مفيش مواعيد قريبة';

  @override
  String get cmQuickThisOneLate => 'ميعاده فات ولسه ما اتدفعش';

  @override
  String cmQuickNext(String p0, String p1) {
    return '$p0 · $p1';
  }

  @override
  String cmLeftThisMonthLine(String p0) {
    return 'فاضل عليك الشهر ده $p0';
  }

  @override
  String get cmEndTitle => 'تنهي الالتزام ده؟';

  @override
  String cmEndBody(String p0) {
    return '«$p0» هيبطل يظهر ويتحسب. اللي اتدفع منه هيفضل متسجل.';
  }

  @override
  String get cmCancel => 'إلغاء';

  @override
  String get cmEnd => 'أنهيه';

  @override
  String get cmChangeFailed => 'ماقدرناش نحفظ التغيير، جرّب تاني.';

  @override
  String get cmMore => 'اختيارات تانية';

  @override
  String get cmPause => 'وقّفه مؤقتًا';

  @override
  String get cmResume => 'رجّعه';

  @override
  String cmSayToPay(String p0) {
    return 'لما تدفع قول: «$p0»';
  }

  @override
  String get cmReminder => 'التذكير';

  @override
  String get cmFiledUnder => 'بيتسجل في';

  @override
  String get cmYourPayout => 'قبضك من الجمعية';

  @override
  String cmPayoutLine(String p0, String p1) {
    return '$p0 · $p1';
  }

  @override
  String get cmOpenDates => 'المواعيد الجاية';

  @override
  String get cmDoneDates => 'اللي خلص';

  @override
  String get cmAmountVaries => 'المبلغ بيتغير';

  @override
  String get cmOnItsDates => 'على مواعيده';

  @override
  String cmOwedTotal(String p0) {
    return 'الإجمالي $p0';
  }

  @override
  String get cmOnce => 'مرة واحدة';

  @override
  String get cmWeekly => 'كل أسبوع';

  @override
  String get cmYearly => 'كل سنة';

  @override
  String get cmMonthly => 'كل شهر';

  @override
  String cmEveryMonths(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'كل $count شهر',
      few: 'كل $count شهور',
      two: 'كل شهرين',
    );
    return '$_temp0';
  }

  @override
  String cmTimesCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count قسط',
      few: '$count أقساط',
      two: 'قسطين',
      one: 'قسط واحد',
    );
    return '$_temp0';
  }

  @override
  String cmFor(String p0) {
    return 'لـ$p0';
  }

  @override
  String get cmKindInstallment => 'قسط';

  @override
  String get cmKindLoan => 'قرض';

  @override
  String get cmKindProperty => 'قسط شقة أو أرض';

  @override
  String get cmKindCard => 'كارت ائتمان';

  @override
  String get cmKindSchool => 'مدرسة';

  @override
  String get cmKindUniversity => 'جامعة';

  @override
  String get cmKindLessons => 'دروس';

  @override
  String get cmKindRent => 'إيجار';

  @override
  String get cmKindBill => 'فاتورة';

  @override
  String get cmKindSubscription => 'اشتراك';

  @override
  String get cmKindDebt => 'دين';

  @override
  String get cmKindGam3eya => 'جمعية';

  @override
  String get cmKindSalary => 'مرتب';

  @override
  String get cmKindFreelance => 'شغل حر';

  @override
  String get cmKindOther => 'التزام';

  @override
  String get cmNoReminder => 'مفيش تذكير';

  @override
  String get cmOnTheDay => 'يوم الميعاد';

  @override
  String cmDaysBefore(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'قبلها بـ $count يوم',
      few: 'قبلها بـ $count أيام',
      two: 'قبلها بيومين',
      one: 'قبلها بيوم',
    );
    return '$_temp0';
  }

  @override
  String cmReminderAt(String p0, String p1) {
    return '$p0، الساعة $p1';
  }

  @override
  String get cmLinkedAuto => 'اتحسب لوحده';

  @override
  String get cmLinkedByAnswer => 'من إجابتك';

  @override
  String get cmLinkedBySentence => 'من جملتك';

  @override
  String get cmLinkedByYou => 'إنت ربطته';

  @override
  String get cmDeclared => 'اتدفع من غير ما يتسجل';

  @override
  String get cmOtherAmountTitle => 'المبلغ المرة دي';

  @override
  String get cmSave => 'احفظ';

  @override
  String get cmMoveDate => 'غيّر الميعاد المرة دي';

  @override
  String get cmOtherAmount => 'مبلغ تاني المرة دي';

  @override
  String get cmSkipThisTime => 'اتخطاه المرة دي';

  @override
  String get cmUndoChange => 'رجّعه زي ما كان';

  @override
  String cmUnlinkPayment(String p0) {
    return 'فك ربط دفعة $p0';
  }

  @override
  String get cmUnlinkKeeps => 'فك الربط مش بيمسح الدفعة من مصاريفك.';

  @override
  String cmReminderTitle(String p0) {
    return 'تذكير $p0';
  }

  @override
  String get cmRemindMe => 'فكرني قبل الميعاد';

  @override
  String get cmHowEarly => 'قبلها بقد إيه؟';

  @override
  String get cmAtHour => 'الساعة';

  @override
  String get cmDueChecksTitle => 'المواعيد دي عدّت، اتدفعت؟';

  @override
  String get cmDueChecksBody =>
      'لو دوست «تخطي» مش هنسألك عليها تاني، وهتفضل في المواعيد المفتوحة.';

  @override
  String get cmSkip => 'تخطي';

  @override
  String cmWasDueOn(String p0) {
    return 'كان ميعاده $p0';
  }

  @override
  String get cmPaidOffRecords => 'اتدفع بره التسجيل';

  @override
  String get cmNotYet => 'لسه';

  @override
  String cmPayNamed(String p0) {
    return 'دفعت $p0';
  }

  @override
  String cmPayNamedAmount(String p0, String p1) {
    return 'دفعت $p0 · $p1';
  }

  @override
  String get cmDueThatDay => 'عليك تدفع اليوم ده';

  @override
  String get cmPaidThatDay => 'اتدفع اليوم ده';

  @override
  String get cmAddTitle => 'التزام جديد';

  @override
  String get cmWhatIsIt => 'إيه اللي عايز تسجله؟';

  @override
  String get cmTypeSubscription => 'اشتراك';

  @override
  String get cmTypeSubscriptionHint => 'نتفليكس، شاهد، سبوتيفاي…';

  @override
  String get cmTypeInstallment => 'قسط حاجة';

  @override
  String get cmTypeInstallmentHint => 'موبايل، تلاجة، عربية…';

  @override
  String get cmTypeLoan => 'قرض';

  @override
  String get cmTypeLoanHint => 'من بنك أو شركة';

  @override
  String get cmTypeProperty => 'قسط شقة أو أرض';

  @override
  String get cmTypePropertyHint => 'شقة، أرض، شاليه';

  @override
  String get cmTypeSchool => 'مدرسة أو جامعة';

  @override
  String get cmTypeSchoolHint => 'المصاريف على أقساطها';

  @override
  String get cmTypeLessons => 'دروس';

  @override
  String get cmTypeLessonsHint => 'كل شهر لمدرس أو سنتر';

  @override
  String get cmTypeRent => 'إيجار';

  @override
  String get cmTypeRentHint => 'شقة أو محل';

  @override
  String get cmTypeBill => 'فاتورة';

  @override
  String get cmTypeBillHint => 'كهربا، نت، موبايل';

  @override
  String get cmTypeCard => 'كارت ائتمان';

  @override
  String get cmTypeCardHint => 'ميعاد سداد الكارت';

  @override
  String get cmTypeDebt => 'دين أو سلفة';

  @override
  String get cmTypeDebtHint => 'عليك أو ليك عند حد';

  @override
  String get cmTypeGam3eya => 'جمعية';

  @override
  String get cmTypeGam3eyaHint => 'بتدفع كل شهر وتقبض دورك';

  @override
  String get cmTypeIncome => 'مرتب أو دخل';

  @override
  String get cmTypeIncomeHint => 'اللي بتقبضه في ميعاد';

  @override
  String get cmTypeOther => 'حاجة تانية';

  @override
  String get cmTypeOtherHint => 'أي ميعاد دفع تاني';

  @override
  String get cmSearchSubscriptions => 'دوّر على الاشتراك';

  @override
  String get cmSubscriptionsFailed =>
      'ماقدرناش نجيب الاشتراكات. تقدر تكتب اسمه.';

  @override
  String get cmNotInList => 'مش موجود؟ اكتب اسمه';

  @override
  String get cmNeedTitle => 'اكتب اسمه.';

  @override
  String get cmNeedAmount => 'اكتب المبلغ.';

  @override
  String get cmNeedDay => 'اختار الميعاد.';

  @override
  String get cmNeedCount => 'اكتب فاضل كام قسط.';

  @override
  String get cmNeedSchool => 'اكتب اسم المدرسة.';

  @override
  String get cmNeedItems => 'ضيف قسط واحد على الأقل بميعاده ومبلغه.';

  @override
  String get cmNeedPerson => 'اكتب اسم الشخص.';

  @override
  String get cmNeedInstallments => 'اكتب القسط كام وعلى كام مرة.';

  @override
  String get cmNeedMonths => 'اكتب الجمعية كام شهر.';

  @override
  String get cmNeedTurn => 'اكتب دورك، رقم من الشهور.';

  @override
  String cmSchoolTitle(String p0, String p1) {
    return 'مصاريف $p1 · $p0';
  }

  @override
  String cmDebtToMeTitle(String p0) {
    return 'فلوسي عند $p0';
  }

  @override
  String cmDebtOnMeTitle(String p0) {
    return 'سلفة $p0';
  }

  @override
  String cmCardTitle(String p0) {
    return 'كارت $p0';
  }

  @override
  String cmLessonsTitle(String p0, String p1) {
    return '$p0 · $p1';
  }

  @override
  String get cmAdded => 'اتضاف. هنفكرك قبل ميعاده.';

  @override
  String get cmNotInPlan => 'الالتزامات مش متاحة في باقتك دلوقتي.';

  @override
  String get cmSaveFailed => 'ماقدرناش نحفظه، جرّب تاني.';

  @override
  String get cmSaveUnsure =>
      'النت قطع قبل ما نتأكد إنه اتحفظ. دوس حفظ تاني، ومش هيتسجل مرتين.';

  @override
  String get cmPickDay => 'اختار يوم';

  @override
  String get cmLoanWhat => 'القرض ده لإيه؟';

  @override
  String get cmLoanWhatHint => 'زي: قرض بنك مصر';

  @override
  String get cmPropertyWhat => 'اسمه إيه؟';

  @override
  String get cmPropertyWhatHint => 'زي: قسط الشقة';

  @override
  String get cmInstallmentWhat => 'قسط إيه؟';

  @override
  String get cmInstallmentWhatHint => 'زي: التلاجة';

  @override
  String get cmWithWhom => 'مع مين؟ (اختياري)';

  @override
  String get cmWithWhomHint => 'valU، بنك، المعرض…';

  @override
  String get cmInstallmentAmount => 'القسط كام';

  @override
  String get cmNextDay => 'الميعاد الجاي';

  @override
  String get cmRemainingCount => 'فاضل كام قسط (مع الجاي)';

  @override
  String get cmUniversityName => 'اسم الجامعة';

  @override
  String get cmSchoolName => 'اسم المدرسة';

  @override
  String get cmChildName => 'لمين؟ (اختياري)';

  @override
  String get cmChildNameHint => 'زي: محمد';

  @override
  String get cmFeeInstallments => 'أقساط المصاريف';

  @override
  String cmItemDay(int index) {
    return 'ميعاد القسط $index';
  }

  @override
  String get cmItemAmount => 'المبلغ';

  @override
  String get cmAddItem => 'ضيف قسط';

  @override
  String get cmIOwe => 'عليّا';

  @override
  String get cmOwedToMe => 'ليّا';

  @override
  String get cmPersonName => 'اسم الشخص';

  @override
  String get cmPersonNameHint => 'زي: فريدة';

  @override
  String get cmRelation => 'صلته بيك (اختياري)';

  @override
  String get cmRelationHint => 'أختي، صاحبي…';

  @override
  String get cmDebtTotal => 'المبلغ كله';

  @override
  String get cmHowRepaid => 'هيترد إزاي؟';

  @override
  String get cmRepayFlexible => 'على راحته';

  @override
  String get cmRepayOnce => 'مرة في ميعاد';

  @override
  String get cmRepayInstallments => 'على أقساط';

  @override
  String get cmRepayDay => 'هيترد إمتى';

  @override
  String get cmFirstInstallmentDay => 'أول قسط';

  @override
  String get cmHowManyTimes => 'على كام مرة';

  @override
  String get cmGam3eyaName => 'اسم الجمعية (اختياري)';

  @override
  String get cmGam3eyaNameHint => 'زي: جمعية الشغل';

  @override
  String get cmMonthlyShare => 'بتدفع كام كل شهر';

  @override
  String get cmMonthsCount => 'كام شهر';

  @override
  String get cmMyTurn => 'دورك كام';

  @override
  String get cmFirstPaymentDay => 'أول دفعة';

  @override
  String get cmSubscriptionName => 'اسم الاشتراك';

  @override
  String get cmBillWhat => 'فاتورة إيه؟';

  @override
  String get cmBillWhatHint => 'زي: النت';

  @override
  String get cmCardBank => 'كارت أنهي بنك؟';

  @override
  String get cmCardBankHint => 'زي: CIB';

  @override
  String get cmLessonsWhat => 'دروس إيه؟';

  @override
  String get cmLessonsWhatHint => 'زي: دروس الرياضة';

  @override
  String get cmIncomeWhat => 'اسمه إيه؟';

  @override
  String get cmIncomeWhatHint => 'زي: المرتب';

  @override
  String get cmOtherWhat => 'اسمه إيه؟';

  @override
  String get cmAmountVariesSwitch => 'المبلغ بيتغير كل مرة';

  @override
  String get cmIncomeAmount => 'بتقبض كام';

  @override
  String get cmAmount => 'المبلغ';

  @override
  String get cmNextIncomeDay => 'ميعاد القبض الجاي';

  @override
  String get cmRemindBefore => 'فكرني';

  @override
  String get cmAfterSaveHint =>
      'بعد ما تحفظه، لما تسجّل إنك دفعته هنحسبه عليه لوحده لو متأكدين، ولو لأ هنسألك.';

  @override
  String get cfAboutHowMuch => 'بتيجي حوالي كام (اختياري)';

  @override
  String get cfAddAnyway => 'ضيفه تاني';

  @override
  String get cfAddExtra => 'ضيف دفعة';

  @override
  String get cfAllCount => 'من كام قسط';

  @override
  String get cfAutoDebit => 'بتتخصم لوحدها';

  @override
  String get cfAutoFromAccount => 'بيتخصم لوحده من حسابي أو مرتبي';

  @override
  String get cfAutoFromCard => 'بيتخصم لوحده من الكارت';

  @override
  String get cfBankCard => 'تقسيط الكارت';

  @override
  String get cfBoughtWhat => 'اشتريت إيه؟';

  @override
  String get cfBrother => 'أخويا';

  @override
  String get cfCardDueDay => 'آخر ميعاد للسداد';

  @override
  String get cfCardDueHint => 'مكتوب في كشف حساب الكارت';

  @override
  String get cfCardHint =>
      'بنفكرك قبل آخر ميعاد عشان تسدد قبل ما الفوايد تتحسب.';

  @override
  String get cfCardVaries => 'المبلغ بيتغير كل شهر';

  @override
  String get cfContractEnds => 'العقد بيخلص (اختياري)';

  @override
  String get cfDaughter => 'بنتي';

  @override
  String get cfDeveloper => 'المطوّر أو الشركة (اختياري)';

  @override
  String get cfDeveloperHint => 'زي: بالم هيلز';

  @override
  String cfDuplicateBody(String p0) {
    return 'عندك «$p0» متسجل. تفتحه ولا تضيف واحد تاني؟';
  }

  @override
  String get cfDuplicateTitle => 'متسجل قبل كده';

  @override
  String get cfElectricity => 'الكهربا';

  @override
  String get cfExtraHint => 'زي: دفعة الاستلام';

  @override
  String get cfExtras => 'دفعات كبيرة لوحدها (اختياري)';

  @override
  String get cfExtrasHint =>
      'دفعة الاستلام، وديعة الصيانة، أو أي دفعة غير القسط.';

  @override
  String cfExtrasTitle(String p0) {
    return '$p0 · دفعات تانية';
  }

  @override
  String get cfFeeHint =>
      'كل قسط بميعاده ومبلغه، وتقدر تسمّيه (الأتوبيس، الكتب…).';

  @override
  String cfFeesTotal(String p0, String p1) {
    return 'الإجمالي $p0 · فاضل $p1';
  }

  @override
  String get cfFinancedBy => 'بالتقسيط من (اختياري)';

  @override
  String get cfFlexibleOnMeHint =>
      'من غير ميعاد: هيفضل ظاهر لحد ما تسدده، وكل مرة تسجل إنك رجعت جزء هنخصمه.';

  @override
  String get cfFlexibleToMeHint =>
      'من غير ميعاد: هيفضل ظاهر لحد ما يرجعلك، وكل مرة تسجل إنه رجّع جزء هنخصمه.';

  @override
  String get cfFreelance => 'شغل حر';

  @override
  String get cfGam3eyaHolder => 'مين ماسك الجمعية (اختياري)';

  @override
  String get cfGam3eyaHolderHint => 'عشان لما تبعتله القسط نعرف إنه للجمعية';

  @override
  String cfGam3eyaSummary(String p0, String p1, String p2) {
    return 'هتقبض $p0 في دورك (الشهر $p1 من $p2).';
  }

  @override
  String get cfGas => 'الغاز';

  @override
  String get cfGroupAi => 'ذكاء اصطناعي';

  @override
  String get cfGroupMusic => 'موسيقى وكتب صوتية';

  @override
  String get cfGroupOther => 'تعليم وتوصيل وحاجات تانية';

  @override
  String get cfGroupSoftware => 'برامج وتخزين وألعاب';

  @override
  String get cfGroupStreaming => 'أفلام ومسلسلات ورياضة';

  @override
  String get cfHowPaid => 'بيتدفع إزاي؟';

  @override
  String get cfInternet => 'نت البيت';

  @override
  String get cfItemLabel => 'اسمه (اختياري)';

  @override
  String get cfLandline => 'التليفون الأرضي';

  @override
  String get cfLandlord => 'صاحب الشقة (اختياري)';

  @override
  String get cfLeftCount => 'فاضل كام قسط';

  @override
  String cfLeftTotal(String p0, String p1, String p2) {
    return 'فاضل $p0 × $p1 = $p2';
  }

  @override
  String get cfLessonsEnd => 'لحد إمتى (اختياري)';

  @override
  String get cfLoanFor => 'القرض ده لإيه؟ (اختياري)';

  @override
  String cfLoanTitle(String p0) {
    return 'قرض $p0';
  }

  @override
  String get cfMe => 'أنا';

  @override
  String get cfMobile => 'الموبايل';

  @override
  String get cfMoneyIn => 'فلوس داخلالي';

  @override
  String get cfMoneyOut => 'فلوس طالعة مني';

  @override
  String get cfMonthlyInstallment => 'القسط الشهري';

  @override
  String get cfNeedBank => 'اكتب اسم البنك.';

  @override
  String get cfNeedEndAfterStart => 'النهاية لازم تبقى بعد الميعاد الجاي.';

  @override
  String get cfNeedExtras => 'كل دفعة محتاجة ميعاد ومبلغ.';

  @override
  String get cfNeedPaidBelowTotal => 'اللي اتدفع لازم يبقى أقل من الإجمالي.';

  @override
  String get cfNeedTotalCount =>
      'الأقساط كلها لازم تبقى أكتر من الفاضل أو قده.';

  @override
  String get cfNextCharge => 'الخصم الجاي';

  @override
  String get cfNoSuchSubscription => 'مش لاقيينه. اكتب اسمه من تحت.';

  @override
  String cfNthInstallment(int index) {
    return 'القسط $index';
  }

  @override
  String get cfOpenIt => 'افتحه';

  @override
  String get cfPaidByCard => 'بيتخصم لوحده (كارت أو محفظة)';

  @override
  String get cfPaidByHand => 'بدفعه بنفسي';

  @override
  String get cfPaidEvery => 'بيتدفع كل';

  @override
  String get cfPaidSoFar => 'دفعت منهم كام لحد دلوقتي (اختياري)';

  @override
  String get cfPension => 'معاش';

  @override
  String get cfPrice => 'السعر';

  @override
  String get cfReceivedEvery => 'بيتقبض كل';

  @override
  String get cfRemindIncome => 'فكرني';

  @override
  String get cfRemove => 'شيل';

  @override
  String get cfRenews => 'بيتجدد كل';

  @override
  String get cfRentIn => 'إيجار ليّا';

  @override
  String get cfRentOf => 'إيجار إيه؟ (اختياري)';

  @override
  String get cfRentOfHint => 'زي: إيجار الشقة';

  @override
  String get cfRepaidSoFar => 'اتدفع منه كام';

  @override
  String get cfRepeats => 'بيتكرر';

  @override
  String get cfSalary => 'المرتب';

  @override
  String get cfSister => 'أختي';

  @override
  String get cfSon => 'ابني';

  @override
  String get cfSubscriptionNameHint => 'زي: الجيم';

  @override
  String get cfTheShop => 'المحل نفسه';

  @override
  String get cfTrial => 'لسه في فترة تجربة مجانية';

  @override
  String get cfTrialEnds => 'التجربة بتخلص يوم';

  @override
  String get cfTrialHint =>
      'هنفكرك قبلها بيومين، عشان تلغيه لو مش عايزه قبل ما يتخصم.';

  @override
  String get cfUsualCardAmount => 'بتسدد عادة كام (اختياري)';

  @override
  String get cfWater => 'المية';

  @override
  String get cfWhichBank => 'من أنهي بنك؟';

  @override
  String get cfWhichBill => 'فاتورة إيه؟';

  @override
  String cfYearlyCost(String p0) {
    return 'يعني حوالي $p0 في السنة.';
  }

  @override
  String get cfLeftCountHelp => 'مع الجاي';

  @override
  String get cfOptional => 'اختياري';

  @override
  String get cfNeedDifferentTurns => 'كل سهم ليه دور مختلف.';

  @override
  String get cfShares => 'كام سهم؟';

  @override
  String get cfOneShare => 'سهم واحد';

  @override
  String get cfTwoShares => 'سهمين';

  @override
  String get cfThreeShares => '3 أسهم';

  @override
  String get cfSharesHint => 'كل سهم بتدفع قسطه كل شهر وبتقبض عنه مرة في دوره.';

  @override
  String get cfShareAmount => 'قسط السهم الواحد في الشهر';

  @override
  String cfTurnOf(int index) {
    return 'دور السهم $index';
  }

  @override
  String cfGam3eyaSharesSummary(String p0, String p1, String p2) {
    return 'هتدفع $p0 كل شهر، وتقبض $p1 في كل دور: الشهر $p2.';
  }

  @override
  String get cfAnd => ' و';

  @override
  String get cfYourPayouts => 'قبضك من الجمعية';

  @override
  String get keyboardDone => 'تم';

  @override
  String get genericActionFailed => 'ماقدرناش نكمّل العملية دلوقتي. جرّب تاني.';

  @override
  String get saveChangesFailed => 'ماقدرناش نحفظ التعديلات. جرّب تاني.';

  @override
  String get confirmDeleteAction => 'أكد المسح';

  @override
  String get goalEditTitle => 'تعديل الهدف';

  @override
  String get goalEditAction => 'عدّل الهدف';

  @override
  String get goalUpdatedNotice => 'الهدف اتحدّث.';

  @override
  String get goalDeleteConfirmTitle => 'تمسح الهدف؟';

  @override
  String get goalDeleteConfirmBody =>
      'الهدف ده هيتمسح من قايمة أهدافك. المسح مابيترجعش.';

  @override
  String get goalDeletedNotice => 'الهدف اتمسح.';

  @override
  String get savingPlanEndConfirmTitle => 'تنهي خطة التوفير؟';

  @override
  String get savingPlanEndConfirmBody =>
      'الخطة الحالية هتتوقف ومش هتظهر تاني. عملياتك المحفوظة هتفضل زي ما هي.';

  @override
  String get savingPlanEndConfirmAction => 'أنهي الخطة';

  @override
  String get contactEditTitle => 'تعديل بيانات الشخص';

  @override
  String get contactEditAction => 'عدّل البيانات';

  @override
  String get contactUpdatedNotice => 'بيانات الشخص اتحدّثت.';

  @override
  String get commitmentEditTitle => 'تعديل الالتزام';

  @override
  String get commitmentEditAction => 'عدّل الالتزام';

  @override
  String get commitmentUpdatedNotice => 'الالتزام اتحدّث.';

  @override
  String get commitmentLinkTitle => 'اربط بعملية متسجلة';

  @override
  String get commitmentLinkAction => 'اربط بعملية';

  @override
  String get commitmentLinkedNotice => 'اتربطت العملية بالالتزام.';

  @override
  String get commitmentLinkEmpty =>
      'مفيش عمليات قريبة مناسبة تربطها بالموعد ده.';

  @override
  String get categoryCreateTitle => 'تصنيف جديد';

  @override
  String get categoryCreateAction => 'ضيف تصنيف';

  @override
  String get categoryNameLabel => 'اسم التصنيف';

  @override
  String get categoryCreatedNotice => 'التصنيف اتضاف.';

  @override
  String get businessEditTitle => 'تعديل حساب الشغل';

  @override
  String get businessEditAction => 'عدّل الحساب';

  @override
  String get businessCategoryEditTitle => 'تعديل فئة المشروع';

  @override
  String businessActiveBanner(String name) {
    return 'شغّال على حساب الشغل: $name';
  }

  @override
  String get businessSwitchPersonalAction => 'ارجع للشخصي';

  @override
  String get moneyPrefMonthlyIncomeLabel => 'الدخل الشهري المتوقع';

  @override
  String get moneyPrefMonthlyIncomeHint => 'اختياري، بيساعدنا نقارن صرفك بدخلك';

  @override
  String get moneyPrefCurrencyLabel => 'العملة الأساسية';

  @override
  String get moneyPrefSavedNotice => 'تفضيلات الفلوس اتحفظت.';

  @override
  String get upgradeDefaultTitle => 'افتح كل مميزات SmartSpend';

  @override
  String get upgradeDefaultBody =>
      'رقّي لباقة Pro عشان تستفيد بتحليل الأهداف وحساب الشغل وقراءة الفواتير والمكالمات الصوتية.';

  @override
  String get upgradeDefaultCta => 'شوف باقات Pro';

  @override
  String get upgradePaymobCheckoutAction => 'ادفع بالبطاقة أو المحفظة (Paymob)';

  @override
  String get upgradePaymobCancelAction => 'ألغي اشتراك Paymob';

  @override
  String get upgradePaymobCancelConfirmTitle => 'تلغي الاشتراك؟';

  @override
  String get upgradePaymobCancelConfirmBody =>
      'هيفضل اشتراكك شغال لحد آخر الفترة المدفوعة، ومش هيتجدد بعد كده.';

  @override
  String get upgradeRestoreAction => 'رجّع مشترياتي';

  @override
  String get supportCloseTicketAction => 'اقفل الطلب';

  @override
  String get supportCloseConfirmTitle => 'تقفل الطلب ده؟';

  @override
  String get supportCloseConfirmBody =>
      'لو مشكلتك اتحلت تقدر تقفل الطلب. تقدر تبعت طلب جديد في أي وقت.';

  @override
  String get supportTicketClosedNotice => 'الطلب اتقفل.';

  @override
  String get supportMessageRequired => 'اكتب موضوع الطلب وتفاصيله الأول.';

  @override
  String appInfoVersionValue(String version) {
    return 'الإصدار $version';
  }

  @override
  String get appInfoLicensesAction => 'تراخيص البرامج المفتوحة';

  @override
  String get sessionsDeviceCurrent => 'الجهاز ده';

  @override
  String get sessionsDeviceAndroid => 'أندرويد';

  @override
  String get sessionsDeviceIos => 'آيفون';

  @override
  String get sessionsDeviceWeb => 'المتصفح';

  @override
  String get sessionsDeviceUnknown => 'جهاز غير معروف';

  @override
  String get iosShortcutsGuideTitle => 'إعداد اختصارات آيفون';

  @override
  String get iosShortcutsGuideIntro =>
      'وصّل تطبيق الاختصارات عشان رسايل البنك والمحفظة تتبعت لـ SmartSpend أول ما توصل:';

  @override
  String get iosShortcutsGuideStep1 =>
      '1. افتح تطبيق الاختصارات، واختار الأتمتة، ودوس + واختار «رسالة».';

  @override
  String get iosShortcutsGuideStep2 =>
      '2. في «الرسالة تحتوي على» اكتب الكلمة اللي بنكك بيكتبها جنب المبلغ، زي «جم» أو «EGP»، أو اختار البنك في «المرسل». وبعدين اختار «تشغيل فوري».';

  @override
  String get iosShortcutsGuideStep3 =>
      '3. دور على إجراء SmartSpend «تسجيل رسالة بنك»، وحط في «نص الرسالة» محتوى الرسالة، وفي «المرسل» مرسلها.';

  @override
  String get iosShortcutsConnectAction => 'وصّل الاختصارات';

  @override
  String get iosShortcutsConnectedNotice =>
      'اتوصّل تطبيق الاختصارات بالموبايل ده.';

  @override
  String get iosShortcutsReadyTitle =>
      'بنكك بيكتب المبلغ إزاي؟ ضيف الاختصار اللي زي رسايله';

  @override
  String get iosShortcutsReadyStep1 =>
      '1. دوس «ضيف» جنب الكلمة اللي في رسايل بنكك، وبعدين Add Shortcut. لو عندك بنكين بيكتبوا كلمتين مختلفتين، ضيف الاتنين.';

  @override
  String get iosShortcutsReadyStep2 =>
      '2. افتح تطبيق Shortcuts ← Automation، ودوس على الاختصار: خلّي Automation شغّال، وConfirm Before Run مقفول.';

  @override
  String get iosShortcutsReadyHint =>
      'لو ضفت اختصار ورسايل البنك مابتتسجلش، افتحه واتأكد إن مفتاح Automation شغّال.';

  @override
  String get iosShortcutsReadyStep3 =>
      '3. في نفس الصفحة دوس ⓘ ← Privacy، وشغّل Allow Running When Locked عشان يشتغل والتليفون مقفول.';

  @override
  String get iosShortcutsBannerTitle =>
      'الإشعار اللي بيطلع كل مرة («Running…»)';

  @override
  String get iosShortcutsBannerBody =>
      'ده إشعار من iOS نفسه مع أي اختصار بيشتغل لوحده، ومفيهوش زرار يطفيه لاختصار واحد. لو مضايقك: Settings ← Screen Time ← See All App & Website Activity ← Shortcuts ← اقفل Allow Notifications. هتختفي كل إشعارات الاختصارات، وSmartSpend هيفضل يقولك لو رسالة ما اتقرتش.';

  @override
  String iosShortcutExample(String word) {
    return 'زي: «تم خصم 250 $word من كارتك»';
  }

  @override
  String iosShortcutWord(String word) {
    return 'رسايل فيها «$word»';
  }

  @override
  String get iosShortcutSuggested => 'مقترحة ليك';

  @override
  String get iosShortcutAdd => 'ضيف';

  @override
  String get iosShortcutUpdate => 'حدّث';

  @override
  String iosShortcutOn(String when) {
    return 'شغّالة · آخر رسالة $when';
  }

  @override
  String get iosShortcutNewer =>
      'فيه نسخة أحدث من الاختصار ده. دوس «حدّث» وضيفها مكان القديمة.';

  @override
  String get iosShortcutOpenFailed => 'ماقدرناش نفتح رابط الاختصار. جرّب تاني.';

  @override
  String iosShortcutsRunning(String when) {
    return 'رسايل البنك شغّالة · آخر رسالة $when';
  }

  @override
  String get iosShortcutsSetupHow => 'طريقة الإعداد';

  @override
  String get voicePermissionAllowCta => 'متابعة';

  @override
  String get termsSectionUsageTitle => '1. استخدام التطبيق';

  @override
  String get termsSectionUsageBody =>
      'SmartSpend بيساعدك تسجّل فلوسك وتفهمها. مش بنك ومابيحركش فلوس. سجّل بيانات تخصّك أو من حقك تسجّلها، وحافظ على الباسورد بتاعك.';

  @override
  String get termsSectionAiTitle => '2. الذكاء الاصطناعي والميزانية';

  @override
  String get termsSectionAiBody =>
      'الذكاء الاصطناعي ممكن يغلط، فراجع اللي بيتسجّل. كلام المساعد إرشاد مش نصيحة مالية أو بنكية معتمدة.';

  @override
  String get termsSectionPrivacyTitle => '3. حماية البيانات والرسايل';

  @override
  String get termsSectionPrivacyBody =>
      'التطبيق مش بيطلب باسورد البنك ولا الرقم السري بتاع الكارت. تقدر تنزّل بياناتك أو تمسحها في أي وقت. التفاصيل كلها في سياسة الخصوصية.';

  @override
  String get dataStoredSectionServerTitle => 'اللي محفوظ على السيرفر';

  @override
  String get dataStoredSectionServerBody =>
      'اسمك ورقم موبايلك أو إيميلك، وعملياتك ومحافظك وميزانياتك والتزاماتك، ومحادثاتك مع المساعد واللي بيفتكره عنك، وعنوان الـ IP ونوع الجهاز مع كل دخول.';

  @override
  String get dataStoredSectionPhoneTitle => 'اللي محفوظ على الموبايل';

  @override
  String get dataStoredSectionPhoneBody =>
      'جلسة الدخول المشفرة، قفل التطبيق، ونسخة أوفلاين من آخر عملياتك والعمليات المستنية النت.';

  @override
  String get dataStoredSectionDeleteTitle => 'حقوقك في التصدير والمسح';

  @override
  String get dataStoredSectionDeleteBody =>
      'تقدر تنزّل نسخة من بياناتك أو تمسح حسابك نهائيًا في أي وقت من الإعدادات.';

  @override
  String get dataStoredSectionBankBody =>
      'مقفولة لحد ما تشغّلها. الموبايل نفسه بيختار: بيبعت بس رسايل البنوك والمحافظ اللي نعرفها والمرسلين اللي تختارهم. على الآيفون، لو الاختصار ماقالش مين اللي باعت، الرسالة بتتبعت. بنخفي أرقام الموبايلات والكروت والحسابات اللي بنتعرّف عليها قبل ما الذكاء الاصطناعي يقرا الرسالة، وأسماء الناس والمحلات بتفضل. تقدر تلغي أي عملية، أو توقف التسجيل وتمسح بياناته من إعدادات رسايل البنك.';

  @override
  String get dataStoredSectionBankTitle => 'رسايل البنك';

  @override
  String get manualRecordTypeInvestment => 'استثمار';

  @override
  String get manualRecordTypeRefund => 'مرتجع';

  @override
  String get manualRecordContactLabel => 'الشخص (اختياري)';

  @override
  String get manualRecordSubcategoryLabel => 'التصنيف الفرعي (اختياري)';

  @override
  String get voiceCallConnecting => 'بنوصل...';

  @override
  String get voiceCallListening => 'سامعينك، اتكلم...';

  @override
  String get voiceCallEnded => 'المكالمة خلصت';

  @override
  String get iosEntryStartTitle => 'سجّل مصاريف البنك لوحدها';

  @override
  String get iosEntryStartBody =>
      'كل ما توصلك رسالة من البنك أو المحفظة، بتتسجل من غير ما تكتب حاجة.';

  @override
  String get iosEntryStartTime => 'دقيقتين، مرة واحدة بس';

  @override
  String get iosEntryStart => 'ابدأ';

  @override
  String iosEntryContinue(String word) {
    return 'كمّل إعداد «$word»';
  }

  @override
  String get iosEntryContinueBody => 'فاضل خطوة أو اتنين';

  @override
  String iosEntryUpdate(String word) {
    return 'حدّث اختصار «$word»';
  }

  @override
  String get iosEntryUpdateBody => 'فيه نسخة أحسن، ضيفها مكان القديمة';

  @override
  String get iosEntryReady => 'رسايل البنك جاهزة';

  @override
  String get iosEntryReadyBody => 'مستنيين أول رسالة تعدّي';

  @override
  String get iosEntryRunning => 'رسايل البنك شغّالة';

  @override
  String iosEntryRunningBody(String when) {
    return 'آخر رسالة $when';
  }

  @override
  String get iosEntryManage => 'اختصارات الآيفون';

  @override
  String iosEntryManageWorking(String words) {
    return 'شغّالة: $words';
  }

  @override
  String get iosSetupTitle => 'رسايل البنك';

  @override
  String get iosSetupClose => 'اقفل';

  @override
  String get iosSetupLoadFailed => 'ماقدرناش نجيب الاختصارات. جرّب تاني.';

  @override
  String iosSetupStepOf(String step, String total) {
    return 'خطوة $step من $total';
  }

  @override
  String iosSetupWordOf(String index, String total) {
    return 'اختصار $index من $total';
  }

  @override
  String get iosSetupConsentTitle => 'قبل ما نبدأ';

  @override
  String get iosSetupConsentAgree => 'موافق، يلا';

  @override
  String get iosSetupConsentDetails => 'إزاي بنتعامل مع رسايلك';

  @override
  String get iosSetupPickTitle => 'رسايلك مكتوب فيها أنهي كلمة؟';

  @override
  String get iosSetupPickBody =>
      'افتح رسايل بنكك ومحفظتك، وبص على الكلمة اللي جنب المبلغ. اختار كل كلمة بتلاقيها: كل كلمة ليها اختصار.';

  @override
  String get iosSetupPickUnsure =>
      'البنك أو المحفظة ممكن يكتب أي كلمة منهم، بالعربي أو بالإنجليزي. المهم الكلمة نفسها.';

  @override
  String get iosSetupPickNone => 'اختار كلمة واحدة على الأقل';

  @override
  String iosSetupPickContinue(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'كمّل · $count اختصارات',
      two: 'كمّل · اختصارين',
      one: 'كمّل · اختصار واحد',
    );
    return '$_temp0';
  }

  @override
  String iosSetupAddTitle(String word) {
    return 'ضيف اختصار «$word»';
  }

  @override
  String get iosSetupAddBody =>
      'هنفتحلك تطبيق الاختصارات. دوس الزرار الأزرق Add Shortcut وارجع هنا.';

  @override
  String get iosSetupAddAfter =>
      'لما ترجع للتطبيق، هنكمّل معاك من الخطوة الجاية لوحدنا.';

  @override
  String get iosSetupOpenShortcuts => 'افتح الاختصارات';

  @override
  String get iosSetupAddAgain => 'ماظهرش زرار Add Shortcut؟';

  @override
  String get iosSetupAddedAlready => 'ضفته خلاص';

  @override
  String iosSetupTurnOnTitle(String word) {
    return 'شغّل اختصار «$word»';
  }

  @override
  String get iosSetupTurnOnBody =>
      'فاضل 3 لمسات في تطبيق الاختصارات عشان يشتغل لوحده:';

  @override
  String iosSetupTapEdit(String name, String edit) {
    return 'افتح «$name» ودوس $edit';
  }

  @override
  String get iosSetupTapWhere => 'دوس السهم اللي جنب where';

  @override
  String iosSetupTapAutomation(String automation) {
    return 'شغّل مفتاح $automation';
  }

  @override
  String get iosSetupTurnOnMissing => 'مش لاقي الاختصار؟ ضيفه تاني';

  @override
  String get iosSetupTurnedOnAlready => 'شغّلته خلاص';

  @override
  String get iosSetupCheckTitle => 'عندك شكله كده؟';

  @override
  String get iosSetupCheckBody =>
      'لو المفتاح الأول أخضر والتاني مقفول، أول رسالة من البنك هتتسجل لوحدها.';

  @override
  String iosSetupCheckAutomation(String automation) {
    return '$automation أخضر: الاختصار بيشتغل لوحده.';
  }

  @override
  String iosSetupCheckConfirm(String confirm) {
    return '$confirm مقفول: كده مش هيستأذنك كل مرة. لو لقيته أخضر اقفله.';
  }

  @override
  String get iosSetupCheckYes => 'أيوه، كده';

  @override
  String get iosSetupCheckNo => 'لأ، وريني الخطوات تاني';

  @override
  String get iosSetupDoneTitle => 'خلاص، جاهزة';

  @override
  String get iosSetupDoneBody =>
      'أول ما توصلك رسالة من البنك هتتسجل لوحدها، ويجيلك منّا إشعار فيه المبلغ وتقدر تلغيه.';

  @override
  String get iosSetupWaitingFirst => 'مستني أول رسالة';

  @override
  String get iosSetupProof => 'كل اختصار بيبقى «شغّال» أول ما رسالة تعدّي منه.';

  @override
  String get iosSetupNotRecorded => 'وصلتك رسالة بنك وماتسجلتش؟ ضيف شكلها';

  @override
  String get iosSetupNext => 'الخطوة الجاية';

  @override
  String get iosSetupAccountsTitle => 'كروتك ومحافظك';

  @override
  String get iosSetupAccountsBody =>
      'بنعملها من رسايلك لوحدنا، وتقدر تراجعها وتظبطها من هنا';

  @override
  String get iosSetupBannerRow => 'إشعار «Running…» اللي بيظهر كل مرة؟';

  @override
  String get iosSetupDoneOk => 'تمام';

  @override
  String get iosSetupBannerTitle => 'الإشعار اللي بيظهر مع كل رسالة';

  @override
  String get iosSetupBannerBody =>
      'ده من الآيفون نفسه، مش مننا. الآيفون مابيسمحش تقفله لاختصار واحد. الطريقة الوحيدة إنك تقفل إشعارات تطبيق الاختصارات كله:';

  @override
  String iosSetupBannerStepSettings(String settings) {
    return 'افتح $settings';
  }

  @override
  String iosSetupBannerStepShortcuts(String shortcuts) {
    return 'انزل لـ $shortcuts ودوس عليه';
  }

  @override
  String iosSetupBannerStepOff(String notifications) {
    return 'اقفل $notifications';
  }

  @override
  String get iosSetupBannerOk => 'فهمت';

  @override
  String get iosShapeGmExample => 'تم خصم 320.50 جم من حسابك لدى كارفور';

  @override
  String get iosShapeEgpExample =>
      'EGP 320.50 was deducted from your account at CARREFOUR';

  @override
  String get iosShapeGenehExample => 'تم خصم 320.50 جنيه من حسابك لدى كارفور';

  @override
  String get iosShapeGdotMExample => 'تم خصم 320.50 ج.م من حسابك لدى كارفور';

  @override
  String get iosShapeCommon => 'منتشرة';

  @override
  String get iosShapeWorking => 'شغّالة';

  @override
  String get transactionNewAccount => 'حساب جديد';

  @override
  String get transactionAtmCashQuestion =>
      'عايز السحب من الماكينة يزوّد الكاش اللي معاك لوحده؟';

  @override
  String get transactionAtmCashBody =>
      'هنسألك مرة واحدة بس. السحبة بتفضل برا المصروف في الحالتين.';

  @override
  String get transactionAtmCashYes => 'أيوه، دايمًا';

  @override
  String get transactionAtmCashNo => 'لأ، بسجّل الكاش بنفسي';

  @override
  String get transactionAtmCashYesDone =>
      'تمام. أي سحب من الماكينة هيزوّد الكاش لوحده.';

  @override
  String get transactionAtmCashNoDone =>
      'تمام. الكاش مش هيتغيّر لوحده مع السحب.';

  @override
  String get walletKindQuestion => 'ده إيه؟';

  @override
  String get walletKindHandCash => 'كاش في إيدي';

  @override
  String get walletKindHandCashBody => 'الفلوس اللي في محفظتك الجلد';

  @override
  String get walletKindBankCard => 'كارت بنك';

  @override
  String get walletKindBankCardBody => 'فيزا أو ماستركارد أو ميزة';

  @override
  String get walletKindBankAccount => 'حساب في البنك';

  @override
  String get walletKindBankAccountBody => 'جاري أو توفير';

  @override
  String get walletKindMobileWallet => 'محفظة موبايل';

  @override
  String get walletKindMobileWalletBody =>
      'فودافون كاش، أورنج كاش، اتصالات كاش';

  @override
  String get walletCardQuestion => 'الكارت ده بيدفع منين؟';

  @override
  String get walletCardDebit => 'كارت ديبت';

  @override
  String get walletCardDebitBody => 'بيخصم من فلوسك اللي في البنك على طول';

  @override
  String get walletCardCredit => 'كارت كريدت';

  @override
  String get walletCardCreditBody => 'البنك بيسلفك وبتسدد آخر الشهر';

  @override
  String get walletCardPrepaid => 'كارت مسبق الدفع';

  @override
  String get walletCardPrepaidBody => 'كارت بتشحنه';

  @override
  String get walletHandCashHelp =>
      'الكاش مالوش رسايل. كل اللي بتسجله بإيدك أو بصوتك بيتحسب منه، إلا لو قلت إنك دفعت بالكارت.';

  @override
  String get walletMessagesHelpV2 =>
      'رسايله بتروح عليه لوحدها. آخر الأرقام بنحتاجها بس لو عندك أكتر من كارت من نفس البنك.';

  @override
  String get walletLastDigitsLabel => 'آخر أرقام الكارت أو الحساب';

  @override
  String get walletSeenDigits => 'لقيناها في رسايلك:';

  @override
  String walletDigitsTaken(String name) {
    return 'على $name';
  }

  @override
  String get walletNoDigitsQuestion =>
      'البنك مابيكتبش الأرقام؟ اكتب كلمة مميزة';

  @override
  String get walletCreditLimitLabel => 'الحد بتاعه';

  @override
  String get walletCreditOwedLabel => 'عليك كام دلوقتي';

  @override
  String get walletCreditHelp =>
      'الاتنين اختياري. من غير الحد هنوريك «عليك» بس.';

  @override
  String get walletCashBalanceLabel => 'معاك كام دلوقتي؟ (اختياري)';

  @override
  String get walletBalanceOptionalLabel => 'الرصيد دلوقتي (اختياري)';

  @override
  String walletJoinTitle(String name) {
    return 'الكارت ده بيسحب من «$name»؟';
  }

  @override
  String get walletJoinBody =>
      'لو أيوه، هيبقوا حساب واحد برصيد واحد، ورسايل الكارت والحساب تروح عليه.';

  @override
  String get walletJoinYes => 'أيوه، ضمه للحساب';

  @override
  String get walletJoinNo => 'لأ، خليه لوحده';

  @override
  String get walletsGroupCash => 'كاش';

  @override
  String get walletsGroupBanks => 'بنوك وكروت';

  @override
  String get walletsGroupWallets => 'محافظ موبايل';

  @override
  String walletsFromMessagesNew(String count) {
    return '$count حساب جديد من رسايلك. راجعهم.';
  }

  @override
  String get walletsNewTag => 'جديد';

  @override
  String get walletsWaysToPay =>
      'إنستاباي وApple Pay وفوري طرق دفع، مش حسابات: رسايلهم بتروح على الكارت أو الحساب اللي دفعت منه.';

  @override
  String get walletBalanceFromMessages =>
      'الرصيد هيظهر من أول رسالة فيها رصيد.';

  @override
  String get walletBalanceFromMessagesShort => 'الرصيد من أول رسالة';

  @override
  String get walletCreditOwed => 'عليك';

  @override
  String get walletCreditOwedUnknown =>
      'اكتب عليك كام من «تعديل» عشان نتابع المتاح.';

  @override
  String walletCreditAvailableOf(String available, String limit) {
    return 'متاح $available من $limit';
  }

  @override
  String get walletCreditNoLimit => 'حط الحد من «تعديل» عشان نحسب المتاح.';

  @override
  String walletCreditAvailableShort(String amount) {
    return 'متاح $amount';
  }

  @override
  String walletFromMessagesTitle(String source) {
    return 'عملناه من رسايل $source';
  }

  @override
  String walletFromMessagesBody(String kind) {
    return 'شكله $kind. لو مش مظبوط صحّحه.';
  }

  @override
  String get walletFromMessagesKindUnknown =>
      'مش عارفين ده كارت ديبت ولا كريدت. قولنا من «صحّح».';

  @override
  String get walletFromMessagesOk => 'تمام كده';

  @override
  String get walletFromMessagesFix => 'صحّح';

  @override
  String get walletFromMessagesNotMine => 'مش حسابي';

  @override
  String get walletMerge => 'ضمّه لحساب تاني';

  @override
  String get walletMergeBody => 'لو ده كارت على حساب عندك هنا';

  @override
  String walletMergeTitle(String name) {
    return 'تضم «$name» لأنهي حساب؟';
  }

  @override
  String get walletMergeExplain =>
      'عملياته وأرقامه هتنقل للحساب اللي تختاره، وهو هيتمسح. رصيد الحساب التاني بيفضل زي ما هو.';

  @override
  String walletMerged(String name) {
    return 'اتضم لـ $name.';
  }

  @override
  String get walletReviewFailed => 'ماقدرناش نحفظ. جرّب تاني.';

  @override
  String get iosSetupBankPage => 'إعدادات رسايل البنك';

  @override
  String get voiceNotSavedTitle => 'التسجيل ده ماتسجّلش';

  @override
  String get voiceHeardLabel => 'اللي سمعناه';

  @override
  String get voiceRecordAgain => 'سجّلها تاني بالصوت';

  @override
  String get voiceEditWords => 'عدّل الكلام';

  @override
  String get voiceIgnore => 'تجاهل';

  @override
  String get clarifyOriginalLabel => 'الكلام الأصلي';

  @override
  String get clarifyDismiss => 'شيلها';

  @override
  String get clarifyAmountHint => 'اكتب المبلغ';

  @override
  String get clarifyCorrectLabel => 'فيه غلط؟ اكتب العملية كاملة';

  @override
  String get clarifyAnswerNoEntry => 'الرد ده مفيهوش عملية كاملة بمبلغها.';

  @override
  String get outboxEditSentence => 'عدّل الجملة';

  @override
  String get outboxDismissTooltip => 'شيلها من القايمة';

  @override
  String get outboxDismissedNotice => 'اتشالت من القايمة.';

  @override
  String get outboxCheckFirst =>
      'لازم نتأكد الأول إنها ماتسجّلتش قبل كده. جرّب تاني لما النت يرجع.';

  @override
  String get outboxVoiceExpired =>
      'عدّى عليه يوم من غير ما يتبعت، فمسحنا الصوت من الموبايل. سجّله تاني.';

  @override
  String pendingTrayCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count عملية لسه ماتسجّلتش',
      few: '$count عمليات لسه ماتسجّلتش',
      two: 'عمليتين لسه ماتسجّلتش',
      one: 'عملية واحدة لسه ماتسجّلتش',
    );
    return '$_temp0';
  }

  @override
  String pendingTrayNeedsReplyCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count محتاجين ردك',
      few: '$count محتاجين ردك',
      two: 'اتنين محتاجين ردك',
      one: 'واحدة محتاجة ردك',
    );
    return '$_temp0';
  }

  @override
  String pendingTrayWaitingCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count مستنيين الإرسال',
      few: '$count مستنيين الإرسال',
      two: 'اتنين مستنيين الإرسال',
      one: 'واحدة مستنية الإرسال',
    );
    return '$_temp0';
  }

  @override
  String get pendingTraySectionNeedsYou => 'محتاجة رد أو مراجعة';

  @override
  String get pendingTraySectionWaiting => 'مستنية النت أو الإرسال';

  @override
  String get pendingTrayClearAll => 'شيل الكل';

  @override
  String get pendingTrayClearAllTitle => 'تشيل كل العمليات اللي لسه ماتسجّلتش؟';

  @override
  String get pendingTrayClearAllBody => 'العمليات دي مش هتتسجّل في مصاريفك.';

  @override
  String get pendingTrayClearedNotice => 'اتشالت القايمة كلها.';

  @override
  String get moneyPrefsFixedPaydayToggle => 'عندي يوم قبض ثابت';

  @override
  String get moneyPrefsCalendarMonthHint =>
      'شهرك المالي هيتحسب من أول كل شهر ميلادي (يوم 1 لآخر الشهر).';

  @override
  String moneyPrefsCyclePreview(String start, String end) {
    return 'شهرك المالي: من يوم $start ليوم $end';
  }

  @override
  String get profileProfessionLabel => 'الشغل أو المهنة (اختياري)';

  @override
  String get profileProfessionHint =>
      'مثلاً: مهندس، دكتورة، محاسب — لوجي وحازم بينادوك بلقبك في المكالمات.';

  @override
  String get captureSettingsButton => 'إعدادات رسايل البنك';

  @override
  String get captureStatusActive => 'التسجيل التلقائي شغّال';

  @override
  String get captureStatusAllSet => 'كل العمليات مكتملة';

  @override
  String get captureSectionNeedsReview => 'محتاج مراجعتك';

  @override
  String get captureSectionCompleted => 'اتسجلت بالكامل';

  @override
  String get captureEmptyHistory =>
      'لسه مفيش رسايل بنك اتسجلت. أول رسالة توصلك هتظهر هنا.';

  @override
  String get captureRowActions => 'خيارات العملية';

  @override
  String get captureUndoRecording => 'تراجع عن التسجيل';

  @override
  String get notificationsFilterAdmin => 'الإدارة';

  @override
  String get notificationsAdminBadge => 'لوحة الإدارة';

  @override
  String get sessionsCountSingle => 'داخل من الموبايل ده بس';

  @override
  String sessionsCountMultiple(int count) {
    return 'داخل من $count أجهزة';
  }

  @override
  String get sessionsSectionCurrent => 'الجهاز الحالي';

  @override
  String get sessionsSectionOthers => 'أجهزة تانية';

  @override
  String get sessionsRevokeOthers => 'اخرج من كل الأجهزة التانية';

  @override
  String get sessionsRevokeOthersConfirm =>
      'تخرج من كل الأجهزة التانية وتسيب الموبايل ده بس؟';

  @override
  String get sessionsRevokeOthersDone => 'خرجت من كل الأجهزة التانية.';

  @override
  String get passwordResetAskedTitle => 'حد طلب باسورد جديد لحسابك';

  @override
  String get passwordResetAskedBody =>
      'الطلب جه بكود على رقم تليفونك. لو إنت، وافق وكمّل من التليفون التاني. لو مش إنت، ارفض وغيّر الباسورد من «الملف الشخصي».';

  @override
  String get passwordResetMine => 'ده أنا، وافق';

  @override
  String get passwordResetNotMine => 'مش أنا، ارفض';

  @override
  String get passwordResetApproved =>
      'وافقت. قدامك ساعة تختار الباسورد الجديد من التليفون التاني.';

  @override
  String get passwordResetRefused =>
      'رفضنا الطلب. غيّر الباسورد دلوقتي عشان حسابك يبقى في أمان.';

  @override
  String get changePasswordTitle => 'غيّر الباسورد';

  @override
  String get changePasswordBody =>
      'هنخرّج كل الأجهزة التانية من حسابك، ولو رابط حساب Google هيتفك.';

  @override
  String get changePasswordCurrent => 'الباسورد الحالي';

  @override
  String get changePasswordDone =>
      'اتغيّر الباسورد، وخرجت من كل الأجهزة التانية.';

  @override
  String get changePasswordFields => 'اكتب الباسورد الحالي والجديد.';

  @override
  String get numberHasAccountTitle => 'الرقم ده عليه حساب';

  @override
  String get numberHasAccountBody =>
      'ممكن يكون حسابك القديم، ومصاريفك لسه فيه. لو نسيت الباسورد، اختار «نسيت الباسورد؟» من صفحة الدخول. لو بدأت حساب جديد، مش هتقدر تدخل الحساب القديم بالرقم ده.';

  @override
  String get numberHasAccountMine => 'ده حسابي، هدخل عليه';

  @override
  String get numberHasAccountNew => 'مش حسابي، ابدأ حساب جديد';

  @override
  String get numberOnOtherAccountTitle => 'الرقم ده على حساب تاني';

  @override
  String get numberOnOtherAccountBody =>
      'لو الحساب التاني بتاعك، ادخل عليه وهتلاقي مصاريفك. لو نقلت الرقم لحسابك ده، مش هتقدر تدخل الحساب التاني بيه.';

  @override
  String get numberOnOtherAccountMove => 'انقل الرقم لحسابي ده';

  @override
  String get numberOnOtherAccountLeave => 'سيبه مكانه';

  @override
  String sessionsDeviceBrowserNamed(String browser, String os) {
    return '$browser · $os';
  }

  @override
  String get helpFaqCaptureQ => 'إزاي أربط رسايل البنك عشان تتسجّل لوحدها؟';

  @override
  String get helpFaqCaptureA =>
      'من «المزيد» ← «رسايل البنك» تقدر تفعّل التسجيل التلقائي (بالاختصارات على الآيفون أو إشعارات التطبيقات على أندرويد). أي عملية بتتسجل فورًا وتقدر تراجعها أو تتراجع عنها في أي وقت.';

  @override
  String get helpFaqPaydayLeftQ => 'إزاي «المتاح لحد القبض» بيتحسب في التقويم؟';

  @override
  String get helpFaqPaydayLeftA =>
      'التطبيق بيجمع رصيد محافظك النقدية (الكاش وحسابات البنك والمحافظ، بدون الكريدت) ويطرح منها الالتزامات اللي ميعادها قبل يوم القبض ولسه مادفعتش.';

  @override
  String get helpFaqCardsQ => 'إيه الفرق بين كارت الديبت والكريدت في المحافظ؟';

  @override
  String get helpFaqCardsA =>
      'كارت الديبت بيخصم من رصيدك الفعلي في البنك، أما كارت الكريدت فبيتابع «عليك كام» والمتاح من الحد الائتماني، ومابيتخصمش من رصيدك النقدي المتاح.';

  @override
  String get callStatusConnecting => 'بنوصّل المكالمة…';

  @override
  String get callStatusListening => 'سامعك. اتكلم.';

  @override
  String get callStatusListeningText => 'اكتب سؤالك تحت.';

  @override
  String get callStatusUserSpeaking => 'بسمعك…';

  @override
  String get callStatusThinking => 'بيفكّر…';

  @override
  String callStatusSpeaking(String name) {
    return '$name بيتكلم';
  }

  @override
  String get callStatusAwaiting => 'في مسودة مستنية ردّك';

  @override
  String get callStatusPaused => 'المكالمة متوقفة مؤقتاً';

  @override
  String get callStatusReconnecting => 'الخط قطع. بنرجّعه…';

  @override
  String get callWaitRecords => 'بيراجع حساباتك…';

  @override
  String get callWaitReport => 'بيجهّز التقرير…';

  @override
  String get callWaitMemory => 'بيفتكر…';

  @override
  String get callWaitPrice => 'بيدوّر على السعر…';

  @override
  String get callWaitGuide => 'بيشوف الخطوات…';

  @override
  String get callWaitSaving => 'بيسجّل…';

  @override
  String get callWaitAnalysis => 'بيحلّل السؤال…';

  @override
  String get callWaitMarket => 'بيشوف سعر السوق…';

  @override
  String get callWaitSearch => 'بيدوّر…';

  @override
  String callDurationLabel(String time) {
    return 'مدة المكالمة $time';
  }

  @override
  String get callMicOn => 'الميكروفون';

  @override
  String get callMicOff => 'الميكروفون مقفول';

  @override
  String get callRouteLabel => 'الصوت';

  @override
  String get callRouteSpeaker => 'السماعة';

  @override
  String get callRouteEarpiece => 'سماعة الودن';

  @override
  String get callRouteBluetooth => 'بلوتوث';

  @override
  String get callRouteWired => 'السماعات';

  @override
  String get callRoutePickerTitle => 'الصوت يطلع منين؟';

  @override
  String get callRouteBluetoothAllow => 'سماعات البلوتوث';

  @override
  String get callEnd => 'إنهاء';

  @override
  String get callResume => 'كمّل';

  @override
  String get callMinimize => 'صغّر المكالمة';

  @override
  String callTypeHint(String name) {
    return 'اكتب لـ$name';
  }

  @override
  String get callSend => 'ابعت';

  @override
  String get callTypeToggle => 'اكتب';

  @override
  String get callNoticeMicDenied =>
      'الميكروفون مش مسموح. تقدر تكتب والرد هيوصلك بالصوت. ولو عايز تتكلم، اسمح بالميكروفون من إعدادات التليفون.';

  @override
  String get callNoticeAudioUnavailable =>
      'الصوت مش شغال دلوقتي. تقدر تكتب والرد هيوصلك.';

  @override
  String get callNoticeInterrupted =>
      'مكالمة تانية أو تطبيق تاني أخد الصوت، والدقايق واقفة. ارجع هنا أو اضغط «كمّل» لما الصوت يفضى.';

  @override
  String get callFailedCouldNotStart =>
      'ماقدرناش نبدأ المكالمة. اتأكد من النت وجرّب تاني.';

  @override
  String get callFailedCouldNotReach =>
      'ماقدرناش نوصل للمكالمة. اتأكد من النت وجرّب تاني.';

  @override
  String get callFailedUseChat => 'كمّل في الشات';

  @override
  String get callUnavailable => 'المكالمة الصوتية مش متاحة دلوقتي.';

  @override
  String get callEndTimeLimit => 'الوقت المسموح للمكالمة خلص.';

  @override
  String get callEndMonthUsed => 'دقايق المكالمات بتاعة الشهر ده خلصت.';

  @override
  String get callEndDailyCap => 'وصلت لحد المكالمات النهارده.';

  @override
  String get callEndInactive => 'قفلنا المكالمة لأنها سكتت فترة طويلة.';

  @override
  String get callEndProvider => 'الخدمة وقفت لحظة. جرّب تاني بعد شوية.';

  @override
  String get callEndNetwork => 'الخط قطع ومرجعش. المكالمة اتقفلت.';

  @override
  String get callEndServer => 'المكالمة اتقفلت. جرّب تاني.';

  @override
  String get callSummaryDone => 'اتسجّل';

  @override
  String get callSummaryNotDone => 'ماتنفّذش';

  @override
  String get callSummaryNothing => 'مفيش حاجة اتسجّلت في المكالمة دي.';

  @override
  String get callClose => 'تمام';

  @override
  String get callDraftConfirm => 'تأكيد';

  @override
  String get callDraftCancel => 'إلغاء';

  @override
  String get callDraftExecuting => 'بينفّذ…';

  @override
  String get callDraftDone => 'اتعملت';

  @override
  String get callDraftCancelled => 'اتلغت';

  @override
  String get callDraftExpired => 'المسودة انتهت';

  @override
  String get callDraftFailed => 'ما اتعملتش';

  @override
  String get callDraftTapOnly => 'التأكيد من هنا بالضغط بس';

  @override
  String get callCardTotal => 'الإجمالي';

  @override
  String callPriceSource(String source) {
    return 'المصدر: $source';
  }

  @override
  String callPriceAsOf(String time) {
    return 'الساعة $time';
  }

  @override
  String get callGuideOpen => 'افتح الصفحة';

  @override
  String callIntroTitle(String name) {
    return 'كلّم $name بصوتك';
  }

  @override
  String get callIntroBody =>
      'هنفتح الميكروفون طول المكالمة علشان نسمعك ونرد عليك بالصوت. الصوت بيتعالج وقت المكالمة بس، وإحنا مش بنحفظه.';

  @override
  String get callBusyTitle => 'تحب نبلّغك لما خط يفضى؟';

  @override
  String get callBusyNotify => 'ابعتلي إشعار لما خط يفضى';

  @override
  String get callBusyChat => 'كمّل بالكتابة في الشات';

  @override
  String get callBusyNotifyDone =>
      'تمام، هنبعتلك إشعار أول ما خط يفضى خلال ساعتين.';

  @override
  String get callBusyNotifyOff =>
      'الإشعارات مقفولة. افتحها من إعدادات الموبايل علشان نقدر نبلّغك.';

  @override
  String get callBarTitle => 'مكالمة شغالة';

  @override
  String get callBarOpen => 'افتح المكالمة';

  @override
  String callNotifTitle(String name) {
    return 'مكالمة مع $name';
  }

  @override
  String get callNotifText => 'المكالمة شغالة. اضغط للرجوع ليها.';

  @override
  String get callNotifChannel => 'المكالمة الصوتية';

  @override
  String get callCaptionsOf => 'الكلام على الشاشة';

  @override
  String get aiReceiptUndo => 'تراجع';

  @override
  String get aiReceiptUndone => 'تم التراجع';

  @override
  String get aiReceiptUndoFailed => 'ما عرفناش نتراجع. ممكن تكون المدة خلصت.';

  @override
  String get aiWhatsAppConversationBadge => 'واتساب';

  @override
  String get aiDraftActionFailed => 'ما عرفناش ننفّذ الطلب. جرّب تاني.';

  @override
  String get whatsappTitle => 'المساعد على واتساب';

  @override
  String get whatsappEntrySubtitle =>
      'اربط واتسابك وسجّل مصاريفك واسأل المساعد';

  @override
  String get whatsappUnavailableTitle => 'الواتساب مش متاح دلوقتي';

  @override
  String get whatsappUnavailableBody =>
      'الميزة دي لسه ما اتفعّلتش. ارجع تاني قريب.';

  @override
  String get whatsappLinkedTitle => 'واتسابك مربوط';

  @override
  String whatsappLinkedNumber(String number) {
    return 'مربوط على $number';
  }

  @override
  String get whatsappLinkedPhoneAccount =>
      'حسابك برقم موبايل، فواتسابك واصل على نفس الرقم من غير ربط.';

  @override
  String get whatsappNotLinkedTitle => 'اربط واتسابك بحسابك';

  @override
  String get whatsappNotLinkedBody =>
      'هتقدر تبعت مصاريفك كتابة أو فويس أو صورة فاتورة، وتسأل المساعد من واتساب، وتستلم تقريرك الشهري.';

  @override
  String get whatsappLinkAction => 'افتح واتساب واربط حسابي';

  @override
  String get whatsappLinkStepTitle => 'كود الربط جاهز';

  @override
  String get whatsappLinkStepBody =>
      'لو واتساب ما فتحش لوحده، ابعت الكود ده لحساب SmartSpend على واتساب خلال 10 دقايق:';

  @override
  String get whatsappCopyCode => 'انسخ الكود';

  @override
  String get whatsappCodeCopied => 'اتنسخ الكود.';

  @override
  String get whatsappOpenAgain => 'افتح واتساب تاني';

  @override
  String get whatsappUnlinkAction => 'فك ربط واتساب';

  @override
  String get whatsappUnlinkConfirmTitle => 'تفك ربط واتساب؟';

  @override
  String get whatsappUnlinkConfirmBody =>
      'مش هتقدر تسجّل أو تكلم المساعد من واتساب غير لما تربطه تاني. عملياتك المحفوظة هتفضل زي ما هي.';

  @override
  String get whatsappUnlinkedNotice => 'اتفك ربط واتساب.';

  @override
  String get whatsappConsentsSection => 'رسايل واتساب اللي توصلك';

  @override
  String get whatsappConsentReportsTitle => 'التقرير الشهري والسنوي';

  @override
  String get whatsappConsentReportsBody =>
      'ملخص شهرك المالي بعد ما يقفل، وتقريرك السنوي في Pro.';

  @override
  String get whatsappConsentRemindersTitle => 'تذكيرات الالتزامات';

  @override
  String get whatsappConsentRemindersBody =>
      'تنبيه قبل ميعاد الفواتير والأقساط المهمة.';

  @override
  String get whatsappConsentMarketingTitle => 'العروض والتحديثات';

  @override
  String get whatsappConsentMarketingBody => 'أخبار الميزات الجديدة والعروض.';

  @override
  String get whatsappConsentsSaved => 'اتحفظت موافقات واتساب.';

  @override
  String get whatsappLoadFailed => 'مش قادرين نجيب حالة واتساب دلوقتي.';

  @override
  String get whatsappOpenFailed =>
      'ما عرفناش نفتح واتساب. انسخ الكود وابعته بنفسك.';

  @override
  String get whatsappCheckStatus => 'حدّث الحالة';

  @override
  String get walletsUpdateNow => 'حدّث دلوقتي';

  @override
  String get walletStaleTag => 'رصيد قديم';

  @override
  String get walletQuickUpdateTitle => 'حدّث أرصدتك';

  @override
  String get walletQuickUpdateSubtitle =>
      'اكتب الرصيد اللي معاك دلوقتي في كل حساب، أو أكّده لو لسه زي ما هو.';

  @override
  String get walletQuickUpdateConfirm => 'تأكيد وحفظ';

  @override
  String get walletQuickUpdateDone => 'اتحدثت الأرصدة.';

  @override
  String get walletQuickUpdateOpenAll => 'افتح كل المحافظ';

  @override
  String get walletQuickUpdateBalanceLabel => 'الرصيد دلوقتي';

  @override
  String get walletDetailStaleNotice =>
      'الرصيد ده ما اتحدثش من أكتر من أسبوع. أكّده أو عدّله عشان حساباتك تفضل صح.';

  @override
  String get receiptModeSingle => 'عملية واحدة';

  @override
  String get receiptModeByCategory => 'حسب الفئة';

  @override
  String get receiptModeItemized => 'كل بند لوحده';

  @override
  String get receiptReviewTitle => 'مراجعة الفاتورة';

  @override
  String receiptDateUsePrinted(String p0) {
    return 'تاريخ الفاتورة: $p0';
  }

  @override
  String get receiptDateUseToday => 'تاريخ النهارده';

  @override
  String get receiptWarnMathMismatch =>
      'مجموع البنود مختلف عن الإجمالي المطبوع — راجع المبلغ قبل الحفظ.';

  @override
  String get receiptWarnOldDate =>
      'تاريخ الفاتورة قديم — هتتسجل بتاريخ النهارده إلا لو اخترت تاريخ الفاتورة.';

  @override
  String get receiptWarnBlurry =>
      'الصورة مش واضحة أوي — اتأكد من الأرقام قبل الحفظ.';

  @override
  String get receiptWarnHandwritten =>
      'فاتورة مكتوبة بخط اليد — راجع المبلغ والبنود كويس.';

  @override
  String get receiptWarnWordsMismatch =>
      'المبلغ بالأرقام مختلف عن المكتوب بالحروف — اتأكد منه قبل الحفظ.';

  @override
  String get receiptWarnLinesMissing =>
      'فيه بنود في الفاتورة ماقريناهاش. راجع الإجمالي قبل الحفظ.';

  @override
  String get receiptRest => 'باقي الفاتورة';

  @override
  String receiptExtrasIncluded(String p0) {
    return 'شامل الضريبة والخدمة (+$p0) موزّعة نسبيًا على البنود';
  }

  @override
  String receiptDiscountApplied(String p0) {
    return 'بعد الخصم (-$p0) موزّع نسبيًا على البنود';
  }

  @override
  String receiptSaveOne(String p0) {
    return 'حفظ ($p0)';
  }

  @override
  String receiptSaveMany(String p0, String p1) {
    return 'حفظ $p0 عمليات ($p1)';
  }

  @override
  String get receiptPreviewPhoto => 'شوف صورة الفاتورة';

  @override
  String get receiptDetailsSection => 'تفاصيل الفاتورة';

  @override
  String get receiptSubtotalLabel => 'المجموع الفرعي';

  @override
  String get receiptTaxLabel => 'الضريبة';

  @override
  String get receiptServiceLabel => 'الخدمة';

  @override
  String get receiptDeliveryLabel => 'التوصيل';

  @override
  String get receiptDiscountLabel => 'الخصم';

  @override
  String get receiptTotalLabel => 'إجمالي الفاتورة';

  @override
  String notMineTitleAccount(String name) {
    return '«$name» مش بتاعك؟';
  }

  @override
  String notMineTitleCard(String digits) {
    return 'كارت آخره $digits مش بتاعك؟';
  }

  @override
  String notMineTitleSender(String sender) {
    return 'رسايل $sender مش بتاعتك؟';
  }

  @override
  String get notMineAnyBank => 'أي بنك';

  @override
  String notMineWhatDigits(String bank, String digits) {
    return 'من النهارده، أي رسالة من $bank عن كارت آخره $digits مش هتتسجل ولا هتتحفظ.';
  }

  @override
  String notMineWhatSender(String sender) {
    return 'من النهارده، أي رسالة جاية من $sender مش هتتسجل ولا هتتحفظ.';
  }

  @override
  String notMineWhatMark(String bank, String mark) {
    return 'من النهارده، أي رسالة من $bank فيها «$mark» مش هتتسجل ولا هتتحفظ.';
  }

  @override
  String notMineWhatAlsoMark(String mark) {
    return 'وكمان أي رسالة منه فيها «$mark».';
  }

  @override
  String get notMineKeepsTransfers =>
      'الفلوس اللي بتبعتها للكارت ده أو بتستلمها منه هتفضل تتسجل عندك.';

  @override
  String get notMineSupplementary =>
      'لو ده كارت إضافي على حسابك وانت اللي بتدفع فاتورته، متتجاهلوش: مصاريفه من فلوسك.';

  @override
  String notMinePastCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'اتسجلت منه $count عملية قبل كده.',
      few: 'اتسجلت منه $count عمليات قبل كده.',
      two: 'اتسجلت منه عمليتين قبل كده.',
      one: 'اتسجلت منه عملية واحدة قبل كده.',
    );
    return '$_temp0';
  }

  @override
  String notMinePastOut(String amount) {
    return 'خرج فيها $amount.';
  }

  @override
  String get notMinePastQuestion => 'نعمل فيها إيه؟';

  @override
  String get notMineRemoveWithAccount => 'امسحها هي والحساب';

  @override
  String get notMineRemove => 'امسحها';

  @override
  String get notMineKeep => 'سيبها زي ما هي';

  @override
  String get notMineConfirm => 'اتجاهله';

  @override
  String get notMineCancel => 'رجوع';

  @override
  String get notMineUndo =>
      'تقدر ترجّعه من إعدادات رسايل البنك. الرسايل اللي هتتجاهل لحد ساعتها مش هترجع.';

  @override
  String get notMineDone => 'اتجاهلناه. رسايله مش هتتسجل تاني.';

  @override
  String notMineDoneRemoved(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'اتجاهلناه ومسحنا $count عملية.',
      few: 'اتجاهلناه ومسحنا $count عمليات.',
      two: 'اتجاهلناه ومسحنا عمليتين.',
      one: 'اتجاهلناه ومسحنا عملية واحدة.',
    );
    return '$_temp0';
  }

  @override
  String get notMineLoadFailed => 'ماقدرناش نجيب تفاصيله. جرّب تاني.';

  @override
  String get walletNotMine => 'مش بتاعي';

  @override
  String get walletNotMineBody => 'اتجاهل رسايله من النهارده';

  @override
  String get transactionNotMine => 'الكارت ده مش بتاعي';

  @override
  String get transactionNotMineBody => 'اتجاهل رسايله من النهارده';

  @override
  String get transactionNotMyAccount => 'مش من حساباتي';

  @override
  String captureIgnoredSender(String sender) {
    return 'كل رسايل $sender';
  }

  @override
  String captureIgnoredPhrase(String phrase) {
    return 'فيها «$phrase»';
  }

  @override
  String captureIgnoredHits(int count, String when) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'اتجاهلت $count رسالة',
      few: 'اتجاهلت $count رسايل',
      two: 'اتجاهلت رسالتين',
      one: 'اتجاهلت رسالة واحدة',
    );
    return '$_temp0 · آخرها $when';
  }

  @override
  String get captureIgnoredNoHits => 'لسه ماجاتش رسالة ليه';

  @override
  String get captureIgnoredRemoved => 'رجّعناه. رسايله الجاية هتتسجل.';

  @override
  String get captureIgnoreCardTitle => 'اتجاهل كارت بأرقامه';

  @override
  String get captureIgnoreBankLabel => 'البنك';

  @override
  String get captureIgnorePhraseTitle => 'اتجاهل بكلمة';

  @override
  String get captureIgnorePhraseBody =>
      'لكارت رسايله مفيهاش رقم: انسخ كلمة بتيجي في رسايله هو بس، زي اسم الكارت. كلمة عامة زي اسم محل هتخفي كل مصاريفك عنده.';

  @override
  String get captureIgnorePhraseLabel => 'الكلمة زي ما هي في الرسالة';

  @override
  String get captureIgnorePhraseNeeded => 'اكتب 3 حروف على الأقل.';

  @override
  String get captureIgnorePhraseAdd => 'تجاهلها';

  @override
  String get captureIgnorePhraseDone =>
      'اتجاهلناها. أي رسالة فيها الكلمة دي مش هتتسجل.';

  @override
  String get pushOfferTitle => 'نفكّرك ونتابع ميزانيتك؟';

  @override
  String get pushOfferBody =>
      'هنبعتلك لما تقرب من سقف ميزانية، وتذكير بالليل لو نسيت تسجّل. تقدر تقفلها من الإعدادات في أي وقت.';

  @override
  String get pushOfferAllow => 'فعّل الإشعارات';

  @override
  String get seasonRamadan => 'رمضان';

  @override
  String get seasonEidFitr => 'عيد الفطر';

  @override
  String get seasonEidAdha => 'عيد الأضحى';

  @override
  String get seasonSchool => 'دخول المدارس';

  @override
  String get seasonSummer => 'الصيف';

  @override
  String callStatusSpeakingFemale(String name) {
    return '$name بتتكلم';
  }

  @override
  String get assistantPickTitle => 'تحب تكلّم مين؟';

  @override
  String get assistantPickBody =>
      'اختار مرة واحدة، والاتنين فاكرين نفس الحاجات عنك. تقدر تغيّر في أي وقت من الإعدادات، أو تكتب في الشات «عايز أكلم حازم».';

  @override
  String assistantPickStart(String name) {
    return 'يلا مع $name';
  }

  @override
  String assistantPickOption(String name, String tagline) {
    return '$name، $tagline';
  }

  @override
  String get assistantSettingsTitle => 'مساعدك';

  @override
  String assistantSettingsSubtitle(String name) {
    return 'بتكلّم $name. اضغط عشان تغيّر.';
  }

  @override
  String assistantChatWith(String name) {
    return 'بتكلّم $name';
  }

  @override
  String get assistantChatChange => 'غيّر';

  @override
  String get assistantDefaultName => 'لوجي';

  @override
  String get monthPickerTitle => 'اختار الشهر';

  @override
  String get monthPickerAllMonths => 'كل الشهور';

  @override
  String get monthFilterTooltip => 'صفّي بالشهر';

  @override
  String get showOlderAction => 'اعرض العمليات الأقدم';

  @override
  String get searchOlderAction => 'دوّر في العمليات الأقدم';

  @override
  String searchedBackTo(String date) {
    return 'دوّرنا لحد $date.';
  }

  @override
  String recordingDailyLimitReached(int limit) {
    return 'وصلت لحد التسجيلات الذكية بتاعة النهارده ($limit). الحد بيتجدد بكرة.';
  }

  @override
  String recordingMonthlyLimitReached(int limit) {
    return 'وصلت لحد التسجيلات الذكية الشهر ده ($limit). الحد بيتجدد أول الشهر الجاي.';
  }

  @override
  String get recordingTokensLimitReached =>
      'وصلت لحد استخدام التسجيل الذكي الشهر ده. الحد بيتجدد أول الشهر الجاي.';

  @override
  String get voiceSecondsMonthExhausted =>
      'دقايق الصوت بتاعة الشهر ده خلصت. تقدر تكتب عادي.';

  @override
  String get aiConsentTitle => 'قبل ما الذكاء الاصطناعي يقرا اللي بتبعته';

  @override
  String get aiConsentWhatTitle => 'إيه اللي بيتبعت؟';

  @override
  String get aiConsentWhatBody =>
      'الجمل اللي بتكتبها، وتسجيلات صوتك، وصور الفواتير، وأسئلتك، والأرقام اللي محتاجها من عملياتك عشان يرد.';

  @override
  String get aiConsentWhoTitle => 'بيروح لمين؟';

  @override
  String aiConsentWhoBody(String companies) {
    return '$companies. دي شركات ذكاء اصطناعي وسيرفراتها بره مصر. لو زادت عليهم شركة هنسألك تاني.';
  }

  @override
  String get aiConsentWhyTitle => 'ليه؟';

  @override
  String get aiConsentWhyBody =>
      'عشان يعرف المبلغ والنوع من كلامك، ويرد على أسئلتك عن فلوسك.';

  @override
  String get aiConsentStopTitle => 'ولو مش عايز؟';

  @override
  String get aiConsentStopBody =>
      'سجّل بإيدك من غيره. ولو وافقت، تقدر توقفه في أي وقت من «الإعدادات» ثم «البيانات والخصوصية».';

  @override
  String get aiConsentAgree => 'موافق، كمّل';

  @override
  String get aiConsentNotNow => 'مش دلوقتي';

  @override
  String get aiConsentGoogle => 'Google (Gemini)';

  @override
  String get aiConsentAnd => '، ';

  @override
  String get aiConsentNeedsNetwork =>
      'محتاجين النت لحظة عشان نتأكد من موافقتك على الذكاء الاصطناعي. جرّب تاني.';

  @override
  String get aiConsentNotSaved =>
      'ماقدرناش نحفظ اختيارك. اتأكد من النت وجرّب تاني.';

  @override
  String get aiConsentGateTitle => 'الجزء ده محتاج موافقتك';

  @override
  String get aiConsentGateBody =>
      'الذكاء الاصطناعي بيقرا أرقامك عشان يكتب التقرير.';

  @override
  String get aiConsentGateAction => 'شوف التفاصيل';

  @override
  String get aiConsentSwitchTitle => 'الذكاء الاصطناعي يقرا اللي ببعته';

  @override
  String get aiConsentSwitchOn =>
      'شغّال. اقفله لو مش عايز كلامك يتبعت لشركات الذكاء الاصطناعي.';

  @override
  String get aiConsentSwitchOff =>
      'مقفول. التسجيل بالكلام والصوت والصور والمساعد واقفين، والتسجيل بإيدك شغّال.';

  @override
  String get legalPrivacyPolicy => 'سياسة الخصوصية';

  @override
  String get legalOpenFailed =>
      'ماقدرناش نفتح الصفحة. اتأكد من النت وجرّب تاني.';

  @override
  String get dataStoredSectionAiTitle => 'الذكاء الاصطناعي';

  @override
  String get captureConsentWhatAndroid =>
      'الموبايل بيبص على الإشعارات والرسايل وهي عليه، ويبعت لسيرفر SmartSpend بس رسايل البنوك والمحافظ اللي نعرفها والمرسلين اللي تختارهم.';

  @override
  String get captureConsentWhatIos =>
      'الاختصار اللي هتعمله بيدّي التطبيق كل رسالة فيها الكلمة اللي تختارها، والتطبيق بيبعت لسيرفر SmartSpend بس رسايل البنوك والمحافظ اللي نعرفها والمرسلين اللي تختارهم. لو الاختصار ماقالش مين اللي باعت، الرسالة بتتبعت.';

  @override
  String captureConsentWho(String companies) {
    return 'بعدها شركة ذكاء اصطناعي بتقرا كل رسالة عشان تعرف المبلغ والنوع ومين الطرف التاني: $companies. سيرفراتها بره مصر.';
  }

  @override
  String get captureConsentHidden =>
      'قبل ما تقراها بنخفي أرقام الموبايلات والكروت والحسابات اللي بنتعرّف عليها. أسماء الناس والمحلات والمبالغ بتفضل. رسايل أكواد التحقق بنتجاهلها لما نتعرّف عليها.';

  @override
  String get captureConsentAfter =>
      'العملية الواضحة بتتسجل لوحدها وتقدر تلغيها، والناقصة بتستناك. نص الرسالة بعد الإخفاء بيتمسح بعد 30 يوم، أو 60 لو مستنية بسبب حد الباقة.';

  @override
  String get captureConsentStop =>
      'تقدر توقف ده وتمسح بياناته في أي وقت من إعدادات رسايل البنك.';

  @override
  String get iosManualTooOldTitle => 'محتاج iOS 17 أو أحدث';

  @override
  String get iosManualTooOldBody =>
      'نسخة iOS على الآيفون ده مابتخليش الاختصارات تشتغل لوحدها مع الرسايل. حدّث الآيفون من الإعدادات، أو سجّل بإيدك.';

  @override
  String get iosManualDone => 'خلاص، عملتها';

  @override
  String get iosManualConnected =>
      'التطبيق اتوصّل بحسابك. فاضل تعمل الأتمتة في تطبيق الاختصارات:';

  @override
  String get captureNewSendersTitle => 'مرسلين جداد: بنك ولا لأ؟';

  @override
  String get captureNewSendersBody =>
      'رسايلهم فيها كلام عن فلوس، وإحنا مانعرفهمش. الرسايل لسه على موبايلك ومتبعتتش. اختار مين فيهم بنك أو محفظة.';

  @override
  String get captureNewSenderYes => 'بنك أو محفظة';

  @override
  String get captureNewSenderNo => 'لأ';

  @override
  String get capturePickedSendersTitle => 'مرسلين اخترتهم';

  @override
  String get capturePickedSendersBody =>
      'رسايلهم اللي فيها كلام عن فلوس بتتبعت وتتسجل.';

  @override
  String get capturePickedSenderRemove => 'وقّف';

  @override
  String get captureNewSendersRow =>
      'رسايل من مرسل جديد مش بتتسجل لحد ما تقول هو بنك ولا لأ';

  @override
  String get captureNewSendersValue => 'مستنية ردك';

  @override
  String get captureKeepRunningTitle => 'خلّي التسجيل شغّال دايمًا';

  @override
  String get captureKeepRunningBody =>
      'الموبايل ممكن يوقف التطبيق في الخلفية عشان يوفّر البطارية، وساعتها رسايل البنك مابتتسجلش.';

  @override
  String get captureBatteryStep =>
      'افتح صفحة التطبيق، ادخل على البطارية، واختار «غير مقيّد».';

  @override
  String get captureBatteryDone => 'البطارية مظبوطة';

  @override
  String get captureAutostartStep =>
      'اسمح للتطبيق يشتغل لوحده من قايمة «التشغيل التلقائي».';

  @override
  String get captureAutostartSamsung =>
      'ضيف التطبيق لقايمة «التطبيقات اللي مابتنامش» من إعدادات البطارية.';

  @override
  String get captureAutostartDone =>
      'فتحت القايمة. لو لسه ماسمحتش للتطبيق، افتحها تاني.';

  @override
  String captureSleeping(String when) {
    return 'الموبايل موقّف التطبيق من $when. اعمل الخطوات دي عشان التسجيل يرجع.';
  }

  @override
  String get captureRefusedSendersTitle => 'مرسلين قلت لأ عليهم';

  @override
  String get captureRefusedSendersBody => 'رسايلهم مابتتحفظش ومابتتبعتش.';

  @override
  String get planPurchaseConfirming =>
      'المتجر أخد الدفع، وبنأكّده دلوقتي. اشتراكك هيشتغل لوحده، ومش محتاج تدفع تاني.';

  @override
  String get planPurchaseOtherAccount =>
      'الاشتراك ده متسجل على حساب تاني في SmartSpend. ادخل بالحساب اللي اشتركت منه.';

  @override
  String get planNotConfirmed =>
      'مش قادرين نتأكد من باقتك دلوقتي. دي آخر باقة عرفناها، وهنجرّب تاني لوحدنا.';

  @override
  String planPricePerMonth(String price) {
    return '$price كل شهر';
  }

  @override
  String planPricePerYear(String price) {
    return '$price كل سنة';
  }

  @override
  String get planOfferGivesPro => 'كل مميزات Pro اللي فوق.';

  @override
  String planRenewsMonthly(String store) {
    return 'اشتراك لمدة شهر، بيتجدد لوحده كل شهر بنفس السعر لحد ما تلغيه. تقدر تلغيه في أي وقت من اشتراكاتك في $store.';
  }

  @override
  String planRenewsYearly(String store) {
    return 'اشتراك لمدة سنة، بيتجدد لوحده كل سنة بنفس السعر لحد ما تلغيه. تقدر تلغيه في أي وقت من اشتراكاتك في $store.';
  }

  @override
  String get planSubscribeUltra => 'اشترك في Ultra';

  @override
  String get leftTitle => 'الباقي في باقتك';

  @override
  String get leftRecordingsDay => 'التسجيل الذكي النهارده';

  @override
  String get leftRecordingsMonth => 'التسجيل الذكي الشهر ده';

  @override
  String get leftVoiceMonth => 'التسجيل بالصوت الشهر ده';

  @override
  String get leftChatDay => 'رسايل المساعد النهارده';

  @override
  String get leftChatMonth => 'رصيد المساعد الشهر ده';

  @override
  String get leftCallsDay => 'مكالمات المساعد النهارده';

  @override
  String get leftCallMonth => 'وقت مكالمات المساعد الشهر ده';

  @override
  String get leftBankMonth => 'عمليات رسايل البنك الشهر ده';

  @override
  String leftOf(String left, String limit) {
    return 'باقي $left من $limit';
  }

  @override
  String leftMinutes(String left, String limit) {
    return 'باقي $left من $limit دقيقة';
  }

  @override
  String leftSeconds(String left) {
    return 'باقي $left ثانية';
  }

  @override
  String leftPercent(String left) {
    return 'باقي $left%';
  }

  @override
  String get googleNewAccountTitle => 'مفيش حساب بـ Google ده هنا';

  @override
  String get googleNewAccountBody =>
      'لو سجّلت قبل كده برقم تليفونك، ادخل بيه وهتلاقي مصاريفك. وبعدين تقدر تربط Google من «الملف الشخصي».';

  @override
  String get googleNewAccountHavePhone => 'عندي حساب برقمي';

  @override
  String get supportCannotSignIn => 'مش عارف تدخل حسابك؟ كلّمنا.';

  @override
  String supportWhatsapp(String number) {
    return 'واتساب $number';
  }

  @override
  String get supportOpenFailed => 'ماقدرناش نفتحه. اكتب العنوان بنفسك.';

  @override
  String get googleLinkTitle => 'اربط حساب Google';

  @override
  String get googleLinkBody =>
      'هتقدر تدخل على نفس الحساب ونفس المصاريف برقمك أو بـ Google. اكتب الباسورد الأول.';

  @override
  String get googleLinkDone => 'ربطنا حساب Google بحسابك.';

  @override
  String get googleUnlinkTitle => 'فك ربط Google';

  @override
  String get googleUnlinkBody => 'هتدخل برقمك والباسورد بس. مصاريفك زي ما هي.';

  @override
  String get googleUnlinkDone => 'فكينا ربط Google.';

  @override
  String get googleLinkPasswordNeeded => 'اكتب الباسورد.';

  @override
  String statsLessSoFar(String current, String percent, String previous) {
    return 'صرفت $current من أول الشهر، أقل $percent من $previous في نفس المدة الشهر اللي فات.';
  }

  @override
  String statsMoreSoFar(String current, String percent, String previous) {
    return 'صرفت $current من أول الشهر، أكتر $percent من $previous في نفس المدة الشهر اللي فات.';
  }

  @override
  String statsSameSoFar(String current, String previous) {
    return 'صرفت $current من أول الشهر، زي $previous في نفس المدة الشهر اللي فات.';
  }

  @override
  String statsCategoryShare(String category, String percent) {
    return '«$category» خدت $percent من مصاريف الشهر.';
  }

  @override
  String goalSavedOf(String saved, String target) {
    return 'حوّشت $saved من $target';
  }

  @override
  String goalMonthlyNeeded(String amount) {
    return 'محتاج $amount في الشهر عشان توصل في ميعادك.';
  }

  @override
  String get goalContributionLabel => 'حوّشت كام؟';

  @override
  String get goalContributionAdd => 'ضيف للهدف';

  @override
  String get goalContributionAmount => 'اكتب المبلغ.';

  @override
  String get goalContributionRemove => 'امسح المبلغ ده';

  @override
  String editCommitmentTrimmed(String title, String amount) {
    return 'اتعدّلت العملية، واتظبط اللي اتحسب على «$title» لـ $amount.';
  }

  @override
  String editCommitmentUnlinked(String title) {
    return 'اتعدّلت العملية، واتشال ربطها عن «$title».';
  }

  @override
  String editCommitmentsAdjusted(int count, String title, String amount) {
    return 'اتعدّلت العملية، واتظبط السداد المربوط على $count التزامات (منهم «$title» بـ $amount).';
  }

  @override
  String get moneyPrefsInvalidIncome => 'اكتب المبلغ بالأرقام بس، زي 15000.';

  @override
  String get paydayPromptTitle => 'بتقبض يوم كام في الشهر؟';

  @override
  String get paydayPromptBody =>
      'شهرك في الإحصائيات والتقويم هيبدأ من يوم القبض لحد اللي بعده.';

  @override
  String paydayPromptDay(int day) {
    return 'يوم $day';
  }

  @override
  String get paydayPromptNoFixed => 'مافيش يوم ثابت';

  @override
  String get paydayPromptSkip => 'مش دلوقتي';

  @override
  String get helpTicketSubjectHelper => '3 حروف على الأقل';

  @override
  String get helpTicketMessageHelper => '10 حروف على الأقل';

  @override
  String get helpTicketSubjectTooShort =>
      'الموضوع قصير أوي. اكتب 3 حروف على الأقل.';

  @override
  String get helpTicketMessageTooShort =>
      'التفاصيل قصيرة أوي. اكتب 10 حروف على الأقل.';

  @override
  String get helpTicketClosed => 'مقفولة';

  @override
  String get helpTicketFollowUp => 'رد';

  @override
  String get helpTicketFollowUpTitle => 'ابعت متابعة على الطلب';

  @override
  String get helpTicketFollowUpSent => 'اتبعتت متابعتك على الطلب.';

  @override
  String get appUpdateStoreUnavailable =>
      'رابط المتجر مش متاح دلوقتي. افتح المتجر وحدّث التطبيق من هناك.';

  @override
  String outboxDiscardedOtherAccount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other:
          'شِلنا $count عملية كانت مستنية تتبعت على الحساب اللي قبله عشان ماتتسجلش هنا.',
      many:
          'شِلنا $count عملية كانت مستنية تتبعت على الحساب اللي قبله عشان ماتتسجلش هنا.',
      few:
          'شِلنا $count عمليات كانت مستنية تتبعت على الحساب اللي قبله عشان ماتتسجلش هنا.',
      two: 'شِلنا عمليتين كانوا مستنيين يتبعتوا على الحساب اللي قبله عشان مايتسجلوش هنا.',
      one: 'شِلنا عملية واحدة كانت مستنية تتبعت على الحساب اللي قبله عشان ماتتسجلش هنا.',
    );
    return '$_temp0';
  }
}
