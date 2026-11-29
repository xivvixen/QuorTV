import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

enum NetworkKind {
  wifi,
  ethernet,
  cellular,
  none,
  unknown,
}

/// 原生网络类型与剩余存储探测桥（支持单测注入覆盖）
class DeviceEnvService {
  DeviceEnvService._();
  static final DeviceEnvService instance = DeviceEnvService._();

  static const MethodChannel _channel =
      MethodChannel('org.moontechlab.selene/device_env');

  Future<NetworkKind> Function()? testNetworkOverride;
  Future<int> Function()? testFreeBytesOverride;
  Future<int> Function()? testTotalBytesOverride;

  Future<NetworkKind> getNetworkKind() async {
    if (testNetworkOverride != null) {
      return await testNetworkOverride!();
    }
    if (!Platform.isAndroid && !Platform.isIOS) {
      return NetworkKind.wifi;
    }
    try {
      final raw = await _channel.invokeMethod<String>('getNetworkType');
      switch ((raw ?? '').toLowerCase()) {
        case 'wifi':
          return NetworkKind.wifi;
        case 'ethernet':
          return NetworkKind.ethernet;
        case 'cellular':
          return NetworkKind.cellular;
        case 'none':
          return NetworkKind.none;
        default:
          return NetworkKind.unknown;
      }
    } catch (e) {
      debugPrint('[SeleneCache] DeviceEnv getNetworkType fallback: $e');
      return NetworkKind.unknown;
    }
  }

  Future<bool> isWifiOrEthernet() async {
    final kind = await getNetworkKind();
    return kind == NetworkKind.wifi || kind == NetworkKind.ethernet;
  }

  Future<bool> isCellular() async {
    return await getNetworkKind() == NetworkKind.cellular;
  }

  Future<bool> isOffline() async {
    return await getNetworkKind() == NetworkKind.none;
  }

  /// 返回可用空间（字节），不支持或失败返回 -1
  /// 后台/息屏下载保活：Android 前台服务，iOS 系统后台会话自管
  Future<void> startDownloadKeepAlive(String title, String detail) async {
    if (Platform.isIOS) {
      // iOS：申请系统允许的后台延续时间（有限窗口），到期后靠断点续传兜底
      try {
        await _channel.invokeMethod<bool>('beginDownloadBackgroundTask');
      } catch (_) {}
      return;
    }
    if (!Platform.isAndroid) return;
    try {
      await _channel.invokeMethod<bool>('startDownloadForeground', {
        'title': title,
        'detail': detail,
      });
    } catch (e) {
      debugPrint('[SeleneCache] startDownloadKeepAlive failed: $e');
    }
  }

  Future<void> stopDownloadKeepAlive() async {
    if (Platform.isIOS) {
      try {
        await _channel.invokeMethod<bool>('endDownloadBackgroundTask');
      } catch (_) {}
      return;
    }
    if (!Platform.isAndroid) return;
    try {
      await _channel.invokeMethod<bool>('stopDownloadForeground');
    } catch (_) {}
  }

  Future<int> getTotalStorageBytes() async {
    if (testTotalBytesOverride != null) {
      return await testTotalBytesOverride!();
    }
    if (!Platform.isAndroid && !Platform.isIOS) {
      return -1;
    }
    try {
      final val = await _channel.invokeMethod<num>('getTotalStorageBytes');
      return val?.toInt() ?? -1;
    } catch (e) {
      debugPrint('[SeleneCache] DeviceEnv getTotalStorageBytes failed: $e');
      return -1;
    }
  }

  Future<int> getAvailableStorageBytes() async {
    if (testFreeBytesOverride != null) {
      return await testFreeBytesOverride!();
    }
    if (!Platform.isAndroid && !Platform.isIOS) {
      return -1;
    }
    try {
      final val =
          await _channel.invokeMethod<num>('getAvailableStorageBytes');
      return val?.toInt() ?? -1;
    } catch (e) {
      debugPrint('[SeleneCache] DeviceEnv getAvailableStorageBytes failed: $e');
      return -1;
    }
  }
}
