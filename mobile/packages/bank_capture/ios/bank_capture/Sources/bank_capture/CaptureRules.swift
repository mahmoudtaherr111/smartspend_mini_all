import Foundation

/// What the iPhone does with a message because of who sent it.
public enum SenderVerdict: String {
  /// A bank or wallet the catalog lists, or a sender the person picked.
  case send
  /// Nobody the phone knows, and not plainly a person: kept on the phone until the person says.
  case ask
  /// A person, or a sender the person said no to: not kept at all.
  case drop
}

/// Who may leave the phone, by the rules of `SenderGate.kt` on Android and the server's `sourceForSender` and
/// `isPersonalSender`: compared with no case, spaces, signs or invisible direction marks. An iPhone passes a saved
/// contact by its name, so a name in Latin letters is a bank only when the catalog knows it or the person says so.
///
/// Foundation only: `ios/checks/main.swift` runs the cases of `contracts/capture-fixtures/phone-senders.json`.
public struct SenderGate {
  private let known: Set<String>
  private let picked: Set<String>
  private let refused: Set<String>

  public init(known: [String], picked: [String], refused: [String]) {
    self.known = Set(known.map { SenderGate.key($0) }.filter { $0.count >= 2 })
    self.picked = Set(picked.map { SenderGate.key($0) })
    self.refused = Set(refused.map { SenderGate.key($0) })
  }

  public func judge(_ sender: String) -> SenderVerdict {
    let key = SenderGate.key(sender)
    if key.isEmpty || SenderGate.isPerson(sender) || refused.contains(key) { return .drop }
    return known.contains(key) || picked.contains(key) ? .send : .ask
  }

  /// The name as a person reads it: ASCII digits, without the direction marks an Arabic phone wraps it in.
  public static func clean(_ sender: String) -> String {
    var shown = String.UnicodeScalarView()
    for scalar in sender.unicodeScalars where scalar.properties.generalCategory != .format {
      switch scalar.value {
      case 0x0660...0x0669: shown.append(Unicode.Scalar(UInt8(scalar.value - 0x0660 + 48)))
      case 0x06F0...0x06F9: shown.append(Unicode.Scalar(UInt8(scalar.value - 0x06F0 + 48)))
      default: shown.append(scalar)
      }
    }
    return String(shown).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  /// What two spellings of one sender share ("VF-Cash", "vf cash").
  public static func key(_ sender: String) -> String {
    var kept = String.UnicodeScalarView()
    for scalar in clean(sender).lowercased().unicodeScalars where isLetter(scalar) || isDigit(scalar) {
      kept.append(scalar)
    }
    return String(kept)
  }

  /// A phone number, an e-mail address or a name in Arabic letters.
  public static func isPerson(_ sender: String) -> Bool {
    let shown = clean(sender)
    if shown.contains("@") { return true }
    let letters = shown.unicodeScalars.filter { isLetter($0) }
    if letters.contains(where: { (0x0600...0x06FF).contains($0.value) }) { return true }
    return letters.isEmpty && shown.unicodeScalars.filter { isDigit($0) }.count >= 8
  }

  private static func isLetter(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.properties.generalCategory {
    case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: return true
    default: return false
    }
  }

  private static func isDigit(_ scalar: Unicode.Scalar) -> Bool {
    scalar.properties.generalCategory == .decimalNumber
  }
}

/// What the lists of waiting messages keep. A message goes when the server takes it, or when it is too old for the
/// server to take.
enum CaptureQueueRules {
  /// The server refuses a message older than this (`CAPTURE_SIGNAL_MAX_AGE_DAYS`).
  static let maxAge: TimeInterval = 30 * 24 * 3600
  /// Room for ten messages a day from a sender the person has not answered about.
  static let heldPerSender = 300

  static func fresh(_ signals: [[String: Any]], now: Date) -> [[String: Any]] {
    let format = ISO8601DateFormatter()
    return signals.filter { signal in
      guard let text = signal["postedAt"] as? String, let postedAt = format.date(from: text) else { return true }
      return now.timeIntervalSince(postedAt) < maxAge
    }
  }

  static func senderKey(_ signal: [String: Any]) -> String {
    SenderGate.key(signal["sender"] as? String ?? "")
  }

  /// `held` with one more message, the oldest of its sender leaving when that sender has too many.
  static func holding(_ signal: [String: Any], in held: [[String: Any]]) -> [[String: Any]] {
    var all = held + [signal]
    let key = senderKey(signal)
    if all.filter({ senderKey($0) == key }).count > heldPerSender,
       let oldest = all.firstIndex(where: { senderKey($0) == key })
    {
      all.remove(at: oldest)
    }
    return all
  }

  /// Held messages by what `gate` says of their sender now: those to send, and those still waiting for the person.
  static func settle(_ held: [[String: Any]], gate: SenderGate) -> (send: [[String: Any]], ask: [[String: Any]]) {
    var send: [[String: Any]] = []
    var ask: [[String: Any]] = []
    for signal in held {
      switch gate.judge(signal["sender"] as? String ?? "") {
      case .send: send.append(signal)
      case .ask: ask.append(signal)
      case .drop: break
      }
    }
    return (send, ask)
  }
}
