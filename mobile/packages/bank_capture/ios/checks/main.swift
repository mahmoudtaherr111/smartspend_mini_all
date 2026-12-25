// The iPhone's rules for who may leave the phone and what waits on it, run on a Mac without a phone (mobile.yml):
//   swiftc ../bank_capture/Sources/bank_capture/CaptureRules.swift main.swift -o rules && ./rules <phone-senders.json>
import Foundation

var failures = 0
func check(_ right: Bool, _ what: String) {
  if !right {
    failures += 1
    print("FAILED: \(what)")
  }
}

let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let fixture = try JSONSerialization.jsonObject(with: data) as! [String: Any]
let gate = SenderGate(
  known: fixture["known"] as! [String], picked: fixture["picked"] as! [String], refused: fixture["refused"] as! [String]
)
let cases = fixture["cases"] as! [[String: String]]
check(!cases.isEmpty, "the shared cases are there")
for item in cases {
  let sender = item["sender"]!
  check(gate.judge(sender).rawValue == item["verdict"]!, "'\(sender)' is \(gate.judge(sender)), not \(item["verdict"]!)")
}

let now = Date()
let format = ISO8601DateFormatter()
func message(_ sender: String, daysAgo: Double) -> [String: Any] {
  ["id": UUID().uuidString, "sender": sender, "postedAt": format.string(from: now.addingTimeInterval(-daysAgo * 86_400))]
}

let month = (0..<150).map { message("CIB", daysAgo: 29 - Double($0) * 0.1) }
check(CaptureQueueRules.fresh(month, now: now).count == 150, "a month without a connection keeps every message")
check(CaptureQueueRules.fresh([message("CIB", daysAgo: 31)] + month, now: now).count == 150, "one the server would refuse as too old goes")

var held: [[String: Any]] = [message("Other", daysAgo: 9)]
for _ in 0..<305 { held = CaptureQueueRules.holding(message("Ahmed", daysAgo: 1), in: held) }
check(held.count == 301, "a sender nobody answered about has room for 300, and takes nobody else's")

let settled = CaptureQueueRules.settle(
  [message("CIB", daysAgo: 1), message("Ahmed", daysAgo: 1), message("ShopOffers", daysAgo: 1)], gate: gate
)
check(settled.send.count == 1 && settled.ask.count == 1, "a known bank goes, a stranger waits, a refused one is deleted")

print(failures == 0 ? "The iPhone's capture rules hold (\(cases.count) senders)." : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
