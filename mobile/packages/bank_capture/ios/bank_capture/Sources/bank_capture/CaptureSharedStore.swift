import Foundation

/// Bank messages waiting on this iPhone: the queue the Shortcut (`RecordBankMessageIntent` in the Runner) fills when it
/// cannot send, which `BankCapturePlugin` sends when the app becomes active, and the one message handed to the app
/// while capture is not connected (`SmartSpendShareBridge` in the Runner).
///
/// Beside the queue, the messages of a sender the phone does not know are held until the person says whether it is a bank
/// (`SenderGate`); nothing reads that list to send it. Messages stay until they are taken or are 30 days old, the age past
/// which the server takes none.
///
/// All hold a message's raw text, so they live in files, never in `UserDefaults`: the files sit in a folder excluded
/// from iCloud and computer backups, are readable only after the first unlock (a Shortcut automation runs while the
/// phone is locked), and are emptied as soon as the server has taken the messages or the app has read the hand-off.
/// Earlier builds kept the queue and the hand-off in the App Group's `UserDefaults`, which iOS backs up; they are moved out on first use.
public enum CaptureSharedStore {
  static let appGroupId = "group.com.smartspend.app"
  /// The keys earlier builds used in `UserDefaults` (App Group and standard).
  static let legacyQueueKey = "smartspend.capture.pendingSignals"
  static let legacyHandoffKey = "pendingSharedText"
  private static let queueFile = "queue.json"
  private static let heldFile = "held.json"

  private static let lock = NSLock()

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
    writeQueue(readQueue() + [signal])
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

  /// Empties the queue and what is held: the account changed or capture was disconnected.
  public static func clearQueue() {
    lock.lock()
    defer { lock.unlock() }
    writeQueue([])
    writeSignals([], to: heldFile)
  }

  // MARK: - Held for the person's word

  /// Keeps a message of a sender the phone does not know. It is not sent before the person picks that sender.
  public static func hold(_ signal: [String: Any]) {
    lock.lock()
    defer { lock.unlock() }
    writeSignals(CaptureQueueRules.holding(signal, in: readSignals(heldFile)), to: heldFile)
  }

  /// The senders whose messages wait, the latest first, with how many wait.
  static func heldSenders() -> [(name: String, messages: Int)] {
    lock.lock()
    defer { lock.unlock() }
    var found: [(name: String, messages: Int)] = []
    for signal in readSignals(heldFile).reversed() {
      let name = SenderGate.clean(signal["sender"] as? String ?? "")
      if let index = found.firstIndex(where: { SenderGate.key($0.name) == SenderGate.key(name) }) {
        found[index].messages += 1
      } else {
        found.append((name: name, messages: 1))
      }
    }
    return found
  }

  /// Moves the held messages `gate` now lets go into the queue and deletes those it drops. Returns how many go.
  static func settleHeld(_ gate: SenderGate) -> Int {
    lock.lock()
    defer { lock.unlock() }
    let held = readSignals(heldFile)
    guard !held.isEmpty else { return 0 }
    let settled = CaptureQueueRules.settle(held, gate: gate)
    // The queue first: stopped between the two writes, a message is sent twice under one id, never lost.
    if !settled.send.isEmpty { writeQueue(readQueue() + settled.send) }
    if settled.ask.count != held.count { writeSignals(settled.ask, to: heldFile) }
    return settled.send.count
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
    var queue = readSignals(queueFile)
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
    if moved { writeQueue(queue) }
    return queue
  }

  private static func writeQueue(_ queue: [[String: Any]]) {
    writeSignals(queue, to: queueFile)
  }

  /// A list of messages, without those too old for the server to take.
  private static func readSignals(_ name: String) -> [[String: Any]] {
    guard let url = fileURL(named: name),
          let data = try? Data(contentsOf: url),
          let parsed = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
    else { return [] }
    return CaptureQueueRules.fresh(parsed, now: Date())
  }

  private static func writeSignals(_ signals: [[String: Any]], to name: String) {
    guard let url = fileURL(named: name) else { return }
    if signals.isEmpty {
      try? FileManager.default.removeItem(at: url)
      return
    }
    if let data = try? JSONSerialization.data(withJSONObject: signals) {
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
