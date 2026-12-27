import Foundation

/// The senders this iPhone knows: the names the server's `/config` lists, those the person picked and those they
/// refused, in the App Group so the Shortcut and the app judge a message alike (`SenderGate`). Names only, never a
/// message.
public enum CaptureSenders {
  private static let knownKey = "smartspend.capture.knownSenders"
  private static let knownAtKey = "smartspend.capture.knownSendersAt"
  private static let pickedKey = "smartspend.capture.pickedSenders"
  private static let refusedKey = "smartspend.capture.refusedSenders"
  private static let askedKey = "smartspend.capture.askedSenders"
  private static let refreshAfter: TimeInterval = 6 * 3600
  private static let askAgainAfter: TimeInterval = 7 * 24 * 3600

  private static var defaults: UserDefaults {
    UserDefaults(suiteName: CaptureSharedStore.appGroupId) ?? UserDefaults.standard
  }

  public static var picked: [String] { defaults.stringArray(forKey: pickedKey) ?? [] }
  public static var refused: [String] { defaults.stringArray(forKey: refusedKey) ?? [] }

  public static func gate() -> SenderGate {
    SenderGate(known: defaults.stringArray(forKey: knownKey) ?? [], picked: picked, refused: refused)
  }

  /// Reads the listed names again when they are older than six hours. True when new ones came.
  @discardableResult
  public static func refreshIfDue(baseUrl: String, token: String) async -> Bool {
    let now = Date().timeIntervalSince1970
    let readAt = defaults.double(forKey: knownAtKey)
    guard readAt == 0 || now - readAt > refreshAfter,
          let url = URL(string: baseUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api/capture/v1/config")
    else { return false }
    var request = URLRequest(url: url)
    request.timeoutInterval = 8
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue(token, forHTTPHeaderField: "X-Capture-Device")
    guard let (data, response) = try? await URLSession.shared.data(for: request),
          (response as? HTTPURLResponse)?.statusCode == 200,
          let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let sources = json["sources"] as? [[String: Any]]
    else { return false }
    let names = sources.flatMap { $0["senderNames"] as? [String] ?? [] }
    guard !names.isEmpty else { return false }
    defaults.set(names, forKey: knownKey)
    defaults.set(now, forKey: knownAtKey)
    return true
  }

  /// The person's word on a sender: a bank, or not.
  public static func decide(name: String, send: Bool) {
    let key = SenderGate.key(name)
    let others = { (names: [String]) in names.filter { SenderGate.key($0) != key } }
    defaults.set(others(picked) + (send ? [name] : []), forKey: pickedKey)
    defaults.set(others(refused) + (send ? [] : [name]), forKey: refusedKey)
    var asked = defaults.dictionary(forKey: askedKey) ?? [:]
    asked.removeValue(forKey: key)
    defaults.set(asked, forKey: askedKey)
  }

  /// Whether to ask about this sender in a notification now, noting that it was: at its first message, and a week later
  /// while the person has not said.
  public static func takeQuestion(_ name: String) -> Bool {
    let key = SenderGate.key(name)
    let now = Date().timeIntervalSince1970
    var asked = defaults.dictionary(forKey: askedKey) ?? [:]
    if let last = asked[key] as? Double, now - last < askAgainAfter { return false }
    asked[key] = now
    defaults.set(asked, forKey: askedKey)
    return true
  }

  /// Another account, or capture turned off: nothing of what was said here stays.
  public static func clear() {
    for key in [knownKey, knownAtKey, pickedKey, refusedKey, askedKey] { defaults.removeObject(forKey: key) }
  }
}
