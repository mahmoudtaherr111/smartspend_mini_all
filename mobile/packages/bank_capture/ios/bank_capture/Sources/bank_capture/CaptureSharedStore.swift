import Foundation

/// Bank messages waiting on this iPhone: the queue the Shortcut (`RecordBankMessageIntent` in the Runner) fills when it
/// cannot send, which `BankCapturePlugin` sends when the app becomes active, and the one message handed to the app
/// while capture is not connected (`SmartSpendShareBridge` in the Runner).
///
/// Both hold a message's raw text, so they live in files, never in `UserDefaults`: the files sit in a folder excluded
/// from iCloud and computer backups, are readable only after the first unlock (a Shortcut automation runs while the
/// phone is locked), and are emptied as soon as the server has taken the messages or the app has read the hand-off.
/// Earlier builds kept both in the App Group's `UserDefaults`, which iOS backs up; they are moved out on first use.
public enum CaptureSharedStore {
  static let appGroupId = "group.com.smartspend.app"
  /// The keys earlier builds used in `UserDefaults` (App Group and standard).
  static let legacyQueueKey = "smartspend.capture.pendingSignals"
  static let legacyHandoffKey = "pendingSharedText"
  /// What the queue keeps at most; the oldest go first.
  public static let maxQueued = 100

  private static let lock = NSLock()

  /// Whether a sender is a person: a phone number, an e-mail address or a name in Arabic letters. Such a message never
  /// leaves the phone and is not kept. The rule of `SenderGate.isPerson` (Kotlin) and the server's `isPersonalSender`.
  public static func isPerson(_ sender: String) -> Bool {
    if sender.contains("@") { return true }
    let letters = sender.unicodeScalars.filter { $0.properties.isAlphabetic }
    if letters.contains(where: { (0x0600...0x06FF).contains($0.value) }) { return true }
    let digits = sender.unicodeScalars.filter { $0.properties.numericType == .decimal }
    return letters.isEmpty && digits.count >= 8
  }

  // MARK: - The queue

  /// The messages waiting to be sent, oldest first.
  public static func queued() -> [[String: Any]] {
    lock.lock()
    defer { lock.unlock() }
    return readQueue()
  }

  /// Adds one message to the queue.
  public static func enqueue(_ signal: [String: Any]) {
    lock.lock()
    defer { lock.unlock() }
    var queue = readQueue()
    queue.append(signal)
    if queue.count > maxQueued {
      queue = Array(queue.suffix(maxQueued))
    }
    writeQueue(queue)
  }

  /// Takes the sent messages out of the queue as it is now (the Shortcut may have added to it while a batch was on its
  /// way) and returns what is left.
  @discardableResult
  public static func remove(ids: Set<String>) -> [[String: Any]] {
    lock.lock()
    defer { lock.unlock() }
    let left = readQueue().filter { signal in
      guard let id = signal["id"] as? String else { return true }
      return !ids.contains(id)
    }
    writeQueue(left)
    return left
  }

  /// Empties the queue: the account changed or capture was disconnected.
  public static func clearQueue() {
    lock.lock()
    defer { lock.unlock() }
    writeQueue([])
  }

  // MARK: - The hand-off to the app

  /// Keeps one text for the app to read when it opens; a newer text replaces it.
  public static func storeHandoff(_ text: String) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, let url = fileURL(named: "handoff.txt") else { return }
    lock.lock()
    defer { lock.unlock() }
    removeLegacyHandoff()
    write(Data(trimmed.utf8), to: url)
  }

  /// Reads the hand-off once and deletes it.
  public static func takeHandoff() -> String? {
    lock.lock()
    defer { lock.unlock() }
    var found: String?
    if let url = fileURL(named: "handoff.txt"),
       let data = try? Data(contentsOf: url),
       let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
       !text.isEmpty
    {
      found = text
    }
    if let url = fileURL(named: "handoff.txt") {
      try? FileManager.default.removeItem(at: url)
    }
    for defaults in legacyDefaults() {
      if found == nil,
         let text = defaults.string(forKey: legacyHandoffKey)?.trimmingCharacters(in: .whitespacesAndNewlines),
         !text.isEmpty
      {
        found = text
      }
      defaults.removeObject(forKey: legacyHandoffKey)
    }
    return found
  }

  /// Deletes the hand-off unread: the account that left owns it.
  public static func clearHandoff() {
    lock.lock()
    defer { lock.unlock() }
    if let url = fileURL(named: "handoff.txt") {
      try? FileManager.default.removeItem(at: url)
    }
    removeLegacyHandoff()
  }

  // MARK: - Files

  private static func readQueue() -> [[String: Any]] {
    var queue: [[String: Any]] = []
    if let url = fileURL(named: "queue.json"),
       let data = try? Data(contentsOf: url),
       let parsed = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
    {
      queue = parsed
    }
    // Moves a queue an earlier build left in UserDefaults into the file, once.
    var moved = false
    for defaults in legacyDefaults() {
      if let data = defaults.data(forKey: legacyQueueKey) {
        if let parsed = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
          queue = parsed + queue
        }
        defaults.removeObject(forKey: legacyQueueKey)
        moved = true
      }
    }
    if moved {
      if queue.count > maxQueued {
        queue = Array(queue.suffix(maxQueued))
      }
      writeQueue(queue)
    }
    return queue
  }

  private static func writeQueue(_ queue: [[String: Any]]) {
    guard let url = fileURL(named: "queue.json") else { return }
    if queue.isEmpty {
      try? FileManager.default.removeItem(at: url)
      return
    }
    if let data = try? JSONSerialization.data(withJSONObject: queue) {
      write(data, to: url)
    }
  }

  private static func write(_ data: Data, to url: URL) {
    do {
      try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      // An atomic write makes a new file; the folder's exclusion already covers it, and this marks the file too.
      var file = url
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? file.setResourceValues(values)
    } catch {
      // Nothing to do: the message is lost on this phone only, and the next one is written again.
    }
  }

  /// A file in the capture folder, which is created on first use and excluded from backups.
  private static func fileURL(named name: String) -> URL? {
    let manager = FileManager.default
    let base =
      manager.containerURL(forSecurityApplicationGroupIdentifier: appGroupId)?
      .appendingPathComponent("Library/Application Support", isDirectory: true)
      ?? manager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    guard let base else { return nil }
    var folder = base.appendingPathComponent("SmartSpendCapture", isDirectory: true)
    if !manager.fileExists(atPath: folder.path) {
      do {
        try manager.createDirectory(
          at: folder,
          withIntermediateDirectories: true,
          attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
      } catch {
        return nil
      }
    }
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? folder.setResourceValues(values)
    return folder.appendingPathComponent(name, isDirectory: false)
  }

  private static func legacyDefaults() -> [UserDefaults] {
    var all = [UserDefaults.standard]
    if let group = UserDefaults(suiteName: appGroupId) {
      all.insert(group, at: 0)
    }
    return all
  }

  private static func removeLegacyHandoff() {
    for defaults in legacyDefaults() {
      defaults.removeObject(forKey: legacyHandoffKey)
    }
  }
}
