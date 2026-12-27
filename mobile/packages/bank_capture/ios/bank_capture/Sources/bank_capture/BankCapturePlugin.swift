import Flutter
import Foundation
import Security
import UIKit
import UserNotifications

/// Answers the Dart side of bank_capture (`pigeons/bank_capture_api.dart`) on iOS.
///
/// iOS gives no app access to SMS or to other apps' notifications. Messages arrive through a
/// Shortcuts automation running `RecordBankMessageIntent` (decisions 0022 and 0028).
/// This plugin stores the device capture token in the Keychain (readable after first unlock,
/// device-only), non-secret metadata in the shared App Group (`group.com.smartspend.app`), and the messages waiting
/// to be sent in `CaptureSharedStore`, out of every backup, so the App Intent and the main app stay in sync.
public class BankCapturePlugin: NSObject, FlutterPlugin, BankCaptureHostApi {
  private enum StorageKeys {
    static let appGroupId = "group.com.smartspend.app"
    static let keychainService = "com.smartspend.bank_capture"
    static let keychainAccount = "device_token"
    static let baseUrl = "smartspend.capture.baseUrl"
    static let ownerKey = "smartspend.capture.ownerKey"
    static let language = "smartspend.capture.language"
    static let lastCaptureAt = "smartspend.capture.lastCaptureAt"
    static let lastUploadAt = "smartspend.capture.lastUploadAt"
    static let lastError = "smartspend.capture.lastError"
    static let shortcutRuns = "smartspend.capture.shortcutRuns"
    static let shortcutVersions = "smartspend.capture.shortcutVersions"
  }

  private let uploadQueue = DispatchQueue(label: "com.smartspend.bank_capture.ios.upload")
  private var isUploading = false
  private var becameActiveObserver: NSObjectProtocol?

  public static func register(with registrar: FlutterPluginRegistrar) {
    let instance = BankCapturePlugin()
    BankCaptureHostApiSetup.setUp(
      binaryMessenger: registrar.messenger(),
      api: instance
    )
    // Nothing runs in the background on iOS: what the App Intent queued goes out when the app becomes active.
    instance.becameActiveObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didBecomeActiveNotification,
      object: nil,
      queue: nil
    ) { [weak instance] _ in
      try? instance?.sendNow()
    }
  }

  func getStatus() throws -> CaptureStatus {
    let defaults = sharedDefaults()
    let hasToken = readDeviceToken() != nil
    let baseUrl = defaults.string(forKey: StorageKeys.baseUrl)?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let connected = hasToken && !baseUrl.isEmpty
    let pending = CaptureSharedStore.queued()
    let lastCaptureAt = readOptionalInt64(defaults: defaults, key: StorageKeys.lastCaptureAt)
    let lastUploadAt = readOptionalInt64(defaults: defaults, key: StorageKeys.lastUploadAt)
    let lastError = defaults.string(forKey: StorageKeys.lastError)

    // The automation lives in the Shortcuts app, which tells no other app whether it exists,
    // so access remains `.unknown` while `connected` reflects whether the device token is stored.
    return CaptureStatus(
      method: .shortcutsAutomation,
      access: .unknown,
      connected: connected,
      ownerKey: defaults.string(forKey: StorageKeys.ownerKey),
      notificationsAllowed: true,
      waiting: Int64(pending.count),
      lastCaptureAt: lastCaptureAt,
      lastUploadAt: lastUploadAt,
      lastError: lastError,
      smsSupported: false,
      smsAccess: .notGranted,
      shortcutRuns: Self.intMap(defaults.dictionary(forKey: StorageKeys.shortcutRuns)),
      shortcutVersions: Self.intMap(defaults.dictionary(forKey: StorageKeys.shortcutVersions)),
      iosMajorVersion: Int64(ProcessInfo.processInfo.operatingSystemVersion.majorVersion),
      newSenders: CaptureSharedStore.heldSenders().map { CaptureSender(name: $0.name, messages: Int64($0.messages)) },
      pickedSenders: CaptureSenders.picked.sorted(),
      refusedSenders: CaptureSenders.refused.sorted()
    )
  }

  /// What the App Intent wrote ([word: number]), as the Dart side reads it.
  private static func intMap(_ value: [String: Any]?) -> [String: Int64]? {
    guard let value else { return nil }
    var map: [String: Int64] = [:]
    for (key, item) in value {
      if let number = item as? NSNumber { map[key] = number.int64Value }
    }
    return map
  }

  func openAccessSettings() throws {
    DispatchQueue.main.async {
      if let shortcutsUrl = URL(string: "shortcuts://"),
         UIApplication.shared.canOpenURL(shortcutsUrl)
      {
        UIApplication.shared.open(shortcutsUrl, options: [:], completionHandler: nil)
      } else if let shortcutsUrl = URL(string: "shortcuts://") {
        UIApplication.shared.open(shortcutsUrl, options: [:], completionHandler: nil)
      } else if let settingsUrl = URL(string: UIApplication.openSettingsURLString) {
        UIApplication.shared.open(settingsUrl, options: [:], completionHandler: nil)
      }
    }
  }

  func connect(setup: CaptureSetup) throws {
    let trimmedToken = setup.deviceToken.trimmingCharacters(in: .whitespacesAndNewlines)
    let trimmedBaseUrl = setup.baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedToken.isEmpty, !trimmedBaseUrl.isEmpty else {
      throw PigeonError(
        code: "invalid-setup",
        message: "Capture setup requires non-empty baseUrl and deviceToken",
        details: nil
      )
    }

    let defaults = sharedDefaults()
    let previousOwner = defaults.string(forKey: StorageKeys.ownerKey)
    if let previousOwner, previousOwner != setup.ownerKey {
      // Account switched: drop signals queued for the previous account (decision 0028).
      CaptureSharedStore.clearQueue()
      CaptureSenders.clear()
      defaults.removeObject(forKey: StorageKeys.lastCaptureAt)
      defaults.removeObject(forKey: StorageKeys.lastUploadAt)
    }

    try writeDeviceToken(trimmedToken)
    defaults.set(trimmedBaseUrl, forKey: StorageKeys.baseUrl)
    defaults.set(setup.ownerKey, forKey: StorageKeys.ownerKey)
    defaults.set(setup.language == "en" ? "en" : "ar", forKey: StorageKeys.language)
    defaults.removeObject(forKey: StorageKeys.lastError)
  }

  func disconnect() throws {
    deleteDeviceToken()
    let defaults = sharedDefaults()
    defaults.removeObject(forKey: StorageKeys.baseUrl)
    defaults.removeObject(forKey: StorageKeys.ownerKey)
    CaptureSharedStore.clearQueue()
    CaptureSenders.clear()
    defaults.removeObject(forKey: StorageKeys.lastCaptureAt)
    defaults.removeObject(forKey: StorageKeys.lastUploadAt)
    defaults.removeObject(forKey: StorageKeys.lastError)
    // The automations stay in the Shortcuts app, but what they proved belonged to this connection.
    defaults.removeObject(forKey: StorageKeys.shortcutRuns)
    defaults.removeObject(forKey: StorageKeys.shortcutVersions)
    // A message the App Intent kept for the app belongs to the account that is leaving (signing out calls this).
    CaptureSharedStore.clearHandoff()
  }

  func setLanguage(language: String) throws {
    sharedDefaults().set(language == "en" ? "en" : "ar", forKey: StorageKeys.language)
  }

  func updateBaseUrl(baseUrl: String) throws {
    let defaults = sharedDefaults()
    let trimmed = baseUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    // Only a connected phone follows the app to its server (a test server's new host); the shortcut reads it per run.
    guard readDeviceToken() != nil, !trimmed.isEmpty,
          let current = defaults.string(forKey: StorageKeys.baseUrl), !current.isEmpty, current != trimmed
    else { return }
    defaults.set(trimmed, forKey: StorageKeys.baseUrl)
  }

  /// The person's word on a sender the phone does not know: what it holds of that sender goes now, or is deleted.
  func decideSender(name: String, send: Bool) throws {
    CaptureSenders.decide(name: name, send: send)
    if CaptureSharedStore.settleHeld(CaptureSenders.gate()) > 0 { try sendNow() }
  }

  // Android only: iOS puts no app to sleep that way.
  func openBatterySettings() throws {}
  func openAutostartSettings() throws {}

  func sendNow() throws {
    uploadQueue.async { [weak self] in
      self?.flushPendingSignals()
    }
    // A bank the catalog learned since: what it wrote meanwhile goes now.
    guard let token = readDeviceToken(),
          let baseUrl = sharedDefaults().string(forKey: StorageKeys.baseUrl), !baseUrl.isEmpty
    else { return }
    Task { [weak self] in
      await CaptureSenders.refreshIfDue(baseUrl: baseUrl, token: token)
      guard CaptureSharedStore.settleHeld(CaptureSenders.gate()) > 0, let self else { return }
      self.uploadQueue.async { self.flushPendingSignals() }
    }
  }

  func requestNotificationPermission() async throws -> Bool {
    return await withCheckedContinuation { continuation in
      UNUserNotificationCenter.current().requestAuthorization(
        options: [.alert, .badge, .sound]
      ) { granted, _ in
        continuation.resume(returning: granted)
      }
    }
  }

  // iOS gives no app access to SMS: Shortcuts automations are the way in (decision 0028).
  func requestSmsPermission() async throws -> Bool { false }

  func importSmsInbox(days: Int64, max: Int64) throws -> Int64 { 0 }

  // MARK: - Pending Queue Flush

  /// Sends the waiting messages, oldest first, batch after batch. After a batch the server refuses as a whole they go
  /// one by one, so the only one ever dropped is the one it refuses alone.
  private func flushPendingSignals(batchMax: Int = 20) {
    guard !isUploading else { return }
    let defaults = sharedDefaults()
    let pending = CaptureSharedStore.queued()
    guard !pending.isEmpty else { return }

    guard let token = readDeviceToken(),
          let baseUrl = defaults.string(forKey: StorageKeys.baseUrl)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
          !baseUrl.isEmpty,
          let endpoint = URL(
            string: baseUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
              + "/api/capture/v1/signals"
          )
    else {
      return
    }

    isUploading = true
    let batch = Array(pending.prefix(batchMax))
    let lang = defaults.string(forKey: StorageKeys.language) == "en" ? "en" : "ar"

    let payload: [String: Any] = [
      "signals": batch,
      "lang": lang,
    ]
    guard let bodyData = try? JSONSerialization.data(withJSONObject: payload) else {
      isUploading = false
      return
    }

    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.timeoutInterval = 15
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
    let sentIds = Set(batch.compactMap { $0["id"] as? String })

    let task = URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
      guard let self = self else { return }
      self.uploadQueue.async {
        defer { self.isUploading = false }
        let defaults = self.sharedDefaults()

        if error != nil {
          defaults.set("offline", forKey: StorageKeys.lastError)
          return
        }

        let statusCode = (response as? HTTPURLResponse)?.statusCode ?? 0
        if (200...299).contains(statusCode) {
          // Only what the answer names was taken; an answer that names none was not the server's.
          let answered = Self.answeredIds(from: data).intersection(sentIds)
          guard !answered.isEmpty else {
            defaults.set("offline", forKey: StorageKeys.lastError)
            return
          }
          let left = CaptureSharedStore.remove(ids: answered)
          defaults.set(Int64(Date().timeIntervalSince1970 * 1000), forKey: StorageKeys.lastUploadAt)
          defaults.removeObject(forKey: StorageKeys.lastError)
          if !left.isEmpty {
            self.uploadQueue.async { [weak self] in
              self?.flushPendingSignals(batchMax: batchMax)
            }
          }
          return
        }

        // A long queue passes the server's batches a minute: the rest goes when it says, while the app is open.
        if statusCode == 429,
           let wait = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Retry-After").flatMap({ Int($0) }),
           (0...60).contains(wait)
        {
          self.uploadQueue.asyncAfter(deadline: .now() + .seconds(max(wait, 1))) { [weak self] in
            self?.flushPendingSignals(batchMax: batchMax)
          }
          return
        }

        if statusCode == 401 {
          self.deleteDeviceToken()
          defaults.set("device_revoked", forKey: StorageKeys.lastError)
          return
        }

        if statusCode == 426 {
          defaults.set("update_required", forKey: StorageKeys.lastError)
          return
        }

        if statusCode == 400 || statusCode == 413 {
          // Refused on its own, a message would be sent forever: it is dropped, as Android does.
          defaults.set("invalid_request", forKey: StorageKeys.lastError)
          guard !sentIds.isEmpty else { return }
          if sentIds.count == 1 { CaptureSharedStore.remove(ids: sentIds) }
          self.uploadQueue.async { [weak self] in
            self?.flushPendingSignals(batchMax: 1)
          }
          return
        }

        let errorCode = Self.parseErrorCode(from: data)
        defaults.set(errorCode ?? "offline", forKey: StorageKeys.lastError)
      }
    }
    task.resume()
  }

  // MARK: - Keychain & Shared Defaults Helpers

  private func sharedDefaults() -> UserDefaults {
    return UserDefaults(suiteName: StorageKeys.appGroupId) ?? UserDefaults.standard
  }

  private func readOptionalInt64(defaults: UserDefaults, key: String) -> Int64? {
    guard defaults.object(forKey: key) != nil else { return nil }
    let value = (defaults.object(forKey: key) as? NSNumber)?.int64Value
    return (value ?? 0) > 0 ? value : nil
  }

  private func writeDeviceToken(_ token: String) throws {
    deleteDeviceToken()
    let addQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: StorageKeys.keychainService,
      kSecAttrAccount as String: StorageKeys.keychainAccount,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      kSecValueData as String: Data(token.utf8),
    ]
    let status = SecItemAdd(addQuery as CFDictionary, nil)
    guard status == errSecSuccess else {
      throw PigeonError(
        code: "keychain-error",
        message: "Failed to persist capture device token (\(status))",
        details: nil
      )
    }
  }

  private func readDeviceToken() -> String? {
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

  private func deleteDeviceToken() {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: StorageKeys.keychainService,
      kSecAttrAccount as String: StorageKeys.keychainAccount,
    ]
    SecItemDelete(query as CFDictionary)
  }

  /// The ids a signals answer gives a result for (`contracts/capture-intake.ts`).
  private static func answeredIds(from data: Data?) -> Set<String> {
    guard let data,
          let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let results = json["results"] as? [[String: Any]]
    else {
      return []
    }
    return Set(results.compactMap { $0["id"] as? String })
  }

  private static func parseErrorCode(from data: Data?) -> String? {
    guard let data,
          let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let code = json["error"] as? String,
          !code.isEmpty
    else {
      return nil
    }
    return code
  }
}
