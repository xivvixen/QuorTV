import 'dart:async';
import 'package:flutter/foundation.dart';
import 'video_cache_manager.dart';

enum PreloadStatus {
  idle,
  preloading,
  ready,
  failed,
}

class PreloadedEpisodeResult {
  final String playUrl;
  final Map<String, String> headers;
  final bool isFromCache;

  const PreloadedEpisodeResult({
    required this.playUrl,
    required this.headers,
    this.isFromCache = true,
  });
}

/// 下一集自动预加载门面：直接写入统一 [VideoCacheManager] 索引并受自动清理保护
class NextEpisodePreloader {
  NextEpisodePreloader._();
  static final NextEpisodePreloader instance = NextEpisodePreloader._();

  final ValueNotifier<PreloadStatus> statusNotifier =
      ValueNotifier<PreloadStatus>(PreloadStatus.idle);
  final ValueNotifier<String?> readyCacheKeyNotifier =
      ValueNotifier<String?>(null);

  String _inFlightKey = '';

  bool isReady(String cacheKey) =>
      readyCacheKeyNotifier.value == cacheKey &&
      statusNotifier.value == PreloadStatus.ready;

  Future<void> preloadEpisode({
    required String cacheKey,
    required String rawEpisodeUrl,
    String title = '',
    String episodeTitle = '',
    int episodeIndex = 0,
    String source = '',
    String vodId = '',
    String line = '',
    String sourceName = '',
    String poster = '',
  }) async {
    if (rawEpisodeUrl.isEmpty || rawEpisodeUrl == 'tvbox:lazy') return;
    if (isReady(cacheKey)) return;
    if (_inFlightKey == cacheKey) return;
    _inFlightKey = cacheKey;
    statusNotifier.value = PreloadStatus.preloading;

    try {
      final ok = await VideoCacheManager.instance.preloadNextEpisode(
        title: title,
        episodeTitle: episodeTitle,
        episodeIndex: episodeIndex,
        source: source,
        vodId: vodId,
        line: line,
        sourceName: sourceName,
        poster: poster,
        rawEpisodeUrl: rawEpisodeUrl,
      );
      if (ok) {
        readyCacheKeyNotifier.value = cacheKey;
        statusNotifier.value = PreloadStatus.ready;
      } else {
        statusNotifier.value = PreloadStatus.failed;
      }
    } catch (_) {
      statusNotifier.value = PreloadStatus.failed;
    } finally {
      if (_inFlightKey == cacheKey) _inFlightKey = '';
    }
  }
}
