import 'dart:convert';
import 'package:flutter/foundation.dart';

class CacheLogEntry {
  final int timestampMs;
  final String event;
  final String level;
  final Map<String, dynamic> payload;

  const CacheLogEntry({
    required this.timestampMs,
    required this.event,
    required this.level,
    required this.payload,
  });

  String formatLine() {
    final dt = DateTime.fromMillisecondsSinceEpoch(timestampMs);
    final hh = dt.hour.toString().padLeft(2, '0');
    final mm = dt.minute.toString().padLeft(2, '0');
    final ss = dt.second.toString().padLeft(2, '0');
    return '[$hh:$mm:$ss][$level] $event ${jsonEncode(payload)}';
  }
}

/// 统一缓存、离线播放与自动清理的结构化日志与埋点缓冲区
class CacheTelemetry extends ChangeNotifier {
  CacheTelemetry._();
  static final CacheTelemetry instance = CacheTelemetry._();

  static const int _maxEntries = 300;
  final List<CacheLogEntry> _entries = [];

  List<CacheLogEntry> get entries => List.unmodifiable(_entries);

  void clear() {
    _entries.clear();
    notifyListeners();
  }

  void record(
    String event, {
    String level = 'INFO',
    Map<String, dynamic> payload = const {},
  }) {
    final entry = CacheLogEntry(
      timestampMs: DateTime.now().millisecondsSinceEpoch,
      event: event,
      level: level,
      payload: Map<String, dynamic>.from(payload),
    );
    _entries.insert(0, entry);
    if (_entries.length > _maxEntries) {
      _entries.removeRange(_maxEntries, _entries.length);
    }
    debugPrint('[SeleneCache] $event $level ${jsonEncode(entry.payload)}');
    notifyListeners();
  }

  void logCacheLookup({
    required String scene,
    required String cacheKey,
    required String title,
    required int episodeIndex,
    required String hitTier,
    required bool hit,
    String? entryId,
    String? category,
    String? status,
  }) {
    record(
      'CACHE_LOOKUP',
      payload: {
        'scene': scene,
        'cacheKey': cacheKey,
        'title': title,
        'ep': episodeIndex,
        'hit': hit,
        'hitTier': hitTier,
        if (entryId != null) 'entryId': entryId,
        if (category != null) 'category': category,
        if (status != null) 'status': status,
      },
    );
  }

  void logPlaySourceSelected({
    required String title,
    required int episodeIndex,
    required String cacheKey,
    required String sourceType,
    required bool isLocalCache,
    required String playbackUrl,
    String? entryId,
    String? localFilePath,
    int cachedSegments = 0,
    int totalSegments = 0,
  }) {
    record(
      'PLAY_SOURCE_SELECTED',
      payload: {
        'title': title,
        'ep': episodeIndex,
        'cacheKey': cacheKey,
        'sourceType': sourceType,
        'isLocalCache': isLocalCache,
        'playbackUrl': playbackUrl,
        if (entryId != null) 'entryId': entryId,
        if (localFilePath != null && localFilePath.isNotEmpty)
          'localFilePath': localFilePath,
        'cachedSegments': cachedSegments,
        'totalSegments': totalSegments,
      },
    );
  }

  void logSegmentServed({
    required String entryId,
    required String asset,
    required String hit,
    int bytes = 0,
    int? segIndex,
  }) {
    record(
      'SEGMENT_SERVED',
      payload: {
        'entryId': entryId,
        'asset': asset,
        'hit': hit,
        'bytes': bytes,
        if (segIndex != null) 'segIndex': segIndex,
      },
    );
  }

  void logSeekCacheEvent({
    required String entryId,
    required int targetSegment,
    required bool hitLocal,
    required int positionSec,
  }) {
    record(
      'SEEK_CACHE_EVENT',
      payload: {
        'entryId': entryId,
        'targetSegment': targetSegment,
        'hitLocal': hitLocal,
        'positionSec': positionSec,
      },
    );
  }

  void logOfflinePlayError({
    required String cacheKey,
    required String filePath,
    required int fileSizeBytes,
    required String status,
    required String reason,
    String? playerErrorCode,
    String? playerErrorMessage,
    int? missingSegments,
  }) {
    record(
      'OFFLINE_PLAY_ERROR',
      level: 'ERROR',
      payload: {
        'cacheKey': cacheKey,
        'filePath': filePath,
        'fileSizeBytes': fileSizeBytes,
        'status': status,
        'reason': reason,
        if (playerErrorCode != null) 'playerErrorCode': playerErrorCode,
        if (playerErrorMessage != null)
          'playerErrorMessage': playerErrorMessage,
        if (missingSegments != null) 'missingSegments': missingSegments,
      },
    );
  }

  void logAutoCleanupRun({
    required String trigger,
    required int deletedCount,
    required int freedBytes,
    required int manualUntouchedCount,
    required List<String> protectedKeys,
  }) {
    record(
      'AUTO_CLEANUP_RUN',
      payload: {
        'trigger': trigger,
        'deletedCount': deletedCount,
        'freedBytes': freedBytes,
        'manualUntouchedCount': manualUntouchedCount,
        'protectedKeys': protectedKeys,
      },
    );
  }

  void logStorageWarning({
    required String reason,
    required int freeMb,
    required int minRequiredMb,
    required int autoCacheMb,
  }) {
    record(
      'STORAGE_LOW_WARNING',
      level: 'WARN',
      payload: {
        'reason': reason,
        'freeMb': freeMb,
        'minRequiredMb': minRequiredMb,
        'autoCacheMb': autoCacheMb,
      },
    );
  }

  void logNetworkPolicy({
    required String action,
    required String networkKind,
    required bool wifiOnly,
    String? title,
  }) {
    record(
      'NETWORK_POLICY_EVENT',
      level: 'WARN',
      payload: {
        'action': action,
        'networkKind': networkKind,
        'wifiOnly': wifiOnly,
        if (title != null) 'title': title,
      },
    );
  }
}
