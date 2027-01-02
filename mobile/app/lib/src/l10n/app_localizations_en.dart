// ignore: unused_import
import 'package:intl/intl.dart' as intl;

import 'app_localizations.dart';

// ignore_for_file: type=lint

/// The translations for English (`en`).
class AppLocalizationsEn extends AppLocalizations {
  AppLocalizationsEn([String locale = 'en']) : super(locale);

  @override
  String get appTitle => 'SmartSpend';

  @override
  String get navRecord => 'Record';

  @override
  String get navStats => 'Stats';

  @override
  String get navAi => 'AI Center';

  @override
  String get navCalendar => 'Calendar';

  @override
  String get navMore => 'More';

  @override
  String get screenInProgress =>
      'This screen is still being built in the new app.';

  @override
  String get captureAndroidTitle => 'Bank and wallet notifications';

  @override
  String get captureAndroidBody =>
      'The app reads your bank and wallet notifications and asks you about each transaction before recording it.';

  @override
  String get captureIosTitle => 'Bank messages from Shortcuts';

  @override
  String get captureIosBody =>
      'An automation in the Shortcuts app sends each bank message to the app as it arrives.';

  @override
  String get captureOn => 'On';

  @override
  String get captureOff => 'Off';

  @override
  String get captureOpenSettings => 'Open settings';

  @override
  String get captureOpenShortcuts => 'Open Shortcuts';

  @override
  String get captureStatusFailed =>
      'We can\'t tell its state right now. Try again.';

  @override
  String get captureStart => 'Turn on bank message recording';

  @override
  String get captureConsentTitle => 'Before we start';

  @override
  String get captureConsentAgree => 'I agree, continue';

  @override
  String get captureUnavailable =>
      'Bank message recording isn\'t available yet. We\'ll let you know when it is.';

  @override
  String get captureConnectFailed =>
      'We couldn\'t turn it on right now. Check your connection and try again.';

  @override
  String get captureNeedsAccess =>
      'One step left: open Settings and let the app read notifications.';

  @override
  String get captureNotificationsOff =>
      'Notifications are off, so we can\'t ask you about transactions from the notification shade. You\'ll find them here.';

  @override
  String captureWaiting(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count messages waiting to be sent.',
      one: 'One message waiting to be sent.',
      zero: 'No messages waiting to be sent.',
    );
    return '$_temp0';
  }

  @override
  String get captureAiReadingTitle => 'AI reading of messages';

  @override
  String get captureAiReadingBody =>
      'It reads each message and records it for you. Turn it off and bank messages are not recorded.';

  @override
  String get captureAiReadingFailed =>
      'We couldn\'t save your choice. Try again.';

  @override
  String get captureQuestionsBody =>
      'When a payment is filed under \"general\" or is a transfer to someone, we ask you what it was for when you open the app, and remember your answer next time.';

  @override
  String get captureQuestionsTitle => 'Ask me what it was for';

  @override
  String get captureSmsTitle => 'Read bank SMS';

  @override
  String get captureSmsBody =>
      'The phone looks at messages on the phone itself and sends only those of banks and wallets we know and of senders you pick.';

  @override
  String get captureSmsOn => 'On: bank SMS are recorded as they arrive.';

  @override
  String get captureSmsAllow => 'Allow';

  @override
  String get captureSmsImport => 'Record the last 30 days';

  @override
  String captureSmsImported(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'Recording $count messages',
      one: 'Recording 1 message',
      zero: 'No new bank messages found',
    );
    return '$_temp0';
  }

  @override
  String get captureSamplesTitle => 'Help us read messages better';

  @override
  String get captureSamplesBody =>
      'We keep your bank messages with names and numbers hidden, to read them without AI later. Turning this off deletes what was kept.';

  @override
  String get captureUpdateRequired =>
      'This version of the app is too old for bank message capture. Update the app, and waiting messages will be sent after.';

  @override
  String get captureSettingsTitle => 'Bank message settings';

  @override
  String get captureSettingsFailed => 'We couldn\'t save that. Try again.';

  @override
  String get captureDevicesTitle => 'Phones that send';

  @override
  String get captureDevicesEmpty => 'No phone is connected.';

  @override
  String get captureThisPhone => 'This phone';

  @override
  String get captureOtherPhone => 'Another phone';

  @override
  String get captureDeviceStop => 'Stop';

  @override
  String get captureIgnoredTitle => 'Cards and messages we ignore';

  @override
  String get captureIgnoredBody =>
      'Their messages are never recorded or kept, like a family member\'s card or a work card. Money you send to them or receive from them is still recorded.';

  @override
  String get captureIgnoredRemove => 'Stop ignoring';

  @override
  String get captureIgnoreDigitsLabel => 'Last 3 or 4 digits';

  @override
  String get captureIgnoreDigitsNeeded =>
      'Type the last 3 or 4 digits of the card.';

  @override
  String get captureIgnoreAdd => 'Ignore';

  @override
  String get captureDeleteTitle => 'Delete bank message data';

  @override
  String get captureDeleteBody =>
      'We delete the messages we keep and everything learned from them, and stop capture on all your phones. The transactions in your ledger stay as they are.';

  @override
  String get captureDeleteButton => 'Delete my data';

  @override
  String get captureDeleteConfirmTitle => 'Delete bank message data?';

  @override
  String get captureDeleteConfirmBody =>
      'You can\'t get it back, and capture stops until you turn it on again.';

  @override
  String get captureDeleteCancel => 'Back';

  @override
  String get captureDeleteConfirm => 'Delete';

  @override
  String get captureDeleted => 'Bank message data deleted.';

  @override
  String captureIgnoredCard(String digits) {
    return 'Card ending $digits';
  }

  @override
  String captureIgnoreThisCard(String digits) {
    return 'Ignore card ending $digits';
  }

  @override
  String captureHeldUntil(String date) {
    return 'The first of them is kept until $date.';
  }

  @override
  String get captureOffline => 'Waiting for a connection to send.';

  @override
  String get captureRevoked =>
      'This device was disconnected. Turn it on again here.';

  @override
  String captureReviewEntry(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count transactions waiting for you',
      one: 'One transaction waiting for you',
      zero: 'No transactions waiting for you',
    );
    return '$_temp0';
  }

  @override
  String get captureReviewTitle => 'Bank transactions';

  @override
  String get captureReviewFailed =>
      'We can\'t load the transactions right now. Try again.';

  @override
  String get captureRecord => 'Record';

  @override
  String get captureDismiss => 'Not mine';

  @override
  String get captureAmountLabel => 'Amount in pounds';

  @override
  String get captureAmountNeeded =>
      'The message has an amount in another currency. Type what was charged in pounds.';

  @override
  String get captureCheckAmount =>
      'We\'re not sure about this amount; check it before recording.';

  @override
  String get captureMaybeDuplicate =>
      'This may be the same payment as the one before. If you paid twice, tap \"Record\"; if it is the same one, tap \"Not mine\".';

  @override
  String captureUsage(int used, int limit) {
    return '$used of $limit recorded this month.';
  }

  @override
  String captureHeld(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other:
          '$count transactions saved; they are recorded if you subscribe to Pro.',
      one: 'One transaction saved; it is recorded if you subscribe to Pro.',
    );
    return '$_temp0';
  }

  @override
  String get captureAnswerFailed => 'We couldn\'t save your answer. Try again.';

  @override
  String get signInTitle => 'Welcome to SmartSpend';

  @override
  String get signInSubtitle =>
      'Sign in with your phone number or your Google account.';

  @override
  String get signInSubtitlePhoneOnly =>
      'Sign in with your phone number and password.';

  @override
  String get phoneLabel => 'Phone number';

  @override
  String get passwordLabel => 'Password';

  @override
  String get showPassword => 'Show password';

  @override
  String get hidePassword => 'Hide password';

  @override
  String get signInButton => 'Sign in';

  @override
  String get orSeparator => 'or';

  @override
  String get signInWithGoogle => 'Continue with Google';

  @override
  String get noAccountPrompt => 'No account yet?';

  @override
  String get createAccount => 'Create one';

  @override
  String get sessionEnded => 'Your session ended. Sign in again.';

  @override
  String get enterPhoneAndPassword => 'Enter your phone number and password.';

  @override
  String tryAgainIn(int seconds) {
    String _temp0 = intl.Intl.pluralLogic(
      seconds,
      locale: localeName,
      other: 'Try again in $seconds seconds.',
      one: 'Try again in a second.',
    );
    return '$_temp0';
  }

  @override
  String get googleFailed =>
      'We couldn\'t finish signing in with Google. Try again.';

  @override
  String get registerTitle => 'New account';

  @override
  String get registerSubtitle => 'Sign up with your Egyptian mobile number.';

  @override
  String get nameLabel => 'Your name';

  @override
  String get passwordHint => 'At least 6 characters';

  @override
  String get registerButton => 'Create account';

  @override
  String get haveAccountPrompt => 'Already have an account?';

  @override
  String get goToSignIn => 'Sign in';

  @override
  String get enterRegisterFields =>
      'Enter your name, phone number and password.';

  @override
  String get nameTooShort => 'Your name needs at least two letters.';

  @override
  String get passwordTooShort => 'The password needs at least 6 characters.';

  @override
  String get humanCheckPending => 'One moment while the check finishes.';

  @override
  String get verifyTitle => 'Confirm your number';

  @override
  String get verifyBody =>
      'We sent a 6-digit code to the WhatsApp of the number you entered. Type it here.';

  @override
  String get verifyCodeField => 'Confirmation code';

  @override
  String get verifyConfirm => 'Confirm';

  @override
  String get verifyCodeIncomplete => 'The code is 6 digits.';

  @override
  String get verifyResend => 'Send a new code';

  @override
  String verifyResendIn(int seconds) {
    return 'Send a new code in $seconds s';
  }

  @override
  String get verifyResent => 'We sent you a new code.';

  @override
  String verifyTimeLeft(String time) {
    return 'The code is valid for $time';
  }

  @override
  String get verifyExpired => 'The code expired. Ask for a new one.';

  @override
  String get verifyDone => 'Number confirmed. Setting up your account…';

  @override
  String get verifyBack => 'Change the number';

  @override
  String get accountTitle => 'Your account';

  @override
  String get signOut => 'Sign out';

  @override
  String summarySpentIn(String month) {
    return 'Spent in $month';
  }

  @override
  String get summaryIncome => 'Income';

  @override
  String summaryCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count transactions',
      one: 'One transaction',
      zero: 'No transactions',
    );
    return '$_temp0';
  }

  @override
  String get summaryLoadFailed =>
      'We can\'t load this month\'s summary right now.';

  @override
  String get recentTitle => 'Latest transactions';

  @override
  String get seeAll => 'See all';

  @override
  String get ledgerEmptyTitle => 'No transactions yet';

  @override
  String get ledgerEmptyBody =>
      'Type your first expense below in your own words, and we\'ll sort it for you.';

  @override
  String get ledgerLoadFailed =>
      'We can\'t load your transactions right now. Check your connection and try again.';

  @override
  String get retry => 'Try again';

  @override
  String get composerHint => 'Type: coffee 50, Uber 120';

  @override
  String get composerSend => 'Send';

  @override
  String savedAuto(String summary) {
    return 'Saved automatically: $summary';
  }

  @override
  String savedManual(String summary) {
    return 'Saved: $summary';
  }

  @override
  String savedItemsSummary(int count, String total) {
    return '$count transactions · $total';
  }

  @override
  String get undo => 'Undo';

  @override
  String get undone => 'Undone.';

  @override
  String get undoFailed => 'We couldn\'t undo it. Delete it from the list.';

  @override
  String get nothingToSave =>
      'We couldn\'t find an amount in that. Add the amount and try again.';

  @override
  String get reviewTitle => 'Check before we save';

  @override
  String get reviewSave => 'Save';

  @override
  String get reviewEdit => 'Edit the text';

  @override
  String get reviewDateAtSave => 'Dated when you save';

  @override
  String get reviewTapToFix =>
      'If something is wrong, tap it and fix it before we save. A category you choose is remembered for similar sentences.';

  @override
  String get reviewFixTitle => 'Fix this transaction';

  @override
  String get reviewFixAmount => 'Amount';

  @override
  String get reviewFixCategory => 'Category';

  @override
  String get reviewFixSub => 'Subcategory';

  @override
  String get reviewFixDate => 'Date';

  @override
  String get reviewFixDone => 'Done';

  @override
  String get reviewRemoveItem => 'Remove this transaction';

  @override
  String get reviewDirectionUnknown => 'Money direction unclear';

  @override
  String reviewFilesAs(String category) {
    return 'Saved under $category';
  }

  @override
  String reviewWithPerson(String name) {
    return 'With $name';
  }

  @override
  String get reviewFixPersonHint => 'e.g. Ahmed, Mom';

  @override
  String get reviewReasonAmount =>
      'Check the amounts we read from the sentence.';

  @override
  String get reviewReasonDate => 'Check the transaction date.';

  @override
  String get reviewReasonDirection =>
      'Check whether the money came in or went out.';

  @override
  String get reviewReasonCategory =>
      'Check that the category fits the transaction.';

  @override
  String get reviewReasonPerson => 'Check who the transaction was with.';

  @override
  String get reviewReasonCommitment =>
      'Check which commitment this transaction was for.';

  @override
  String get reviewReasonWallet =>
      'Check which wallet this transaction was for.';

  @override
  String get reviewReasonDuplicate =>
      'Two transactions look alike. Check that both happened.';

  @override
  String get reviewReasonTransactions =>
      'Check that the list includes every transaction that happened.';

  @override
  String get reviewReasonLarge =>
      'This is a large amount in a category you rarely use. Check it before saving.';

  @override
  String get reviewReasonAutoOff => 'Automatic saving is off.';

  @override
  String get reviewReasonContext =>
      'Some account details were unavailable. Check the details before saving.';

  @override
  String get reviewReasonGeneral => 'Check the details before saving.';

  @override
  String get clarifyDefault => 'Could you say a bit more?';

  @override
  String get clarifyAnswerLabel => 'Your answer';

  @override
  String get clarifySend => 'Send answer';

  @override
  String get clarifyLater => 'Later';

  @override
  String get transactionsTitle => 'All transactions';

  @override
  String get entryDeleted => 'Transaction deleted.';

  @override
  String get deleteFailed => 'We couldn\'t delete it. Try again.';

  @override
  String get deleteAction => 'Delete';

  @override
  String get queuedOffline =>
      'You\'re offline. We saved it here and will send it as soon as you\'re back.';

  @override
  String get offlineBanner =>
      'You\'re offline. What you record is kept here and sent when you\'re back.';

  @override
  String offlineFull(int limit) {
    String _temp0 = intl.Intl.pluralLogic(
      limit,
      locale: localeName,
      other: '$limit entries',
      one: '1 entry',
    );
    return 'The offline list is full ($_temp0 on your plan). Connect to send them, then record again.';
  }

  @override
  String get offlineTooShort =>
      'That is too short. Write what you spent on and how much.';

  @override
  String get offlineUnreadable =>
      'We can\'t read that. Write what you spent on and how much.';

  @override
  String get offlineNoAmount =>
      'We couldn\'t find an amount. Write it in numbers or words (e.g. 50 pounds, fifty transport).';

  @override
  String get outboxTitle => 'Not recorded yet';

  @override
  String get outboxQueued => 'Waiting for the internet';

  @override
  String get outboxSending => 'Sending…';

  @override
  String get outboxNeedsReview => 'Needs your review';

  @override
  String get outboxNeedsAnswer => 'Needs your answer';

  @override
  String get outboxFailed => 'Not sent. Tap it to send it again.';

  @override
  String get outboxSendNow => 'Send it now';

  @override
  String get outboxDelete => 'Delete it';

  @override
  String get lockTitle => 'Enter your PIN';

  @override
  String lockDigitsEntered(int count, int total) {
    return '$count of $total entered';
  }

  @override
  String get lockDelete => 'Delete digit';

  @override
  String get lockWrong => 'Wrong PIN. Try again.';

  @override
  String lockWrongWarning(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count tries',
      one: '1 try',
    );
    return 'Wrong PIN. $_temp0 left, then you will be signed out on this phone.';
  }

  @override
  String lockWait(String time) {
    return 'Try again in $time.';
  }

  @override
  String get lockBiometricsChanged =>
      'The biometrics on this phone changed, so unlocking with them is off. Use your PIN, then turn them on again in Security and privacy.';

  @override
  String get lockBiometricsLockedOut =>
      'The phone paused biometrics after too many tries. Use your PIN.';

  @override
  String get lockBiometricsFailed =>
      'We couldn\'t confirm it\'s you. Use your PIN.';

  @override
  String get lockDamaged =>
      'We can\'t read the app lock on this phone. Sign out and sign in again.';

  @override
  String get lockForgot => 'Forgot your PIN?';

  @override
  String get lockForgotBody =>
      'We will sign you out on this phone and remove the lock. Sign in again with your number and password or with Google, and set a new PIN. Your account and transactions stay safe.';

  @override
  String lockForgotUnsent(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count entries',
      one: '1 entry',
    );
    String _temp1 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'haven\'t',
      one: 'hasn\'t',
    );
    return '$_temp0 on this phone $_temp1 been sent yet and will be deleted.';
  }

  @override
  String get lockSignOut => 'Sign out';

  @override
  String get lockBack => 'Back';

  @override
  String get biometricFingerprint => 'fingerprint';

  @override
  String get biometricFace => 'face';

  @override
  String get biometricIris => 'iris';

  @override
  String lockUseBiometrics(String method) {
    return 'Unlock with $method';
  }

  @override
  String get biometricPromptTitle => 'Unlock SmartSpend';

  @override
  String get biometricPromptReason => 'To see your accounts.';

  @override
  String get biometricPromptUsePin => 'Use PIN';

  @override
  String get securityTitle => 'Security and privacy';

  @override
  String get securityEntryBody => 'Lock, biometrics and hidden amounts';

  @override
  String get securityLockSection => 'App lock';

  @override
  String get securityLock => 'Lock the app';

  @override
  String get securityLockBody =>
      'Asks for a PIN when you open the app, and hides its content in the app switcher.';

  @override
  String securityBiometricsNotEnrolled(String method) {
    return 'Set up your $method in the phone\'s settings first.';
  }

  @override
  String get securityRelock => 'Ask again after leaving the app';

  @override
  String get relockNow => 'At once';

  @override
  String get relockMinute => '1 minute';

  @override
  String get relockFiveMinutes => '5 minutes';

  @override
  String get securityChangePin => 'Change PIN';

  @override
  String get securityConfirm => 'Enter your PIN to change the lock settings';

  @override
  String get securityPrivacySection => 'Privacy';

  @override
  String get hideAmounts => 'Hide amounts';

  @override
  String get showAmounts => 'Show amounts';

  @override
  String get hideAmountsBody =>
      'Amounts show as •••• until you show them. The eye button on the Record tab switches it quickly.';

  @override
  String get lockTurnedOn => 'The app lock is on.';

  @override
  String get lockTurnedOff => 'The app lock is off.';

  @override
  String get pinChanged => 'Your PIN changed.';

  @override
  String biometricsTurnedOn(String method) {
    return 'Unlocking with $method is on.';
  }

  @override
  String biometricsUnavailable(String method) {
    return 'We can\'t use $method now. Check that the phone has a screen lock, and try again.';
  }

  @override
  String get pinChooseTitle => 'Choose a 6-digit PIN';

  @override
  String get pinChooseBody =>
      'You will enter it each time you open the app. Don\'t use your birthday or your phone\'s screen lock.';

  @override
  String get pinConfirmTitle => 'Enter it again to confirm';

  @override
  String get pinMismatch => 'The PINs don\'t match. Choose your PIN again.';

  @override
  String get pinGuessable => 'That PIN is easy to guess. Choose another one.';

  @override
  String pinOfferBiometricsTitle(String method) {
    return 'Also unlock with $method?';
  }

  @override
  String get pinOfferBiometricsBody =>
      'Faster than the PIN, and the PIN still works when you need it.';

  @override
  String get pinOfferYes => 'Yes, turn it on';

  @override
  String get pinOfferNo => 'Not now';

  @override
  String get languageTitle => 'App language';

  @override
  String get languageArabic => 'العربية';

  @override
  String get languageEnglish => 'English';

  @override
  String get languageNote =>
      'Recording and categories stay in Arabic: keep typing and speaking in Egyptian Arabic.';

  @override
  String statsLessThanLastMonth(String percent) {
    return '$percent less than last month.';
  }

  @override
  String statsMoreThanLastMonth(String percent) {
    return '$percent more than last month.';
  }

  @override
  String get statsSameAsLastMonth => 'The same as last month.';

  @override
  String get statsNoComparison =>
      'Nothing recorded last month to compare with.';

  @override
  String statsNothingSameDays(String current, String total) {
    return '$current spent so far. Nothing was recorded in the same days last month, which came to $total in all.';
  }

  @override
  String get statsDailyAverage => 'Daily average';

  @override
  String get statsByCategory => 'Where it went';

  @override
  String get statsOther => 'Other';

  @override
  String get statsHabits => 'Your month';

  @override
  String statsTopDay(String day, String amount) {
    return 'Your biggest day: $day, $amount.';
  }

  @override
  String statsMostRecurring(String name, int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count times',
      one: 'once',
    );
    return 'Most repeated: $name, $_temp0.';
  }

  @override
  String statsEmptyTitle(String month) {
    return 'No spending in $month';
  }

  @override
  String get statsEmptyBody =>
      'Record your spending on the Record tab, and here you\'ll see where it went and how it changes month to month.';

  @override
  String get statsEmptyAction => 'Record an expense';

  @override
  String get statsLoadFailed =>
      'We can\'t load this month\'s statistics right now.';

  @override
  String get statsPreviousMonth => 'Previous month';

  @override
  String get statsNextMonth => 'Next month';

  @override
  String get moreMoneySection => 'Your money';

  @override
  String get moreAppSection => 'App';

  @override
  String get walletsTitle => 'Wallets and cards';

  @override
  String get walletsEntry =>
      'Balances, and what comes in and goes out each month';

  @override
  String get walletsTotal => 'Your money in wallets and cards';

  @override
  String get walletsTotalStory => 'The sum of the balances you entered.';

  @override
  String get walletsEmptyTitle => 'No wallets or cards yet';

  @override
  String get walletsEmptyBody =>
      'Add your card or wallet to see its balance and what comes in and goes out each month.';

  @override
  String get walletsAdd => 'Add a wallet or card';

  @override
  String get walletsLoadFailed => 'We can\'t load your wallets right now.';

  @override
  String walletUpdated(String date) {
    return 'Updated $date';
  }

  @override
  String get walletUpdatedUnknown => 'Not known when it was updated';

  @override
  String walletBalanceStory(String date) {
    return 'This balance is from $date, and every transaction on the card moves it.';
  }

  @override
  String walletBalanceStoryMoved(String date) {
    return 'The last known balance was from $date; everything recorded on the card since is counted in.';
  }

  @override
  String get walletBalanceStoryUnknown =>
      'Nobody knows when this balance is from, so transactions don\'t move it. Enter it under Edit and it moves on its own from then.';

  @override
  String get walletMonthIn => 'In this month';

  @override
  String get walletMonthOut => 'Out this month';

  @override
  String get walletRecent => 'Latest transactions';

  @override
  String get walletNoTransactions =>
      'No transactions on this wallet yet. When you record something you paid from it, it shows here.';

  @override
  String get walletEdit => 'Edit balance and name';

  @override
  String get walletDelete => 'Delete wallet';

  @override
  String walletDeleteTitle(String name) {
    return 'Delete $name?';
  }

  @override
  String get walletDeleteBody =>
      'The wallet is deleted. Its transactions stay in your records without a wallet. This can\'t be undone.';

  @override
  String get walletDeleteConfirm => 'Delete it';

  @override
  String get walletDeleteKeep => 'No, keep it';

  @override
  String get walletDeleted => 'Wallet deleted.';

  @override
  String get walletFormAddTitle => 'New wallet or card';

  @override
  String walletFormEditTitle(String name) {
    return 'Edit $name';
  }

  @override
  String get walletKindLabel => 'Kind';

  @override
  String get walletNameLabel => 'Name';

  @override
  String get walletNameHint => 'e.g. My CIB card or my Vodafone Cash';

  @override
  String get walletNameRequired => 'Give the wallet a name.';

  @override
  String get walletLastFourLabel => 'Last 4 digits of the card';

  @override
  String get walletLastFourInvalid => 'Enter the last 3 or 4 digits.';

  @override
  String get walletMessagesTitle => 'Bank messages for this card';

  @override
  String get walletMessagesHelp =>
      'So every message lands on the right card: choose who sends it, then the last 4 digits if the bank writes them, or a word only this card\'s messages carry.';

  @override
  String get walletSourceLabel => 'Its messages come from';

  @override
  String get walletSourceNone => 'Not set';

  @override
  String get walletSourceNoneOption => 'No messages (cash, or don\'t link it)';

  @override
  String get walletSourceSearch => 'Search banks and wallets';

  @override
  String get walletSourceWallets => 'Wallets and payment apps';

  @override
  String get walletSourceBanks => 'Banks';

  @override
  String get walletSourceApps => 'Instalments and cards';

  @override
  String get walletSourcesFailed =>
      'Couldn\'t load the list of banks. Try again.';

  @override
  String get walletLastFourHelp => 'If the bank writes them in the message';

  @override
  String get walletMarkLabel => 'A word only its messages carry (optional)';

  @override
  String get walletMarkHint => 'Like Platinum or Credit';

  @override
  String get walletLinkMessages => 'Link it to bank messages';

  @override
  String get walletLinkMessagesBody =>
      'So its messages are recorded on it by themselves';

  @override
  String get walletLinkedMessages => 'Linked to bank messages';

  @override
  String get walletBalanceLabel => 'Balance now';

  @override
  String get walletBalanceInvalid =>
      'The balance must be a number, like 1500 or 1500.50.';

  @override
  String get walletSave => 'Save';

  @override
  String get walletSaved => 'Saved.';

  @override
  String get walletNotFound => 'This wallet isn\'t here';

  @override
  String get walletKindCard => 'Bank card';

  @override
  String get walletKindVodafoneCash => 'Vodafone Cash';

  @override
  String get walletKindInstaPay => 'InstaPay';

  @override
  String get walletKindCib => 'CIB';

  @override
  String get walletKindNbe => 'National Bank of Egypt';

  @override
  String get walletKindBanqueMisr => 'Banque Misr';

  @override
  String get walletKindQnb => 'QNB';

  @override
  String get walletKindFawry => 'Fawry';

  @override
  String get walletKindOrangeCash => 'Orange Cash';

  @override
  String get walletKindEtisalatCash => 'e& cash';

  @override
  String get walletNotFoundBody =>
      'It may have been deleted on another device or on the website.';

  @override
  String get walletsBack => 'Back to wallets';

  @override
  String walletsLastFour(String digits) {
    return 'ending $digits';
  }

  @override
  String get statsRefund => 'Refund';

  @override
  String statsCategoryInMonth(String month) {
    return 'In $month';
  }

  @override
  String statsCategoryRefundInMonth(String month) {
    return 'Net refund in $month';
  }

  @override
  String get statsCategoryEmptyTitle => 'No transactions in this category';

  @override
  String statsCategoryEmptyBody(String category, String month) {
    return 'Nothing recorded under «$category» in $month.';
  }

  @override
  String get transactionTitle => 'Transaction';

  @override
  String get transactionKindExpense => 'Expense';

  @override
  String get transactionKindRefund => 'Refund';

  @override
  String get transactionKindIncome => 'Income';

  @override
  String get transactionKindTransfer => 'Transfer';

  @override
  String get transactionKindInvestment => 'Investment';

  @override
  String get transactionDetailsSection => 'Details';

  @override
  String get transactionCategoryLabel => 'Category';

  @override
  String get transactionDateLabel => 'Date and time';

  @override
  String get transactionWalletLabel => 'Wallet or card';

  @override
  String get transactionPersonLabel => 'Person';

  @override
  String get transactionNoteLabel => 'Note';

  @override
  String get transactionSourceLabel => 'Recorded from';

  @override
  String get transactionSourceTyped => 'Typed sentence';

  @override
  String get transactionSourceManual => 'Entered by hand';

  @override
  String get transactionSourceVoice => 'Voice';

  @override
  String get transactionSourceSms => 'Bank or wallet message';

  @override
  String get transactionSourceImage => 'Receipt photo';

  @override
  String get transactionSentenceLabel => 'Original text';

  @override
  String get transactionEditAction => 'Edit transaction';

  @override
  String get transactionEditOffline =>
      'Connect to the internet to edit this transaction.';

  @override
  String get transactionDeleteAction => 'Delete transaction';

  @override
  String get transactionDeleteOffline =>
      'Connect to the internet to delete this transaction.';

  @override
  String get transactionLoadFailed =>
      'We can\'t load this transaction right now. Check your connection and try again.';

  @override
  String get transactionNotFoundTitle => 'This transaction isn\'t here';

  @override
  String get transactionNotFoundBody =>
      'It may have been deleted on another device or on the website.';

  @override
  String get transactionBack => 'Go back';

  @override
  String personTransactionsTitle(String name) {
    return 'Transactions with $name';
  }

  @override
  String get personTransactionsEmpty =>
      'No transactions shown for this person right now.';

  @override
  String get editDirectionOut => 'Money out';

  @override
  String get editDirectionIn => 'Money in';

  @override
  String editCurrentFiling(String name) {
    return 'Filed under: $name. Pick a category below to change it.';
  }

  @override
  String get editRefundSwitch => 'This is money back from something I bought';

  @override
  String get editPurposesUnavailable =>
      'The categories aren\'t available right now. Go online once to load them.';

  @override
  String editRefundHint(String category) {
    return 'It will be recorded as money back from $category.';
  }

  @override
  String get purposePickerCategory => 'Category';

  @override
  String purposePickerSub(String category) {
    return 'Subcategory in $category';
  }

  @override
  String get captureNeedsPurpose => 'Pick a category';

  @override
  String captureToFile(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count payments need a category: open each and pick one.',
      one: 'One payment needs a category: open it and pick one.',
    );
    return '$_temp0';
  }

  @override
  String get transactionPickPurpose => 'What was this money for?';

  @override
  String get purposeSaved => 'Category saved. We\'ll remember it next time.';

  @override
  String cmPriceMoved(String title, String from, String to) {
    return 'Counted as $title, and its price moved from $from to $to.';
  }

  @override
  String get cmUseNewPrice => 'Use the new price';

  @override
  String get cmPriceUpdated =>
      'Price updated from the next date. Past months stay as they were.';

  @override
  String get cmWhichCommitment =>
      'This payment may be for one of your commitments.';

  @override
  String get cmChoose => 'Choose';

  @override
  String get captureNeedsWallet => 'Which account?';

  @override
  String get transactionPickWallet => 'Which account was this from?';

  @override
  String transactionWalletLearned(String wallet) {
    return 'Recorded on $wallet. Next time it lands there on its own.';
  }

  @override
  String get captureNeedsOwnPair => 'Between your accounts?';

  @override
  String get transactionOwnPairQuestion =>
      'Is this a move between your own accounts?';

  @override
  String get transactionOwnPairBody =>
      'We saw the same amount leave one account and arrive in another within the hour.';

  @override
  String get transactionOwnPairYes => 'Yes, between my accounts';

  @override
  String get transactionOwnPairNo => 'No, these are two payments';

  @override
  String get transactionOwnPairYesDone =>
      'Recorded as a move between your accounts, out of spending and income. Next time it\'s recognised on its own.';

  @override
  String get transactionOwnPairNoDone => 'Got it. Both stay as they are.';

  @override
  String get captureNeedsSameCheck => 'Same payment?';

  @override
  String get captureNeedsConfirm => 'Waiting for your answer';

  @override
  String get captureDirectionNeeded => 'Did this money come in or go out?';

  @override
  String get captureDirectionIn => 'It came in';

  @override
  String get captureDirectionOut => 'It went out';

  @override
  String savedSamePayment(String amount) {
    return 'Your bank message had already recorded $amount. Same payment?';
  }

  @override
  String get transactionSameQuestion =>
      'Is this the payment you already recorded?';

  @override
  String get transactionSameBody =>
      'A bank message came for the same amount within 3 days of a payment you wrote yourself.';

  @override
  String get transactionSameYes => 'Yes, the same payment';

  @override
  String get transactionSameNo => 'No, a different one';

  @override
  String get transactionSameYesDone =>
      'Now one payment: we kept the bank\'s line, with the category and commitment you had chosen.';

  @override
  String get transactionSameNoDone => 'Got it. Both stay.';

  @override
  String get transactionMakeCommitment => 'Add to my commitments';

  @override
  String get editTransactionTitle => 'Edit transaction';

  @override
  String get editTransactionSubtitle =>
      'If you change the category, the app remembers your choice for similar sentences.';

  @override
  String get editKindLabel => 'Kind';

  @override
  String get editAmountLabel => 'Amount';

  @override
  String get editAmountInvalid =>
      'Enter an amount above zero, like 150 or 150.50.';

  @override
  String get editCategoryLabel => 'Category';

  @override
  String get editSubCategoryLabel => 'Subcategory';

  @override
  String get editDateLabel => 'Date';

  @override
  String get editNoteLabel => 'Note';

  @override
  String get editWalletLabel => 'Wallet or card';

  @override
  String get editWalletNone => 'No wallet';

  @override
  String get editPersonLabel => 'Person';

  @override
  String get editPersonNone => 'No person';

  @override
  String get editSave => 'Save changes';

  @override
  String get editCancel => 'Back';

  @override
  String get editSaved => 'Transaction updated.';

  @override
  String get editFailed => 'We couldn\'t save your changes. Try again.';

  @override
  String get pendingQuestionsTitle => 'Waiting for your answer';

  @override
  String get pendingQuestionsSubtitle =>
      'Sentences that stopped at a question and aren\'t recorded yet.';

  @override
  String get pendingQuestionsReply => 'Reply';

  @override
  String get pendingQuestionsDismiss => 'Dismiss';

  @override
  String get pendingQuestionsNext => 'Got it, one more question left.';

  @override
  String get pendingQuestionDismissed => 'Question dismissed.';

  @override
  String get pendingQuestionsFailed =>
      'We couldn\'t record it right now. Try again.';

  @override
  String get transactionWalletUnknown => 'Unknown wallet';

  @override
  String get transactionPersonUnknown => 'Unknown person';

  @override
  String signOutPendingOutboxWarning(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other:
          'You have $count transactions recorded offline that haven\'t synced yet. If you sign out now, they will be lost.',
      one: 'You have 1 transaction recorded offline that hasn\'t synced yet. If you sign out now, it will be lost.',
    );
    return '$_temp0';
  }

  @override
  String signOutPendingRemovalsWarning(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other:
          'You deleted $count transactions offline and they haven\'t reached your account yet. If you sign out now, they will come back.',
      one: 'You deleted 1 transaction offline and it hasn\'t reached your account yet. If you sign out now, it will come back.',
    );
    return '$_temp0';
  }

  @override
  String get signOutConfirmAnyway => 'Sign out anyway';

  @override
  String get signOutCancel => 'Stay';

  @override
  String get refreshFailedNotice =>
      'Could not refresh right now. Showing your last saved data.';

  @override
  String get discardChangesTitle => 'Discard changes?';

  @override
  String get discardChangesBody =>
      'If you go back now, your unsaved changes will be lost.';

  @override
  String get discardChangesConfirm => 'Discard';

  @override
  String get discardChangesCancel => 'Keep editing';

  @override
  String get walletOfflinePartial =>
      'Transactions and month summary are unavailable offline.';

  @override
  String get manualRecordTitle => 'Manual Record';

  @override
  String get manualRecordAmountHint => '0';

  @override
  String get manualRecordTypeExpense => 'Expense';

  @override
  String get manualRecordTypeIncome => 'Income';

  @override
  String get manualRecordTypeTransfer => 'Transfer';

  @override
  String get manualRecordSelectCategory => 'Select category';

  @override
  String get manualRecordNoWallet => 'No wallet';

  @override
  String get manualRecordNoteHint => 'Additional details...';

  @override
  String get manualRecordSave => 'Save transaction';

  @override
  String get manualRecordAmountRequired => 'Enter an amount first';

  @override
  String get manualRecordCategoryRequired => 'Select a category';

  @override
  String get manualRecordSavedNotice => 'Transaction saved successfully';

  @override
  String get manualRecordQueuedNotice =>
      'Saved to phone, will send when online';

  @override
  String get searchTitle => 'Search transactions';

  @override
  String get searchHint => 'Search by name, category, or note...';

  @override
  String searchEmptyTitle(String query) {
    return 'No results for \"$query\"';
  }

  @override
  String get searchEmptyBody =>
      'Try searching with a different word or check spelling.';

  @override
  String get searchOfflineNotice =>
      'Searching only transactions saved on this device.';

  @override
  String get deleteAccountTitle => 'Delete Account';

  @override
  String get deleteAccountBody =>
      'We\'ll delete your account and all its data from our servers right away: your transactions, wallets, goals, conversations and bank messages. This can\'t be undone. The backup copies we keep for emergencies hold your data for up to 30 more days, then they are deleted too.';

  @override
  String deleteAccountStoreCharges(String store) {
    return 'Your $store subscription is still running, and deleting the account doesn\'t stop it: you\'ll keep being charged until you cancel it there. Cancel it first, then delete your account.';
  }

  @override
  String get deleteAccountStoreUnknown =>
      'If you subscribed through Google Play or the App Store, cancel the subscription there first. Deleting the account doesn\'t stop it.';

  @override
  String deleteAccountStoreOpen(String store) {
    return 'Open your $store subscriptions';
  }

  @override
  String get deleteAccountPhrase => 'delete my account';

  @override
  String get deleteAccountPhraseInstruction =>
      'To confirm deletion, type \'delete my account\' below:';

  @override
  String get deleteAccountPasswordLabel => 'Current Password';

  @override
  String get deleteAccountPasswordHint =>
      'Enter your password to verify your identity';

  @override
  String get deleteAccountConfirmButton => 'Delete My Account Permanently';

  @override
  String get deleteAccountCancelButton => 'Cancel';

  @override
  String get deleteAccountSuccess =>
      'Your account has been deleted successfully.';

  @override
  String get deleteAccountFailed =>
      'Failed to delete account. Please verify your details or contact support.';

  @override
  String get deleteAccountContactSupport => 'Contact Support';

  @override
  String get profileTitle => 'Profile';

  @override
  String get profileName => 'Name';

  @override
  String get profilePhone => 'Phone Number';

  @override
  String get profileEmail => 'Email';

  @override
  String get profileChangePhone => 'Change Phone';

  @override
  String get profileSave => 'Save Changes';

  @override
  String get profileSaved => 'Profile updated successfully';

  @override
  String get phoneChangeTitle => 'Change Phone Number';

  @override
  String get phoneChangeBody =>
      'We will send a verification code via WhatsApp to your new number.';

  @override
  String get phoneChangeNewNumber => 'New Phone Number';

  @override
  String get phoneChangeSendCode => 'Send Verification Code';

  @override
  String get phoneChangeEnterCode => 'Enter Verification Code';

  @override
  String get phoneChangeSuccess => 'Phone number updated successfully';

  @override
  String get moneyPrefsTitle => 'Money Preferences';

  @override
  String get moneyPrefsSalaryDay => 'Payday (Start of Financial Month)';

  @override
  String get moneyPrefsSalaryDayBody =>
      'The day your financial month begins. In shorter months such as February, the last day of the month is used automatically.';

  @override
  String get moneyPrefsSaved => 'Preferences saved';

  @override
  String get onboardingQuestionsTitle => 'Personalization Questions';

  @override
  String get onboardingSkip => 'Skip for now';

  @override
  String get onboardingSubmit => 'Save & Continue';

  @override
  String get onboardingDone => 'Thanks for your answers!';

  @override
  String get sessionsTitle => 'Signed-in devices';

  @override
  String get sessionsCurrentDevice => 'This phone';

  @override
  String get sessionsRevoke => 'Sign out';

  @override
  String get sessionsRevokeConfirm => 'Sign out of this device?';

  @override
  String get sessionsRevokeCurrentWarning =>
      'Signing out of this session signs you out of this phone right away.';

  @override
  String get notificationsTitle => 'Notifications';

  @override
  String get notificationsEmpty => 'No notifications right now';

  @override
  String get notificationsMarkAllRead => 'Mark All as Read';

  @override
  String get notificationsFilterAll => 'All';

  @override
  String get notificationsFilterUnread => 'Unread';

  @override
  String get notificationsToday => 'Today';

  @override
  String get notificationsYesterday => 'Yesterday';

  @override
  String get notificationsThisWeek => 'This Week';

  @override
  String get notificationsOlder => 'Older';

  @override
  String get notificationSettingsTitle => 'Notification Settings';

  @override
  String get notificationSettingsBudgets => 'Budget alerts';

  @override
  String get notificationSettingsBudgetsHint =>
      'When a budget nears its limit or passes it.';

  @override
  String get notificationSettingsPayments => 'Due date reminders';

  @override
  String get notificationSettingsPaymentsHint =>
      'Your commitments and the steps of your plan.';

  @override
  String get notificationSettingsDaily => 'Recording reminder';

  @override
  String get notificationSettingsDailyHint =>
      'When you forget to record, or have been away.';

  @override
  String get notificationSettingsOffers => 'Offers and news';

  @override
  String get notificationSettingsOffersHint =>
      'Plan offers and SmartSpend news. Off until you turn it on.';

  @override
  String get notificationSettingsAlways =>
      'Messages about your account always arrive: your plan ending, what was recorded from WhatsApp, bank message reading stopping, and service notices.';

  @override
  String get notificationPermissionOff =>
      'Notifications are off on this phone. To get budget alerts and reminders, your phone will ask about notifications.';

  @override
  String get notificationPermissionContinue => 'Continue';

  @override
  String get notificationPermissionStillOff =>
      'Notifications are still off. Turn them on for SmartSpend in the phone\'s settings.';

  @override
  String get notificationPermissionOpenSettings => 'Open notification settings';

  @override
  String get helpCenterTitle => 'Help & Support';

  @override
  String get helpFaqSection => 'Frequently Asked Questions';

  @override
  String get helpTicketSection => 'Contact Support';

  @override
  String get helpTicketSubject => 'Subject';

  @override
  String get helpTicketMessage => 'Message details';

  @override
  String get helpTicketSubmit => 'Submit Ticket';

  @override
  String get helpMyTickets => 'My Tickets';

  @override
  String get planTitle => 'Plans & Subscription';

  @override
  String get planCurrent => 'Current Plan';

  @override
  String get planFree => 'Free Plan';

  @override
  String get planPro => 'Pro Plan';

  @override
  String get planUltra => 'Ultra Plan';

  @override
  String get planFeaturesTitle => 'Pro Plan Features';

  @override
  String get cancelPlanTitle => 'Cancel Subscription';

  @override
  String get cancelPlanRetainNotice =>
      'Your plan keeps working until the end of the period you paid for.';

  @override
  String get appearanceTitle => 'Appearance';

  @override
  String get appearanceSystem => 'System Default';

  @override
  String get appearanceLight => 'Light';

  @override
  String get appearanceDark => 'Dark';

  @override
  String get termsTitle => 'Terms of Service';

  @override
  String get dataStoredTitle => 'Data & Privacy';

  @override
  String get forgotPassword => 'Forgot password?';

  @override
  String get resetPasswordTitle => 'Reset Password';

  @override
  String get resetPasswordNew => 'New Password';

  @override
  String get resetPasswordConfirm => 'Confirm Password';

  @override
  String get resetPasswordSubmit => 'Change Password & Sign In';

  @override
  String get resetPasswordSuccess => 'Password reset successfully';

  @override
  String get planStoreSoon => 'Subscribing inside the app is coming soon.';

  @override
  String get planActivated => 'Pro is on.';

  @override
  String get planPurchasePending =>
      'Your payment is still being reviewed. Pro turns on once it is confirmed.';

  @override
  String get planPurchaseFailed =>
      'The subscription did not go through. Please try again.';

  @override
  String get planRestored => 'Your subscription is back.';

  @override
  String get planNothingToRestore =>
      'We can\'t find a past subscription in the store for this account.';

  @override
  String get exportShare => 'Share the file';

  @override
  String get calendarLoadFailed => 'We can\'t load your plan right now.';

  @override
  String calTransactionsOfDayP0(String p0) {
    return 'Transactions of day $p0';
  }

  @override
  String calTransactionsOfDayP02(String p0) {
    return 'Transactions of day $p0';
  }

  @override
  String get calPayday => '· Payday';

  @override
  String get calNoSpending => 'No spending';

  @override
  String get calAddACommitmentOrIncome => 'Add a commitment or income';

  @override
  String calYourFinancialMonthStartsOn(String p0, String p1) {
    return 'Your financial month starts on day $p0 and ends on day $p1.';
  }

  @override
  String calP0DaysToPaydayDay(String p0, String p1) {
    return '$p0 days to payday (day $p1). After your commitments you have:';
  }

  @override
  String calP0DaysToTheEnd(String p0) {
    return '$p0 days to the end of your financial month. After your commitments you have:';
  }

  @override
  String get calDueUntilPayday => 'Due until payday';

  @override
  String calDaysToPaydayDues(String p0, String p1) {
    return '$p0 days to payday (day $p1). Until then you owe:';
  }

  @override
  String calDaysToMonthEndDues(String p0) {
    return '$p0 days to the end of your financial month. Until then you owe:';
  }

  @override
  String get calNoBalanceYet =>
      'Add the balance of a wallet or card and we\'ll tell you what will be left.';

  @override
  String get calAddBalance => 'Add a balance';

  @override
  String calUnmarkedDates(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other:
          '$count older dates were never marked paid or not, so they aren\'t counted here.',
      one: '1 older date was never marked paid or not, so it isn\'t counted here.',
    );
    return '$_temp0';
  }

  @override
  String get calUnmarkedOpen => 'Review';

  @override
  String get calLastPlanSeen =>
      'This is the last plan we received. Refresh when you\'re back online.';

  @override
  String get calMonthNotLoaded =>
      'We can\'t load this month\'s spending and dates right now.';

  @override
  String get cfItemPaidLocked =>
      'It has a payment. Unlink it to change this date.';

  @override
  String get cfPersonStays =>
      'The person can\'t be changed after adding. If it\'s wrong, end this commitment and add it again.';

  @override
  String get cfTurnStays =>
      'Your turn and who runs the gam3eya can\'t be changed after adding.';

  @override
  String get calLeftUntilPayday => 'Left until payday';

  @override
  String get calOneBalanceHasNoKnown =>
      'One balance has no known date. Update it from your wallets.';

  @override
  String calCommitmentsWithNoKnownAmount(String p0) {
    return 'Commitments with no known amount: $p0.';
  }

  @override
  String calCommitmentsWithNoDateSo(String p0) {
    return 'Commitments with no date, so not counted: $p0.';
  }

  @override
  String get calTotalCommitments => 'Total commitments';

  @override
  String get calWalletBalances => 'Wallet balances';

  @override
  String get calNotRecorded => 'Not recorded';

  @override
  String get calThisMonthSSpending => 'This month\'s spending';

  @override
  String get calTapADayToSee => 'Tap a day to see what you spent.';

  @override
  String get calCommitmentsAndExpectedIncome =>
      'Commitments and expected income';

  @override
  String get calAdd => 'Add';

  @override
  String get calNoCommitmentsThisMonthAdd =>
      'No commitments this month.\nAdd your bills and installments to see what is left until payday.';

  @override
  String calDueOnDayP0(String p0) {
    return 'Due $p0';
  }

  @override
  String get calPaidTapToUndo => 'Paid (tap to undo)';

  @override
  String get calWeCouldnTUndoIt => 'We couldn\'t undo the payment. Try again.';

  @override
  String get calMoreOptions => 'More options';

  @override
  String get calStopThisCommitment => 'Stop this commitment';

  @override
  String calStopCommitmentP0Explained(String p0) {
    return '“$p0” won\'t show in your due dates or come off what\'s left any more. What was already paid stays recorded.';
  }

  @override
  String get calStop => 'Stop';

  @override
  String get calWeCouldnTStopIt => 'We couldn\'t stop it. Try again.';

  @override
  String get calActiveSavingPlan => 'Active saving plan';

  @override
  String get calEndThePlan => 'End the plan';

  @override
  String get calPlanSteps => 'Plan steps:';

  @override
  String get calReminderOn => 'Reminder on';

  @override
  String get calTurnOnAReminder => 'Turn on a reminder';

  @override
  String get calReminderCancelled => 'Reminder cancelled';

  @override
  String get calReminderSetCairoTime => 'Reminder set, Cairo time';

  @override
  String get calSkipThisStep => 'Skip this step';

  @override
  String get calRent => 'Rent';

  @override
  String get calBill => 'Bill';

  @override
  String get calSubscription => 'Subscription';

  @override
  String get calSchoolFees => 'School fees';

  @override
  String get calInstallment => 'Installment';

  @override
  String get calDebtOrLoan => 'Debt or loan';

  @override
  String get calSavingsCircle => 'Savings circle';

  @override
  String get calSalary => 'Salary';

  @override
  String get calFreelance => 'Freelance';

  @override
  String get calSomethingElse => 'Something else';

  @override
  String get calEveryMonth => 'Every month';

  @override
  String get calEveryWeek => 'Every week';

  @override
  String get calEveryYear => 'Every year';

  @override
  String get calOnce => 'Once';

  @override
  String get calEnterAName => 'Enter a name';

  @override
  String get calWeCouldnTAddIt => 'We couldn\'t add it. Try again.';

  @override
  String get calAddACommitmentOrExpected =>
      'Add a commitment or expected income';

  @override
  String get calCommitment => 'Commitment';

  @override
  String get calExpectedIncome => 'Expected income';

  @override
  String get calNameLikeTheRent => 'Name (like: the rent)';

  @override
  String get calAmountOptionalIfItChanges => 'Amount (optional if it changes)';

  @override
  String get calKind => 'Kind';

  @override
  String get calDueDay => 'Due day';

  @override
  String get calRepeats => 'Repeats';

  @override
  String get calSave => 'Save';

  @override
  String get calClose => 'Close';

  @override
  String get calWeCouldnTLoadThis => 'We couldn\'t load this day.';

  @override
  String get calNothingRecordedOnThisDay => 'Nothing recorded on this day.';

  @override
  String get calWorkAccount => 'Work account';

  @override
  String get calKeepWorkSpendingApartFrom =>
      'Keep work spending apart from personal';

  @override
  String get calPeopleAndDebts => 'People and debts';

  @override
  String get calWhoOwesYouAndWho => 'Who owes you and who you owe';

  @override
  String get calMonthlyBudgets => 'Monthly budgets';

  @override
  String get calSetALimitAndSee => 'Set a limit and see what is left';

  @override
  String get calSavingGoals => 'Saving goals';

  @override
  String get calPlanWhatYouAreSaving => 'Plan what you are saving for';

  @override
  String get calInstallments => 'Installments';

  @override
  String get calMonthlyInstallmentsAndWhatIs =>
      'Monthly installments and what is left';

  @override
  String get calSeasons => 'Seasons';

  @override
  String get calRamadanFeastsSchoolAndSummer =>
      'Ramadan, feasts, school and summer';

  @override
  String get calExportMyData => 'Export my data';

  @override
  String get calDownloadACopyOfYour => 'Download a copy of your transactions';

  @override
  String get calAccount => 'Account';

  @override
  String get calProfile => 'Profile';

  @override
  String get calYourNameAndPhoneNumber => 'Your name and phone number';

  @override
  String get calMoneyPreferences => 'Money preferences';

  @override
  String get calWhenYourFinancialMonthStarts =>
      'When your financial month starts';

  @override
  String get calSignedInDevices => 'Signed-in devices';

  @override
  String get calSeeAndSignOutYour => 'See and sign out your devices';

  @override
  String get calPersonalQuestions => 'Personal questions';

  @override
  String get calHelpTheAssistantUnderstandYou =>
      'Help the assistant understand you';

  @override
  String get calDeleteMyAccount => 'Delete my account';

  @override
  String get calDeleteYourDataForGood => 'Delete your data for good';

  @override
  String get calPlanAndRewards => 'Plan and rewards';

  @override
  String get calMyPlan => 'My plan';

  @override
  String get calComparePlansAndManageYour =>
      'Compare plans and manage your subscription';

  @override
  String get calShareYourInviteCode => 'Share your invite code';

  @override
  String get calYourDataAndYourRights => 'Your data and your rights';

  @override
  String get calTermsAndPrivacy => 'Terms and privacy';

  @override
  String get calTermsOfUseAndPrivacy => 'Terms of use and privacy policy';

  @override
  String get calNotificationsAndAppearance => 'Notifications and appearance';

  @override
  String get calNotifications => 'Notifications';

  @override
  String get calAlertsAboutYourTransactionsAnd =>
      'Alerts about your transactions and budgets';

  @override
  String get calNotificationSettings => 'Notification settings';

  @override
  String get calChooseWhatReachesYou => 'Choose what reaches you';

  @override
  String get calAppearance => 'Appearance';

  @override
  String get calLightDarkOrLikeYour => 'Light, dark, or like your phone';

  @override
  String get calHelp => 'Help';

  @override
  String get calHelpCenter => 'Help center';

  @override
  String get calCommonQuestionsAndSupportTickets =>
      'Common questions and support tickets';

  @override
  String get calAboutSmartspend => 'About SmartSpend';

  @override
  String get calVersionAndLicenses => 'Version and licenses';

  @override
  String get monMonthlyBudgets => 'Monthly budgets';

  @override
  String get monAddABudget => 'Add a budget';

  @override
  String get monWeCanTLoadYour => 'We can\'t load your budgets';

  @override
  String get monCheckYourConnectionAndTry =>
      'Check your connection and try again';

  @override
  String get monTryAgain => 'Try again';

  @override
  String get monNoBudgetsYet => 'No budgets yet';

  @override
  String get monSetAMonthlyLimitFor =>
      'Set a monthly limit for your spending or for a category, and see what is left as you go.';

  @override
  String get monAddAMonthlyBudget => 'Add a monthly budget';

  @override
  String get monAllBudgets => 'All budgets';

  @override
  String monSpentP0(String p0) {
    return 'Spent: $p0';
  }

  @override
  String monOverByP0(String p0) {
    return 'Over by $p0';
  }

  @override
  String monLeftP0(String p0) {
    return 'Left: $p0';
  }

  @override
  String get monBudgetDetails => 'Budget details';

  @override
  String get monEdit => 'Edit';

  @override
  String get monDelete => 'Delete';

  @override
  String get monDeleteTheBudget => 'Delete the budget';

  @override
  String monDeleteTheBudgetP0(String p0) {
    return 'Delete the budget \"$p0\"?';
  }

  @override
  String get monCancel => 'Cancel';

  @override
  String monBudgetP0Deleted(String p0) {
    return 'Budget \"$p0\" deleted';
  }

  @override
  String get monUndo => 'Undo';

  @override
  String monSpentP0OfP1(String p0, String p1) {
    return 'Spent $p0 of $p1';
  }

  @override
  String monOverBudgetP0(String p0) {
    return 'Over budget ($p0%)';
  }

  @override
  String monAlmostUsedP0(String p0) {
    return 'Almost used ($p0%)';
  }

  @override
  String monLeftP02(String p0) {
    return 'Left: $p0';
  }

  @override
  String get monOverallBudget => 'Overall budget';

  @override
  String get monEnterTheMonthlyAmount => 'Enter the monthly amount';

  @override
  String get monWeCouldnTSaveIt =>
      'We couldn\'t save it. Try again in a moment.';

  @override
  String get monEditTheBudget => 'Edit the budget';

  @override
  String get monNewMonthlyBudget => 'New monthly budget';

  @override
  String get monClose => 'Close';

  @override
  String get monCategory => 'Category';

  @override
  String get monOverallBudgetAllSpending => 'Overall budget (all spending)';

  @override
  String get monBudgetName => 'Budget name';

  @override
  String get monLikeFoodAndDrink => 'Like: food and drink';

  @override
  String get monMonthlyLimit => 'Monthly limit';

  @override
  String get monAlertMeAt => 'Alert me at';

  @override
  String get monSaving => 'Saving...';

  @override
  String get monSaveChanges => 'Save changes';

  @override
  String get monAddTheBudget => 'Add the budget';

  @override
  String get monSavingGoals => 'Saving goals';

  @override
  String get monNewGoal => 'New goal';

  @override
  String get monWeCanTLoadYour2 => 'We can\'t load your goals';

  @override
  String get monNoSavingGoalsYet => 'No saving goals yet';

  @override
  String get monSetAGoalLikeUmrah =>
      'Set a goal, like Umrah, a new laptop or an emergency fund, and follow it step by step.';

  @override
  String get monCreateASavingGoal => 'Create a saving goal';

  @override
  String get monCurrentGoals => 'Current goals';

  @override
  String get monGoalsReached => 'Goals reached';

  @override
  String get monPausedGoals => 'Paused goals';

  @override
  String monTargetP0(String p0) {
    return 'Target: $p0';
  }

  @override
  String get monSmartPlan => 'Smart plan';

  @override
  String monTargetDateP0P1P2(String p0) {
    return 'Target date: $p0';
  }

  @override
  String get monWeCouldnTRunThe =>
      'We couldn\'t run the analysis. Check your connection and try again.';

  @override
  String get monCongratulations => 'Congratulations!';

  @override
  String monYouReachedYourGoalP0(String p0) {
    return 'You reached your goal \"$p0\". A big step forward!';
  }

  @override
  String get monReached => 'Reached';

  @override
  String get monActive => 'Active';

  @override
  String get monPaused => 'Paused';

  @override
  String monDateP0P1P2(String p0) {
    return 'Date: $p0';
  }

  @override
  String get monGoalAnalysis => 'Goal analysis';

  @override
  String get monRefresh => 'Refresh';

  @override
  String get monStepsToYourGoal => 'Steps to your goal:';

  @override
  String get monSuggestedWeeklyActions => 'Suggested weekly actions:';

  @override
  String monLastAnalysisP0P1P2(String p0) {
    return 'Last analysis: $p0';
  }

  @override
  String get monRunTheAnalysisToGet =>
      'Run the analysis to get a plan based on your spending.';

  @override
  String get monGoalAnalysisComesWithPro => 'Goal analysis comes with Pro.';

  @override
  String get monAnalyzing => 'Analyzing...';

  @override
  String get monAnalyzeThisGoal => 'Analyze this goal';

  @override
  String get monUpgradeToProForThe => 'Upgrade to Pro for the analysis';

  @override
  String get monGoalReached => 'Goal reached!';

  @override
  String get monPause => 'Pause';

  @override
  String get monResumeTheGoal => 'Resume the goal';

  @override
  String get monDeleteTheGoal => 'Delete the goal';

  @override
  String get monEnterANameForThe => 'Enter a name for the goal';

  @override
  String get monEnterTheTargetAmount => 'Enter the target amount';

  @override
  String get monWeCouldnTCreateThe =>
      'We couldn\'t create the goal. Check your connection and try again.';

  @override
  String get monNewSavingGoal => 'New saving goal';

  @override
  String get monGoalName => 'Goal name';

  @override
  String get monLikeUmrahANewLaptop => 'Like: Umrah, a new laptop, car repairs';

  @override
  String get monTargetAmountRequired => 'Target amount (required)';

  @override
  String get monLike25000 => 'Like: 25000';

  @override
  String get monTargetDateOptional => 'Target date (optional)';

  @override
  String get monChooseADate => 'Choose a date';

  @override
  String get monNotesOptional => 'Notes (optional)';

  @override
  String get monAnythingThatHelpsYouRemember =>
      'Anything that helps you remember your plan...';

  @override
  String get monCreating => 'Creating...';

  @override
  String get monCreateTheGoal => 'Create the goal';

  @override
  String get monClear => 'Clear';

  @override
  String get monVoiceRecordingNeedsInternetYou =>
      'Voice recording needs internet. You can type it for now.';

  @override
  String get monWeNeedMicrophoneAccessTo =>
      'We need microphone access to record your voice.';

  @override
  String get monWeCouldnTStartRecording =>
      'We couldn\'t start recording. Try again.';

  @override
  String get monRecordingCancelled => 'Recording cancelled';

  @override
  String get monBalance => 'balance';

  @override
  String get monSeconds => 'seconds';

  @override
  String get monPlan => 'plan';

  @override
  String get monWeCouldnTProcessThe =>
      'We couldn\'t process the recording. Try again.';

  @override
  String get monWeCouldnTHearAny => 'We couldn\'t hear any spending in that.';

  @override
  String get monVoiceRecording => 'Voice recording';

  @override
  String get monModeSingleTap => 'Mode: single tap';

  @override
  String get monModeHold => 'Mode: hold';

  @override
  String get monPhotographAReceipt => 'Photograph a receipt';

  @override
  String get monSlideToCancel => 'Slide to cancel';

  @override
  String get monCancelRecording => 'Cancel recording';

  @override
  String get monListeningToTheRecording => 'Listening to the recording...';

  @override
  String get monStopRecording => 'Stop recording';

  @override
  String get monRecordByVoiceTapTo => 'Record by voice (tap to start)';

  @override
  String get monRecordByVoiceHold => 'Record by voice (hold)';

  @override
  String get monHoldTheMicToRecord => 'Hold the mic to record';

  @override
  String get monHoldLonger =>
      'That recording was too short. Hold the mic, speak, and let go when you finish.';

  @override
  String get monTapLonger =>
      'That recording was too short. Tap the mic, speak, and tap it again when you finish.';

  @override
  String get monRecordingStoppedAtLimit =>
      'You reached the longest single recording, so we sent it.';

  @override
  String get monReadingReceiptsNeedsInternet =>
      'Reading receipts needs internet.';

  @override
  String get monWeCanTOpenThe =>
      'We can\'t open the camera. Allow it in your phone\'s settings, or choose a photo from the gallery.';

  @override
  String get monThisPhotoIsTooLarge =>
      'This photo is too large. Try another one closer to the receipt.';

  @override
  String get monThePhotoIsnTClear =>
      'The photo isn\'t clear, or we can\'t read the amount. Try in better light.';

  @override
  String get monReceipt => 'Receipt';

  @override
  String get monThePhotoIsnTClear2 =>
      'The photo isn\'t clear. Try a sharper one in better light.';

  @override
  String get monReadingTheReceipt => 'Reading the receipt...';

  @override
  String get monFindingTheAmountAndDetails => 'Finding the amount and details';

  @override
  String get monPhotographTheReceipt => 'Photograph the receipt';

  @override
  String get monTakeAPhotoOfThe =>
      'Take a photo of the receipt or choose one from your gallery, and we\'ll read it for you.';

  @override
  String get monCamera => 'Camera';

  @override
  String get monTakeAClearPhotoOf => 'Take a clear photo of the receipt';

  @override
  String get monChooseFromTheGallery => 'Choose from the gallery';

  @override
  String get monPickAPhotoSavedOn => 'Pick a photo saved on your phone';

  @override
  String get monRecordByVoice => 'Record by voice';

  @override
  String get monToRecordYourSpendingBy =>
      'To record your spending by voice we need the microphone. Your voice is turned into text and not kept.';

  @override
  String get monAllowTheMicrophone => 'Allow the microphone';

  @override
  String get monNotNow => 'Not now';

  @override
  String get monHowYouSpend => 'How you spend';

  @override
  String get monRecordMoreThisMonthTo =>
      'Record more this month to see your pattern clearly.';

  @override
  String monYourBiggestSpendingDayP0(String p0, String p1) {
    return 'Your biggest spending day: $p0 ($p1)';
  }

  @override
  String get monYourSpendingByWeekday => 'Your spending by weekday';

  @override
  String get monSpendingDays => 'Spending days';

  @override
  String monChartOfSpendingByWeekday(String p0, String p1) {
    return 'Chart of spending by weekday. The highest day is $p0 with $p1.';
  }

  @override
  String get monChartOfSpendingByWeekday2 => 'Chart of spending by weekday.';

  @override
  String get monRecordMoreToSeeYour =>
      'Record more to see your weekly pattern.';

  @override
  String get monMonthlyBudget => 'Monthly budget';

  @override
  String get monSetAMonthlyBudgetTo =>
      'Set a monthly budget to always know what is left.';

  @override
  String get monSetABudget => 'Set a budget';

  @override
  String get monOverallMonthlyBudget => 'Overall monthly budget';

  @override
  String get monComparedWithYourRecordedMonthly =>
      'Compared with your recorded monthly income (no budget set)';

  @override
  String get monBudgetAndSpending => 'Budget and spending';

  @override
  String monSpentP02(String p0) {
    return 'Spent: $p0';
  }

  @override
  String monOverBudgetByP0(String p0) {
    return 'Over budget by $p0';
  }

  @override
  String monLeftP03(String p0) {
    return 'Left: $p0';
  }

  @override
  String get monRecordedAutomatically => 'Recorded automatically';

  @override
  String get monFromBanksAndWallets => 'From banks and wallets';

  @override
  String get monByHandOrCash => 'By hand or cash';

  @override
  String get monTheseCameFromYourBank =>
      'These came from your bank and wallet messages.';

  @override
  String get monMoneyWithPeople => 'Money with people';

  @override
  String get monNoDebtsOrLoansYet =>
      'No debts or loans yet. Say or type: \"I lent Ahmed 200\".';

  @override
  String get monMoneyWithPeopleDebtsAnd =>
      'Money with people (debts and loans)';

  @override
  String get monOwedToYou => 'Owed to you';

  @override
  String get monYouOwe => 'You owe';

  @override
  String monOwesYouP0(String p0) {
    return 'Owes you $p0';
  }

  @override
  String monYouOweP0(String p0) {
    return 'You owe $p0';
  }

  @override
  String get monSeeAllPeopleAndDebts => 'See all people and debts';

  @override
  String monThisYearYourHighestMonth(String p0, String p1) {
    return 'This year: your highest month was $p0 ($p1)';
  }

  @override
  String monYourSpendingInP0(String p0) {
    return 'Your spending in $p0';
  }

  @override
  String monThisYearP0(String p0) {
    return 'This year ($p0)';
  }

  @override
  String monChartOfTheYearS(String p0) {
    return 'Chart of the year\'s spending. Total $p0.';
  }

  @override
  String get monYourSmartProfileAndPrivacy => 'Your smart profile and privacy';

  @override
  String get monWhatTheAppLearnedAbout =>
      'What the app learned about you is used only to serve you, and you can change it here.';

  @override
  String monYourSavedPaydayDayP0(String p0) {
    return 'Your saved payday: day $p0 of each month.';
  }

  @override
  String monYourSavedIncomeP0(String p0) {
    return 'Your saved monthly income: $p0.';
  }

  @override
  String get aiWeCanTRunThe => 'We can\'t run the yearly analysis right now.';

  @override
  String get aiConfirmIt => 'Confirm it';

  @override
  String get aiDone => 'Done';

  @override
  String get aiItDidnTGoThrough => 'It didn\'t go through. Try again.';

  @override
  String get aiConfirmASensitiveAction => 'Confirm a sensitive action';

  @override
  String aiThisActionP0CanT(String p0) {
    return 'This action ($p0) can\'t easily be undone.';
  }

  @override
  String aiToConfirmTypeExactlyP0(String p0) {
    return 'To confirm, type exactly:\n«$p0»';
  }

  @override
  String get aiCancel => 'Cancel';

  @override
  String get aiConfirm => 'Confirm';

  @override
  String get aiSensitive => 'Sensitive';

  @override
  String aiDateP0(String p0) {
    return 'Date: $p0';
  }

  @override
  String get aiDoneAndYourRecordsAre => 'Done, and your records are updated.';

  @override
  String get aiCancelled => 'Cancelled.';

  @override
  String get aiThisHasExpiredAndCan =>
      'This has expired and can\'t be done anymore.';

  @override
  String get aiContinue => 'Continue';

  @override
  String get aiConfirm2 => 'Confirm';

  @override
  String get aiLiveCall => 'Live call';

  @override
  String get aiTheLiveCallComesWith => 'The live call comes with Pro.';

  @override
  String get aiUpgrade => 'Upgrade';

  @override
  String get aiStartALiveCall => 'Start a live call';

  @override
  String get aiWeLlUseTheMicrophone =>
      'We\'ll use the microphone so you can talk to the assistant.';

  @override
  String get aiCall => 'Call';

  @override
  String get aiWeCouldnTStartThe => 'We couldn\'t start the call.';

  @override
  String get aiAiCenter => 'AI Center';

  @override
  String get aiLiveCall2 => 'Live call';

  @override
  String get aiWhatTheAssistantRemembers => 'What the assistant remembers';

  @override
  String get aiPastConversations => 'Past conversations';

  @override
  String get aiChat => 'Chat';

  @override
  String get aiMonthlyReport => 'Month';

  @override
  String get aiCompareMonths => 'Compare';

  @override
  String get aiCalls => 'Calls';

  @override
  String get aiYearlyReport => 'Year';

  @override
  String get aiWeNeedInternetToAnswer =>
      'We need internet to answer you. Your draft is saved.';

  @override
  String get aiNoAnswer => 'The assistant didn\'t answer this time. Try again.';

  @override
  String get aiConnectionLostChecking =>
      'Connection lost. Getting the rest of the answer...';

  @override
  String get aiAnswerUnfinished =>
      'The connection dropped before the answer finished. Your message got through, and the answer will show here once you\'re back online.';

  @override
  String get aiStillAnswering =>
      'The assistant is still answering your last message. Your text is saved.';

  @override
  String get aiEarlierMessageArrived =>
      'Your earlier message had got through, and its answer is showing now. Your new text has not been sent.';

  @override
  String get aiYouReOfflineYourDraft =>
      'You\'re offline. Your draft is saved; send it when you\'re back.';

  @override
  String get aiUpgradeToPro => 'Upgrade to Pro';

  @override
  String get aiWeCanTLoadYour => 'We can\'t load your messages.';

  @override
  String get aiAskAboutYourSpending => 'Ask about your spending...';

  @override
  String get aiSendingNeedsInternet => 'Sending needs internet...';

  @override
  String aiHiName(String name) {
    return 'Hi $name';
  }

  @override
  String get aiHiThere => 'Hi there';

  @override
  String aiFigurePerDay(String amount) {
    return '$amount a day';
  }

  @override
  String aiFigurePerMonth(String amount) {
    return '$amount a month';
  }

  @override
  String aiFigureMonths(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count months',
      one: '1 month',
    );
    return '$_temp0';
  }

  @override
  String aiFigureTimes(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count times',
      two: 'twice',
      one: 'once',
    );
    return '$_temp0';
  }

  @override
  String get aiAskAboutYourSpendingOr =>
      'Ask about your spending or budget, or tell me to record something.';

  @override
  String get aiTryAsking => 'Try asking';

  @override
  String get aiThinking => 'Thinking...';

  @override
  String get aiCompareTwoMonths => 'Compare two months';

  @override
  String get aiPickTwoDifferentMonthsTo =>
      'Pick two different months to see what changed and why.';

  @override
  String get aiFirstMonth => 'First month:';

  @override
  String get aiSecondMonth => 'Second month:';

  @override
  String get aiPickTwoDifferentMonths => 'Pick two different months.';

  @override
  String get aiWeCouldnTCompareThem => 'We couldn\'t compare them.';

  @override
  String aiComparisonP0AndP1(String p0, String p1) {
    return 'Comparison ($p0 and $p1)';
  }

  @override
  String aiCompareSpentLess(String p0, String p1, String p2, String p3) {
    return 'You spent $p1 in $p0, $p3 less than in $p2.';
  }

  @override
  String aiCompareSpentMore(String p0, String p1, String p2, String p3) {
    return 'You spent $p1 in $p0, $p3 more than in $p2.';
  }

  @override
  String aiCompareSpentSame(String p0, String p1, String p2) {
    return 'You spent the same in $p0 as in $p1: $p2.';
  }

  @override
  String get aiCompareNothing =>
      'Nothing was recorded in these two months. Record your spending and compare again.';

  @override
  String aiCompareBoth(String p0, String p1, String p2, String p3) {
    return '$p0: $p1 · $p2: $p3';
  }

  @override
  String get aiCompareSpending => 'Spending';

  @override
  String get aiCompareIncome => 'Income';

  @override
  String get aiCompareNet => 'Net (income minus spending)';

  @override
  String get aiNewChat => 'New chat';

  @override
  String get aiWeCanTLoadYour2 => 'We can\'t load your conversations.';

  @override
  String get aiNoPastConversations => 'No past conversations';

  @override
  String get aiStartANewChatWith => 'Start a new chat with the assistant';

  @override
  String get aiConversation => 'Conversation';

  @override
  String aiP0P1Messages(String p0, int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count messages',
      one: '1 message',
      zero: 'no messages',
    );
    return '$p0 • $_temp0';
  }

  @override
  String get aiDeleteTheConversation => 'Delete the conversation';

  @override
  String aiDeleteTheConversationP0(String p0) {
    return 'Delete the conversation «$p0»?';
  }

  @override
  String get aiDelete => 'Delete';

  @override
  String get aiWhatTheAssistantRemembers2 => 'What the assistant remembers';

  @override
  String get aiClearAll => 'Clear all';

  @override
  String get aiTheAssistantKeepsAFew =>
      'The assistant keeps a few basics about your habits and priorities so its answers fit you. You can delete anything here.';

  @override
  String get aiWeCanTLoadThe => 'We can\'t load the memory.';

  @override
  String get aiTheAssistantDoesnTKnow =>
      'The assistant doesn\'t know details about you yet';

  @override
  String get aiTheMoreYouTalkThe => 'The more you talk, the more it remembers.';

  @override
  String get aiForgetThis => 'Forget this';

  @override
  String get aiRemovedFromTheAssistantS =>
      'Removed from the assistant\'s memory.';

  @override
  String get aiClearAllMemories => 'Clear all memories';

  @override
  String get aiDeleteEverythingSavedTheAssistant =>
      'Delete everything saved? The assistant starts learning about you again.';

  @override
  String get aiWeCouldnTUpdateThe => 'We couldn\'t update the report.';

  @override
  String aiReportNotMadeTitle(String p0) {
    return 'The $p0 report isn\'t made yet';
  }

  @override
  String get aiReportNotMadeBody =>
      'The report reads the month\'s transactions and tells you what happened and what to do next. It takes a few seconds.';

  @override
  String aiReportWrittenOn(String day) {
    return 'Written on $day.';
  }

  @override
  String aiReportWrittenBeforeChanges(String day) {
    return 'Written on $day. Your records changed after that; the figures above are the current ones.';
  }

  @override
  String get aiMakeTheReport => 'Make the report';

  @override
  String get aiExportTheReport => 'Export the report';

  @override
  String get aiWeCouldnTExportThe => 'We couldn\'t export the report.';

  @override
  String get aiPreviousMonth => 'Previous month';

  @override
  String get aiNextMonth => 'Next month';

  @override
  String get aiAnalyzeAgain => 'Analyze again';

  @override
  String get aiWeCanTLoadThe2 => 'We can\'t load the report.';

  @override
  String get aiLimitedDataRecordMoreThis =>
      'Limited data: record more this month for a fuller report.';

  @override
  String get aiThisMonthSAnalysis => 'This month\'s analysis';

  @override
  String get aiTopConfirmedSpending => 'Top confirmed spending:';

  @override
  String get aiGeneral => 'General';

  @override
  String get aiYearlyReport2 => 'Yearly report';

  @override
  String aiP0Summary(String p0) {
    return '$p0 summary';
  }

  @override
  String get aiNotEnoughDataForThis => 'Not enough data for this year.';

  @override
  String get aiWeCanTLoadYour3 => 'We can\'t load your calls.';

  @override
  String get aiTryAgain => 'Try again';

  @override
  String get aiNoPastCalls => 'No past calls';

  @override
  String get aiTalkToTheAssistantIn =>
      'Talk to the assistant in your own words about your money.';

  @override
  String get aiStartANewCall => 'Start a new call';

  @override
  String aiP0MinP1Sec(String p0, String p1) {
    return '$p0 min $p1 sec';
  }

  @override
  String aiP0Sec(String p0) {
    return '$p0 sec';
  }

  @override
  String get aiVoiceCall => 'Voice call';

  @override
  String aiDurationP0(String p0) {
    return 'Duration: $p0';
  }

  @override
  String get aiNewCall => 'New call';

  @override
  String get aiYourPrivacyNeitherTheAudio =>
      'Your privacy: we do not save your voice or the call\'s words.';

  @override
  String get aiCallEnded => 'Call ended';

  @override
  String get aiTheAudioIsNotRecorded =>
      'The audio is not recorded or saved after the call.';

  @override
  String get aiReady => 'Ready';

  @override
  String get aiConnecting => 'Connecting...';

  @override
  String get aiListeningGoAhead => 'Listening, go ahead...';

  @override
  String get aiThinking2 => 'Thinking...';

  @override
  String get aiTheAssistantIsSpeaking => 'The assistant is speaking...';

  @override
  String get aiPleaseConfirmTheSuggestedAction =>
      'Please confirm the suggested action';

  @override
  String get aiReconnecting => 'Reconnecting...';

  @override
  String get aiDone2 => 'Done';

  @override
  String get aiCancelled2 => 'Cancelled';

  @override
  String get aiAddACategory => 'Add a category';

  @override
  String get aiCategoryNameLikeStockShop =>
      'Category name (like: stock, shop rent)';

  @override
  String get aiExpense => 'Expense';

  @override
  String get aiIncomeOrSales => 'Income or sales';

  @override
  String get aiIcon => 'Icon';

  @override
  String get aiAddTheCategory => 'Add the category';

  @override
  String get aiEnterTheBusinessNameFirst => 'Enter the business name first';

  @override
  String get aiWeCouldnTSuggestCategories =>
      'We couldn\'t suggest categories. Try again.';

  @override
  String get aiYourWorkAccountIsOn => 'Your work account is on';

  @override
  String get aiWeCouldnTCreateThe => 'We couldn\'t create the business.';

  @override
  String get aiDeleteTheWorkAccount => 'Delete the work account?';

  @override
  String get aiIfYouDeleteTheWork =>
      'If you delete the work account:\n• Your transactions stay saved and move to your personal account.\n• Its categories and rules are removed.\n• This can\'t be undone.';

  @override
  String get aiConfirmDelete => 'Confirm delete';

  @override
  String get aiWorkAccountDeletedAndIts =>
      'Work account deleted, and its transactions moved to personal';

  @override
  String get aiWeCanTDeleteThe => 'We can\'t delete the business right now.';

  @override
  String get aiWorkAccount => 'Work account';

  @override
  String get aiTheWorkAccountComesWith => 'The work account comes with Pro';

  @override
  String get aiKeepYourBusinessSSpending =>
      'Keep your business\'s spending and income apart from your home\'s.';

  @override
  String get aiUpgradingFromTheAppIs => 'Upgrading from the app is coming soon';

  @override
  String get aiUpgradeToPro2 => 'Upgrade to Pro';

  @override
  String get aiRestaurantsAndFood => 'Restaurants and food';

  @override
  String get aiTradeAndRetail => 'Trade and retail';

  @override
  String get aiServicesAndWorkshops => 'Services and workshops';

  @override
  String get aiFreelanceAndCompanies => 'Freelance and companies';

  @override
  String get aiSomethingElse => 'Something else';

  @override
  String get aiSetUpTheWorkAccount => 'Set up the work account';

  @override
  String get aiMakeASeparateAccountFor =>
      'Make a separate account for your work or shop.';

  @override
  String get aiBusinessOrShopName => 'Business or shop name';

  @override
  String get aiField => 'Field';

  @override
  String get aiShortDescriptionOptional => 'Short description (optional)';

  @override
  String get aiSuggestCategories => 'Suggest categories';

  @override
  String get aiSuggestedCategoriesReviewThem =>
      'Suggested categories (review them)';

  @override
  String get aiChooseTheOnesThatFit => 'Choose the ones that fit your work:';

  @override
  String get aiIncomeAndSales => 'Income and sales';

  @override
  String get aiExpenses => 'Expenses';

  @override
  String get aiCreateTheWorkAccount => 'Create the work account';

  @override
  String get aiCurrentWorkAccount => 'Current work account';

  @override
  String get aiSwitchedToTheWorkAccount => 'Switched to the work account';

  @override
  String get aiSwitchedToPersonal => 'Switched to personal';

  @override
  String get aiYouReInTheWork =>
      'You\'re in the work account. What you record goes to it. Loans, transfers and entries from bank messages stay in your personal account. When you record with the assistant, tell it the entry is for work.';

  @override
  String get aiYouReInPersonalMode =>
      'You\'re in personal mode. Turn this on to record for your work.';

  @override
  String aiBusinessCategoriesP0(String p0) {
    return 'Business categories ($p0)';
  }

  @override
  String get aiIncome => 'Income';

  @override
  String get aiDeleteTheCategory => 'Delete the category';

  @override
  String get aiAddANewCategory => 'Add a new category';

  @override
  String get aiBusinessPeopleAndSuppliers => 'Business people and suppliers';

  @override
  String aiSuppliersAndCustomersP0(String p0) {
    return 'Suppliers and customers: $p0';
  }

  @override
  String get aiLinkAnyoneToTheBusiness =>
      'Link anyone to the business to follow what is owed.';

  @override
  String get aiManageContactsAndSuppliers => 'Manage contacts and suppliers';

  @override
  String get aiDeleteTheWorkAccount2 => 'Delete the work account';

  @override
  String get aiEnterThePersonSName => 'Enter the person\'s name first';

  @override
  String get aiWeCouldnTAddThem =>
      'We couldn\'t add them. Check your connection and try again.';

  @override
  String get aiAddANewPerson => 'Add a new person';

  @override
  String get aiSoYouCanRecordSpending =>
      'So you can record spending, loans or debts with them easily.';

  @override
  String get aiName => 'Name *';

  @override
  String get aiLikeMohamedIbrahimOrAhmed =>
      'Like: Mohamed Ibrahim or Ahmed the electrician';

  @override
  String get aiRelationOptional => 'Relation (optional)';

  @override
  String get aiLikeColleagueFriendBrother =>
      'Like: colleague, friend, brother...';

  @override
  String get aiSaving => 'Saving...';

  @override
  String get aiSaveThePerson => 'Save the person';

  @override
  String get aiPeopleAndDebts => 'People and debts';

  @override
  String get aiAddAPerson => 'Add a person';

  @override
  String get aiWeCanTLoadYour4 => 'We can\'t load your people and debts.';

  @override
  String get aiSearchByNameOrRelation => 'Search by name or relation...';

  @override
  String get aiOpenBalances => 'Open balances';

  @override
  String get aiNoResults => 'No results';

  @override
  String get aiNoOpenDebtsAllSettled => 'No open debts. All settled.';

  @override
  String get aiSettled => 'Settled';

  @override
  String get aiNoResults2 => 'No results';

  @override
  String get aiNoSettledAccountsYet => 'No settled accounts yet.';

  @override
  String get aiNetMoneyOut => 'Net money out';

  @override
  String get aiOwedToYou => 'Owed to you';

  @override
  String get aiYouOwe => 'You owe';

  @override
  String get aiMergeWithADuplicate => 'Merge with a duplicate';

  @override
  String get aiDeleteThePerson => 'Delete the person';

  @override
  String aiDeleteP0(String p0) {
    return 'Delete \"$p0\"?';
  }

  @override
  String get aiTheirRecordedTransactionsStayOnly =>
      'Their recorded transactions stay. If something is still open between you, it stays under their name until it\'s settled.';

  @override
  String get aiDeleting => 'Deleting...';

  @override
  String get aiDelete2 => 'Delete';

  @override
  String get aiMergeDuplicates => 'Merge duplicates';

  @override
  String get aiChooseTheNameToKeep =>
      'Choose the name to keep; all transactions move to it.';

  @override
  String get aiNoOtherContactsToMerge => 'No other contacts to merge with.';

  @override
  String aiChooseWhoToMergeWith(String p0) {
    return 'Choose who to merge with \"$p0\":';
  }

  @override
  String get aiChooseAContact => 'Choose a contact';

  @override
  String get aiWhichNameStays => 'Which name stays?';

  @override
  String get aiThisNameStaysAndAll =>
      'This name stays and all transactions move to it';

  @override
  String get aiMerging => 'Merging...';

  @override
  String get aiConfirmMerge => 'Confirm merge';

  @override
  String get aiWeCouldnTMergeThem => 'We couldn\'t merge them. Try again.';

  @override
  String appDayP0OfTheMonth(String p0) {
    return 'Day $p0 of the month';
  }

  @override
  String get appStartOfMonth => 'Start of month';

  @override
  String get appEndOfMonth => 'End of month';

  @override
  String get appWeCouldnTSaveYour => 'We couldn\'t save your answer.';

  @override
  String get appBack => 'Back';

  @override
  String get appWriteYourAnswerHere => 'Write your answer here...';

  @override
  String get appEnterAValidEgyptianMobile =>
      'Enter a valid Egyptian mobile number: 11 digits starting with 01';

  @override
  String get appEnterThe6DigitCode => 'Enter the 6-digit code';

  @override
  String appYouCanAskForA(String p0) {
    return 'You can ask for a new code in $p0 seconds';
  }

  @override
  String get appSignedOutOfThatDevice => 'Signed out of that device';

  @override
  String get appTryAgain => 'Try again';

  @override
  String get appNoSessionsRecorded => 'No sessions recorded';

  @override
  String get appEnterAValidEgyptianMobile2 =>
      'Enter a valid Egyptian mobile number starting with 01';

  @override
  String get appWeCanTSendA =>
      'We can\'t send a code right now. Check your connection and try again.';

  @override
  String get appEnterThe6DigitCode2 => 'Enter the 6-digit code';

  @override
  String get appThatCodeDidnTWork => 'That code didn\'t work.';

  @override
  String get appThePasswordMustBeAt =>
      'The password must be at least 6 characters';

  @override
  String get appTheTwoPasswordsDonT => 'The two passwords don\'t match';

  @override
  String get appWeCouldnTChangeThe => 'We couldn\'t change the password.';

  @override
  String get appEnterYourRegisteredNumberAnd =>
      'Enter your registered number and we\'ll send a code on WhatsApp:';

  @override
  String get appEnterThe6DigitCode3 =>
      'Enter the 6-digit code we sent on WhatsApp:';

  @override
  String get appConfirmTheCode => 'Confirm the code';

  @override
  String get appChooseANewPassword => 'Choose a new password:';

  @override
  String get appThisMonth => 'This month';

  @override
  String get appLast3Months => 'Last 3 months';

  @override
  String get exportSpecificYear => 'Specific year';

  @override
  String get exportScopeTitle => 'Export scope';

  @override
  String get exportScopeAll => 'All entries (personal & work)';

  @override
  String get exportScopePersonal => 'Personal only';

  @override
  String get exportScopeBusiness => 'Active business only';

  @override
  String get appEverythingFromTheStart => 'Everything from the start';

  @override
  String get appCsvFileSpreadsheet => 'CSV file (spreadsheet)';

  @override
  String get appExcelFileXlsx => 'Excel file (.xlsx)';

  @override
  String get appJsonFile => 'JSON file';

  @override
  String get appWeCouldnTPrepareThe =>
      'We couldn\'t prepare the file. Check your connection and try again.';

  @override
  String get appExportMyData => 'Export my data';

  @override
  String get appYourDataIsAlwaysYours => 'Your data is always yours';

  @override
  String get appDownloadEverythingYouRecordedIn =>
      'Download everything you recorded in a file you can open on a computer.';

  @override
  String get appPeriod => 'Period';

  @override
  String get appFileType => 'File type';

  @override
  String get appYouHaveTheRightTo =>
      'You have the right to access your data under Law 151 of 2020.';

  @override
  String get appTheFileIsReady => 'The file is ready';

  @override
  String get appPreparingTheFile => 'Preparing the file...';

  @override
  String get appExportTheFile => 'Export the file';

  @override
  String get appTermsOfService => 'Terms of service';

  @override
  String get appDataAndPrivacy => 'Data and privacy';

  @override
  String get app2026SmartspendAiEgypt => '© 2026 SmartSpend AI, Egypt';

  @override
  String appPleaseUpdateTheAppFrom(String p0) {
    return 'Please update the app from the store: $p0';
  }

  @override
  String get appPleaseUpdateTheApp => 'Please update the app';

  @override
  String get appThisVersionIsNoLonger =>
      'This version is no longer supported. Update to keep your data safe.';

  @override
  String appMinimumVersionP0(String p0) {
    return 'Minimum version: $p0';
  }

  @override
  String get appYouReOfflineYourSaved =>
      'You\'re offline. Your saved data is still here.';

  @override
  String get appUpdateNow2 => 'Update now';

  @override
  String get appContinueOffline => 'Continue offline';

  @override
  String get appThisPageExplainsWhatThe =>
      'This page says what the app keeps about you, who reads it, and how to stop it.';

  @override
  String get appYouReOfflineChangesSave =>
      'You\'re offline. Changes save here and sync later.';

  @override
  String get appConnectionError => 'Connection error.';

  @override
  String get appHaveMonthlyInstallmentsFollowThem =>
      'Have monthly installments? Follow them here';

  @override
  String get appAddAnInstallment => 'Add an installment';

  @override
  String appInstallmentsP0(String p0) {
    return 'Installments ($p0)';
  }

  @override
  String appP0Month(String p0) {
    return '$p0 / month';
  }

  @override
  String get appInstallments => 'Installments';

  @override
  String get appWeCanTLoadYour => 'We can\'t load your installments right now.';

  @override
  String get appNoInstallmentsYet => 'No installments yet';

  @override
  String get appAddAnInstallmentAndWhenever =>
      'Add an installment, and whenever you record \"I paid the Valu installment 800\" we count it.';

  @override
  String get appAddYourFirstInstallment => 'Add your first installment';

  @override
  String get appTotalMonthlyInstallments => 'Total monthly installments';

  @override
  String appP0ActiveInstallmentsP1Left(String p0, String p1) {
    return '$p0 active installments · $p1 left in total';
  }

  @override
  String get appAllYourInstallmentsAreFinished =>
      'All your installments are finished. Nothing active now.';

  @override
  String appActiveInstallmentsP0(String p0) {
    return 'Active installments ($p0)';
  }

  @override
  String appFinishedInstallmentsP0(String p0) {
    return 'Finished installments ($p0)';
  }

  @override
  String get appDeleteTheInstallment => 'Delete the installment';

  @override
  String appDeleteP0ThisCanT(String p0) {
    return 'Delete «$p0»? This can\'t be undone.';
  }

  @override
  String get appCancel => 'Cancel';

  @override
  String get appDelete => 'Delete';

  @override
  String get appWeCouldnTDeleteIt => 'We couldn\'t delete it. Try again.';

  @override
  String appTrackingWordP0(String p0) {
    return 'Tracking word: «$p0»';
  }

  @override
  String appP0Month2(String p0) {
    return '$p0 / month';
  }

  @override
  String appAllPaidP0OfP1(String p0, String p1) {
    return 'All paid ($p0 of $p1)';
  }

  @override
  String appPaidP0OfP1(String p0, String p1) {
    return 'Paid $p0 of $p1';
  }

  @override
  String appP0Left(String p0) {
    return '$p0 left';
  }

  @override
  String get appPaymentsShareANameWith =>
      'Payments share a name with another plan. Link them to the installment dates to tell them apart.';

  @override
  String appAllPaidYouPaidP0(String p0) {
    return 'All paid. You paid $p0 in total.';
  }

  @override
  String get appEnterANameAtLeast => 'Enter a name (at least 2 letters)';

  @override
  String get appEnterTheMonthlyAmount => 'Enter the monthly amount';

  @override
  String get appEnterTheNumberOfInstallments =>
      'Enter the number of installments (at least one)';

  @override
  String get appPaidInstallmentsMustBeBetween =>
      'Paid installments must be between 0 and the total';

  @override
  String get appWeCouldnTAddIt =>
      'We couldn\'t add it. Check your connection and try again.';

  @override
  String get appSomethingWentWrongTryAgain =>
      'Something went wrong. Try again.';

  @override
  String get appNewInstallment => 'New installment';

  @override
  String get appClose => 'Close';

  @override
  String get appWheneverYouRecordSpendingWith =>
      'Whenever you record spending with the installment\'s word (like \"I paid the Valu installment 800\") we count it.';

  @override
  String get appName => 'Name *';

  @override
  String get appLikeValuPhoneOrThe => 'Like: Valu phone or the air conditioner';

  @override
  String get appPaymentWordOptional => 'Payment word (optional)';

  @override
  String get appLikeValuEmptyUsesThe => 'Like: Valu (empty uses the name)';

  @override
  String get appMonthlyAmount => 'Monthly amount *';

  @override
  String get appLike850 => 'Like: 850';

  @override
  String get appTotalInstallments => 'Total installments *';

  @override
  String get appLike12 => 'Like: 12';

  @override
  String get appAlreadyPaid => 'Already paid';

  @override
  String get appSave => 'Save';

  @override
  String get appLimitReached => 'Limit reached';

  @override
  String get appAlmostUsed => 'Almost used';

  @override
  String get appUnlimited => 'Unlimited';

  @override
  String get appUpgradeToPro => 'Upgrade to Pro';

  @override
  String get appNotificationSettingsSaved => 'Notification settings saved';

  @override
  String get appWeCanTCancelRight => 'We can\'t cancel right now.';

  @override
  String get appKeepMyPlan => 'Keep my plan';

  @override
  String get appShareSmartspendWithYourFriends =>
      'Share SmartSpend with your friends';

  @override
  String get appInviteYourFriendsAndFamily =>
      'Invite your friends and family to organize their spending.';

  @override
  String get appLoading => 'Loading...';

  @override
  String get appReadReceiptsWithTheCamera => 'Read receipts with the camera';

  @override
  String get appKeepWorkApartFromPersonal =>
      'Keep work apart from personal spending';

  @override
  String get appGoalAnalysisAndTheDetailed =>
      'Goal analysis and the detailed report';

  @override
  String get appNoSponsoredCards => 'No sponsored cards';

  @override
  String get appYourMonthlyReportOnWhatsapp =>
      'Your monthly report on WhatsApp';

  @override
  String get appYouHaveAllOfPro => 'You have all of Pro.';

  @override
  String get appYouReOnTheFree => 'You\'re on the free plan.';

  @override
  String get appSeasons => 'Seasons';

  @override
  String get appWeCanTLoadThis => 'We can\'t load this season right now.';

  @override
  String appP0ToP1P2More(String p0, String p1, String p2, String p3) {
    return '$p0 to $p1 · $p2% more than last year';
  }

  @override
  String appP0ToP1P2Less(String p0, String p1, String p2, String p3) {
    return '$p0 to $p1 · $p2% less than last year';
  }

  @override
  String appP0ToP1SameAs(String p0, String p1, String p2) {
    return '$p0 to $p1 · Same as last year';
  }

  @override
  String appP0ToP1(String p0, String p1) {
    return '$p0 to $p1';
  }

  @override
  String appWhatP0CostYou(String p0) {
    return 'What $p0 cost you';
  }

  @override
  String appNoSpendingInP0(String p0) {
    return 'No spending in $p0';
  }

  @override
  String appNothingRecordedFromP0To(String p0, String p1) {
    return 'Nothing recorded from $p0 to $p1.';
  }

  @override
  String get appByCategory => 'By category';

  @override
  String appP0Transactions(String p0) {
    return '$p0 transactions';
  }

  @override
  String get appDaysInARow => 'days in a row';

  @override
  String get appDaysInARow2 => 'days in a row';

  @override
  String get appDaysInARow3 => 'days in a row';

  @override
  String appYouRecordedP0P1(String p0, String p1) {
    return 'You recorded $p0 $p1';
  }

  @override
  String get appHowDoIRecordMy => 'How do I record my spending quickly?';

  @override
  String get appTypeASentenceRecordYour =>
      'From the Record tab, type or speak naturally like \"coffee 50 and uber 120\", or scan a receipt. You can mention multiple expenses in one sentence and the app splits and categorizes them automatically.';

  @override
  String get appIsMyFinancialDataSafe =>
      'Is my data safe, and how do I export or delete it?';

  @override
  String get appOnlyYourAccountCanReach =>
      'Only your account can access your data. You can lock the app with biometrics or a PIN and hide amounts from Settings > Security & Privacy, and export a copy or delete your account anytime from Settings.';

  @override
  String get appHowDoIChangeWhen =>
      'How do I change my payday and financial month start?';

  @override
  String get appFromMoreMoneyPreferencesChoose =>
      'Go to More > Settings > Money Preferences, turn on fixed payday, and pick your day. Calendar, Stats, and Record will automatically run from one payday to the next.';

  @override
  String get appWhenWillSupportAnswer => 'When will support answer?';

  @override
  String get appOurTeamReadsEveryTicket =>
      'Our team reads every ticket and answers as soon as it can.';

  @override
  String get appYourTicketWasSent => 'Your ticket was sent';

  @override
  String get appWeCouldnTSendYour => 'We couldn\'t send your ticket.';

  @override
  String get appWeCanTLoadYour2 => 'We can\'t load your tickets.';

  @override
  String get appNoPastTickets => 'No past tickets';

  @override
  String get appPageNotFound => 'Page not found';

  @override
  String get appThisPageIsnTHere => 'This page isn\'t here';

  @override
  String get appTheLinkMayHaveChanged =>
      'The link may have changed or the page was deleted.';

  @override
  String get appBackToHome => 'Back to home';

  @override
  String appActiveSince(String p0) {
    return 'Active since $p0';
  }

  @override
  String appInstallmentLeft(String p0, String p1, String p2) {
    return '$p0: $p1 of $p2 left';
  }

  @override
  String get aiSend => 'Send';

  @override
  String get cancelPlanAtStore =>
      'A subscription is cancelled at the store you bought it from, not in the app. We will open your subscriptions page there; tap cancel on SmartSpend.';

  @override
  String get cancelPlanOpenStore => 'Open my subscriptions in the store';

  @override
  String get settingsTitle => 'Settings';

  @override
  String get settingsEntry => 'Notifications, look, security and your data';

  @override
  String aiOpeningMonth(String p0, String p1) {
    return 'You spent $p0 this month. Your biggest item is $p1.';
  }

  @override
  String walletsStale(String p0) {
    return '$p0 of your balances have not been updated for over a week. Update them to keep your numbers right.';
  }

  @override
  String get calOldBalances => 'This figure uses an old balance.';

  @override
  String get calUpdateBalances => 'Update';

  @override
  String get statsNextTitle => 'Your next step';

  @override
  String statsNextBudget(String p0, String p1) {
    return 'Your $p0 budget reached $p1%. Review it before the month ends.';
  }

  @override
  String get statsNextBudgetAction => 'Open budgets';

  @override
  String statsNextFirstBudget(String p0) {
    return 'Your biggest item is $p0. Set a monthly limit and we will warn you before you pass it.';
  }

  @override
  String get statsNextFirstBudgetAction => 'Set a budget';

  @override
  String statsNextAsk(String p0) {
    return 'Your biggest item is $p0. Ask the assistant how to spend less on it.';
  }

  @override
  String get statsNextAskAction => 'Ask the assistant';

  @override
  String get aiOneQuestion => 'One question to know you better';

  @override
  String get aiOneQuestionBody => 'Your answer makes my advice fit you.';

  @override
  String get aiChatStopped =>
      'The assistant is paused for now. You can still record your spending.';

  @override
  String get adLabel => 'Ad';

  @override
  String get helpTicketAnswered => 'Answered';

  @override
  String get helpTicketInProgress => 'In review';

  @override
  String get helpTicketWaiting => 'Waiting for a reply';

  @override
  String get helpTicketReply => 'Support replied';

  @override
  String get captureAutomaticTitle => 'Bank messages';

  @override
  String get captureAutomaticBody =>
      'Your payments are recorded automatically as bank messages arrive.';

  @override
  String get captureAutomaticBodyOff =>
      'Once it is on, the payments in your bank and wallet messages are recorded on their own; one missing details waits until they show.';

  @override
  String captureNoticeRecorded(String what) {
    return 'Recorded from a bank message: $what';
  }

  @override
  String get captureNoticeRecordedBare =>
      'A payment was recorded from a bank message.';

  @override
  String get captureNoticeNeedsAnswer => 'It needs one choice from you.';

  @override
  String captureNoticeMore(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count more were recorded too.',
      one: 'One more was recorded too.',
    );
    return '$_temp0';
  }

  @override
  String get captureNoticeOpen => 'Open';

  @override
  String get captureProblemFailed =>
      'We couldn\'t read a bank message. Open it and record it yourself.';

  @override
  String get captureProblemDelayed =>
      'Bank messages are running late; we\'ll finish them on our own.';

  @override
  String get captureOnRow =>
      'Recording on its own. Tap for the messages and settings.';

  @override
  String get walletCaptureLog => 'Bank messages';

  @override
  String get walletCaptureLogBody =>
      'Every message that arrived: recorded and set aside.';

  @override
  String get captureStateRecorded => 'Recorded';

  @override
  String get captureStateProcessing => 'Reading message';

  @override
  String get captureStateWaiting => 'Waiting for more evidence';

  @override
  String get captureStateDelayed => 'Delayed · we\'ll finish on our own';

  @override
  String get captureStateDelayedUpgrade =>
      'Server updating · we\'ll finish on our own';

  @override
  String get captureStateDelayedBudget =>
      'Reading limit reached · we\'ll finish later';

  @override
  String get captureStateDelayedConsent =>
      'Waiting for your OK on the new consent text';

  @override
  String get captureStateFailed => 'Couldn\'t read it · add it yourself';

  @override
  String get captureStateHeld => 'Held over your plan limit';

  @override
  String get captureStateRemoved => 'Removed';

  @override
  String get capturePurposeQuestion => 'What was this payment for?';

  @override
  String get capturePurposeOptional =>
      'Optional. The payment is already saved.';

  @override
  String get capturePurposeCategory => 'Category';

  @override
  String get capturePurposeSubcategory => 'Subcategory';

  @override
  String get capturePurposeLabel =>
      'Or describe the purpose, such as nursery fees';

  @override
  String get capturePurposeSave => 'Save category';

  @override
  String get capturePurposeOwn => 'Between my accounts';

  @override
  String get capturePurposeCardPayment => 'Repaying my card';

  @override
  String get capturePurposeKeep => 'Keep current category';

  @override
  String get capturePurposeSkip => 'Skip';

  @override
  String get captureChangeFailed => 'Could not save the change. Try again.';

  @override
  String get captureFeeInvalid => 'Enter a valid fee or zero.';

  @override
  String get capturePrincipalLabel => 'Amount before fees';

  @override
  String get captureFeeLabel => 'Fees';

  @override
  String get captureRenewConsent =>
      'The bank messages agreement has changed. Read it and agree so recording can go on.';

  @override
  String get captureAutomaticAiTitle => 'AI message reading';

  @override
  String get captureAutomaticAiBody =>
      'AI reads each bank message after we hide the numbers we recognise. Turning this off stops automatic recording.';

  @override
  String get walletBalanceKindGuessed =>
      'From the card\'s kind. Change it if it\'s wrong.';

  @override
  String get walletKindFailed => 'Could not save the balance type. Try again.';

  @override
  String get walletKindUnknown => 'Not specified';

  @override
  String get walletKindCash => 'Cash or e-wallet';

  @override
  String get walletKindBank => 'Bank account';

  @override
  String get walletKindDebit => 'Debit card';

  @override
  String get walletKindCredit => 'Credit card';

  @override
  String get walletBalanceKindTitle => 'Balance type';

  @override
  String get walletBalanceKindBody =>
      'Available credit is not cash. Choosing a type keeps balances and cash forecasts clearer.';

  @override
  String get walletCreditAvailable => 'Available credit';

  @override
  String get capturePurposePerson => 'Person (optional)';

  @override
  String get captureAutomaticStopped =>
      'Automatic recording is stopped until you consent to reading. Saved entries remain available to edit.';

  @override
  String cmPaidOn(String day) {
    return 'Paid on $day';
  }

  @override
  String cmReceivedOn(String day) {
    return 'Received on $day';
  }

  @override
  String get cmReceived => 'Received';

  @override
  String get cmPaid => 'Paid';

  @override
  String get cmPartlyPaid => 'Partly paid';

  @override
  String get cmOverdue => 'Overdue';

  @override
  String get cmSkipped => 'Skipped this time';

  @override
  String get cmPaidOrNot => 'Paid?';

  @override
  String get cmOpen => 'Open';

  @override
  String get cmDue => 'Due';

  @override
  String get cmNoDate => 'No date';

  @override
  String cmInstallmentOf(String p0, String p1) {
    return '$p0 of $p1';
  }

  @override
  String get cmAmountUnknown => 'Amount unknown';

  @override
  String get cmAbout => 'about';

  @override
  String get cmGotIt => 'Got it';

  @override
  String get cmPaidIt => 'Paid it';

  @override
  String get cmEnterAmount => 'Enter the amount paid.';

  @override
  String get cmPayFailed => 'We couldn\'t record the payment. Try again.';

  @override
  String get cmPayUnsure =>
      'The connection dropped before we could confirm the payment. Tap again; it won\'t be recorded twice.';

  @override
  String cmPayDone(String p0, String p1) {
    return 'Done: $p0 counted for $p1.';
  }

  @override
  String cmReceivedTitle(String p0) {
    return 'Received $p0';
  }

  @override
  String cmPaidTitle(String p0) {
    return 'Paid $p0';
  }

  @override
  String cmDueOn(String p0) {
    return 'Due $p0';
  }

  @override
  String get cmAmountPaid => 'Amount';

  @override
  String get cmRecordInSpending => 'Record it in my spending';

  @override
  String get cmRecordInSpendingHint =>
      'It is recorded in its category and counted for this date.';

  @override
  String get cmOffRecordsHint =>
      'Someone else paid it or it is already recorded: it is marked paid without a new record.';

  @override
  String get cmPaidAlready => 'Already recorded?';

  @override
  String get cmPaidAlreadyHint =>
      'If the payment is one of these, choose it and it won\'t be recorded twice.';

  @override
  String get cmRecordNew => 'No, record it now';

  @override
  String get cmThisIsIt => 'That\'s the one';

  @override
  String get cmPaidWhen => 'Paid on';

  @override
  String get cmReceivedWhen => 'Received on';

  @override
  String get cmPaidFrom => 'From which account?';

  @override
  String get cmReceivedIn => 'Into which account?';

  @override
  String get cmNoAccount => 'Not set';

  @override
  String cmAboutAmount(String p0) {
    return 'Expected about $p0. Enter what was actually paid.';
  }

  @override
  String get cmMoreTitle => 'That\'s more than what\'s due';

  @override
  String cmMoreBody(String p0, String p1) {
    return '$p0 is due, and you entered $p1.';
  }

  @override
  String get cmMoreConfirm => 'Yes, that\'s right';

  @override
  String get cmMoreFix => 'Fix the amount';

  @override
  String get cmPastTitle => 'Which of these were paid?';

  @override
  String get cmPastBody =>
      'These dates have passed. Tick the ones that were paid; the rest stay open.';

  @override
  String get cmPastAll => 'All of them';

  @override
  String cmShowMoreDates(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count more dates',
      one: '1 more date',
    );
    return '$_temp0';
  }

  @override
  String get cfName => 'Name';

  @override
  String get cfAllInstallments => 'Installments in all';

  @override
  String get cfDates => 'Dates and amounts';

  @override
  String cfPaidAndLeft(String p0, String p1) {
    return '$p0 paid, $p1 left';
  }

  @override
  String get cfNeedAllCount => 'Enter how many in all.';

  @override
  String cfNeedCountAbovePaid(String p0) {
    return 'The total can\'t be less than what\'s already paid ($p0).';
  }

  @override
  String personFromCommitments(String p0) {
    return '$p0 of this comes from your commitments, not from recorded transactions.';
  }

  @override
  String cmLeftAmount(String p0) {
    return '$p0 left';
  }

  @override
  String cmCountedAs(String p0) {
    return 'Counted for: $p0';
  }

  @override
  String cmWhichOneAmount(String p0) {
    return 'Which one is this $p0 for?';
  }

  @override
  String get cmWhichOne => 'Which one is this payment for?';

  @override
  String get cmNoneOfThem => 'None of them';

  @override
  String get cmTitle => 'My commitments';

  @override
  String get cmAdd => 'Add a commitment';

  @override
  String get cmLoadFailed => 'We couldn\'t load your commitments.';

  @override
  String get cmEmptyTitle => 'Add what you pay every month';

  @override
  String get cmEmptyBody =>
      'Installments, subscriptions, school fees, debts and gam3eyas in one place. We remind you before each date, and when you say «I paid the fridge installment» it is counted for you.';

  @override
  String get cmAddFirst => 'Add your first commitment';

  @override
  String get cmLeftThisMonth => 'Left to pay this month';

  @override
  String cmPaidOfMonth(String p0, String p1) {
    return 'You paid $p0 of $p1';
  }

  @override
  String get cmNothingThisMonth => 'Nothing due this month';

  @override
  String get cmInstallmentsLeft => 'Left on installments';

  @override
  String get cmPaidThisMonth => 'Paid this month';

  @override
  String get cmNeedsYou => 'Needs you';

  @override
  String get cmComingUp => 'Coming up';

  @override
  String get cmAll => 'All commitments';

  @override
  String get cmAllGroups => 'All';

  @override
  String get cmSayItHint =>
      'When you pay, record it as usual: «I paid the fridge installment» or «paid Netflix». If we are sure it is counted for you; if not, we ask.';

  @override
  String get cmGroupInstallments => 'Installments and loans';

  @override
  String get cmGroupBills => 'Bills and subscriptions';

  @override
  String get cmGroupEducation => 'Education';

  @override
  String get cmGroupDebts => 'Debts';

  @override
  String get cmGroupGam3eya => 'Gam3eyas';

  @override
  String get cmGroupIncome => 'Income';

  @override
  String get cmGroupEnded => 'Ended';

  @override
  String get cmPaused => 'Paused';

  @override
  String get cmPausedNote =>
      'This commitment is paused; we won\'t remind you of its dates until you resume it.';

  @override
  String get cmEnded => 'Ended';

  @override
  String get cmEndedNote =>
      'This commitment has ended and is no longer counted. You can reopen it at any time.';

  @override
  String get cmNothingOpen => 'Nothing open';

  @override
  String cmNextOn(String p0) {
    return 'Next on $p0';
  }

  @override
  String cmOverdueCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count overdue',
      one: '1 overdue',
    );
    return '$_temp0';
  }

  @override
  String cmPaidCount(String p0, String p1) {
    return 'Paid $p0 of $p1';
  }

  @override
  String get cmMoreEntry =>
      'Installments, subscriptions, schools, debts and gam3eyas';

  @override
  String get cmSeeAll => 'All commitments';

  @override
  String get cmQuickEmpty =>
      'Installments or subscriptions? Add them and we remind you';

  @override
  String get cmQuickNothingDue => 'Nothing due soon';

  @override
  String get cmQuickThisOneLate => 'Its date passed and it is not paid yet';

  @override
  String cmQuickNext(String p0, String p1) {
    return '$p0 · $p1';
  }

  @override
  String cmLeftThisMonthLine(String p0) {
    return '$p0 left this month';
  }

  @override
  String get cmEndTitle => 'End this commitment?';

  @override
  String cmEndBody(String p0) {
    return '«$p0» stops showing and counting. What was paid stays recorded.';
  }

  @override
  String get cmCancel => 'Cancel';

  @override
  String get cmEnd => 'End it';

  @override
  String get cmChangeFailed => 'We couldn\'t save the change. Try again.';

  @override
  String get cmMore => 'More options';

  @override
  String get cmPause => 'Pause';

  @override
  String get cmResume => 'Resume';

  @override
  String cmSayToPay(String p0) {
    return 'When you pay, say: «$p0»';
  }

  @override
  String get cmReminder => 'Reminder';

  @override
  String get cmFiledUnder => 'Filed under';

  @override
  String get cmYourPayout => 'Your payout';

  @override
  String cmPayoutLine(String p0, String p1) {
    return '$p0 · $p1';
  }

  @override
  String get cmOpenDates => 'Upcoming dates';

  @override
  String get cmDoneDates => 'Done';

  @override
  String get cmAmountVaries => 'Amount varies';

  @override
  String get cmOnItsDates => 'on its dates';

  @override
  String cmOwedTotal(String p0) {
    return '$p0 in all';
  }

  @override
  String get cmOnce => 'Once';

  @override
  String get cmWeekly => 'Weekly';

  @override
  String get cmYearly => 'Yearly';

  @override
  String get cmMonthly => 'Monthly';

  @override
  String cmEveryMonths(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'every $count months',
      one: 'every month',
    );
    return '$_temp0';
  }

  @override
  String cmTimesCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count installments',
      one: '1 installment',
    );
    return '$_temp0';
  }

  @override
  String cmFor(String p0) {
    return 'for $p0';
  }

  @override
  String get cmKindInstallment => 'Installment';

  @override
  String get cmKindLoan => 'Loan';

  @override
  String get cmKindProperty => 'Property installment';

  @override
  String get cmKindCard => 'Credit card';

  @override
  String get cmKindSchool => 'School';

  @override
  String get cmKindUniversity => 'University';

  @override
  String get cmKindLessons => 'Lessons';

  @override
  String get cmKindRent => 'Rent';

  @override
  String get cmKindBill => 'Bill';

  @override
  String get cmKindSubscription => 'Subscription';

  @override
  String get cmKindDebt => 'Debt';

  @override
  String get cmKindGam3eya => 'Gam3eya';

  @override
  String get cmKindSalary => 'Salary';

  @override
  String get cmKindFreelance => 'Freelance';

  @override
  String get cmKindOther => 'Commitment';

  @override
  String get cmNoReminder => 'No reminder';

  @override
  String get cmOnTheDay => 'On the day';

  @override
  String cmDaysBefore(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count days before',
      one: '1 day before',
    );
    return '$_temp0';
  }

  @override
  String cmReminderAt(String p0, String p1) {
    return '$p0, at $p1';
  }

  @override
  String get cmLinkedAuto => 'counted automatically';

  @override
  String get cmLinkedByAnswer => 'from your answer';

  @override
  String get cmLinkedBySentence => 'from your sentence';

  @override
  String get cmLinkedByYou => 'linked by you';

  @override
  String get cmDeclared => 'paid off the records';

  @override
  String get cmOtherAmountTitle => 'This time\'s amount';

  @override
  String get cmSave => 'Save';

  @override
  String get cmMoveDate => 'Move this date';

  @override
  String get cmOtherAmount => 'Another amount this time';

  @override
  String get cmSkipThisTime => 'Skip this time';

  @override
  String get cmUndoChange => 'Undo the change';

  @override
  String cmUnlinkPayment(String p0) {
    return 'Unlink the $p0 payment';
  }

  @override
  String get cmUnlinkKeeps => 'Unlinking keeps the payment in your spending.';

  @override
  String cmReminderTitle(String p0) {
    return 'Reminder for $p0';
  }

  @override
  String get cmRemindMe => 'Remind me before the date';

  @override
  String get cmHowEarly => 'How early?';

  @override
  String get cmAtHour => 'At';

  @override
  String get cmDueChecksTitle => 'These dates passed. Were they paid?';

  @override
  String get cmDueChecksBody =>
      'If you tap «Skip» we won\'t ask about them again; they stay open.';

  @override
  String get cmSkip => 'Skip';

  @override
  String cmWasDueOn(String p0) {
    return 'Was due $p0';
  }

  @override
  String get cmPaidOffRecords => 'Paid off the records';

  @override
  String get cmNotYet => 'Not yet';

  @override
  String cmPayNamed(String p0) {
    return 'Paid $p0';
  }

  @override
  String cmPayNamedAmount(String p0, String p1) {
    return 'Paid $p0 · $p1';
  }

  @override
  String get cmDueThatDay => 'Due on this day';

  @override
  String get cmPaidThatDay => 'Paid on this day';

  @override
  String get cmAddTitle => 'New commitment';

  @override
  String get cmWhatIsIt => 'What do you want to add?';

  @override
  String get cmTypeSubscription => 'Subscription';

  @override
  String get cmTypeSubscriptionHint => 'Netflix, Shahid, Spotify…';

  @override
  String get cmTypeInstallment => 'Purchase installment';

  @override
  String get cmTypeInstallmentHint => 'Phone, fridge, car…';

  @override
  String get cmTypeLoan => 'Loan';

  @override
  String get cmTypeLoanHint => 'From a bank or company';

  @override
  String get cmTypeProperty => 'Property installment';

  @override
  String get cmTypePropertyHint => 'Flat, land, chalet';

  @override
  String get cmTypeSchool => 'School or university';

  @override
  String get cmTypeSchoolHint => 'Fees by their installments';

  @override
  String get cmTypeLessons => 'Lessons';

  @override
  String get cmTypeLessonsHint => 'Monthly for a tutor or centre';

  @override
  String get cmTypeRent => 'Rent';

  @override
  String get cmTypeRentHint => 'Flat or shop';

  @override
  String get cmTypeBill => 'Bill';

  @override
  String get cmTypeBillHint => 'Electricity, internet, phone';

  @override
  String get cmTypeCard => 'Credit card';

  @override
  String get cmTypeCardHint => 'The card\'s due date';

  @override
  String get cmTypeDebt => 'Debt or loan to a person';

  @override
  String get cmTypeDebtHint => 'You owe, or someone owes you';

  @override
  String get cmTypeGam3eya => 'Gam3eya';

  @override
  String get cmTypeGam3eyaHint => 'Pay monthly, collect on your turn';

  @override
  String get cmTypeIncome => 'Salary or income';

  @override
  String get cmTypeIncomeHint => 'What you receive on a date';

  @override
  String get cmTypeOther => 'Something else';

  @override
  String get cmTypeOtherHint => 'Any other payment date';

  @override
  String get cmSearchSubscriptions => 'Search subscriptions';

  @override
  String get cmSubscriptionsFailed =>
      'We couldn\'t load the subscriptions. You can type its name.';

  @override
  String get cmNotInList => 'Not listed? Type its name';

  @override
  String get cmNeedTitle => 'Enter its name.';

  @override
  String get cmNeedAmount => 'Enter the amount.';

  @override
  String get cmNeedDay => 'Pick the date.';

  @override
  String get cmNeedCount => 'Enter how many installments are left.';

  @override
  String get cmNeedSchool => 'Enter the school\'s name.';

  @override
  String get cmNeedItems =>
      'Add at least one installment with its date and amount.';

  @override
  String get cmNeedPerson => 'Enter the person\'s name.';

  @override
  String get cmNeedInstallments => 'Enter the installment and how many times.';

  @override
  String get cmNeedMonths => 'Enter how many months it runs.';

  @override
  String get cmNeedTurn => 'Enter your turn, one of the months.';

  @override
  String cmSchoolTitle(String p0, String p1) {
    return '$p1\'s fees · $p0';
  }

  @override
  String cmDebtToMeTitle(String p0) {
    return '$p0 owes me';
  }

  @override
  String cmDebtOnMeTitle(String p0) {
    return 'Owed to $p0';
  }

  @override
  String cmCardTitle(String p0) {
    return '$p0 card';
  }

  @override
  String cmLessonsTitle(String p0, String p1) {
    return '$p0 · $p1';
  }

  @override
  String get cmAdded => 'Added. We\'ll remind you before it is due.';

  @override
  String get cmNotInPlan => 'Commitments aren\'t in your plan right now.';

  @override
  String get cmSaveFailed => 'We couldn\'t save it. Try again.';

  @override
  String get cmSaveUnsure =>
      'The connection dropped before we could confirm it was saved. Tap save again; it won\'t be added twice.';

  @override
  String get cmPickDay => 'Pick a day';

  @override
  String get cmLoanWhat => 'What is the loan for?';

  @override
  String get cmLoanWhatHint => 'e.g. Banque Misr loan';

  @override
  String get cmPropertyWhat => 'What is it?';

  @override
  String get cmPropertyWhatHint => 'e.g. the flat';

  @override
  String get cmInstallmentWhat => 'Installment for what?';

  @override
  String get cmInstallmentWhatHint => 'e.g. the fridge';

  @override
  String get cmWithWhom => 'With whom? (optional)';

  @override
  String get cmWithWhomHint => 'valU, a bank, the shop…';

  @override
  String get cmInstallmentAmount => 'Installment amount';

  @override
  String get cmNextDay => 'Next date';

  @override
  String get cmRemainingCount => 'Installments left (with the next one)';

  @override
  String get cmUniversityName => 'University name';

  @override
  String get cmSchoolName => 'School name';

  @override
  String get cmChildName => 'For whom? (optional)';

  @override
  String get cmChildNameHint => 'e.g. Mohamed';

  @override
  String get cmFeeInstallments => 'Fee installments';

  @override
  String cmItemDay(int index) {
    return 'Installment $index date';
  }

  @override
  String get cmItemAmount => 'Amount';

  @override
  String get cmAddItem => 'Add an installment';

  @override
  String get cmIOwe => 'I owe';

  @override
  String get cmOwedToMe => 'Owed to me';

  @override
  String get cmPersonName => 'Person\'s name';

  @override
  String get cmPersonNameHint => 'e.g. Farida';

  @override
  String get cmRelation => 'Relation (optional)';

  @override
  String get cmRelationHint => 'Sister, friend…';

  @override
  String get cmDebtTotal => 'Total amount';

  @override
  String get cmHowRepaid => 'How is it repaid?';

  @override
  String get cmRepayFlexible => 'Whenever';

  @override
  String get cmRepayOnce => 'Once, on a date';

  @override
  String get cmRepayInstallments => 'In installments';

  @override
  String get cmRepayDay => 'Repaid on';

  @override
  String get cmFirstInstallmentDay => 'First installment';

  @override
  String get cmHowManyTimes => 'How many times';

  @override
  String get cmGam3eyaName => 'Gam3eya name (optional)';

  @override
  String get cmGam3eyaNameHint => 'e.g. the work gam3eya';

  @override
  String get cmMonthlyShare => 'Monthly share';

  @override
  String get cmMonthsCount => 'Months';

  @override
  String get cmMyTurn => 'Your turn';

  @override
  String get cmFirstPaymentDay => 'First payment';

  @override
  String get cmSubscriptionName => 'Subscription name';

  @override
  String get cmBillWhat => 'Which bill?';

  @override
  String get cmBillWhatHint => 'e.g. internet';

  @override
  String get cmCardBank => 'Which bank\'s card?';

  @override
  String get cmCardBankHint => 'e.g. CIB';

  @override
  String get cmLessonsWhat => 'Which lessons?';

  @override
  String get cmLessonsWhatHint => 'e.g. maths lessons';

  @override
  String get cmIncomeWhat => 'What is it?';

  @override
  String get cmIncomeWhatHint => 'e.g. salary';

  @override
  String get cmOtherWhat => 'What is it?';

  @override
  String get cmAmountVariesSwitch => 'The amount changes each time';

  @override
  String get cmIncomeAmount => 'Amount received';

  @override
  String get cmAmount => 'Amount';

  @override
  String get cmNextIncomeDay => 'Next payday';

  @override
  String get cmRemindBefore => 'Remind me';

  @override
  String get cmAfterSaveHint =>
      'Once saved, when you record paying it we count it for you if we are sure, and ask if not.';

  @override
  String get cfAboutHowMuch => 'About how much (optional)';

  @override
  String get cfAddAnyway => 'Add it anyway';

  @override
  String get cfAddExtra => 'Add a payment';

  @override
  String get cfAllCount => 'Out of';

  @override
  String get cfAutoDebit => 'Paid automatically';

  @override
  String get cfAutoFromAccount => 'Taken from my account or salary';

  @override
  String get cfAutoFromCard => 'Taken from my card automatically';

  @override
  String get cfBankCard => 'Card instalments';

  @override
  String get cfBoughtWhat => 'What did you buy?';

  @override
  String get cfBrother => 'Brother';

  @override
  String get cfCardDueDay => 'Payment due date';

  @override
  String get cfCardDueHint => 'It is on the card statement';

  @override
  String get cfCardHint =>
      'We remind you before the due date so you pay before interest is charged.';

  @override
  String get cfCardVaries => 'The amount changes every month';

  @override
  String get cfContractEnds => 'Contract ends (optional)';

  @override
  String get cfDaughter => 'Daughter';

  @override
  String get cfDeveloper => 'Developer (optional)';

  @override
  String get cfDeveloperHint => 'e.g. Palm Hills';

  @override
  String cfDuplicateBody(String p0) {
    return 'You already have «$p0». Open it, or add another?';
  }

  @override
  String get cfDuplicateTitle => 'Already added';

  @override
  String get cfElectricity => 'Electricity';

  @override
  String get cfExtraHint => 'e.g. Handover payment';

  @override
  String get cfExtras => 'One-off payments (optional)';

  @override
  String get cfExtrasHint =>
      'Handover, maintenance deposit, or any payment besides the instalment.';

  @override
  String cfExtrasTitle(String p0) {
    return '$p0 · other payments';
  }

  @override
  String get cfFeeHint =>
      'Each instalment with its date and amount; you can name it (bus, books…).';

  @override
  String cfFeesTotal(String p0, String p1) {
    return '$p0 in all · $p1 left';
  }

  @override
  String get cfFinancedBy => 'Financed by (optional)';

  @override
  String get cfFlexibleOnMeHint =>
      'No date: it stays until repaid, and each part you record is taken off.';

  @override
  String get cfFlexibleToMeHint =>
      'No date: it stays until you get it back, and each part you record is taken off.';

  @override
  String get cfFreelance => 'Freelance';

  @override
  String get cfGam3eyaHolder => 'Who runs it (optional)';

  @override
  String get cfGam3eyaHolderHint =>
      'So a payment to them counts for the gam3eya';

  @override
  String cfGam3eyaSummary(String p0, String p1, String p2) {
    return 'You collect $p0 on your turn (month $p1 of $p2).';
  }

  @override
  String get cfGas => 'Gas';

  @override
  String get cfGroupAi => 'AI';

  @override
  String get cfGroupMusic => 'Music';

  @override
  String get cfGroupOther => 'Learning, delivery and more';

  @override
  String get cfGroupSoftware => 'Software, storage and games';

  @override
  String get cfGroupStreaming => 'Films, series and sport';

  @override
  String get cfHowPaid => 'How is it paid?';

  @override
  String get cfInternet => 'Home internet';

  @override
  String get cfItemLabel => 'Name (optional)';

  @override
  String get cfLandline => 'Landline';

  @override
  String get cfLandlord => 'Landlord (optional)';

  @override
  String get cfLeftCount => 'Left';

  @override
  String cfLeftTotal(String p0, String p1, String p2) {
    return '$p0 left × $p1 = $p2';
  }

  @override
  String get cfLessonsEnd => 'Until (optional)';

  @override
  String get cfLoanFor => 'What is the loan for? (optional)';

  @override
  String cfLoanTitle(String p0) {
    return '$p0 loan';
  }

  @override
  String get cfMe => 'Me';

  @override
  String get cfMobile => 'Mobile';

  @override
  String get cfMoneyIn => 'Money coming in';

  @override
  String get cfMoneyOut => 'Money going out';

  @override
  String get cfMonthlyInstallment => 'Monthly instalment';

  @override
  String get cfNeedBank => 'Enter the bank.';

  @override
  String get cfNeedEndAfterStart => 'The end must be after the next date.';

  @override
  String get cfNeedExtras => 'Each payment needs a date and an amount.';

  @override
  String get cfNeedPaidBelowTotal =>
      'What was paid must be less than the total.';

  @override
  String get cfNeedTotalCount => 'All instalments must be at least those left.';

  @override
  String get cfNextCharge => 'Next charge';

  @override
  String get cfNoSuchSubscription => 'Not found. Type its name below.';

  @override
  String cfNthInstallment(int index) {
    return 'Instalment $index';
  }

  @override
  String get cfOpenIt => 'Open it';

  @override
  String get cfPaidByCard => 'Charged automatically (card or wallet)';

  @override
  String get cfPaidByHand => 'I pay it myself';

  @override
  String get cfPaidEvery => 'Paid every';

  @override
  String get cfPaidSoFar => 'Paid so far (optional)';

  @override
  String get cfPension => 'Pension';

  @override
  String get cfPrice => 'Price';

  @override
  String get cfReceivedEvery => 'Received every';

  @override
  String get cfRemindIncome => 'Remind me';

  @override
  String get cfRemove => 'Remove';

  @override
  String get cfRenews => 'Renews every';

  @override
  String get cfRentIn => 'Rent I receive';

  @override
  String get cfRentOf => 'Rent of what? (optional)';

  @override
  String get cfRentOfHint => 'e.g. flat rent';

  @override
  String get cfRepaidSoFar => 'Repaid so far';

  @override
  String get cfRepeats => 'Repeats';

  @override
  String get cfSalary => 'Salary';

  @override
  String get cfSister => 'Sister';

  @override
  String get cfSon => 'Son';

  @override
  String get cfSubscriptionNameHint => 'e.g. the gym';

  @override
  String get cfTheShop => 'The shop itself';

  @override
  String get cfTrial => 'Still on a free trial';

  @override
  String get cfTrialEnds => 'Trial ends on';

  @override
  String get cfTrialHint =>
      'We remind you two days before, so you can cancel before you are charged.';

  @override
  String get cfUsualCardAmount => 'Usually pay (optional)';

  @override
  String get cfWater => 'Water';

  @override
  String get cfWhichBank => 'Which bank?';

  @override
  String get cfWhichBill => 'Which bill?';

  @override
  String cfYearlyCost(String p0) {
    return 'That is about $p0 a year.';
  }

  @override
  String get cfLeftCountHelp => 'With the next';

  @override
  String get cfOptional => 'Optional';

  @override
  String get cfNeedDifferentTurns => 'Each share needs its own turn.';

  @override
  String get cfShares => 'How many shares?';

  @override
  String get cfOneShare => 'One share';

  @override
  String get cfTwoShares => 'Two shares';

  @override
  String get cfThreeShares => 'Three shares';

  @override
  String get cfSharesHint =>
      'You pay each share every month and collect once per share, on its turn.';

  @override
  String get cfShareAmount => 'One share per month';

  @override
  String cfTurnOf(int index) {
    return 'Turn of share $index';
  }

  @override
  String cfGam3eyaSharesSummary(String p0, String p1, String p2) {
    return 'You pay $p0 a month and collect $p1 on each turn: month $p2.';
  }

  @override
  String get cfAnd => ' and ';

  @override
  String get cfYourPayouts => 'Your payouts';

  @override
  String get keyboardDone => 'Done';

  @override
  String get genericActionFailed =>
      'We couldn\'t complete that right now. Try again.';

  @override
  String get saveChangesFailed => 'We couldn\'t save your changes. Try again.';

  @override
  String get confirmDeleteAction => 'Confirm delete';

  @override
  String get goalEditTitle => 'Edit goal';

  @override
  String get goalEditAction => 'Edit goal';

  @override
  String get goalUpdatedNotice => 'Goal updated.';

  @override
  String get goalDeleteConfirmTitle => 'Delete this goal?';

  @override
  String get goalDeleteConfirmBody =>
      'This goal will be removed from your list. This can\'t be undone.';

  @override
  String get goalDeletedNotice => 'Goal deleted.';

  @override
  String get savingPlanEndConfirmTitle => 'End saving plan?';

  @override
  String get savingPlanEndConfirmBody =>
      'Your current plan will stop showing. Your saved transactions stay as they are.';

  @override
  String get savingPlanEndConfirmAction => 'End plan';

  @override
  String get contactEditTitle => 'Edit contact';

  @override
  String get contactEditAction => 'Edit contact';

  @override
  String get contactUpdatedNotice => 'Contact updated.';

  @override
  String get commitmentEditTitle => 'Edit commitment';

  @override
  String get commitmentEditAction => 'Edit commitment';

  @override
  String get commitmentUpdatedNotice => 'Commitment updated.';

  @override
  String get commitmentLinkTitle => 'Link to a recorded transaction';

  @override
  String get commitmentLinkAction => 'Link transaction';

  @override
  String get commitmentLinkedNotice => 'Transaction linked to commitment.';

  @override
  String get commitmentLinkEmpty =>
      'No recent matching transactions to link to this date.';

  @override
  String get categoryCreateTitle => 'New category';

  @override
  String get categoryCreateAction => 'Add category';

  @override
  String get categoryNameLabel => 'Category name';

  @override
  String get categoryCreatedNotice => 'Category added.';

  @override
  String get businessEditTitle => 'Edit work account';

  @override
  String get businessEditAction => 'Edit account';

  @override
  String get businessCategoryEditTitle => 'Edit business category';

  @override
  String businessActiveBanner(String name) {
    return 'Active work account: $name';
  }

  @override
  String get businessSwitchPersonalAction => 'Switch to personal';

  @override
  String get moneyPrefMonthlyIncomeLabel => 'Expected monthly income';

  @override
  String get moneyPrefMonthlyIncomeHint =>
      'Optional, helps compare your spending with your income';

  @override
  String get moneyPrefCurrencyLabel => 'Primary currency';

  @override
  String get moneyPrefSavedNotice => 'Money preferences saved.';

  @override
  String get upgradeDefaultTitle => 'Unlock all SmartSpend features';

  @override
  String get upgradeDefaultBody =>
      'Upgrade to Pro for goal analysis, work account, receipt scanning, and live voice calls.';

  @override
  String get upgradeDefaultCta => 'View Pro plans';

  @override
  String get upgradePaymobCheckoutAction => 'Pay by card or wallet (Paymob)';

  @override
  String get upgradePaymobCancelAction => 'Cancel Paymob subscription';

  @override
  String get upgradePaymobCancelConfirmTitle => 'Cancel subscription?';

  @override
  String get upgradePaymobCancelConfirmBody =>
      'Your subscription stays active until the end of the paid period and won\'t renew after.';

  @override
  String get upgradeRestoreAction => 'Restore purchases';

  @override
  String get supportCloseTicketAction => 'Close ticket';

  @override
  String get supportCloseConfirmTitle => 'Close this ticket?';

  @override
  String get supportCloseConfirmBody =>
      'If your issue is resolved, you can close this ticket. You can open a new one anytime.';

  @override
  String get supportTicketClosedNotice => 'Ticket closed.';

  @override
  String get supportMessageRequired => 'Enter a subject and details first.';

  @override
  String appInfoVersionValue(String version) {
    return 'Version $version';
  }

  @override
  String get appInfoLicensesAction => 'Open-source licenses';

  @override
  String get sessionsDeviceCurrent => 'This device';

  @override
  String get sessionsDeviceAndroid => 'Android';

  @override
  String get sessionsDeviceIos => 'iPhone';

  @override
  String get sessionsDeviceWeb => 'Web browser';

  @override
  String get sessionsDeviceUnknown => 'Unknown device';

  @override
  String get iosShortcutsGuideTitle => 'iPhone Shortcuts setup';

  @override
  String get iosShortcutsGuideIntro =>
      'Connect the Shortcuts app so bank and wallet messages are sent to SmartSpend as soon as they arrive:';

  @override
  String get iosShortcutsGuideStep1 =>
      '1. Open Shortcuts, go to Automation, tap + and choose Message.';

  @override
  String get iosShortcutsGuideStep2 =>
      '2. In “Message Contains” write the word your bank puts next to the amount, such as “EGP” or “جم”, or pick the bank in “Sender”. Then choose Run Immediately.';

  @override
  String get iosShortcutsGuideStep3 =>
      '3. Find the SmartSpend action “تسجيل رسالة بنك” (record a bank message), put the message content in its text field, and the message sender in its sender field.';

  @override
  String get iosShortcutsConnectAction => 'Connect Shortcuts';

  @override
  String get iosShortcutsConnectedNotice =>
      'Shortcuts connected on this iPhone.';

  @override
  String get iosShortcutsReadyTitle =>
      'How does your bank write amounts? Add the shortcut that matches its messages';

  @override
  String get iosShortcutsReadyStep1 =>
      '1. Tap Add next to the word your bank\'s messages carry, then Add Shortcut. If two banks write two different words, add both.';

  @override
  String get iosShortcutsReadyStep2 =>
      '2. Open Shortcuts → Automation and tap the shortcut: keep Automation on and Confirm Before Run off.';

  @override
  String get iosShortcutsReadyHint =>
      'If you added a shortcut and bank messages aren\'t recorded, open it and check that its Automation switch is on.';

  @override
  String get iosShortcutsReadyStep3 =>
      '3. On the same page tap ⓘ → Privacy and turn on Allow Running When Locked, so it runs while the phone is locked.';

  @override
  String get iosShortcutsBannerTitle =>
      'The notice that shows every time (“Running…”)';

  @override
  String get iosShortcutsBannerBody =>
      'iOS shows it for any shortcut that runs by itself, and has no switch for one shortcut. If it bothers you: Settings → Screen Time → See All App & Website Activity → Shortcuts → turn off Allow Notifications. Every Shortcuts notice goes away, and SmartSpend still tells you when a message couldn\'t be read.';

  @override
  String iosShortcutExample(String word) {
    return 'Like: “250 $word was charged to your card”';
  }

  @override
  String iosShortcutWord(String word) {
    return 'Messages with “$word”';
  }

  @override
  String get iosShortcutSuggested => 'Suggested for you';

  @override
  String get iosShortcutAdd => 'Add';

  @override
  String get iosShortcutUpdate => 'Update';

  @override
  String iosShortcutOn(String when) {
    return 'On · last message $when';
  }

  @override
  String get iosShortcutNewer =>
      'There\'s a newer version of this shortcut. Tap Update and add it in place of the old one.';

  @override
  String get iosShortcutOpenFailed =>
      'We couldn\'t open the shortcut\'s link. Try again.';

  @override
  String iosShortcutsRunning(String when) {
    return 'Bank messages are on · last message $when';
  }

  @override
  String get iosShortcutsSetupHow => 'How to set it up';

  @override
  String get voicePermissionAllowCta => 'Continue';

  @override
  String get termsSectionUsageTitle => '1. Using the app';

  @override
  String get termsSectionUsageBody =>
      'SmartSpend helps you record and understand your money. It is not a bank and moves no money. Record data that is yours or that you have the right to record, and keep your password safe.';

  @override
  String get termsSectionAiTitle => '2. AI and budgeting';

  @override
  String get termsSectionAiBody =>
      'AI can be wrong, so check what is recorded. What the assistant says is guidance, not certified financial or banking advice.';

  @override
  String get termsSectionPrivacyTitle => '3. Data and message protection';

  @override
  String get termsSectionPrivacyBody =>
      'The app never asks for your bank password or card PIN. You can download or delete your data at any time. All the details are in the privacy policy.';

  @override
  String get dataStoredSectionServerTitle => 'Stored on our servers';

  @override
  String get dataStoredSectionServerBody =>
      'Your name and phone number or email, your transactions, wallets, budgets and commitments, your conversations with the assistant and what it remembers about you, and the IP address and kind of device of each sign-in.';

  @override
  String get dataStoredSectionPhoneTitle => 'Stored on your phone';

  @override
  String get dataStoredSectionPhoneBody =>
      'Your encrypted sign-in token, app lock settings, and an offline copy of recent and pending transactions.';

  @override
  String get dataStoredSectionDeleteTitle => 'Your export and deletion rights';

  @override
  String get dataStoredSectionDeleteBody =>
      'You can download a copy of your data or delete your account for good at any time from settings.';

  @override
  String get dataStoredSectionBankBody =>
      'Off until you turn it on. The phone itself chooses: it sends only messages of banks and wallets we know and of senders you pick. On iPhone, a message is also sent when the shortcut does not say who wrote it. We hide the phone, card and account numbers we recognise before AI reads a message; names of people and shops stay. You can undo any transaction, or stop recording and delete its data from the bank messages settings.';

  @override
  String get dataStoredSectionBankTitle => 'Bank messages';

  @override
  String get manualRecordTypeInvestment => 'Investment';

  @override
  String get manualRecordTypeRefund => 'Refund';

  @override
  String get manualRecordContactLabel => 'Person (optional)';

  @override
  String get manualRecordSubcategoryLabel => 'Subcategory (optional)';

  @override
  String get voiceCallConnecting => 'Connecting...';

  @override
  String get voiceCallListening => 'Listening, go ahead...';

  @override
  String get voiceCallEnded => 'Call ended';

  @override
  String get iosEntryStartTitle => 'Record bank spending on its own';

  @override
  String get iosEntryStartBody =>
      'Each message from your bank or wallet is recorded without you typing anything.';

  @override
  String get iosEntryStartTime => 'Two minutes, once';

  @override
  String get iosEntryStart => 'Start';

  @override
  String iosEntryContinue(String word) {
    return 'Finish setting up “$word”';
  }

  @override
  String get iosEntryContinueBody => 'One or two steps left';

  @override
  String iosEntryUpdate(String word) {
    return 'Update the “$word” shortcut';
  }

  @override
  String get iosEntryUpdateBody =>
      'A better version is out: add it in place of the old one';

  @override
  String get iosEntryReady => 'Bank messages are ready';

  @override
  String get iosEntryReadyBody => 'Waiting for the first message';

  @override
  String get iosEntryRunning => 'Bank messages are working';

  @override
  String iosEntryRunningBody(String when) {
    return 'Last message $when';
  }

  @override
  String get iosEntryManage => 'iPhone shortcuts';

  @override
  String iosEntryManageWorking(String words) {
    return 'Working: $words';
  }

  @override
  String get iosSetupTitle => 'Bank messages';

  @override
  String get iosSetupClose => 'Close';

  @override
  String get iosSetupLoadFailed =>
      'We couldn\'t load the shortcuts. Try again.';

  @override
  String iosSetupStepOf(String step, String total) {
    return 'Step $step of $total';
  }

  @override
  String iosSetupWordOf(String index, String total) {
    return 'Shortcut $index of $total';
  }

  @override
  String get iosSetupConsentTitle => 'Before we start';

  @override
  String get iosSetupConsentAgree => 'I agree, let\'s go';

  @override
  String get iosSetupConsentDetails => 'How we handle your messages';

  @override
  String get iosSetupPickTitle => 'Which word do your messages use?';

  @override
  String get iosSetupPickBody =>
      'Open your bank and wallet messages and look at the word next to the amount. Pick every word you find: each word has its own shortcut.';

  @override
  String get iosSetupPickUnsure =>
      'A bank or wallet may write any of these words, in Arabic or English. What matters is the word itself.';

  @override
  String get iosSetupPickNone => 'Pick at least one word';

  @override
  String iosSetupPickContinue(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'Continue · $count shortcuts',
      one: 'Continue · one shortcut',
    );
    return '$_temp0';
  }

  @override
  String iosSetupAddTitle(String word) {
    return 'Add the “$word” shortcut';
  }

  @override
  String get iosSetupAddBody =>
      'We\'ll open Shortcuts. Tap the blue Add Shortcut button, then come back here.';

  @override
  String get iosSetupAddAfter =>
      'When you come back, we\'ll go on to the next step by ourselves.';

  @override
  String get iosSetupOpenShortcuts => 'Open Shortcuts';

  @override
  String get iosSetupAddAgain => 'Didn\'t see Add Shortcut?';

  @override
  String get iosSetupAddedAlready => 'I added it already';

  @override
  String iosSetupTurnOnTitle(String word) {
    return 'Turn on the “$word” shortcut';
  }

  @override
  String get iosSetupTurnOnBody =>
      'Three taps left in Shortcuts so it runs on its own:';

  @override
  String iosSetupTapEdit(String name, String edit) {
    return 'Open “$name” and tap $edit';
  }

  @override
  String get iosSetupTapWhere => 'Tap the arrow next to “where”';

  @override
  String iosSetupTapAutomation(String automation) {
    return 'Turn on $automation';
  }

  @override
  String get iosSetupTurnOnMissing => 'Can\'t find the shortcut? Add it again';

  @override
  String get iosSetupTurnedOnAlready => 'It\'s on already';

  @override
  String get iosSetupCheckTitle => 'Does yours look like this?';

  @override
  String get iosSetupCheckBody =>
      'If the first switch is green and the second is off, your next bank message is recorded on its own.';

  @override
  String iosSetupCheckAutomation(String automation) {
    return '$automation green: the shortcut runs on its own.';
  }

  @override
  String iosSetupCheckConfirm(String confirm) {
    return '$confirm off: it won\'t ask you each time. If it\'s green, turn it off.';
  }

  @override
  String get iosSetupCheckYes => 'Yes, like this';

  @override
  String get iosSetupCheckNo => 'No, show me the steps again';

  @override
  String get iosSetupDoneTitle => 'All set';

  @override
  String get iosSetupDoneBody =>
      'Your next bank message is recorded on its own, and we\'ll notify you with the amount so you can undo it.';

  @override
  String get iosSetupWaitingFirst => 'Waiting for the first message';

  @override
  String get iosSetupProof =>
      'Each shortcut shows as working once a message has gone through it.';

  @override
  String get iosSetupNotRecorded =>
      'A bank message wasn\'t recorded? Add its shape';

  @override
  String get iosSetupNext => 'Next';

  @override
  String get iosSetupAccountsTitle => 'Your cards and wallets';

  @override
  String get iosSetupAccountsBody =>
      'We make them from your messages; review and fix them here';

  @override
  String get iosSetupBannerRow => 'The “Running…” notification each time?';

  @override
  String get iosSetupDoneOk => 'Done';

  @override
  String get iosSetupBannerTitle => 'The notification each message brings';

  @override
  String get iosSetupBannerBody =>
      'It comes from iPhone itself, not from us. iPhone can\'t turn it off for one shortcut. The only way is to turn off all of Shortcuts\' notifications:';

  @override
  String iosSetupBannerStepSettings(String settings) {
    return 'Open $settings';
  }

  @override
  String iosSetupBannerStepShortcuts(String shortcuts) {
    return 'Scroll to $shortcuts and tap it';
  }

  @override
  String iosSetupBannerStepOff(String notifications) {
    return 'Turn off $notifications';
  }

  @override
  String get iosSetupBannerOk => 'Got it';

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
  String get iosShapeCommon => 'Common';

  @override
  String get iosShapeWorking => 'Working';

  @override
  String get transactionNewAccount => 'New account';

  @override
  String get transactionAtmCashQuestion =>
      'Should cash you withdraw raise the cash you hold?';

  @override
  String get transactionAtmCashBody =>
      'We ask once. The withdrawal stays out of spending either way.';

  @override
  String get transactionAtmCashYes => 'Yes, always';

  @override
  String get transactionAtmCashNo => 'No, I track cash myself';

  @override
  String get transactionAtmCashYesDone =>
      'Done. Every withdrawal now raises your cash.';

  @override
  String get transactionAtmCashNoDone =>
      'Done. Your cash won\'t change on its own with withdrawals.';

  @override
  String get walletKindQuestion => 'What is it?';

  @override
  String get walletKindHandCash => 'Cash in hand';

  @override
  String get walletKindHandCashBody => 'The money in your pocket';

  @override
  String get walletKindBankCard => 'Bank card';

  @override
  String get walletKindBankCardBody => 'Visa, Mastercard or Meeza';

  @override
  String get walletKindBankAccount => 'Bank account';

  @override
  String get walletKindBankAccountBody => 'Current or savings';

  @override
  String get walletKindMobileWallet => 'Mobile wallet';

  @override
  String get walletKindMobileWalletBody =>
      'Vodafone Cash, Orange Cash, e& money';

  @override
  String get walletCardQuestion => 'What does this card pay from?';

  @override
  String get walletCardDebit => 'Debit card';

  @override
  String get walletCardDebitBody => 'Takes money from your account right away';

  @override
  String get walletCardCredit => 'Credit card';

  @override
  String get walletCardCreditBody =>
      'The bank lends to you and you pay at month end';

  @override
  String get walletCardPrepaid => 'Prepaid card';

  @override
  String get walletCardPrepaidBody => 'A card you top up';

  @override
  String get walletHandCashHelp =>
      'Cash has no messages. What you type or say comes out of it, unless you say you paid by card.';

  @override
  String get walletMessagesHelpV2 =>
      'Its messages land on it by themselves. The last digits are needed only when you have two cards from one bank.';

  @override
  String get walletLastDigitsLabel => 'Last digits of the card or account';

  @override
  String get walletSeenDigits => 'Seen in your messages:';

  @override
  String walletDigitsTaken(String name) {
    return 'On $name';
  }

  @override
  String get walletNoDigitsQuestion => 'No digits in the messages? Add a word';

  @override
  String get walletCreditLimitLabel => 'Its limit';

  @override
  String get walletCreditOwedLabel => 'Owed now';

  @override
  String get walletCreditHelp =>
      'Both are optional. Without the limit we show what you owe only.';

  @override
  String get walletCashBalanceLabel => 'How much do you have? (optional)';

  @override
  String get walletBalanceOptionalLabel => 'Balance now (optional)';

  @override
  String walletJoinTitle(String name) {
    return 'Does this card draw from “$name”?';
  }

  @override
  String get walletJoinBody =>
      'If so, they become one account with one balance, and both get the card\'s and the account\'s messages.';

  @override
  String get walletJoinYes => 'Yes, join them';

  @override
  String get walletJoinNo => 'No, keep it apart';

  @override
  String get walletsGroupCash => 'Cash';

  @override
  String get walletsGroupBanks => 'Banks and cards';

  @override
  String get walletsGroupWallets => 'Mobile wallets';

  @override
  String walletsFromMessagesNew(String count) {
    return '$count new accounts from your messages. Review them.';
  }

  @override
  String get walletsNewTag => 'New';

  @override
  String get walletsWaysToPay =>
      'InstaPay, Apple Pay and Fawry are ways to pay, not accounts: their messages land on the card or account you paid from.';

  @override
  String get walletBalanceFromMessages =>
      'The balance shows with the first message that has one.';

  @override
  String get walletBalanceFromMessagesShort => 'Balance from the first message';

  @override
  String get walletCreditOwed => 'Owed';

  @override
  String get walletCreditOwedUnknown =>
      'Add what you owe under Edit to follow what\'s available.';

  @override
  String walletCreditAvailableOf(String available, String limit) {
    return '$available available of $limit';
  }

  @override
  String get walletCreditNoLimit =>
      'Add the limit under Edit to see what\'s available.';

  @override
  String walletCreditAvailableShort(String amount) {
    return '$amount available';
  }

  @override
  String walletFromMessagesTitle(String source) {
    return 'Made from $source\'s messages';
  }

  @override
  String walletFromMessagesBody(String kind) {
    return 'Looks like a $kind. Fix it if it isn\'t.';
  }

  @override
  String get walletFromMessagesKindUnknown =>
      'We can\'t tell if it\'s a debit or a credit card. Tell us under Fix.';

  @override
  String get walletFromMessagesOk => 'Looks right';

  @override
  String get walletFromMessagesFix => 'Fix';

  @override
  String get walletFromMessagesNotMine => 'Not mine';

  @override
  String get walletMerge => 'Join it to another account';

  @override
  String get walletMergeBody => 'If this is a card of an account you have here';

  @override
  String walletMergeTitle(String name) {
    return 'Join “$name” to which account?';
  }

  @override
  String get walletMergeExplain =>
      'Its transactions and digits move to the account you pick, and it is deleted. The other account\'s balance stays as it is.';

  @override
  String walletMerged(String name) {
    return 'Joined to $name.';
  }

  @override
  String get walletReviewFailed => 'We couldn\'t save. Try again.';

  @override
  String get iosSetupBankPage => 'Bank messages settings';

  @override
  String get voiceNotSavedTitle => 'Recording wasn\'t saved';

  @override
  String get voiceHeardLabel => 'What we heard';

  @override
  String get voiceRecordAgain => 'Record again';

  @override
  String get voiceEditWords => 'Edit the words';

  @override
  String get voiceIgnore => 'Dismiss';

  @override
  String get clarifyOriginalLabel => 'What you recorded';

  @override
  String get clarifyDismiss => 'Remove';

  @override
  String get clarifyAmountHint => 'Enter the amount';

  @override
  String get clarifyCorrectLabel =>
      'Something wrong? Write the whole transaction';

  @override
  String get clarifyAnswerNoEntry =>
      'That answer had no complete transaction with an amount.';

  @override
  String get outboxEditSentence => 'Edit sentence';

  @override
  String get outboxDismissTooltip => 'Remove from list';

  @override
  String get outboxDismissedNotice => 'Removed from the list.';

  @override
  String get outboxCheckFirst =>
      'We need to check first that it isn\'t recorded already. Try again when you\'re back online.';

  @override
  String get outboxVoiceExpired =>
      'It waited a day without being sent, so we deleted the audio from the phone. Record it again.';

  @override
  String pendingTrayCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count entries not saved yet',
      one: '1 entry not saved yet',
    );
    return '$_temp0';
  }

  @override
  String pendingTrayNeedsReplyCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count need your reply',
      one: '1 needs your reply',
    );
    return '$_temp0';
  }

  @override
  String pendingTrayWaitingCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count waiting to send',
      one: '1 waiting to send',
    );
    return '$_temp0';
  }

  @override
  String get pendingTraySectionNeedsYou => 'Needs your reply or review';

  @override
  String get pendingTraySectionWaiting => 'Waiting to send';

  @override
  String get pendingTrayClearAll => 'Remove all';

  @override
  String get pendingTrayClearAllTitle => 'Remove all unsaved entries?';

  @override
  String get pendingTrayClearAllBody =>
      'These entries won\'t be recorded in your ledger.';

  @override
  String get pendingTrayClearedNotice => 'Cleared the list.';

  @override
  String get moneyPrefsFixedPaydayToggle => 'I have a fixed payday';

  @override
  String get moneyPrefsCalendarMonthHint =>
      'Your financial month will run from the 1st to the end of each calendar month.';

  @override
  String moneyPrefsCyclePreview(String start, String end) {
    return 'Financial month: day $start to day $end';
  }

  @override
  String get profileProfessionLabel => 'Work or profession (optional)';

  @override
  String get profileProfessionHint =>
      'e.g. Engineer, Doctor — Loji and Hazem address you by title in calls.';

  @override
  String get captureSettingsButton => 'Bank messages settings';

  @override
  String get captureStatusActive => 'Automatic capture is on';

  @override
  String get captureStatusAllSet => 'All transactions complete';

  @override
  String get captureSectionNeedsReview => 'Needs your review';

  @override
  String get captureSectionCompleted => 'Recorded';

  @override
  String get captureEmptyHistory =>
      'No bank messages recorded yet. Your first one will appear here.';

  @override
  String get captureRowActions => 'Transaction options';

  @override
  String get captureUndoRecording => 'Undo recording';

  @override
  String get notificationsFilterAdmin => 'Admin';

  @override
  String get notificationsAdminBadge => 'Admin console';

  @override
  String get sessionsCountSingle => 'Signed in on this phone only';

  @override
  String sessionsCountMultiple(int count) {
    return 'Signed in on $count devices';
  }

  @override
  String get sessionsSectionCurrent => 'Current device';

  @override
  String get sessionsSectionOthers => 'Other devices';

  @override
  String get sessionsRevokeOthers => 'Sign out of all other devices';

  @override
  String get sessionsRevokeOthersConfirm =>
      'Sign out of all other devices and stay signed in only here?';

  @override
  String get sessionsRevokeOthersDone => 'Signed out of all other devices.';

  @override
  String get passwordResetAskedTitle => 'Someone asked for a new password';

  @override
  String get passwordResetAskedBody =>
      'The request came with a code sent to your phone number. If it\'s you, approve it and carry on from the other phone. If it isn\'t, refuse it and change your password in “Profile”.';

  @override
  String get passwordResetMine => 'It\'s me, approve';

  @override
  String get passwordResetNotMine => 'Not me, refuse';

  @override
  String get passwordResetApproved =>
      'Approved. You have an hour to choose the new password on the other phone.';

  @override
  String get passwordResetRefused =>
      'Request refused. Change your password now to keep your account safe.';

  @override
  String get changePasswordTitle => 'Change password';

  @override
  String get changePasswordBody =>
      'This signs out all your other devices and removes a linked Google account.';

  @override
  String get changePasswordCurrent => 'Current password';

  @override
  String get changePasswordDone =>
      'Password changed, and all other devices are signed out.';

  @override
  String get changePasswordFields =>
      'Enter your current password and the new one.';

  @override
  String get numberHasAccountTitle => 'This number has an account';

  @override
  String get numberHasAccountBody =>
      'It may be your old account, with your expenses still in it. If you forgot the password, choose “Forgot password?” on the sign-in page. If you start a new account, you won\'t be able to open the old one with this number.';

  @override
  String get numberHasAccountMine => 'It\'s mine, sign in';

  @override
  String get numberHasAccountNew => 'Not mine, start a new account';

  @override
  String get numberOnOtherAccountTitle => 'This number is on another account';

  @override
  String get numberOnOtherAccountBody =>
      'If the other account is yours, sign in to it and you\'ll find your expenses. If you move the number to this account, you won\'t be able to open the other one with it.';

  @override
  String get numberOnOtherAccountMove => 'Move the number to this account';

  @override
  String get numberOnOtherAccountLeave => 'Leave it there';

  @override
  String sessionsDeviceBrowserNamed(String browser, String os) {
    return '$browser · $os';
  }

  @override
  String get helpFaqCaptureQ =>
      'How do I connect bank messages for automatic recording?';

  @override
  String get helpFaqCaptureA =>
      'Go to More > Bank Messages to enable automatic capture (via Shortcuts on iPhone or app notifications on Android). Each payment is recorded automatically and you can review or undo anytime.';

  @override
  String get helpFaqPaydayLeftQ =>
      'How is \"Left until payday\" calculated in Calendar?';

  @override
  String get helpFaqPaydayLeftA =>
      'The app sums your cash and bank wallet balances (excluding credit cards) and subtracts unpaid commitments due before your next payday.';

  @override
  String get helpFaqCardsQ =>
      'What is the difference between debit and credit cards in Wallets?';

  @override
  String get helpFaqCardsA =>
      'A debit card deducts from your actual bank balance, while a credit card tracks what you owe against your credit limit and is excluded from your available cash balance.';

  @override
  String get callStatusConnecting => 'Connecting the call…';

  @override
  String get callStatusListening => 'Listening. Go ahead.';

  @override
  String get callStatusListeningText => 'Type your question below.';

  @override
  String get callStatusUserSpeaking => 'Listening to you…';

  @override
  String get callStatusThinking => 'Thinking…';

  @override
  String callStatusSpeaking(String name) {
    return '$name is speaking';
  }

  @override
  String get callStatusAwaiting => 'A draft is waiting for your answer';

  @override
  String get callStatusPaused => 'Call paused';

  @override
  String get callStatusReconnecting => 'The line dropped. Reconnecting…';

  @override
  String get callWaitRecords => 'Checking your records…';

  @override
  String get callWaitReport => 'Preparing the report…';

  @override
  String get callWaitMemory => 'Remembering…';

  @override
  String get callWaitPrice => 'Looking up the price…';

  @override
  String get callWaitGuide => 'Finding the steps…';

  @override
  String get callWaitSaving => 'Saving…';

  @override
  String get callWaitAnalysis => 'Analysing your question…';

  @override
  String get callWaitMarket => 'Checking the market price…';

  @override
  String get callWaitSearch => 'Searching…';

  @override
  String callDurationLabel(String time) {
    return 'Call length $time';
  }

  @override
  String get callMicOn => 'Microphone';

  @override
  String get callMicOff => 'Microphone off';

  @override
  String get callRouteLabel => 'Sound';

  @override
  String get callRouteSpeaker => 'Speaker';

  @override
  String get callRouteEarpiece => 'Earpiece';

  @override
  String get callRouteBluetooth => 'Bluetooth';

  @override
  String get callRouteWired => 'Headphones';

  @override
  String get callRoutePickerTitle => 'Where should the sound come out?';

  @override
  String get callRouteBluetoothAllow => 'Bluetooth headsets';

  @override
  String get callEnd => 'End';

  @override
  String get callResume => 'Resume';

  @override
  String get callMinimize => 'Minimise the call';

  @override
  String callTypeHint(String name) {
    return 'Type to $name';
  }

  @override
  String get callSend => 'Send';

  @override
  String get callTypeToggle => 'Type';

  @override
  String get callNoticeMicDenied =>
      'The microphone is not allowed. You can type and the answer comes by voice. To speak, allow the microphone in the phone\'s settings.';

  @override
  String get callNoticeAudioUnavailable =>
      'Sound is not working right now. You can type and you will get an answer.';

  @override
  String get callNoticeInterrupted =>
      'Another call or app took the sound, and your minutes are paused. Come back here or tap Resume when it is free.';

  @override
  String get callFailedCouldNotStart =>
      'We could not start the call. Check your connection and try again.';

  @override
  String get callFailedCouldNotReach =>
      'We could not reach the call. Check your connection and try again.';

  @override
  String get callFailedUseChat => 'Continue in the chat';

  @override
  String get callUnavailable => 'The voice call is not available right now.';

  @override
  String get callEndTimeLimit => 'The time allowed for the call is up.';

  @override
  String get callEndMonthUsed => 'This month\'s call minutes are used up.';

  @override
  String get callEndDailyCap => 'You reached today\'s call limit.';

  @override
  String get callEndInactive =>
      'We ended the call because it was silent for a long time.';

  @override
  String get callEndProvider =>
      'The service stopped for a moment. Try again shortly.';

  @override
  String get callEndNetwork =>
      'The line dropped and did not come back. The call is closed.';

  @override
  String get callEndServer => 'The call was closed. Try again.';

  @override
  String get callSummaryDone => 'Saved';

  @override
  String get callSummaryNotDone => 'Not carried out';

  @override
  String get callSummaryNothing => 'Nothing was saved in this call.';

  @override
  String get callClose => 'Done';

  @override
  String get callDraftConfirm => 'Confirm';

  @override
  String get callDraftCancel => 'Cancel';

  @override
  String get callDraftExecuting => 'Carrying it out…';

  @override
  String get callDraftDone => 'Done';

  @override
  String get callDraftCancelled => 'Cancelled';

  @override
  String get callDraftExpired => 'The draft expired';

  @override
  String get callDraftFailed => 'It did not go through';

  @override
  String get callDraftTapOnly => 'This one is confirmed only by tapping here';

  @override
  String get callCardTotal => 'Total';

  @override
  String callPriceSource(String source) {
    return 'Source: $source';
  }

  @override
  String callPriceAsOf(String time) {
    return 'As of $time';
  }

  @override
  String get callGuideOpen => 'Open the page';

  @override
  String callIntroTitle(String name) {
    return 'Talk to $name by voice';
  }

  @override
  String get callIntroBody =>
      'The microphone is on during the call so we can hear you and answer by voice. The audio is processed during the call only, and we do not save it.';

  @override
  String get callBusyTitle => 'Want to know when a line is free?';

  @override
  String get callBusyNotify => 'Notify me when a line is free';

  @override
  String get callBusyChat => 'Continue in the chat';

  @override
  String get callBusyNotifyDone =>
      'Done. We will notify you as soon as a line is free, within two hours.';

  @override
  String get callBusyNotifyOff =>
      'Notifications are off. Turn them on in your phone\'s settings so we can tell you.';

  @override
  String get callBarTitle => 'Call in progress';

  @override
  String get callBarOpen => 'Open the call';

  @override
  String callNotifTitle(String name) {
    return 'Call with $name';
  }

  @override
  String get callNotifText => 'The call is on. Tap to go back to it.';

  @override
  String get callNotifChannel => 'Voice call';

  @override
  String get callCaptionsOf => 'Captions';

  @override
  String get aiReceiptUndo => 'Undo';

  @override
  String get aiReceiptUndone => 'Undone';

  @override
  String get aiReceiptUndoFailed =>
      'Couldn\'t undo. The undo window may have passed.';

  @override
  String get aiWhatsAppConversationBadge => 'WhatsApp';

  @override
  String get aiDraftActionFailed => 'We couldn\'t complete that. Try again.';

  @override
  String get whatsappTitle => 'WhatsApp assistant';

  @override
  String get whatsappEntrySubtitle =>
      'Link WhatsApp to record spending and chat';

  @override
  String get whatsappUnavailableTitle => 'WhatsApp isn\'t available right now';

  @override
  String get whatsappUnavailableBody =>
      'This feature isn\'t turned on yet. Check back soon.';

  @override
  String get whatsappLinkedTitle => 'WhatsApp is linked';

  @override
  String whatsappLinkedNumber(String number) {
    return 'Linked to $number';
  }

  @override
  String get whatsappLinkedPhoneAccount =>
      'Your account uses a phone number, so WhatsApp reaches it without linking.';

  @override
  String get whatsappNotLinkedTitle => 'Link your WhatsApp';

  @override
  String get whatsappNotLinkedBody =>
      'Send expenses by text, voice note, or receipt photo, ask the assistant, and get your monthly report on WhatsApp.';

  @override
  String get whatsappLinkAction => 'Open WhatsApp and link';

  @override
  String get whatsappLinkStepTitle => 'Your link code is ready';

  @override
  String get whatsappLinkStepBody =>
      'If WhatsApp didn\'t open, send this code to SmartSpend on WhatsApp within 10 minutes:';

  @override
  String get whatsappCopyCode => 'Copy code';

  @override
  String get whatsappCodeCopied => 'Code copied.';

  @override
  String get whatsappOpenAgain => 'Open WhatsApp again';

  @override
  String get whatsappUnlinkAction => 'Unlink WhatsApp';

  @override
  String get whatsappUnlinkConfirmTitle => 'Unlink WhatsApp?';

  @override
  String get whatsappUnlinkConfirmBody =>
      'You won\'t be able to record or chat from WhatsApp until you link again. Your saved transactions stay.';

  @override
  String get whatsappUnlinkedNotice => 'WhatsApp unlinked.';

  @override
  String get whatsappConsentsSection => 'WhatsApp messages you get';

  @override
  String get whatsappConsentReportsTitle => 'Monthly and yearly reports';

  @override
  String get whatsappConsentReportsBody =>
      'Your summary when your financial month closes, and your yearly Pro report.';

  @override
  String get whatsappConsentRemindersTitle => 'Commitment reminders';

  @override
  String get whatsappConsentRemindersBody =>
      'A reminder before important bills and instalments.';

  @override
  String get whatsappConsentMarketingTitle => 'Offers and updates';

  @override
  String get whatsappConsentMarketingBody =>
      'News about new features and offers.';

  @override
  String get whatsappConsentsSaved => 'WhatsApp preferences saved.';

  @override
  String get whatsappLoadFailed =>
      'We couldn\'t load your WhatsApp status right now.';

  @override
  String get whatsappOpenFailed =>
      'Couldn\'t open WhatsApp. Copy the code and send it manually.';

  @override
  String get whatsappCheckStatus => 'Refresh status';

  @override
  String get walletsUpdateNow => 'Update now';

  @override
  String get walletStaleTag => 'Old balance';

  @override
  String get walletQuickUpdateTitle => 'Update your balances';

  @override
  String get walletQuickUpdateSubtitle =>
      'Enter what is in each account now, or confirm it if it has not changed.';

  @override
  String get walletQuickUpdateConfirm => 'Confirm and save';

  @override
  String get walletQuickUpdateDone => 'Balances updated.';

  @override
  String get walletQuickUpdateOpenAll => 'Open all wallets';

  @override
  String get walletQuickUpdateBalanceLabel => 'Current balance';

  @override
  String get walletDetailStaleNotice =>
      'This balance has not been updated for over a week. Confirm or edit it to keep your numbers right.';

  @override
  String get receiptModeSingle => 'Single total';

  @override
  String get receiptModeByCategory => 'By category';

  @override
  String get receiptModeItemized => 'Each item';

  @override
  String get receiptReviewTitle => 'Review receipt';

  @override
  String receiptDateUsePrinted(String p0) {
    return 'Receipt date: $p0';
  }

  @override
  String get receiptDateUseToday => 'Today';

  @override
  String get receiptWarnMathMismatch =>
      'Line items don\'t match the printed total — check the amount before saving.';

  @override
  String get receiptWarnOldDate =>
      'This receipt has an older date — it will save for today unless you pick its date.';

  @override
  String get receiptWarnBlurry =>
      'The photo is a bit blurry — double-check the numbers before saving.';

  @override
  String get receiptWarnHandwritten =>
      'Handwritten receipt — check the total and items carefully.';

  @override
  String get receiptWarnWordsMismatch =>
      'The digits don\'t match the written-out total — double-check before saving.';

  @override
  String get receiptWarnLinesMissing =>
      'Some lines on this receipt weren\'t read. Check the total before saving.';

  @override
  String get receiptRest => 'Rest of the receipt';

  @override
  String receiptExtrasIncluded(String p0) {
    return 'Includes tax & service (+$p0) split across items';
  }

  @override
  String receiptDiscountApplied(String p0) {
    return 'After discount (-$p0) split across items';
  }

  @override
  String receiptSaveOne(String p0) {
    return 'Save ($p0)';
  }

  @override
  String receiptSaveMany(String p0, String p1) {
    return 'Save $p0 items ($p1)';
  }

  @override
  String get receiptPreviewPhoto => 'View receipt photo';

  @override
  String get receiptDetailsSection => 'Receipt items';

  @override
  String get receiptSubtotalLabel => 'Subtotal';

  @override
  String get receiptTaxLabel => 'Tax';

  @override
  String get receiptServiceLabel => 'Service';

  @override
  String get receiptDeliveryLabel => 'Delivery';

  @override
  String get receiptDiscountLabel => 'Discount';

  @override
  String get receiptTotalLabel => 'Receipt total';

  @override
  String notMineTitleAccount(String name) {
    return 'Is «$name» not yours?';
  }

  @override
  String notMineTitleCard(String digits) {
    return 'Is the card ending $digits not yours?';
  }

  @override
  String notMineTitleSender(String sender) {
    return 'Are $sender\'s messages not yours?';
  }

  @override
  String get notMineAnyBank => 'any bank';

  @override
  String notMineWhatDigits(String bank, String digits) {
    return 'From today, no message from $bank about the card ending $digits will be recorded or kept.';
  }

  @override
  String notMineWhatSender(String sender) {
    return 'From today, no message from $sender will be recorded or kept.';
  }

  @override
  String notMineWhatMark(String bank, String mark) {
    return 'From today, no message from $bank that says «$mark» will be recorded or kept.';
  }

  @override
  String notMineWhatAlsoMark(String mark) {
    return 'Nor any of its messages that says «$mark».';
  }

  @override
  String get notMineKeepsTransfers =>
      'Money you send to this card or receive from it is still recorded.';

  @override
  String get notMineSupplementary =>
      'If it is a supplementary card on your account and you pay its bill, don\'t ignore it: what it spends is your money.';

  @override
  String notMinePastCount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: '$count transactions were recorded from it.',
      one: 'One transaction was recorded from it.',
    );
    return '$_temp0';
  }

  @override
  String notMinePastOut(String amount) {
    return '$amount went out with them.';
  }

  @override
  String get notMinePastQuestion => 'What should we do with them?';

  @override
  String get notMineRemoveWithAccount => 'Delete them and the account';

  @override
  String get notMineRemove => 'Delete them';

  @override
  String get notMineKeep => 'Keep them as they are';

  @override
  String get notMineConfirm => 'Ignore it';

  @override
  String get notMineCancel => 'Back';

  @override
  String get notMineUndo =>
      'You can bring it back from the bank messages settings. Messages ignored until then don\'t come back.';

  @override
  String get notMineDone => 'Ignored. Its messages won\'t be recorded again.';

  @override
  String notMineDoneRemoved(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'Ignored, and $count transactions deleted.',
      one: 'Ignored, and one transaction deleted.',
    );
    return '$_temp0';
  }

  @override
  String get notMineLoadFailed => 'We couldn\'t load its details. Try again.';

  @override
  String get walletNotMine => 'Not mine';

  @override
  String get walletNotMineBody => 'Ignore its messages from today';

  @override
  String get transactionNotMine => 'This card isn\'t mine';

  @override
  String get transactionNotMineBody => 'Ignore its messages from today';

  @override
  String get transactionNotMyAccount => 'None of my accounts';

  @override
  String captureIgnoredSender(String sender) {
    return 'Every message from $sender';
  }

  @override
  String captureIgnoredPhrase(String phrase) {
    return 'Says «$phrase»';
  }

  @override
  String captureIgnoredHits(int count, String when) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other: 'Ignored $count messages',
      one: 'Ignored one message',
    );
    return '$_temp0 · last $when';
  }

  @override
  String get captureIgnoredNoHits => 'No message for it yet';

  @override
  String get captureIgnoredRemoved =>
      'Brought back. Its next messages will be recorded.';

  @override
  String get captureIgnoreCardTitle => 'Ignore a card by its digits';

  @override
  String get captureIgnoreBankLabel => 'Bank';

  @override
  String get captureIgnorePhraseTitle => 'Ignore by a word';

  @override
  String get captureIgnorePhraseBody =>
      'For a card whose messages show no number: copy a word only its messages carry, like the card\'s name. A common word like a shop\'s name hides all your spending there.';

  @override
  String get captureIgnorePhraseLabel => 'The word as the message writes it';

  @override
  String get captureIgnorePhraseNeeded => 'Type at least 3 letters.';

  @override
  String get captureIgnorePhraseAdd => 'Ignore it';

  @override
  String get captureIgnorePhraseDone =>
      'Ignored. Messages with this word won\'t be recorded.';

  @override
  String get pushOfferTitle => 'Reminders and budget alerts?';

  @override
  String get pushOfferBody =>
      'We\'ll tell you when a budget is close to its limit, and remind you in the evening if you forgot to record. You can turn them off in Settings any time.';

  @override
  String get pushOfferAllow => 'Turn on notifications';

  @override
  String get seasonRamadan => 'Ramadan';

  @override
  String get seasonEidFitr => 'Eid al-Fitr';

  @override
  String get seasonEidAdha => 'Eid al-Adha';

  @override
  String get seasonSchool => 'Back to school';

  @override
  String get seasonSummer => 'Summer';

  @override
  String callStatusSpeakingFemale(String name) {
    return '$name is speaking';
  }

  @override
  String get assistantPickTitle => 'Who would you like to talk to?';

  @override
  String get assistantPickBody =>
      'Choose once; both remember the same things about you. Change any time in Settings, or write «I want to talk to Hazem» in the chat.';

  @override
  String assistantPickStart(String name) {
    return 'Go with $name';
  }

  @override
  String assistantPickOption(String name, String tagline) {
    return '$name, $tagline';
  }

  @override
  String get assistantSettingsTitle => 'Your assistant';

  @override
  String assistantSettingsSubtitle(String name) {
    return 'You talk to $name. Tap to change.';
  }

  @override
  String assistantChatWith(String name) {
    return 'Talking to $name';
  }

  @override
  String get assistantChatChange => 'Change';

  @override
  String get assistantDefaultName => 'Loji';

  @override
  String get monthPickerTitle => 'Choose a month';

  @override
  String get monthPickerAllMonths => 'All months';

  @override
  String get monthFilterTooltip => 'Filter by month';

  @override
  String get showOlderAction => 'Show older transactions';

  @override
  String get searchOlderAction => 'Search older transactions';

  @override
  String searchedBackTo(String date) {
    return 'Searched back to $date.';
  }

  @override
  String recordingDailyLimitReached(int limit) {
    return 'You\'ve reached today\'s smart recording limit ($limit). It resets tomorrow.';
  }

  @override
  String recordingMonthlyLimitReached(int limit) {
    return 'You\'ve reached this month\'s smart recording limit ($limit). It resets on the first of next month.';
  }

  @override
  String get recordingTokensLimitReached =>
      'You\'ve reached this month\'s smart recording usage limit. It resets on the first of next month.';

  @override
  String get voiceSecondsMonthExhausted =>
      'You\'ve used this month\'s voice minutes. You can still type normally.';

  @override
  String get aiConsentTitle => 'Before AI reads what you send';

  @override
  String get aiConsentWhatTitle => 'What is sent?';

  @override
  String get aiConsentWhatBody =>
      'The sentences you write, your voice recordings, receipt photos, your questions, and the figures from your records needed to answer them.';

  @override
  String get aiConsentWhoTitle => 'Who receives it?';

  @override
  String aiConsentWhoBody(String companies) {
    return '$companies. These are AI companies with servers outside Egypt. If a company is added, we ask you again.';
  }

  @override
  String get aiConsentWhyTitle => 'Why?';

  @override
  String get aiConsentWhyBody =>
      'To find the amount and kind in your words, and answer questions about your money.';

  @override
  String get aiConsentStopTitle => 'And if you would rather not?';

  @override
  String get aiConsentStopBody =>
      'Record by hand without it. If you agree, you can stop it at any time from “Settings” then “Data & Privacy”.';

  @override
  String get aiConsentAgree => 'I agree, continue';

  @override
  String get aiConsentNotNow => 'Not now';

  @override
  String get aiConsentGoogle => 'Google (Gemini)';

  @override
  String get aiConsentAnd => ', ';

  @override
  String get aiConsentNeedsNetwork =>
      'We need the internet for a moment to check your answer about AI. Try again.';

  @override
  String get aiConsentNotSaved =>
      'We couldn\'t save your choice. Check your internet and try again.';

  @override
  String get aiConsentGateTitle => 'This part needs your agreement';

  @override
  String get aiConsentGateBody => 'AI reads your figures to write the report.';

  @override
  String get aiConsentGateAction => 'See the details';

  @override
  String get aiConsentSwitchTitle => 'AI reads what I send';

  @override
  String get aiConsentSwitchOn =>
      'On. Turn it off if you do not want your words sent to AI companies.';

  @override
  String get aiConsentSwitchOff =>
      'Off. Recording by sentence, voice and photo and the assistant are stopped; recording by hand still works.';

  @override
  String get legalPrivacyPolicy => 'Privacy policy';

  @override
  String get legalOpenFailed =>
      'We couldn\'t open the page. Check your internet and try again.';

  @override
  String get dataStoredSectionAiTitle => 'Artificial intelligence';

  @override
  String get captureConsentWhatAndroid =>
      'The phone looks at notifications and messages on the phone itself, and sends to the SmartSpend server only those of banks and wallets we know and of senders you pick.';

  @override
  String get captureConsentWhatIos =>
      'The shortcut you set up hands the app every message holding the word you pick, and the app sends to the SmartSpend server only those of banks and wallets we know and of senders you pick. A message is also sent when the shortcut does not say who wrote it.';

  @override
  String captureConsentWho(String companies) {
    return 'Then an AI company reads each message to find the amount, the kind and the other side: $companies. Its servers are outside Egypt.';
  }

  @override
  String get captureConsentHidden =>
      'Before it reads, we hide the phone, card and account numbers we recognise. Names of people and shops and the amounts stay. Verification code messages are ignored when we recognise them.';

  @override
  String get captureConsentAfter =>
      'A clear payment is recorded on its own and you can undo it; an incomplete one waits for you. The text, after hiding, is deleted after 30 days, or 60 when it waits because of the plan’s limit.';

  @override
  String get captureConsentStop =>
      'You can stop this and delete its data at any time from the bank messages settings.';

  @override
  String get iosManualTooOldTitle => 'iOS 17 or later is needed';

  @override
  String get iosManualTooOldBody =>
      'The iOS version on this iPhone does not let shortcuts run on their own for messages. Update the iPhone in Settings, or record by hand.';

  @override
  String get iosManualDone => 'Done, I made it';

  @override
  String get iosManualConnected =>
      'The app is connected to your account. What is left is making the automation in Shortcuts:';

  @override
  String get captureNewSendersTitle => 'New senders: a bank or not?';

  @override
  String get captureNewSendersBody =>
      'Their messages talk about money, but we do not know them. The messages are still on your phone and were not sent. Pick the ones that are a bank or wallet.';

  @override
  String get captureNewSenderYes => 'A bank or wallet';

  @override
  String get captureNewSenderNo => 'No';

  @override
  String get capturePickedSendersTitle => 'Senders you picked';

  @override
  String get capturePickedSendersBody =>
      'Their messages about money are sent and recorded.';

  @override
  String get capturePickedSenderRemove => 'Stop';

  @override
  String get captureNewSendersRow =>
      'A new sender\'s messages are not recorded until you say if it is a bank';

  @override
  String get captureNewSendersValue => 'Needs you';

  @override
  String get captureKeepRunningTitle => 'Keep recording running';

  @override
  String get captureKeepRunningBody =>
      'The phone may stop the app in the background to save battery, and then bank messages are not recorded.';

  @override
  String get captureBatteryStep =>
      'Open the app’s page, go to Battery, and choose “Unrestricted”.';

  @override
  String get captureBatteryDone => 'Battery is set';

  @override
  String get captureAutostartStep =>
      'Let the app start on its own from the “Autostart” list.';

  @override
  String get captureAutostartSamsung =>
      'Add the app to “Never sleeping apps” in Battery settings.';

  @override
  String get captureAutostartDone =>
      'You opened the list. If the app is not allowed yet, open it again.';

  @override
  String captureSleeping(String when) {
    return 'The phone has kept the app asleep since $when. Follow these steps so recording comes back.';
  }

  @override
  String get captureRefusedSendersTitle => 'Senders you said no to';

  @override
  String get captureRefusedSendersBody =>
      'Their messages are not kept or sent.';

  @override
  String get planPurchaseConfirming =>
      'The store took your payment and we\'re confirming it now. Your plan turns on by itself; you don\'t need to pay again.';

  @override
  String get planPurchaseOtherAccount =>
      'This subscription belongs to another SmartSpend account. Sign in with the account you subscribed from.';

  @override
  String get planNotConfirmed =>
      'We can\'t check your plan right now. This is the last one we knew, and we\'ll try again by ourselves.';

  @override
  String planPricePerMonth(String price) {
    return '$price every month';
  }

  @override
  String planPricePerYear(String price) {
    return '$price every year';
  }

  @override
  String get planOfferGivesPro => 'Everything in the Pro list above.';

  @override
  String planRenewsMonthly(String store) {
    return 'A one-month subscription. It renews by itself every month at the same price until you cancel. Cancel any time in your $store subscriptions.';
  }

  @override
  String planRenewsYearly(String store) {
    return 'A one-year subscription. It renews by itself every year at the same price until you cancel. Cancel any time in your $store subscriptions.';
  }

  @override
  String get planSubscribeUltra => 'Get Ultra';

  @override
  String get leftTitle => 'What\'s left in your plan';

  @override
  String get leftRecordingsDay => 'Smart recording today';

  @override
  String get leftRecordingsMonth => 'Smart recording this month';

  @override
  String get leftVoiceMonth => 'Voice recording this month';

  @override
  String get leftChatDay => 'Assistant messages today';

  @override
  String get leftChatMonth => 'Assistant allowance this month';

  @override
  String get leftCallsDay => 'Assistant calls today';

  @override
  String get leftCallMonth => 'Assistant call time this month';

  @override
  String get leftBankMonth => 'Payments from bank messages this month';

  @override
  String leftOf(String left, String limit) {
    return '$left of $limit left';
  }

  @override
  String leftMinutes(String left, String limit) {
    return '$left of $limit min left';
  }

  @override
  String leftSeconds(String left) {
    return '$left sec left';
  }

  @override
  String leftPercent(String left) {
    return '$left% left';
  }

  @override
  String get googleNewAccountTitle => 'No account for this Google yet';

  @override
  String get googleNewAccountBody =>
      'If you signed up with your phone number before, sign in with it to find your records. You can then add Google from Profile.';

  @override
  String get googleNewAccountHavePhone => 'I have a phone account';

  @override
  String get supportCannotSignIn =>
      'Can\'t get into your account? Write to us.';

  @override
  String supportWhatsapp(String number) {
    return 'WhatsApp $number';
  }

  @override
  String get supportOpenFailed =>
      'We couldn\'t open it. Type the address yourself.';

  @override
  String get googleLinkTitle => 'Add Google sign-in';

  @override
  String get googleLinkBody =>
      'You\'ll be able to sign in to the same account and records with your number or with Google. Type your password first.';

  @override
  String get googleLinkDone => 'Google was added to your account.';

  @override
  String get googleUnlinkTitle => 'Remove Google sign-in';

  @override
  String get googleUnlinkBody =>
      'You\'ll sign in with your number and password only. Your records stay.';

  @override
  String get googleUnlinkDone => 'Google sign-in was removed.';

  @override
  String get googleLinkPasswordNeeded => 'Type your password.';

  @override
  String statsLessSoFar(String current, String percent, String previous) {
    return '$current spent so far, $percent less than the $previous of the same days last month.';
  }

  @override
  String statsMoreSoFar(String current, String percent, String previous) {
    return '$current spent so far, $percent more than the $previous of the same days last month.';
  }

  @override
  String statsSameSoFar(String current, String previous) {
    return '$current spent so far, the same as the $previous of the same days last month.';
  }

  @override
  String statsCategoryShare(String category, String percent) {
    return '$category took $percent of the month\'s spending.';
  }

  @override
  String goalSavedOf(String saved, String target) {
    return '$saved saved of $target';
  }

  @override
  String goalMonthlyNeeded(String amount) {
    return '$amount a month gets you there by your date.';
  }

  @override
  String get goalContributionLabel => 'How much did you put aside?';

  @override
  String get goalContributionAdd => 'Add to goal';

  @override
  String get goalContributionAmount => 'Enter the amount.';

  @override
  String get goalContributionRemove => 'Remove this amount';

  @override
  String editCommitmentTrimmed(String title, String amount) {
    return 'Updated. Your payment toward $title was adjusted to $amount.';
  }

  @override
  String editCommitmentUnlinked(String title) {
    return 'Updated. The payment link to $title was removed.';
  }

  @override
  String editCommitmentsAdjusted(int count, String title, String amount) {
    return 'Updated. Linked payments on $count commitments were adjusted ($title: $amount).';
  }

  @override
  String get moneyPrefsInvalidIncome =>
      'Write the amount in digits only, like 15000.';

  @override
  String get paydayPromptTitle => 'Which day of the month do you get paid?';

  @override
  String get paydayPromptBody =>
      'Your stats and calendar will run from one payday to the next.';

  @override
  String paydayPromptDay(int day) {
    return 'Day $day';
  }

  @override
  String get paydayPromptNoFixed => 'No fixed day';

  @override
  String get paydayPromptSkip => 'Not now';

  @override
  String get helpTicketSubjectHelper => 'At least 3 characters';

  @override
  String get helpTicketMessageHelper => 'At least 10 characters';

  @override
  String get helpTicketSubjectTooShort =>
      'The subject is too short. Write at least 3 characters.';

  @override
  String get helpTicketMessageTooShort =>
      'The message is too short. Write at least 10 characters.';

  @override
  String get helpTicketClosed => 'Closed';

  @override
  String get helpTicketFollowUp => 'Reply';

  @override
  String get helpTicketFollowUpTitle => 'Send a follow-up';

  @override
  String get helpTicketFollowUpSent => 'Your follow-up was sent.';

  @override
  String get appUpdateStoreUnavailable =>
      'The store link isn\'t available yet. Open the store and update the app from there.';

  @override
  String outboxDiscardedOtherAccount(int count) {
    String _temp0 = intl.Intl.pluralLogic(
      count,
      locale: localeName,
      other:
          'We removed $count unsent entries from the previous account so they aren\'t recorded here.',
      one: 'We removed 1 unsent entry from the previous account so it isn\'t recorded here.',
    );
    return '$_temp0';
  }
}
