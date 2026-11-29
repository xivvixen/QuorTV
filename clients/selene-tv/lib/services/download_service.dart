import 'package:flutter/foundation.dart';
import '../models/download_task.dart';
import '../models/video_cache_entry.dart';
import 'video_cache_manager.dart';

/// 离线下载管理门面：底层统一委托给 [VideoCacheManager]，
/// 保证索引、本地回环播放、断点续传与队列调度一致
class DownloadService extends ChangeNotifier {
  DownloadService._() {
    VideoCacheManager.instance.addListener(_forwardNotify);
  }
  static final DownloadService instance = DownloadService._();

  void _forwardNotify() {
    notifyListeners();
  }

  List<DownloadTask> get tasks {
    final list = VideoCacheManager.instance.manualEntries
        .map(_toDownloadTask)
        .toList();
    // 按剧集分组、集数升序展示（与下载执行顺序一致，第 1 集在最上方）
    list.sort((a, b) {
      final byVod = a.vodId.compareTo(b.vodId);
      if (byVod != 0) return byVod;
      return a.episodeIndex.compareTo(b.episodeIndex);
    });
    return list;
  }

  int get activeCount => VideoCacheManager.instance.manualEntries
      .where((e) =>
          e.status == CacheEntryStatus.caching ||
          e.status == CacheEntryStatus.queued)
      .length;

  int get completedCount => VideoCacheManager.instance.manualEntries
      .where((e) => e.status == CacheEntryStatus.completed)
      .length;

  // ===== 队列 / 批量 / 速度 门面 =====
  int get pendingCount => VideoCacheManager.instance.manualPendingCount;
  double get overallProgress => VideoCacheManager.instance.manualOverallProgress;
  int get aggregateSpeedBytesPerSec =>
      VideoCacheManager.instance.manualAggregateSpeedBytesPerSec;
  int? get aggregateEtaSeconds =>
      VideoCacheManager.instance.manualAggregateEtaSeconds;
  bool get queuePaused => VideoCacheManager.instance.manualQueuePaused;

  double speedOf(String id) =>
      VideoCacheManager.instance.speedBytesPerSecond(id);
  int? etaOf(String id) => VideoCacheManager.instance.etaSecondsFor(id);

  Future<void> pauseAll() =>
      VideoCacheManager.instance.pauseAllManualDownloads();
  Future<void> resumeAll() =>
      VideoCacheManager.instance.resumeAllManualDownloads();
  Future<int> deleteBatch(List<String> ids) =>
      VideoCacheManager.instance.deleteManualEntries(ids);
  Future<int> deleteAll() =>
      VideoCacheManager.instance.deleteAllManualDownloads();

  List<VideoCacheEntry> downloadedEpisodesOf({
    required String source,
    required String vodId,
    required String title,
  }) =>
      VideoCacheManager.instance.downloadedEpisodesOfSeries(
        source: source,
        vodId: vodId,
        title: title,
      );

  Future<void> init() async {
    await VideoCacheManager.instance.init();
  }

  DownloadTask? findTask(String source, String vodId, int episodeIndex) {
    for (final e in VideoCacheManager.instance.manualEntries) {
      if (e.source == source &&
          e.vodId == vodId &&
          e.episodeIndex == episodeIndex) {
        return _toDownloadTask(e);
      }
    }
    return null;
  }

  DownloadTask? getCompletedTask(String source, String vodId, int episodeIndex) {
    final t = findTask(source, vodId, episodeIndex);
    if (t != null &&
        (t.status == DownloadStatus.completed ||
            (t.totalSegments > 0 && t.completedSegments >= t.totalSegments)) &&
        t.localPath.isNotEmpty) {
      return t;
    }
    return null;
  }

  Future<DownloadTask> enqueueDownload({
    required String title,
    required String episodeTitle,
    required int episodeIndex,
    required String source,
    required String vodId,
    required String sourceName,
    required String poster,
    required String rawEpisodeUrl,
    String line = '',
  }) async {
    final entry = await VideoCacheManager.instance.enqueueManualDownload(
      title: title,
      episodeTitle: episodeTitle,
      episodeIndex: episodeIndex,
      source: source,
      vodId: vodId,
      sourceName: sourceName,
      poster: poster,
      rawEpisodeUrl: rawEpisodeUrl,
      line: line,
    );
    return _toDownloadTask(entry);
  }

  /// 批量入队：自动按集数升序提交，队列调度同样按集数执行
  Future<int> enqueueBatch({
    required String title,
    required String source,
    required String vodId,
    required String sourceName,
    required String poster,
    required List<String> episodes,
    required List<String> episodeTitles,
    required Set<int> indexes,
    String line = '',
  }) async {
    final sorted = indexes.toList()..sort();
    for (final idx in sorted) {
      if (idx < 0 || idx >= episodes.length) continue;
      final t = idx < episodeTitles.length && episodeTitles[idx].isNotEmpty
          ? episodeTitles[idx]
          : '第${idx + 1}集';
      await enqueueDownload(
        title: title,
        episodeTitle: t,
        episodeIndex: idx,
        source: source,
        vodId: vodId,
        sourceName: sourceName,
        poster: poster,
        rawEpisodeUrl: episodes[idx],
        line: line,
      );
    }
    return sorted.length;
  }

  Future<void> cancelTask(String id) =>
      VideoCacheManager.instance.cancelEntry(id);

  Future<void> retryTask(String id) =>
      VideoCacheManager.instance.resumeOrRetryEntry(id);

  Future<void> deleteTask(String id) =>
      VideoCacheManager.instance.deleteEntry(id);

  DownloadTask _toDownloadTask(VideoCacheEntry e) {
    DownloadStatus st;
    switch (e.status) {
      case CacheEntryStatus.completed:
        st = DownloadStatus.completed;
        break;
      case CacheEntryStatus.caching:
      case CacheEntryStatus.playable:
        st = DownloadStatus.downloading;
        break;
      case CacheEntryStatus.queued:
        st = DownloadStatus.queued;
        break;
      case CacheEntryStatus.paused:
        st = DownloadStatus.paused;
        break;
      case CacheEntryStatus.cancelled:
        st = DownloadStatus.cancelled;
        break;
      case CacheEntryStatus.failed:
        st = DownloadStatus.failed;
        break;
    }
    final mgr = VideoCacheManager.instance;
    return DownloadTask(
      id: e.id,
      title: e.title,
      episodeTitle: e.episodeTitle,
      episodeIndex: e.episodeIndex,
      source: e.source,
      vodId: e.vodId,
      sourceName: e.sourceName,
      poster: e.poster,
      rawEpisodeUrl: e.rawEpisodeUrl,
      localPath: e.localEntryPath,
      status: st,
      progress: e.progress,
      downloadedBytes: e.downloadedBytes,
      totalBytes: e.totalBytes,
      completedSegments: e.completedSegments,
      totalSegments: e.totalSegments,
      errorMessage: e.errorMessage,
      createdAt: e.createdAt,
      speedBytesPerSec: mgr.speedBytesPerSecond(e.id),
      etaSeconds: mgr.etaSecondsFor(e.id),
    );
  }
}
