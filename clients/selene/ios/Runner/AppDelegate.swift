import Flutter
import UIKit
import AVFoundation
import Network

@main
@objc class AppDelegate: FlutterAppDelegate {
    var downloadBgTask: UIBackgroundTaskIdentifier = .invalid

  private var pathMonitor: NWPathMonitor?
  private var currentNetworkType: String = "unknown"

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    GeneratedPluginRegistrant.register(with: self)

    // 监听当前网络类型，供自动缓存 Wi-Fi / 移动网络策略判断
    let monitor = NWPathMonitor()
    monitor.pathUpdateHandler = { [weak self] path in
      if path.status != .satisfied {
        self?.currentNetworkType = "none"
      } else if path.usesInterfaceType(.wifi) {
        self?.currentNetworkType = "wifi"
      } else if path.usesInterfaceType(.wiredEthernet) {
        self?.currentNetworkType = "ethernet"
      } else if path.usesInterfaceType(.cellular) {
        self?.currentNetworkType = "cellular"
      } else {
        self?.currentNetworkType = "unknown"
      }
    }
    monitor.start(queue: DispatchQueue.global(qos: .utility))
    self.pathMonitor = monitor

    if let controller = window?.rootViewController as? FlutterViewController {
      let channel = FlutterMethodChannel(
        name: "org.moontechlab.selene/device_env",
        binaryMessenger: controller.binaryMessenger
      )
      channel.setMethodCallHandler { [weak self] call, result in
        switch call.method {
        case "getNetworkType":
          result(self?.currentNetworkType ?? "unknown")
        case "getAvailableStorageBytes":
          result(Self.queryAvailableStorageBytes())
        case "getTotalStorageBytes":
          result(Self.queryTotalStorageBytes())
        case "beginDownloadBackgroundTask":
          guard let strongSelf = self else {
            result(false)
            return
          }
          let task = UIApplication.shared.beginBackgroundTask(withName: "selene-download") { [weak strongSelf] in
            // 系统到期回收：断点续传兜底，不会损坏已有分片
            if let s = strongSelf, s.downloadBgTask != .invalid {
              UIApplication.shared.endBackgroundTask(s.downloadBgTask)
              s.downloadBgTask = .invalid
            }
          }
          strongSelf.downloadBgTask = task
          result(true)
        case "endDownloadBackgroundTask":
          if let strongSelf = self, strongSelf.downloadBgTask != .invalid {
            UIApplication.shared.endBackgroundTask(strongSelf.downloadBgTask)
            strongSelf.downloadBgTask = .invalid
          }
          result(true)
        default:
          result(FlutterMethodNotImplemented)
        }
      }
    }

    // 配置音频会话以支持后台播放和 PiP
    do {
      let audioSession = AVAudioSession.sharedInstance()
      try audioSession.setCategory(.playback, mode: .moviePlayback, options: [])
      try audioSession.setActive(true)
    } catch {
      print("Failed to set audio session category: \(error)")
    }

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  private static func queryTotalStorageBytes() -> Int64 {
    do {
      let url = URL(fileURLWithPath: NSHomeDirectory())
      let values = try url.resourceValues(forKeys: [.volumeTotalCapacityKey])
      if let total = values.volumeTotalCapacity {
        return Int64(total)
      }
    } catch {}
    return -1
  }

  private static func queryAvailableStorageBytes() -> Int64 {
    do {
      let url = URL(fileURLWithPath: NSHomeDirectory())
      let values = try url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey, .volumeAvailableCapacityKey])
      if let important = values.volumeAvailableCapacityForImportantUsage {
        return important
      }
      if let basic = values.volumeAvailableCapacity {
        return Int64(basic)
      }
    } catch {}
    return -1
  }
}
