import Flutter
import UIKit
import bank_capture
import UserNotifications

/// Shared handoff storage between the iOS Share Extension, `smartspend://share?text=...`
/// URLs, Shortcuts fallback, and Flutter's `SharedTextReceiver` (`com.smartspend.app/share`). The text can be a bank
/// message, so it waits in `CaptureSharedStore`, out of every backup, and is deleted once the app reads it.
enum SmartSpendShareBridge {
  static let channelName = "com.smartspend.app/share"

  static func storePendingText(_ rawText: String) {
    CaptureSharedStore.storeHandoff(rawText)
  }

  static func consumePendingText() -> String? {
    return CaptureSharedStore.takeHandoff()
  }

  /// Extracts shared text from `smartspend://share?text=...` deep links.
  @discardableResult
  static func handleIncomingUrl(_ url: URL) -> Bool {
    guard let scheme = url.scheme?.lowercased(), scheme == "smartspend" else {
      return false
    }
    let host = url.host?.lowercased() ?? ""
    let path = url.path.lowercased()
    guard host == "share" || path == "/share" else {
      return false
    }
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
          let queryItems = components.queryItems
    else {
      return false
    }
    let text = queryItems.first(where: { $0.name == "text" })?.value
      ?? queryItems.first(where: { $0.name == "message" })?.value
      ?? queryItems.first(where: { $0.name == "body" })?.value
    guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return false
    }
    storePendingText(text)
    return true
  }
}

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private var shareChannel: FlutterMethodChannel?
  private var notificationsChannel: FlutterMethodChannel?
  private var becameActiveObserver: NSObjectProtocol?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    if let url = launchOptions?[.url] as? URL {
      SmartSpendShareBridge.handleIncomingUrl(url)
    }
    // Every push sets the icon's badge to 1 (`api/notification-engine.ts`) and nothing else lowers it, so opening
    // the app clears it.
    becameActiveObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didBecomeActiveNotification,
      object: nil,
      queue: .main
    ) { _ in
      if #available(iOS 16.0, *) {
        UNUserNotificationCenter.current().setBadgeCount(0, withCompletionHandler: nil)
      } else {
        UIApplication.shared.applicationIconBadgeNumber = 0
      }
    }
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  override func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    if SmartSpendShareBridge.handleIncomingUrl(url) {
      return true
    }
    return super.application(app, open: url, options: options)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)

    if let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "SmartSpendShareChannel") {
      let channel = FlutterMethodChannel(
        name: SmartSpendShareBridge.channelName,
        binaryMessenger: registrar.messenger()
      )
      channel.setMethodCallHandler { call, result in
        switch call.method {
        case "getSharedText":
          result(SmartSpendShareBridge.consumePendingText())
        default:
          result(FlutterMethodNotImplemented)
        }
      }
      shareChannel = channel
    }

    if let registrar = engineBridge.pluginRegistry.registrar(forPlugin: "SmartSpendNotificationsChannel") {
      let channel = FlutterMethodChannel(
        name: "com.smartspend.app/notifications",
        binaryMessenger: registrar.messenger()
      )
      channel.setMethodCallHandler { call, result in
        switch call.method {
        case "openNotificationSettings":
          let urlString: String
          if #available(iOS 16.0, *) {
            urlString = UIApplication.openNotificationSettingsURLString
          } else {
            urlString = UIApplication.openSettingsURLString
          }
          guard let url = URL(string: urlString) else {
            result(false)
            return
          }
          UIApplication.shared.open(url, options: [:]) { ok in
            result(ok)
          }
        default:
          result(FlutterMethodNotImplemented)
        }
      }
      notificationsChannel = channel
    }
  }
}
