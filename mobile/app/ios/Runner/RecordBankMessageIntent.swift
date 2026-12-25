import Foundation
import Security
import UserNotifications
import bank_capture

#if canImport(AppIntents)
import AppIntents

/// Apple Shortcuts App Intent for bank and wallet SMS (decisions 0022, 0028, 0060 and 0061).
///
/// From iOS 27 the ready-made shortcut carries its own automation ("when I receive a message that contains جم")
/// and hands the message to this intent as the shortcut's input; it also says which word started it and its version.
/// The intent reads the registered device token from the shared Keychain and posts to `POST /api/capture/v1/signals`
/// (`contracts/capture-intake.ts`). A message sent alone is read before the answer, so the answer says what became of
/// it, and the intent tells the person in a local notification (no push, no paid Apple account needed) as well as in
/// its own reply. It records when each word's shortcut last ran, which is how the app knows that automation is on.
///
/// Who sent the message is judged here, before anything leaves the phone (`SenderGate`): a person's is not kept, and one
/// from a sender nobody knows is held on the phone until the person says in the app whether it is a bank. A shortcut that
/// passes no sender is sent as it is.
///
/// Never exposes a token inside a Shortcut URL. What cannot be sent now (offline, the server busy, capture not
/// connected yet) waits in `CaptureSharedStore` (a file kept out of backups) for `BankCapturePlugin.sendNow()`.
@available(iOS 16.0, *)
struct RecordBankMessageIntent: AppIntent {
  static var title: LocalizedStringResource = "تسجيل رسالة بنك في SmartSpend"
  static var description = IntentDescription(
    "يرسل رسالة البنك أو المحفظة إلى SmartSpend AI لتحليلها وتسجيل العملية تلقائياً."
  )
  static var openAppWhenRun: Bool = false
  /// An automation runs while the phone is locked; the token is readable after the first unlock.
  static var authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

  @Parameter(
    title: "نص الرسالة",
    description: "نص رسالة البنك أو المحفظة الإلكترونية",
    inputConnectionBehavior: .connectToPreviousIntentResult
  )
  var messageText: String

  @Parameter(
    title: "المرسل",
    description: "اسم البنك أو المحفظة (اختياري)"
  )
  var sender: String?

  @Parameter(
    title: "الكلمة",
    description: "الكلمة اللي الأتمتة بتدوّر عليها في الرسالة (اختياري)"
  )
  var setupWord: String?

  @Parameter(
    title: "نسخة الاختصار",
    description: "رقم نسخة الاختصار الجاهز (اختياري)"
  )
  var shortcutVersion: Int?

  static var parameterSummary: some ParameterSummary {
    Summary("سجّل رسالة \(\.$messageText) من \(\.$sender)") {
      \.$setupWord
      \.$shortcutVersion
    }
  }

  private enum StorageKeys {
    static let appGroupId = "group.com.smartspend.app"
    static let keychainService = "com.smartspend.bank_capture"
    static let keychainAccount = "device_token"
    static let baseUrl = "smartspend.capture.baseUrl"
    static let language = "smartspend.capture.language"
    static let lastCaptureAt = "smartspend.capture.lastCaptureAt"
    static let lastUploadAt = "smartspend.capture.lastUploadAt"
    static let lastError = "smartspend.capture.lastError"
    static let shortcutRuns = "smartspend.capture.shortcutRuns"
    static let shortcutVersions = "smartspend.capture.shortcutVersions"
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let defaults = Self.sharedDefaults()
    let english = defaults.string(forKey: StorageKeys.language) == "en"
    let say = CaptureWords(english: english)
    let trimmedText = messageText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedText.isEmpty else {
      return .result(dialog: IntentDialog(stringLiteral: say.empty))
    }

    let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
    // Any run proves this word's automation is on: the app shows "on" for it.
    Self.noteRun(defaults: defaults, word: setupWord, version: shortcutVersion, at: nowMs)
    defaults.set(nowMs, forKey: StorageKeys.lastCaptureAt)

    let trimmedSender = sender?
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .prefix(64)
      .description
    let isoFormatter = ISO8601DateFormatter()
    isoFormatter.formatOptions = [.withInternetDateTime]
    var signal: [String: Any] = [
      "id": "ios_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased(),
      "channel": "shortcut",
      "text": String(trimmedText.prefix(2000)),
      "postedAt": isoFormatter.string(from: Date()),
    ]
    if let trimmedSender, !trimmedSender.isEmpty {
      signal["sender"] = trimmedSender
      switch await Self.verdict(on: trimmedSender, defaults: defaults) {
      case .send:
        break
      case .drop:
        return .result(dialog: IntentDialog(stringLiteral: SenderGate.isPerson(trimmedSender) ? say.personalSender : say.refusedSender))
      case .ask:
        CaptureSharedStore.hold(signal)
        guard Self.readDeviceToken() != nil else {
          return .result(dialog: IntentDialog(stringLiteral: await Self.tell(say.notConnected, title: nil, id: nil)))
        }
        let name = SenderGate.clean(trimmedSender)
        guard CaptureSenders.takeQuestion(name) else {
          return .result(dialog: IntentDialog(stringLiteral: say.askSenderBody))
        }
        return .result(dialog: IntentDialog(stringLiteral: await Self.tell(say.askSenderBody, title: say.askSenderTitle(name), id: nil)))
      }
    }

    guard let token = Self.readDeviceToken(),
          let baseUrl = defaults.string(forKey: StorageKeys.baseUrl)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
          !baseUrl.isEmpty,
          let endpoint = URL(string: baseUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api/capture/v1/signals")
    else {
      // Not connected yet (or signed out): the message waits for the app to connect, then goes the same way.
      CaptureSharedStore.enqueue(signal)
      return .result(dialog: IntentDialog(stringLiteral: await Self.tell(say.notConnected, title: nil, id: nil)))
    }

    let payload: [String: Any] = ["signals": [signal], "lang": english ? "en" : "ar"]
    guard let bodyData = try? JSONSerialization.data(withJSONObject: payload) else {
      return .result(dialog: IntentDialog(stringLiteral: say.couldNotPrepare))
    }

    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    // The server reads a lone message for up to 8 seconds before it answers.
    request.timeoutInterval = 20
    request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue(token, forHTTPHeaderField: "X-Capture-Device")
    // This build's version, as Android sends it, so the server can refuse a build too old (426).
    if let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
       !version.isEmpty
    {
      request.setValue(version, forHTTPHeaderField: "X-Client-Version")
    }
    request.httpBody = bodyData

    do {
      let (data, response) = try await URLSession.shared.data(for: request)
      let statusCode = (response as? HTTPURLResponse)?.statusCode ?? 0

      if (200...299).contains(statusCode), let first = Self.firstResult(from: data) {
        defaults.set(Int64(Date().timeIntervalSince1970 * 1000), forKey: StorageKeys.lastUploadAt)
        defaults.removeObject(forKey: StorageKeys.lastError)
        return .result(dialog: IntentDialog(stringLiteral: await Self.answer(first, say: say)))
      }

      let serverError = Self.parseErrorCode(from: data)
      if statusCode == 401 {
        // The connection ended (signed out elsewhere, or revoked): keep the message for the next connection.
        Self.deleteDeviceToken()
        defaults.set("device_revoked", forKey: StorageKeys.lastError)
        CaptureSharedStore.enqueue(signal)
        return .result(dialog: IntentDialog(stringLiteral: await Self.tell(say.revoked, title: nil, id: nil)))
      }
      if statusCode == 426 {
        defaults.set("update_required", forKey: StorageKeys.lastError)
        CaptureSharedStore.enqueue(signal)
        return .result(dialog: IntentDialog(stringLiteral: await Self.tell(say.updateRequired, title: nil, id: nil)))
      }
      if statusCode == 403 || statusCode == 503 || statusCode == 429 {
        defaults.set(serverError ?? "capture_disabled", forKey: StorageKeys.lastError)
        CaptureSharedStore.enqueue(signal)
        return .result(dialog: IntentDialog(stringLiteral: say.heldForLater))
      }

      defaults.set(serverError ?? "offline", forKey: StorageKeys.lastError)
      CaptureSharedStore.enqueue(signal)
      return .result(dialog: IntentDialog(stringLiteral: say.retryLater))
    } catch {
      defaults.set("offline", forKey: StorageKeys.lastError)
      CaptureSharedStore.enqueue(signal)
      return .result(dialog: IntentDialog(stringLiteral: say.offline))
    }
  }

  /// Whether this sender's message may leave the phone. A sender the phone does not know is looked for in the server's
  /// list as it is today, when the one here is old.
  private static func verdict(on sender: String, defaults: UserDefaults) async -> SenderVerdict {
    let verdict = CaptureSenders.gate().judge(sender)
    guard verdict == .ask, let token = readDeviceToken(),
          let baseUrl = defaults.string(forKey: StorageKeys.baseUrl)?.trimmingCharacters(in: .whitespacesAndNewlines),
          !baseUrl.isEmpty, await CaptureSenders.refreshIfDue(baseUrl: baseUrl, token: token)
    else { return verdict }
    return CaptureSenders.gate().judge(sender)
  }

  /// What the person is told about one answer: the server's notice when it wrote one, else a line for where the
  /// message stands (`outcome`, then `result` from servers before it). A message with nothing to record, or one the
  /// other automation already sent, makes no notification.
  private static func answer(_ first: [String: Any]?, say: CaptureWords) async -> String {
    let eventId = (first?["eventId"] as? NSNumber)?.int64Value
    if let notice = first?["notice"] as? [String: Any],
       let body = (notice["body"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
       !body.isEmpty
    {
      let title = (notice["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      return await tell(body, title: title?.isEmpty == false ? title : nil, id: eventId)
    }
    let outcome = first?["outcome"] as? [String: Any]
    let state = outcome?["state"] as? String
    let reason = (outcome?["reason"] as? String) ?? (first?["reason"] as? String)
    let result = first?["result"] as? String
    switch state ?? Self.stateOf(result: result) {
    case "recorded":
      return await tell(say.recorded, title: nil, id: eventId)
    case "review":
      return await tell(say.review, title: nil, id: eventId)
    case "held":
      return await tell(say.held, title: nil, id: eventId)
    case "delayed":
      return await tell(say.delayed(reason), title: nil, id: eventId)
    case "failed":
      return await tell(say.failed, title: nil, id: eventId)
    case "nothing":
      return say.nothing(reason)
    default:
      return await tell(say.reading, title: nil, id: eventId)
    }
  }

  /// Where a message stands for a server that sends only `result`.
  private static func stateOf(result: String?) -> String {
    switch result {
    case "recorded", "dismissed": return "recorded"
    case "review", "merged": return "review"
    case "held": return "held"
    case "ignored", "rejected": return "nothing"
    default: return "reading"
    }
  }

  /// Says it in the intent's reply and in a local notification: an automation that runs without showing its reply
  /// still reaches the person.
  private static func tell(_ body: String, title: String?, id: Int64?) async -> String {
    await postNotification(title: title ?? "SmartSpend", body: body, id: id)
    return title.map { $0 + "\n" + body } ?? body
  }

  private static func postNotification(title: String, body: String, id: Int64?) async {
    let center = UNUserNotificationCenter.current()
    let settings = await center.notificationSettings()
    guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.sound = .default
    content.threadIdentifier = "smartspend.capture"
    if let id { content.userInfo = ["eventId": id] }
    // One notification per payment: a later answer about the same payment replaces the first.
    let identifier = id.map { "smartspend.capture.event.\($0)" } ?? "smartspend.capture.\(UUID().uuidString)"
    try? await center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil))
  }

  /// Keeps when this word's shortcut last ran and with which version; at most a dozen words.
  private static func noteRun(defaults: UserDefaults, word: String?, version: Int?, at: Int64) {
    let key = word?.trimmingCharacters(in: .whitespacesAndNewlines).prefix(16).description ?? ""
    let name = key.isEmpty ? "_" : key
    var runs = defaults.dictionary(forKey: StorageKeys.shortcutRuns) as? [String: NSNumber] ?? [:]
    runs[name] = NSNumber(value: at)
    if runs.count > 12, let oldest = runs.min(by: { $0.value.int64Value < $1.value.int64Value })?.key { runs.removeValue(forKey: oldest) }
    defaults.set(runs, forKey: StorageKeys.shortcutRuns)
    if let version, version > 0 {
      var versions = defaults.dictionary(forKey: StorageKeys.shortcutVersions) as? [String: NSNumber] ?? [:]
      versions[name] = NSNumber(value: version)
      versions = versions.filter { runs[$0.key] != nil }
      defaults.set(versions, forKey: StorageKeys.shortcutVersions)
    }
  }

  // MARK: - Shared Storage Helpers

  private static func sharedDefaults() -> UserDefaults {
    return UserDefaults(suiteName: StorageKeys.appGroupId) ?? UserDefaults.standard
  }

  private static func readDeviceToken() -> String? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: StorageKeys.keychainService,
      kSecAttrAccount as String: StorageKeys.keychainAccount,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess,
          let data = item as? Data,
          let token = String(data: data, encoding: .utf8),
          !token.isEmpty
    else {
      return nil
    }
    return token
  }

  private static func deleteDeviceToken() {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: StorageKeys.keychainService,
      kSecAttrAccount as String: StorageKeys.keychainAccount,
    ]
    SecItemDelete(query as CFDictionary)
  }

  /// The first entry of `results` in a signals answer (`contracts/capture-intake.ts`).
  private static func firstResult(from data: Data) -> [String: Any]? {
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let results = json["results"] as? [[String: Any]]
    else {
      return nil
    }
    return results.first
  }

  private static func parseErrorCode(from data: Data) -> String? {
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let error = json["error"] as? String,
          !error.isEmpty
    else {
      return nil
    }
    return error
  }
}

/// What the shortcut tells the person, in the app's language. Written as `docs/guides/writing-app-messages.md` says:
/// what happened, then what happens next.
struct CaptureWords {
  let english: Bool

  var empty: String { english ? "The message is empty; there is nothing to record." : "الرسالة فاضية، مفيش حاجة تتسجل." }
  var couldNotPrepare: String { english ? "We couldn't prepare the message right now." : "ماقدرناش نجهّز الرسالة دلوقتي." }
  var notConnected: String {
    english ? "We kept the message. Open SmartSpend and turn on bank messages, and it will be recorded."
      : "حفظنا الرسالة. افتح SmartSpend وشغّل رسايل البنك، وهتتسجل."
  }
  var revoked: String {
    english ? "This phone's connection ended. Open SmartSpend and turn on bank messages again; we kept the message."
      : "اتصال الموبايل ده انتهى. افتح SmartSpend وشغّل رسايل البنك تاني، والرسالة محفوظة."
  }
  var updateRequired: String { english ? "Update SmartSpend to record bank messages. We kept this one." : "حدّث SmartSpend عشان رسايل البنك تتسجل. الرسالة دي محفوظة." }
  var heldForLater: String { english ? "We kept the message, and it will be sent once the service is back." : "حفظنا الرسالة، وهتتبعت أول ما الخدمة ترجع." }
  var retryLater: String { english ? "We kept the message and will send it again on our own." : "حفظنا الرسالة وهنبعتها تاني لوحدنا." }
  var offline: String { english ? "No internet now. We kept the message, and it goes out when you're back online." : "مفيش إنترنت دلوقتي. حفظنا الرسالة، وهتتبعت أول ما النت يرجع." }
  var recorded: String { english ? "Recorded in SmartSpend." : "اتسجلت في SmartSpend." }
  var review: String { english ? "Needs your answer: open SmartSpend to confirm it." : "محتاجة رأيك: افتح SmartSpend وأكّدها." }
  var held: String { english ? "Past this month's limit: we kept it, and it is recorded if you upgrade." : "عدّيت حد الشهر: حفظناها، وهتتسجل لو رقّيت باقتك." }
  var reading: String { english ? "Received. You'll find it in SmartSpend in a few minutes." : "وصلت. هتلاقيها في SmartSpend خلال دقايق." }
  var failed: String { english ? "We couldn't read this message. Add it yourself in SmartSpend." : "ماقدرناش نقرا الرسالة دي. سجّلها بنفسك من SmartSpend." }

  var personalSender: String {
    english ? "This came from a person's number or name, so it was not sent. If it is a bank, save it in English letters."
      : "الرسالة دي من رقم أو اسم شخص، فمابعتناهاش. لو ده بنك، احفظ اسمه عندك بحروف إنجليزي."
  }
  var refusedSender: String {
    english ? "You said this sender is not a bank, so its message was not sent. You can change that on the bank messages page."
      : "إنت قلت إن المرسل ده مش بنك، فمابعتناش رسالته. تقدر تغيّر ده من صفحة رسايل البنك."
  }
  func askSenderTitle(_ name: String) -> String { english ? "Is “\(name)” a bank or wallet?" : "«\(name)» بنك أو محفظة؟" }
  var askSenderBody: String {
    english ? "We kept its message on your phone. Open bank messages in SmartSpend and say, and it will be recorded."
      : "رسالته محفوظة على موبايلك. افتح رسايل البنك في SmartSpend وقول، وهتتسجل."
  }

  func delayed(_ reason: String?) -> String {
    switch reason {
    case "server_upgrade":
      return english ? "Received. SmartSpend is updating; it is recorded on its own when that's done." : "وصلت. SmartSpend بيتحدّث، وهتتسجل لوحدها أول ما يخلص."
    case "paused":
      return english ? "Received. Reading bank messages is paused; it is recorded on its own when it's back." : "وصلت. قراية رسايل البنك واقفة دلوقتي، وهتتسجل لوحدها لما ترجع."
    case "over_budget":
      return english ? "Received. Message reading reached its limit for now; it is recorded on its own later." : "وصلت. قراية الرسايل وصلت حدها دلوقتي، وهتتسجل لوحدها بعدين."
    default:
      return reading
    }
  }

  func nothing(_ reason: String?) -> String {
    switch reason {
    case "same_message": return english ? "This message was already sent." : "الرسالة دي اتبعتت قبل كده."
    case "otp": return english ? "That's a code, not a payment. Nothing recorded." : "دي رسالة كود، مش عملية. مفيش حاجة اتسجلت."
    case "declined": return english ? "The bank declined this payment, so nothing is recorded." : "البنك رفض العملية دي، فمش هنسجلها."
    case "on_hold": return english ? "The payment is still on hold at the bank." : "العملية لسه معلّقة عند البنك."
    default: return english ? "We found no payment in this message." : "مالقيناش في الرسالة دي عملية فلوس."
    }
  }
}

@available(iOS 16.0, *)
struct SmartSpendShortcutsProvider: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: RecordBankMessageIntent(),
      phrases: [
        "سجّل رسالة بنك في \(.applicationName)",
        "Record bank message in \(.applicationName)",
      ],
      shortTitle: "تسجيل رسالة بنك",
      systemImageName: "creditcard.and.123"
    )
  }
}
#endif
