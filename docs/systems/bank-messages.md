# Bank and wallet messages

Automatic capture of bank, wallet and payment messages: the user pays any way (a card, Apple Pay, InstaPay,
Vodafone Cash, a bank transfer), the phone sends the message, and the ledger shows it as spending or income with its
details, without the user typing anything. One path since [decision 0049](../decisions/0049-one-capture-path-model-decides.md):
the phone sends what holds a keyword, the model decides what it means, and the code only keeps the model honest.
Android captures SMS (the SMS build) and bank and wallet app notifications; iOS 17+ can submit a signal from a configured Shortcuts automation via the RecordBankMessageIntent App Intent.

- Facts generated from the code, with diagrams: [docs/atlas/systems/bank-messages.md](../atlas/systems/bank-messages.md)
- The same story for readers who do not read code: [docs/ar/systems/bank-messages.md](../ar/systems/bank-messages.md)
- Folder rules while editing: `api/AGENTS.md`, `api/lib/AGENTS.md`, `src/AGENTS.md`, `mobile/AGENTS.md`

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| The phone's filter | `CaptureGate.kt` in `mobile/packages/bank_capture/android/src/main/kotlin/com/smartspend/bank_capture/`, the list in `gate.keywords` of `/config` | Lets through a message whose title or text holds one of the owner's 31 keywords; keeps everything else on the phone |
| Whose messages leave the phone | `SenderGate.kt` beside it, `SenderGate` in `CaptureRules.swift` with `CaptureSenders.swift` on the iPhone, `senderNames` of `/config`, `capture_senders.dart` in the app | Sends a listed bank's or wallet's messages, drops a person's, and keeps an unknown sender's on the phone until the person says whether it is a bank ([decision 0096](../decisions/0096-ai-reads-only-after-a-yes.md)) |
| Keeping Android from putting the app to sleep | `BackgroundLimits.kt`, `CaptureHealth.kt`, `capture_background_steps.dart` in the app | Reads the battery setting, opens the maker's own list, and tells when the listener has been away |
| Capture on Android | `BankNotificationListener`, `SmsReceiver.kt` (`SmsReceiver`, `SmsCapture`, `SmsInbox`), `CaptureQueue`, `CaptureWork.kt`, `SendPlan.kt` (when what waits goes), `CaptureNotifier`, `CaptureActionReceiver` | Reads bank and wallet app notifications and, in the SMS build, SMS as they arrive and the last 30 days on request; keeps them encrypted until sent; shows the server's notice with undo |
| Capture on iOS | `RecordBankMessageIntent.swift` in `mobile/app/ios/Runner/`, `BankCapturePlugin.swift` in `mobile/packages/bank_capture/ios/`, `CaptureConnector.sendWaiting` in `mobile/app/lib/src/features/capture/capture_controller.dart` | A Shortcuts automation hands the App Intent a bank SMS; it sends it with the device token, tells the person the result in a local notification and in its answer, notes which word's shortcut ran, and keeps what the server did not take in `CaptureSharedStore` (files excluded from backups) that the app sends later |
| Ready-made iPhone shortcuts | `api/lib/capture/ios-shortcuts.ts` (`capture.iosShortcuts`, setting `capture_ios_shortcuts`, default links in `contracts/capture.ts`), the console's «اختصارات الآيفون الجاهزة» (`admin/src/pages/bank/CaptureSettings.tsx`), `mobile/app/lib/src/features/capture/ios_setup_screen.dart` with `ios_setup_pictures.dart` and `ios_ui_labels.dart`, the More tab's `mobile/app/lib/src/features/more/ios_bank_entry.dart` | One shortcut per word a bank writes; each passes the message, its sender, its word and its version. The person sets them up one step at a time ([decision 0061](../decisions/0061-ready-made-iphone-shortcuts.md), [decision 0069](../decisions/0069-accounts-from-messages.md)) |
| Accounts from messages | `api/lib/capture/accounts-from-messages.ts` (`createAccountFromMessage`, `cardKindOf`, `messageKeyOf`), `api/lib/capture/wallet-links.ts`, `api/lib/capture/atm-cash.ts`, `wallet.reviewWallet`, `wallet.mergeWallet`, `wallet.seenDigits`, the console's «مرسلين جداد» (`captureAdmin.unknownSenders`) | A completed movement that fits no account makes one, keyed by its catalog source or its sender id; extra digits, a credit card's limit and position, and whether withdrawals raise cash ([decision 0069](../decisions/0069-accounts-from-messages.md)). The console lists unknown senders at least two people got |
| Cards that are not the person's | `api/lib/capture/markers.ts` (`ignoredAtIntake`, `ignoredCardOf`, `noteIgnoreHit`, `addCaptureMarker`), `api/lib/capture/account-removal.ts` (`ignorePreview`, `ignoreAccount`, `deleteWalletInTx`), `capture.ignored`, `capture.ignore`, `capture.ignoreTarget`, `capture.ignoreAccount`, `capture.unignore`, the app's `mobile/app/lib/src/features/capture/not_mine_sheet.dart` | A card, a whole sender or a phrase the person says is not theirs, named by who sends it: dropped before anything is kept, or after the reading when the money moved on that card; «مش بتاعي» on an account, a transaction and the settings asks once whether to remove what was recorded from it ([decision 0084](../decisions/0084-cards-that-are-not-mine.md)) |
| Intake routes | `api/capture-v1-routes.ts` (`/api/capture/v1/signals`, `/config`, `/notices`, `/notices/ack`, `/actions`, `/heartbeat`), shapes in `contracts/capture-intake.ts` | What phones call with a device token |
| Intake | `api/lib/capture/intake.ts` (`admitSignal`, `ingestSignals`, `placeSignal`, `mayRecordAlone`, `suggestLedgerEntry`, `answerEvent`) | Who is admitted, the sealed signal and its job, placing a reading, where it is filed, and the user's answers |
| Privacy | `api/lib/capture/privacy.ts` (`prepareCaptureText`), `api/lib/anonymizer.ts`, `api/lib/capture/vault.ts` | Hides phones, cards, accounts, references, codes, e-mails and IBANs before anything is stored or sent; drops one-time codes; seals the private values to the signal |
| Model worker | `api/lib/capture/ai-queue.ts` (`drainCaptureModel`, `readSignalNow`, `nudgeCaptureJobs`, `readingFromModel`, `takeCaptureNotices`) | Claims each job with a lease, asks the model outside a transaction, places the reading under the user's lock, leaves the notice; reads a lone signal before its answer; brings a person's waiting jobs forward when they look |
| Where a message stands | `api/lib/capture/activity.ts` (`captureJobOutcome`, `captureActivity`), `CaptureOutcome` in `contracts/capture-intake.ts` | One vocabulary for the phone's answer and the app's list: recorded, review, held, reading, delayed (with why), failed, nothing |
| Model contract | `api/lib/capture/model-contract.ts` (`labelAmounts`, `checkCaptureReply`, `proposeCapturePosting`, `CAPTURE_SYSTEM_PROMPT`), prompt `sms-v6` | What the model is asked, what is accepted back, and the posting in pounds ([below](#the-reading-sms-v6)) |
| Model transport | `api/lib/capture/model-reader.ts` (`readCaptureWithModel`, `captureRoutes`), `api/lib/capture/admission.ts` | The admin's routes for the `sms` purpose or the server's Gemini key, durable reservations and cost caps, the cost ledger |
| Matching | `api/lib/capture/events.ts#matchSignal`, `api/lib/capture/fees.ts` | One payment, one event: the SMS and the app's notification, InstaPay's message and the bank's, a fee sent apart, the two legs of an own transfer |
| One payment written twice | `api/lib/capture/same-payment-question.ts` (finds the pair, called by the ledger writer), `api/lib/capture/same-payment.ts` (the answer, and `capture.samePayments` for the saving screen) | The person's own row and the bank's, whichever came first |
| Questions | `api/lib/capture/questions.ts`, `capture.nextQuestion`, `capture.answerQuestion` | "What was this for?" after saving, for a user who turned it on: a notification only; the app no longer asks it on screen and keeps the procedures for earlier builds |
| Memory | `api/lib/capture/memory.ts` | Where the user files a merchant or person, used before the model's category |
| Devices, consent, care | `api/lib/capture/devices.ts`, `api/lib/capture/consent.ts`, `api/lib/capture/care.ts`, `api/lib/capture/access.ts` | Device tokens, what the user agreed to, phone health, deleting the user's data, who capture is open to |
| Admin | `api/capture-admin-router.ts`, `api/lib/capture/operations.ts`, the console's رسايل البنوك section and `admin/src/pages/bank/CaptureSettings.tsx` | The catalog, the numbers, the breaker, the bulk undo, the per-person support timeline (`captureAdmin.timeline`, shown on the person page without message text), the switches |
| The app's screens | `mobile/app/lib/src/features/capture/`, `mobile/app/lib/src/features/more/bank_capture_card.dart`, the purpose section of `mobile/app/lib/src/features/ledger/transaction_detail_screen.dart` | Turning capture on, SMS permission and import, the switches (AI reading, questions, samples), what waits for the user; the latest bank payments (`capture_overview_card.dart`), each opening its transaction, a payment saved without a known purpose marked «حدد التصنيف» and filed from the transaction with the purpose picker. Nothing opens on its own |
| Admin alerts | `notifyAdmins`, kept under its name in `api/lib/capture/operations.ts` and now in `api/services/admin-alerts.ts` | The breaker, the stalled model queue (once an hour; one person's own allowance is not a stall) and the reading money at 70% (once a day) tell the admins |
| Simulator | `api/lib/capture/simulator.ts#simulateCaptureMessage`, `captureAdmin.simulate`, the console tab «جرّب رسالة» (`admin/src/pages/bank/MessageTest.tsx`) | Sends a message's text (the sender is optional: it only names the bank) through the production path into the signed-in admin's own ledger, with a simulator device and that admin's consents, and shows what the user meets: the phone's notice, then the row as the app lists it, or why nothing was recorded; the steps behind it fold away |
| Benchmark | `api/qa/capture-benchmark.ts` (`npm run bench:capture`), the frozen sets `api/qa/fixtures/capture-heldout-v9.json` and `api/qa/fixtures/capture-own-account-v1.json` (whose number is it) | Scores the production reading path with a real model on a case file, printing no message text |

## The path, step by step
1. **The phone.** A notification of an app the catalog lists, or (SMS build) an SMS, is sent when its folded text holds
   a keyword (`CaptureGate.keeps`): lower case, ASCII digits, Arabic letter variants and no diacritics, compared as a
   substring. The list is the server's `gate.keywords`; the build's own copy (`CaptureGate.DEFAULT_KEYWORDS`) is used
   until a config arrives. A message (an SMS, or a messaging app's notification) is then judged by its sender
   (`SenderGate.judge`): a phone number, an e-mail address or a name in Arabic letters is a person and is dropped; a name
   the catalog lists (`senderNames`: the sender ids, slug, English name and aliases) or the person picked is sent; any
   other is kept encrypted on the phone (`held`, the latest 300 of each sender, 30 days) and never sent until the person
   answers in the card (`decideSender`), or the catalog learns it. The first such message asks in a notification that opens
   the page that asks (`CaptureNewSenders`), and one a week later asks again (`CaptureNotifier.askAboutSender`); the More tab's row says it waits.
   The iPhone judges by the same rules before anything leaves it (`SenderGate` in `CaptureRules.swift`): it reads the
   listed names from `/config` every six hours (`CaptureSenders.refreshIfDue`), and once more before it holds a sender it does not
   know; what is held sits apart from the queue (`CaptureSharedStore.hold`) until the answer or the catalog lets it go
   (`settleHeld`). A message its shortcut passes without a sender is sent. An
   iPhone names a saved contact by its saved name: the shortcut's reply says when a message was taken for a person's, and to
   save a bank's name in Latin letters. Each notification is kept once, by its key, its own time and its text
   (`Sighting`), and when the system binds the listener (`onListenerConnected`) what is still on the screen since capture
   was turned on is read too, every message of a conversation with its own time. Signals wait encrypted in `CaptureQueue` and are sent
   in batches of up to 20 with the device token; an SMS imported from the inbox is marked `imported` and carries the network's
   time, the one it had as it arrived (`Sighting.smsMoment`), so the phone knows it again. A run sends five batches, the
   server's pace, and what is left goes a minute later (`SendPlan.run`). A failed send tries again after a growing pause, or
   when the server's `Retry-After` says; opening the app sends at once instead of waiting for it, and so does a new message
   when the pause left is over two minutes (`SendPlan.goesNow`). On iOS a
   Shortcuts automation runs `RecordBankMessageIntent` with the SMS (channel `shortcut`), which sends it at once.
   What the server did not take then (no network, capture closed, a server error) waits in `CaptureSharedStore`
   (`mobile/packages/bank_capture/ios/`): files excluded from iCloud and computer backups and readable after the first
   unlock, never `UserDefaults`, taken out as soon as the server has them and kept 30 days until then, however many they are; a message that arrives while capture
   is not connected (or after the server ended the connection) waits there too and goes out once it is. iOS runs
   nothing in the background,
   so the app sends it (`BankCapturePlugin.sendNow`) when it starts, comes back
   to the foreground (`SmartSpendApp` and the plugin's `didBecomeActive`) and after capture is connected. Both
   platforms send their build's version in `X-Client-Version`, send a batch the server refuses as a whole (400, 413) again one
   message at a time, dropping only one it refuses alone, and forget the token and the queue when the person signs out. They also say which account the token belongs to
   (`CaptureStatus.ownerKey`): capture goes on through a session that expired, for the same person coming back, and the
   app stops it when someone else signs in (`SessionController`). When the app starts
   or comes back, it tells the native side the API's current address (`updateBaseUrl`), so a test server whose host
   changed is followed, and on Android it also fetches any notice not shown yet.
   While the server is closed (503) or waits for a yes to a new consent text (403), Android goes on keeping what comes
   and tries again every half hour (`CaptureScheduler.sendLater`): `/config` says so in `keep`, which is true as long as
   the person's last word is yes, whichever text they read. After a no, nothing more is kept.
2. **Admission** (`admitSignal`). Each signal of a batch is checked on its own: a sender, title or text longer than the
   contract is cut, one of a wrong shape is answered `rejected` (`invalid_signal`) by its id, and the others are taken. The body may
   hold twenty of the longest messages (`CAPTURE_BODY_MAX_BYTES`). An app notification must come from an app the catalog lists; an SMS, or one an
   iPhone's automation hands over (`shortcut`), from a person's number (eight digits or more), from a sender written
   in Arabic letters (a contact's name an iPhone passes) or from an e-mail address (an iMessage) is ignored; a sender is
   kept with the reading only when the catalog knows it or it is shaped like a sender id (`looksLikeSenderId`); the server
   checks the keyword again (`holdsCaptureKeyword`). Which bank sent it is looked up (`sourceForPackage`,
   `sourceForSender`, which matches active banks first and still attributes disabled banks by registered sender ids or names ("CIB", "VF-Cash",
   "BanqueMisr") so turning a bank off keeps its slug for pausing, the breaker and bulk undo and never lets it record on its own) for display and the admin's pause; it is never required. The sender is read without the invisible
   direction marks an Arabic phone's messaging app wraps it in, and with ASCII digits (`cleanSender`).
3. **Privacy** (`prepareCaptureText`). Phones, cards, accounts, references, codes, e-mails, IBANs and any leftover
   run of ten digits become numbered markers (`[PHONE_1]`); the values stay on the server, sealed to the signal
   (`sealCaptureText`). Names of shops and people are not masked: the model needs them to tell a shop from a person.
   Before the model reads it, the ignore rules need the card or account digits by the words alone (`localInstruments`):
   a masked tail ("****1234", "ending 1234", "المنتهية بـ 1234") says so itself; a bare long number counts only when its
   own words name it, on its line with no other number between, and never after a reference label
   (`endsWithReferenceLabel`). Which one is the person's is then the model's answer (step 5).
   Dates and clock times are left alone. Only the number a reference word stands right before is the operation's
   reference (`referenceOf`), whatever marker hides it: a hotline or the person's account number, the same in every
   message, is never one.
   A message that hands over a one-time code (`handsOverCode` in `api/lib/anonymizer.ts`) is ignored and nothing of it is
   stored; `capture_drop_days` counts it for its bank (`api/lib/capture/drops.ts`), shown in the console's numbers. It
   hands one over when a word that only names such a code points at a number ("OTP 482913", "482913 is your code"), or when
   it speaks of a code, a PIN or not sharing, holds a number nothing else names (an amount, a balance, a hotline, a bill
   a shop's, a branch's or a machine's number) and states no payment. A payment is stated by money that moved ("تم الخصم",
   «حوالة واردة», "debited") or by a sentence that opens with the movement ("Withdrawal of EGP 2000", «سحب نقدي»), unless
   the code word stands beside the number or the warning is about that number. A payment that ends with "never share your PIN" is a payment;
   a number right after a code word in it is hidden from the model, and so is any number of four to eight digits that
   nothing names (`hideUnnamedNumbers`): amounts, also one written without a currency (`mayBeTheAmount`), balances, hotlines, branches and a shop's own number stay. While no
   money has moved, a number to approve something with ("482913 to authorize…", "approve … by entering 482913", «لتأكيد الدفع اكتب 482913») or one that
   runs out in minutes is a code too, and a code split in two halves ("482 913") is read whole. Then the person's ignore rules
   (`ignoredAtIntake`, decision 0084): every message of an ignored sender, a message carrying an ignored phrase of its
   sender or of any bank, or one whose card and account numbers are all ignored cards of its sender is answered
   `ignored` (`user_ignored`), counted on its rule (`hits`, `last_hit_at`) and not kept. A message that also names a
   card of the person's (money sent to or received from an ignored card) goes on to the reading.
4. **Keeping.** A signal is kept once per phone id (a retry with other text is refused), redacted, with one
   `capture_ai_jobs` row. Two runs of the iPhone's automations on one SMS (channel `shortcut`, the same words from
   the same phone within two minutes) keep only the first: the second is answered with what became of the first,
   reason `same_message`, and costs no reading. A message an import sends again (`imported`) is answered the same way when its
   words are already kept with its time, or within thirty seconds of a message captured live (`sameMessageBefore`); the
   same words at another time are another payment. A batch of one signal that is not an import is read before the
   answer (`readSignalNow`), for up to eight seconds (`CAPTURE_INLINE_READ_MS`): the answer then carries the result,
   its notice and where the message stands (`outcome`), and that notice is marked delivered. A slower reading goes on
   and the answer says `reading`; other batches are answered `queued`. The request wakes the worker.
5. **Reading** (`readCaptureWithModel`). A worker takes one job at a time (`takeDueJob`), one whose lease ran out first, then
   the oldest due one, locking only the row it takes, so several workers empty a long queue together. The model reads the labelled message ([below](#the-reading-sms-v6)) through
   the admin's routes for `sms`, or the server's Gemini key with gemini-3.5-flash-lite then gemini-3.1-flash-lite.
   What Free people's readings cost in a day is counted apart (`capture_ai_days.free_cost_usd`) and may take
   `ai_daily_free_share_percent` of the daily cap, 80 by default: past it their messages wait for the next day and paying
   people's go on, and what paying people use never counts against it. One person has a number of readings a Cairo day
   (`capture_ai_daily_reads_free`, 40, and `capture_ai_daily_reads_paid`, 200); the rest wait for the next day
   (`daily_share`). A message asked of two models is one of them (`capture_ai_reservations.signal_id`), and the past
   messages of an inbox import are counted apart, up to the same number (`imported`), so a backlog never holds back
   what the person pays today. Imports, and people past their plan's month, use at most half of the free share, so the
   other half is for today's payments of those still inside it. The admins are told at half of
   the daily cap, at 80% and when it ends, with what the day needs at that pace, and the same for the Free share
   (`warnOfDailyCost`). Capture devices carry the phone's `installation_id` and are revoked
   alongside sessions and push registrations when a single device or other devices are signed out.
   A reply that fails its checks is asked of the next route. A provider that is down is retried after 30 s, 1 min, 2 min
   and so on up to an hour, for as long as the message is kept (`KEEP_TRYING_MS`, 28 of the 30 days). A message given up
   shows who sent it and when in the person's list, and the console's «اقرا اللي مااتقراش تاني» puts such messages back in
   the queue (`readGivenUpAgain`). A provider that answers with an error (a refused key,
   overloaded, down) spends nothing; one that does not answer at all keeps its cost in the day's money, since it may bill
   it, and never in the person's month (`settleCaptureCall`). While the person has not answered a new consent text, their
   waiting messages stay unread (`consent`, `readingConsentOf`) and are read as soon as they agree (`resumeAfterConsent`);
   a no erases them. A wait that is not the model's doing (the
   ledger upgrade, the admin's switch, the AI budget, a busy route, a route not configured or priced) gives back the
   attempt its claim counted, so only real tries count toward giving up (`attemptsAfterDefer`). When the person opens
   their list of messages (`capture.activity`) or a phone fetches notices, their jobs waiting for a later time are
   brought forward, at most once a minute (`nudgeCaptureJobs`); the ones waiting for tomorrow only as far as today has
   room now, after an upgrade or a higher number (`bringWithinDay`). Before placing, the worker compares the card or account
   the money moved on (the paying side for money out, the receiving side for money in) with the ignored cards of that
   sender (`ignoredCardOf`): an ignored one deletes the signal, ends the job `user_ignored` and records nothing.
6. **Placing** (`placeSignal`). The reading is matched with the user's recent events (`matchSignal`). InstaPay is a way
   to pay, not a second bank: its message and the bank's are one payment when they share the reference, or within five
   minutes the account's digits or the person, with the same amount (InstaPay's fee apart) and direction; the payment
   then sits on the account the bank names (`adoptBankAccount`). When only the money (InstaPay's fee apart) and fifteen
   minutes agree, the second one waits as a possible duplicate. A bank that writes the network as the shop ("FAWRY") names
   no shop. A channel that says its payment again in other words with the same reference adds nothing. The same words again from one channel are one message when they carry a
   balance, or a clock time and minutes have passed; an app's notification without either is asked about within a day,
   an SMS within five minutes. Nothing is joined when the person, the shop or the balance differs. The payment is dated by the
   day its message states when that is an earlier day of the last 30 than the one the phone received it on (`statedMoment` in
   `api/lib/capture/stated-moment.ts`, from the digits of the one date it writes), else by the time of receipt; a refund, a bill, a
   credit card's payment, an installment, a fee, interest or cashback may state another day and keeps the time of receipt.
   A day without a clock time is kept as noon UTC, the ledger's sign for an entry whose day alone is known. The stated day
   dates the entry, and a fee whose own message came first and is joined to it: matching, a fee and its payment (`api/lib/capture/fees.ts`), the two legs of an own move, and which balance came last
   go by when the phone received the messages. A new payment counts against
   the month's limit; over it, it is held, every one of them for 60 days. A complete reading from an active, unpaused source is recorded on its own (`mayRecordAlone`); a possible
   duplicate, a disabled bank, a source the admin paused, a foreign charge without its pound value or a transfer without a direction
   waits in the app's list for the user: a tap on its row (`openPendingCapture` in
   `mobile/app/lib/src/features/capture/pending_capture_sheet.dart`) records it, with the pounds of a foreign charge and
   the direction of a transfer that gave none (`capture.answer` refuses to record without them), dismisses it, or ignores
   its card. Declined, on hold, codes, offers, statements and balances record nothing; a
   balance still moves the wallet it names, when the user said that wallet holds their money, and an account made or a
  balance moved tells the app to load again on the next return, as a recorded payment does (`afterLedgerWrite`). The account is chosen
   by its key and digits (`chooseWallet`, `api/lib/capture/wallet-choice.ts`, decisions 0063 and 0069). The key is
   the catalog source, or the sender id as the phone gave it when the catalog does not know it (folded, `wallet_sender`).
   In order: the one account whose own word (its mark, `wallet_mark`, decision 0068) the message carried, found at
   intake by `markedWallet` while the text is whole and kept as `markedWalletId` (two marks: the one of this sender);
   the same key and digits (an account may hold more digits, `wallet_digits`); the same digits on an account naming no
   key; with no key at all, any account with those digits; an account of that key with no digits of its own asks
   rather than guessing; with no digits, the one account of that key. Cash kept by hand never matches and never asks.
   InstaPay's own message lands on the one bank account; a cash network's receipt (Fawry, Aman) lands on none. A way to
   pay never becomes an account's sender when the person answers. An account keeps the last four of an account
   number the message gives with up to eight. When nothing fits and nothing could, a
   completed movement from a bank, a wallet, a fintech or an unknown sender id makes its account
   (`createAccountFromMessage`), after the person's accounts are read again under the lock: named after the sender
   with ••digits, its balance type read from the message's words (`cardKindOf`), marked new (`wallet_auto`) until the
   person looks at it; one they deleted is never made again (`no_wallet`). When none can be chosen while one could be
   it, the payment is recorded without an account and marked `walletPending` (`needsWallet`): the app asks «من أنهي
   حساب؟» in the transaction, and the answer teaches that account the sender and the digits (as more digits when it
   has some) through the ledger writer.
   A payment recorded without a known purpose (`categoryPending`, decided by `needsPurposeQuestion` whatever the
   user's question switch) is listed with `needsPurpose` (`capture.activity`, and every ledger row through
   `ledgerEntryWithPurpose`), so the app marks it until the person picks a purpose.
7. **The phone again.** A notice that came with the answer is shown at once (Android's upload worker, the iOS App
   Intent's reply). Otherwise the notice ("اتسجلت · …", with undo) is fetched by `NoticeWorker` and acknowledged once
   shown. On iOS the App Intent posts the notice (or a line for the `outcome`: recorded, waiting for the person,
   still being read, delayed and why, unreadable) as a local notification, one per payment, and answers with the
   same words; a message with nothing to record, or the second run of the automations on one SMS, makes no
   notification. A local notification needs no push service and no paid Apple account.
8. **Where it stands.** `captureJobOutcome` names the state of a message that has no payment yet: `reading`,
   `delayed` with its reason (`server_upgrade`, `paused`, `over_budget`, `retrying`, `needs_consent`), `failed` (`unreadable`,
   `expired`: it will not finish by itself) or `nothing` (`not_transaction`, `declined`, `on_hold`). The app's list
   (`capture.activity`) shows queued and running jobs as `processing`, put-back ones as `delayed` and given-up ones as
   `failed`; builds before these states show both as waiting. It holds the newest messages and, whatever their age, the
   payments waiting for an answer (the newest `PENDING_MAX`), the same ones `capture.pending` describes. Each recorded row carries the `walletId` its payment landed on.
   The app shows this list on the bank messages page only (reached from More and from each card's page, decision
   0067): the record tab shows a recorded message that arrives while the app is open as a six-second notice that
   opens its card (or the transaction, while it needs an answer or has no card), and one line only while the newest
   message is `failed` or `delayed`. Once capture runs in automatic mode, More shows one row to that page.
   While that page or the record tab is in front, `CaptureActivityWatcher` looks at the phone every 15 seconds without
   the network and asks for the list when the phone caught a message, again after 20 seconds and twice as long each time
   while it is being read, and otherwise every five minutes; another tab, or the app behind, asks nothing. A message
   recorded since the last answer reloads the ledger; the first answer does not (`recordedSince`). The list reads its
   newest payments and the jobs still open by an index each, however many messages the person has had (decision 0098).

## The reading (sms-v6)
The code labels every amount-shaped number of the redacted message (`labelAmounts`: `{N1:1,250.00}`, with the
currency written next to it, dates, times, percents, masked cards and markers left alone) and sends the sender id and
the labelled message. The model answers status (completed, declined, pending, not a transaction), kind, direction,
the labels of the amount, its pound value, the fee and the balance, whether the fee is included, the other side and
its type, the method, a category and subcategory id from the taxonomy, whether it is a subscription, and which number
is the person's own card or account (`ownAccount`, [decision 0090](../decisions/0090-the-model-says-whose-number-it-is.md)).
It never writes a number. A long number hidden without knowing what it is reaches it as `[NUMBER_1]`, never as an account
or a reference (`neutralNames`), so the message's words decide; a digit inside a Latin word ("7esabak") is not an amount. The checks (`checkCaptureReply`)
read no words, so they hold for any bank:
- the reply's shape; a provider that does not enforce the schema may misspell a side field, which then counts as
  absent; only the status and the amount must be exact;
- a completed movement names an amount label that exists and is above zero, and not the same label as the balance;
- a fee equal to the amount, a label that does not exist, a party that is a label or an account marker, and a
  category that does not fit the direction are dropped, not the reading;
- the person's own number must be one the message holds, with no currency and not the amount, fee or balance. Its digits
  choose the account (`ownInstrument`), which refuses the number after "to" in a transfer sent: it is the receiver's.
  Null means none is written: then only a card tail the message writes as one, on the paying side, still counts, and a
  reply without the field is read by its words;
- the direction comes from the kind when the kind has one (purchase, bill, top-up, withdrawal, fee, card payment,
  installment are out; salary, refund, cashback, deposit are in); the model gives it for a transfer, interest or a
  loan; a move between the user's own accounts with no direction is filed as leaving the first one.

`proposeCapturePosting` gives the pounds: a written EGP amount, or the EGP equivalent of a foreign one; a separate fee
is added on money going out, an included one subtracted; money coming in is recorded as it arrived.

Measured on the frozen set of 60 invented messages written before the prompt (`api/qa/fixtures/capture-heldout-v9.json`,
2026-11-05): gemini-3.5-flash-lite 60/60 (p50 1.1 s), qwen3.8-27b on Groq 60/60 (p50 0.6 s), gemini-3.1-flash-lite
57/60 (two provider errors and one own-account move without a direction, since filed). These are invented messages:
real messages are the measure (`npm run bench:capture -- --cases <private file>`).

Measured again with sms-v6 on 2026-12-22: the same 60 on gemini-3.5-flash-lite 60/60 and gemini-3.1-flash-lite 59/60
(one reply of the wrong shape, which goes to the next model); qwen was cut short by its rate limit. Whose number it is,
on 33 messages used while writing the prompt (`api/qa/fixtures/capture-own-account-v1.json`): 3.5 32/33, qwen 32/33 (one
provider error), 3.1 33/33. On 14 written after it (`api/qa/fixtures/capture-own-account-v2.json`): 3.5 12/14 on its
first run, 13/14 after the redactor learned "Visa x1234"; qwen and 3.1 14/14. The 3.1 figures are after `ownInstrument` began refusing a receiver's card as the sender's. The two misses left on
3.5 name no account where one is written, so the message goes by its sender.

## The ledger row
`recordEventInTx` writes through the ledger writer (decision 0027): source `sms`, `clientRequestId` `cap:e<event>`,
the day the message states or the time it came, the wallet `chooseWallet` gave, no bank text. A reversal, like a refund, takes back its
purchase (by the shop, or with no shop by the card and the very amount within 30 days) instead of being income.
An outgoing and an incoming transfer of one principal at two sources received within an hour are asked about once as one move
(`api/lib/capture/own-pairs.ts`, `capture.answerOwnPair`, `needsOwnPair`): "yes" makes both `own_transfer` with each
other's wallet and keeps the name's keyed hash as the user's own (`capture_markers` kind `self_identity`), so later
transfers with that name are moves between accounts on their own; "no" is kept for that pair. A row the user wrote
(typed, spoken, photographed or a commitment's «دفعته») of the same amount and direction within three days, before or
after the bank's, is asked about once (`proposeSamePayments`, called by `insertLedgerEntriesInTx`; among several of that
amount, the nearest in time of the same Cairo day). For a message given up and then read again (`readAgain`) any day
since counts, because the person was told to type it and dated it that day. The app asks right after saving, and both rows keep the question
(`capture.answerSamePayment`, `needsSameCheck`, decision 0064). Deleting one of the two closes it. "Yes"
keeps the bank's row, moves to it the typed row's commitment settlements, purpose and person, and deletes the typed row. Everything else is spending or
income (the owner's rule): money sent to anyone is spending, money received is income. The user's own money changing
pockets (own accounts, ATM, cash deposit, card repayment) keeps its direction and stays out of the totals
(`contracts/ledger-movement.ts`, decision 0045). A card payment's direction comes from the message: the paying
account's is out, the credit card's own «received your payment» is in. The two legs of an own move pair at one bank
too when they land on two accounts, and across InstaPay's fee folded into the sending leg (`samePrincipal`). A
withdrawal from a machine asks once whether withdrawals raise the person's cash (`atmChoicePending`,
`needsAtmChoice`, `capture.answerAtmCash`); with `atm_cash` on, the ledger writer gives every cash withdrawal or
deposit their cash account as its counter account, typed and spoken ones included (decision 0069). A cash account made
for this starts at zero from just before the first withdrawal it takes, so that one already raises it. A credit card
marked `credit_position` keeps its position as its balance (minus what it owes); a message's available credit sets it
when the card's limit is known (`balanceFromMessage`). The line reads as a person would say it (`ledgerDescription`):
"إرسال إلى Sara Mostafa · CIB", "استلام من Mona Adel · فودافون كاش", "شراء · TALABAT EGYPT · WE Pay"; a phone shows
only its last four digits. The details keep the fee, the method, the party and its type, the card or account suffix,
the balance after it and the original amount. A fee becomes a linked row (`parent_expense_id`, decision 0094) bundled with its payment.

Where it is filed: the user's memory of this merchant or person, then the subscription catalog (its statement tokens,
else the service's own name however the message spells it: `nameIn`, decision 0065), then the model's
category and subcategory, then «متنوعات / عام» (or other income). A user who turned on «اسألني اتصرفت في إيه»
(`purpose_questions`) is asked about payments left at the general category or sent to a person, at most two
notifications a day. The answer edits the same row and is remembered. A captured payment eligible for matching
queues that work in the ledger transaction. A payment the model worker just recorded is matched at once in the same
process (`matchCapturedNow`, from `linkCommitmentNow` in `api/lib/capture/ai-queue.ts`), and the notice the phone has
not shown yet gains «اتحسبت على …»; the protected worker picks up what that missed. Both use the same rules as typed
entries and check the plan's `commitment_capture_link` feature before matching. Its work survives an outage beyond the
recent-payment window. The recent scan remains for entries created by a build without durable matching.
A refund matched to its purchase inherits the stored taxonomy leaf when it is valid for the refund.
[Money](money.md#commitments-hub-التزاماتي)

## Switches and the first start
- `capture_enabled` is on unless the admin sets it to `false`; the platforms and the beta list narrow it.
  `capture.status` takes the phone's platform (`android`, `ios`), so a phone whose platform the admin left out of
  `capture_platforms` is told capture is closed instead of meeting a refusal when it connects. Each phone keeps its
  non-secret `installationId` in the Keychain (`CaptureInstallationIdStore` in `capture_controller.dart`) as well as
  the app's preferences file, so deleting and reinstalling the app on the same iPhone reuses its existing `capture_devices` row
  instead of minting a duplicate and hitting the device cap (while `SessionController` still clears session and device
  tokens on a fresh install). The admin simulator (`SIMULATOR_INSTALLATION_ID` in `api/lib/capture/devices.ts`) is
  excluded from both the active device count and `listCaptureDevices`. A refusal the server
  explains (a plan's device limit, `FORBIDDEN`) is shown in its own words, with a way to the devices screen, on the
  capture card and in the iPhone setup; reconnecting on an iPhone resumes the shortcuts the person picked, or ends at
  "done" when one already runs.
- The user's consent: `capture` and `ai_reading` at text version `2026-12-25` (`CAPTURE_CONSENT_TEXT_VERSION`); older
  grants stop counting. Both phones show one text (`capture_consent_text.dart`), which names the AI companies that read
  (`companies` of `capture.status`), what is hidden and what is not, and for how long the text is kept.
- An iPhone below iOS 27, or one with no published link, gives the same consent and is connected, then follows the steps
  to make the automation by hand; below iOS 17, where no automation runs on its own for a message, the setup says so.
- An Android phone reports every twelve hours when its listener was last bound (`listenerSeenAt`) and whether its battery
  setting lets it run. Access refused, the listener away for a day, or no report for two days tells the person once, in
  the app and by a push (`bank_capture_stopped`), until it reads again (`api/lib/capture/care.ts`; the daily job pages through all due phones within a five-minute time budget and reports told, failed and remaining counts). The card says it is not
  on, and shows the battery step and the maker's list until they are done. `purpose_questions` and `message_samples` are the user's own switches.
- `capture_questions_enabled` (on unless set to `false`) lets users turn questions on.
- `capture_paused_sources` (normalized across ASCII/Arabic commas and whitespace and validated against known `capture_sources` slugs, and toggled per bank via `captureAdmin.setSourcePaused`): those banks' payments are read and wait for the user instead of being recorded; the
  breaker (`runCaptureBreaker`) adds a bank when, in a day, more than 5% of at least twenty recordings were taken back or corrected by hand (`capture_events.corrected_at`, set when a user edits a captured entry's amount, type, date, description, non-pending wallet or filing, or changes its linked fee amount, syncing an adopted fee event with its parent in both directions; expected follow-up flows such as purpose questions, own-pair confirmations, same-payment merges, ATM cash links, and commitment links do not set it) by
  at least three people. A person counts for five recordings at most, in the share they took back, and a deleted recording whose
  same amount still stands in their ledger within a day was a repeat and does not count. «رجّعه يسجّل لوحده» in the console's
  numbers (`resumeSource`) lets the bank go; it is then judged on what it records from there (`capture_breaker_since`). Bulk undo (`previewBulkUndo`, `applyBulkUndo`) leaves hand-corrected entries and any adopted fee/parent pair where either side was corrected untouched (reporting their count in the preview), drains batches of up to 500 rows, and writes one in-app notification per affected user in their app language with the count and Cairo dates.
- `capture_financial_version` must be `cashflow-v1` before anything is recorded. The `cashflow-cutover` job
  (`api/jobs/cashflow-cutover-job.ts`) runs at boot and every ten minutes until it is: it migrates the ledger in
  batches and turns the flag on when no legacy row is left; with rows it cannot resolve it tells the admins and waits
  (`npm run ledger:cashflow` then shows them).
- Costs: `capture_ai_daily_cost_cap_usd` (with `ai_daily_free_share_percent` on the Operations page), `capture_ai_tokens_free`, `capture_ai_tokens_free_new_account` (a smaller allowance in a new Free account's first days, 0 for none), `capture_ai_daily_reads_free`, `capture_ai_daily_reads_paid`, `capture_ai_concurrency`, `sms_ai_enabled`.

## Data
- `capture_sources` and `subscription_catalog`: the catalog, shared by all users (`0029_capture_sources.sql`). An entry's
  kind is a subscription, an app store, or a company commitments are paid to (`telecom`, `installment`, `club`,
  `insurance`, decision 0066): those companies (WE, Vodafone, Orange, e&; valU, Contact, Souhoola, aman, Halan, Sympl,
  Forsa, Premium Card; Wadi Degla, Gold's Gym, Smart Gym; AXA, Allianz, MetLife, GIG, Misr Insurance, each checked
  against its own store listing and site) name commitments and get logos, and never file a message. The seed
  lists the services most people in Egypt pay for (video, music, AI, software and storage, games, learning and books,
  social, delivery and rides; the memberships talabat pro, Careem Plus and Uber One are matched by their own name
  only, never the app's, which every order carries). Each has its brand colour, its official Android app
  (`app_package`) and site (`website`, `0051_catalog_brand_logos.sql`), and the admin's own `logo_url`.
- **Real logos** (`api/lib/capture/brand-logos.ts`, every kind but app stores): the `brand-logos` job (at boot after the catalog seed, and daily at
  04:23) and the console's «جيب اللوجو» / «جيب اللوجوهات الناقصة» fetch each service's icon from its own official
  listings: its Google Play listing (`og:image` at 256 px), else its Microsoft Store app (`ms_store_id`,
  `0052_catalog_ms_store.sql`: Apple's iCloud for Windows), else its site's apple-touch-icon or largest raster icon. The
  first image at least 128 px wide wins (`imageWidth`), else the largest found. Only https requests to public hosts,
  three checked redirects, a size and time limit, and PNG, JPEG, WebP, GIF or ICO bytes are kept (never SVG). The file
  is stored through the storage driver as `brand-logos/<slug>-<hash>.<ext>` and served by `GET /api/brand-logos/:file`
  with a year's immutable cache; `fetched_logo_url` holds its relative address, which the seed never overwrites. A
  failed try waits a week, a logo is refreshed after 90 days, a stored file that is gone (a redeploy of a server that
  keeps files on its own disk) is fetched again at the next run, and the admin's `logo_url` wins over a fetched one
  (`logoOf`). App stores are not offered as subscriptions and get no logo; Jawwy TV, a Saudi service since renamed, is
  disabled. Every active service has a logo of 128 px or more (48 of them on 2026-11-10). The app resolves the
  address against the server it talks to and keeps each logo on the phone (`mobile/app/lib/src/features/commitments/logo_cache.dart`:
  downloaded once, read from the phone on later starts, at most 150 files), so a phone never asks a third party for a
  logo and does not download it again.
- `capture_devices`, `capture_consents`, `capture_signals` (a kept signal, deleted after 30 days):
  `0031_capture_intake.sql`; device health `0039_capture_device_health.sql`.
- `capture_events` (one payment and the keys signals are matched on): `0032_capture_events.sql`,
  `0033_capture_signals_drop_review.sql`, `0037_capture_events_source.sql`.
- `capture_usage` (the month's count, the held ones, the day's signals and questions): `0034_capture_usage.sql`,
  `0038_capture_markers.sql` (with `capture_markers`, the cards, senders and phrases a user ignores, each value
  `<sender>|<digits or phrase>` with `*` for any bank, and since `0063_tranquil_ravenous.sql` the `hits` and
  `last_hit_at` each rule counts; a value without `|` was kept before decision 0084 and means any bank).
- `capture_memory` and `capture_user_pairs`: `0035_capture_memory.sql`. Pairs are no longer written: everything
  complete is recorded on its own.
- `capture_ai_jobs` (one row per signal: status, attempts, lease, outcome, the event and the notice), kept 7 days, a
  waiting one or one nobody could read 30: `0036_capture_ai_jobs.sql`; `capture_ai_days`, `capture_ai_accounts`, `capture_ai_reservations`
  (cost and token reservations, with the message each one read): `0044_fantastic_unus.sql`, `0076_capture_reads.sql`.
- `capture_drop_days` (messages dropped as one-time codes, a count per Cairo day and catalog source, kept 90 days):
  `0076_capture_reads.sql`.
- `capture_questions`: `0046_sour_valkyrie.sql`. `capture_samples` (redacted text, the facts and the posting, with the
  admin switch and the user's consent, 365 days): `0047_round_shriek.sql`.

## Where to change what
| To change | Edit | Check with |
| --- | --- | --- |
| Whose messages leave the phone | `SenderGate.kt`, `CaptureRules.swift`, `sourcesForPhones` in `api/lib/capture/catalog.ts`, `contracts/capture-fixtures/phone-senders.json` | `SenderGateTest`, `mobile/packages/bank_capture/ios/checks/main.swift` (CI), `api/lib/capture/phone-gate-fixtures.test.ts`, `mobile/app/test/ai_consent_test.dart` |
| What the phone sends | `CAPTURE_KEYWORDS` in `api/lib/capture/intake.ts`, `CaptureGate.DEFAULT_KEYWORDS`, `contracts/capture-fixtures/phone-gate.json` (all three equal) | `api/lib/capture/phone-gate-fixtures.test.ts`, `CaptureGateTest` |
| What counts as a one-time code | `handsOverCode` in `api/lib/anonymizer.ts` | `api/lib/capture/privacy.test.ts` |
| Who is admitted, and what is kept | `admitSignal`, `ingestSignals` in `api/lib/capture/intake.ts`; `api/lib/capture/privacy.ts` | `api/lib/capture/intake.test.ts`, `api/lib/capture/privacy.test.ts`, `tests/capture-intake.test.ts` |
| What a person ignores, and «مش بتاعي» | `api/lib/capture/markers.ts`, `api/lib/capture/account-removal.ts`, `not_mine_sheet.dart` and `capture_settings_screen.dart` in the app | `api/lib/capture/markers.test.ts`, `tests/capture-automatic.test.ts` (a card that is not mine), `mobile/app/test/capture_test.dart`, `mobile/app/test/wallets_screen_test.dart` |
| What the model is asked and accepted back | `api/lib/capture/model-contract.ts`; change `CAPTURE_PROMPT_VERSION` with the prompt | `api/lib/capture/model-contract.test.ts`, then `npm run bench:capture` on the frozen set and real messages |
| Which models read, and the costs | the AI providers screen, purpose `sms`; `api/lib/capture/model-reader.ts` | `api/lib/capture/model-reader.test.ts` |
| When the phone sends what waits | `SendPlan.kt`, `CaptureScheduler` in `CaptureWork.kt`, `flushPendingSignals` in `BankCapturePlugin.swift` | `SendPlanTest` |
| The day a payment is dated | `api/lib/capture/stated-moment.ts`, `datesIn` in `api/lib/anonymizer.ts` | `api/lib/capture/stated-moment.test.ts`, `tests/capture-phone-queue.test.ts` |
| Retries, placing, notices | `api/lib/capture/ai-queue.ts` | `tests/capture-intake.test.ts`, `tests/capture-automatic.test.ts` |
| When signals are one payment | `api/lib/capture/events.ts`, `api/lib/capture/fees.ts` | `api/lib/capture/events.test.ts`, `tests/capture-automatic.test.ts`, `tests/capture-phone-queue.test.ts` |
| What is recorded alone, filing, the line | `mayRecordAlone`, `suggestLedgerEntry`, `ledgerDescription` in `api/lib/capture/intake.ts` | `api/lib/capture/intake.test.ts`, `tests/capture-intake.test.ts` |
| Questions after saving | `api/lib/capture/questions.ts`, `_QuestionsSwitch` in `bank_capture_card.dart` | `tests/capture-automatic.test.ts`, `mobile/app/test/capture_test.dart` |
| The ledger cutover | `api/jobs/cashflow-cutover-job.ts`, `api/services/financial-migration.ts` | `tests/cashflow-cutover-job.test.ts`, `tests/financial-migration.test.ts` |
| Banks, wallets, apps, subscriptions | `api/lib/capture/seed-sources.ts`, `api/lib/capture/seed-subscriptions.ts`, or the console | `api/lib/capture/catalog.test.ts` |

## Rules for changes here
1. Never log message text, codes, phones or names (golden rule 10): log an event, ids and outcome codes.
2. Nothing leaves the server before `prepareCaptureText`, one message of one user per call, and the model is the
   admin's `sms` route or the server's own key, behind the switch, the budget and the caps.
3. No check may depend on how one bank words a message. A new rule must hold for a message from a bank nobody has
   seen: prefer labels, arithmetic and the kind over word lists.
4. Score a prompt or check change on the frozen set before and after, and never edit that set to fit a result; a new
   failure shape gets a new invented case in a new file.
5. Money-moving writes go through the ledger writer in the transaction that marks the event, scoped to the user and
   user type. The bank's text never enters the ledger or a log.
6. Messages in tests and fixtures are invented: the repository is public.

## Tests
`api/lib/capture/model-contract.test.ts` checks the labels, the checks, the posting and the prompt.
`api/lib/capture/intake.test.ts` checks admission, the reading the worker places, filing and what is recorded alone.
`api/lib/capture/model-reader.test.ts` checks the transport against a fake provider (the labelled message, the
reservation and the bill, the next route on a bad reply or an outage, the server key without an admin route).
`api/lib/capture/privacy.test.ts` checks what is hidden, what is kept and the one-time-code drop.
`api/lib/capture/markers.test.ts` checks the ignore rules on invented messages: a card's own message dropped, money
sent to or received from it kept, the person's card of another bank or other digits kept, a rule from before 0084, a
whole sender and a phrase of one bank.
`api/lib/capture/events.test.ts` checks every merge rule. `tests/capture-intake.test.ts` and
`tests/capture-automatic.test.ts` (`npm run test:db`) run the routes, the worker and the ledger on MySQL with a stub
model: any bank recorded on its own, a code stored nowhere, an outage then recording, a message given up then read again, the SMS and the app's
notification recorded once, InstaPay's message and the bank's recorded once, two payments with one hotline or date kept
apart, the same words twice asked about, a payment typed before or after its message, a foreign charge finished by the user once, a deleted
payment not brought back, a refund in its purchase's category, the wallet and its balance, the limit and the upgrade,
the memory, undo, the breaker and the bulk undo, access, consent, fees, own transfers, questions and samples.
`tests/capture-phone-queue.test.ts` checks a batch with a bad message, a batch of the longest ones, an import run after the live
messages and run twice, a late message's day, payments held past the month and given back, and two readers on a long queue.
`SendPlanTest` checks the phone's runs, and `mobile/packages/bank_capture/ios/checks/main.swift` the iPhone's senders and what waits on it (run by `.github/workflows/mobile.yml` on a Mac).
`tests/cashflow-cutover-job.test.ts` checks the automatic cutover. `CaptureGateTest` runs the phone's cases in Kotlin, `CaptureConfigTest` whether the phone keeps a message;
`mobile/app/test/capture_test.dart` the app's screens and switches, and when the app asks the native side to send.
`tests/knowledge/release-version.test.ts` keeps the app's version and both release workflows at or above
`CAPTURE_MIN_CLIENT_VERSION`, so a store build's messages are never refused as too old.

## Known issues
Checked against the code; each one names where it lives.
1. **Gap.** Physical-device acceptance of the capture journey is outstanding. The iOS entry uses Shortcuts, and the server path has been exercised from an HTTP signal to the ledger.
2. **Gap.** The SMS build (`-Psmartspend.sms=true`, the `smartspend-sms-apk` artifact of `.github/workflows/android-release.yml`) may not
   go to Google Play before the SMS declaration is approved; the store build has notifications only.
3. **Gap.** A payment announced by the bank's SMS and its app's notification is joined when both name the same card,
   account or merchant, or the same balance (`matchSignal`); if neither message names any of them, two rows appear.
4. **Gap.** No export of `capture_samples` exists yet (`api/lib/capture/samples.ts`).
5. **Debt.** The phone sends any message with a keyword, so a one-time code that mentions a purchase reaches the server,
   which drops it before storing (`handsOverCode`); a code the rule misses would reach the model.
6. **Gap.** Without an admin route for `sms`, only Gemini on the server's key reads; a second provider needs its key
   and prices in the console.
7. **Gap.** Whether a shared shortcut keeps Confirm Before Run off is to be checked on a device; the setup's check
   step asks the person to turn it off when it is on (decision 0069).
8. **Gap.** The setup's pictures show iOS's words in the iPhone's language where Apple's Arabic guide gives them
   (`IosUiLabels`); Edit, Add Shortcut and Confirm Before Run stay in English until read off an Arabic iPhone.
9. **Debt.** Two cards of one bank whose messages carry no digits and no mark ask on every message: the answer
    teaches nothing new. The form asks for a word in that case only when the person opens it.
10. **Gap.** A move the person once paired with a card as their own (`own_transfer`) stays an own move after that
    card is ignored with its past: `deleteWalletInTx` removes only the link, so the money is still left out of the
    totals.
11. **Debt.** An iPhone whose two shortcuts both catch one ignored SMS counts it twice in `hits`, and a message dropped
    after the reading is read again when the phone sends it again: nothing of it was kept to say it was seen.
12. **Gap.** A phrase cannot find what was recorded before it: bank text never enters the ledger. «مش بتاعي» on the
    account removes that account's rows instead.

## Related systems
- [Money](money.md): the ledger, wallets and the totals that leave own moves out.
- [Recording spending](expense-capture.md): typed, spoken and photographed entries.
- [AI providers and usage limits](ai-platform.md): the routes, budgets and the cost ledger.
- [Admin console, support and growth tools](admin.md): the capture section, the catalog and the numbers.
- [Server platform and data](platform.md): background jobs, retention and storage classes.

A post-save purpose answer accepts an explicit taxonomy purpose. A free-text answer is read against the owned payment amount and direction before the update transaction. A stale question is closed before any model call. A reading with conflicting evidence leaves the question open. The transaction rechecks the original filing and edits the existing payment.
