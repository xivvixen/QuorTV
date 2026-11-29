package org.moontechlab.selene

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.StatFs
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
  override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
    super.configureFlutterEngine(flutterEngine)
    MethodChannel(
      flutterEngine.dartExecutor.binaryMessenger,
      "org.moontechlab.selene/device_env"
    ).setMethodCallHandler { call, result ->
      when (call.method) {
        "getNetworkType" -> result.success(queryNetworkType())
        "getAvailableStorageBytes" -> result.success(queryAvailableStorageBytes())
        "getTotalStorageBytes" -> result.success(queryTotalStorageBytes())
        "startDownloadForeground" -> {
            val title = call.argument<String>("title") ?: "离线下载"
            val detail = call.argument<String>("detail") ?: ""
            DownloadForegroundService.start(this, title, detail)
            result.success(true)
        }
        "stopDownloadForeground" -> {
            DownloadForegroundService.stop(this)
            result.success(true)
        }
        else -> result.notImplemented()
      }
    }
  }

  private fun queryNetworkType(): String {
    return try {
      val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        ?: return "unknown"
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val network = cm.activeNetwork ?: return "none"
        val caps = cm.getNetworkCapabilities(network) ?: return "none"
        when {
          caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
          caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
          caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
          else -> "unknown"
        }
      } else {
        @Suppress("DEPRECATION")
        val info = cm.activeNetworkInfo ?: return "none"
        @Suppress("DEPRECATION")
        if (!info.isConnected) return "none"
        @Suppress("DEPRECATION")
        when (info.type) {
          ConnectivityManager.TYPE_WIFI -> "wifi"
          ConnectivityManager.TYPE_ETHERNET -> "ethernet"
          ConnectivityManager.TYPE_MOBILE -> "cellular"
          else -> "unknown"
        }
      }
    } catch (_: Exception) {
      "unknown"
    }
  }

  private fun queryAvailableStorageBytes(): Long {
    return try {
      val stat = StatFs(filesDir.absolutePath)
      stat.availableBytes
    } catch (_: Exception) {
      -1L
    }
  }

  private fun queryTotalStorageBytes(): Long {
    return try {
      val stat = StatFs(filesDir.absolutePath)
      stat.totalBytes
    } catch (_: Exception) {
      -1L
    }
  }
}
