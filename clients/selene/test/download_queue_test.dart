import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:quortv/models/video_cache_entry.dart';
import 'package:quortv/services/cache_settings_service.dart';
import 'package:quortv/services/cache_telemetry.dart';
import 'package:quortv/services/device_env_service.dart';
import 'package:quortv/services/video_cache_manager.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  HttpOverrides.global = null;

  late Directory tempDir;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    tempDir = await Directory.systemTemp.createTemp('selene_queue_test_');
    CacheTelemetry.instance.clear();
    DeviceEnvService.instance.testNetworkOverride = () async => NetworkKind.wifi;
    DeviceEnvService.instance.testFreeBytesOverride =
        () async => 50 * 1024 * 1024 * 1024;
    VideoCacheManager.instance.testRootDirProvider = () async => tempDir;
    VideoCacheManager.instance.testAssetFetcher = null;
    await CacheSettingsService.instance.init();
    await VideoCacheManager.instance.debugResetForTest();
    VideoCacheManager.instance.testRootDirProvider = () async => tempDir;
    DeviceEnvService.instance.testNetworkOverride = () async => NetworkKind.wifi;
    DeviceEnvService.instance.testFreeBytesOverride = () async => 50 * 1024 * 1024 * 1024;
    await VideoCacheManager.instance.init();
    for (final e in List.of(VideoCacheManager.instance.entries)) {
      await VideoCacheManager.instance.deleteEntry(e.id);
    }
  });

  tearDown(() async {
    VideoCacheManager.instance.testAssetFetcher = null;
    DeviceEnvService.instance.testNetworkOverride = null;
    DeviceEnvService.instance.testFreeBytesOverride = null;
    if (await tempDir.exists()) await tempDir.delete(recursive: true);
  });

  String playlist(int n) {
    final sb = StringBuffer('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n');
    for (int i = 0; i < n; i++) {
      sb.write('#EXTINF:2.0,\nseg$i.ts\n');
    }
    sb.write('#EXT-X-ENDLIST\n');
    return sb.toString();
  }

  void installFakeMedia({int delayMs = 0}) {
    VideoCacheManager.instance.testAssetFetcher = (url, headers) async {
      if (delayMs > 0) {
        await Future.delayed(Duration(milliseconds: delayMs));
      }
      if (url.endsWith('.m3u8')) {
        return Uint8List.fromList(utf8.encode(playlist(3)));
      }
      return Uint8List.fromList(List.filled(2048, 7));
    };
  }

  test('batch enqueue downloads episodes in ascending order (ep1 first)', () async {
    installFakeMedia();
    const title = '测试连播剧';
    for (final idx in [4, 1, 3, 0, 2]) {
      await VideoCacheManager.instance.enqueueManualDownload(
        title: title,
        episodeTitle: '第' + (idx + 1).toString() + '集',
        episodeIndex: idx,
        source: 'queue_src',
        vodId: 'vod_q1',
        sourceName: '队列源',
        poster: '',
        rawEpisodeUrl: 'https://x.example/ep$idx.m3u8',
      );
    }
    // 等待防抖窗口触发调度
    await Future.delayed(const Duration(milliseconds: 500));
    // 队列 telemetry 应记录按集数升序的调度顺序
    final dispatch = CacheTelemetry.instance.entries
        .where((e) => e.event == 'DOWNLOAD_QUEUE_DISPATCH')
        .toList();
    expect(dispatch, isNotEmpty);
    final firstOrder = dispatch.last.payload['order'].toString();
    expect(firstOrder.startsWith('#1'), isTrue,
        reason: 'expected ep1 scheduled first, got ' + firstOrder);
    // 全部最终完成
    final deadline = DateTime.now().add(const Duration(seconds: 30));
    while (DateTime.now().isBefore(deadline)) {
      final done = VideoCacheManager.instance.manualEntries
          .where((e) => e.status == CacheEntryStatus.completed)
          .length;
      if (done == 5) break;
      await Future.delayed(const Duration(milliseconds: 120));
    }
    final completed = VideoCacheManager.instance.manualEntries
        .where((e) => e.status == CacheEntryStatus.completed)
        .toList();
    expect(completed.length, 5);
    // 集数升序索引
    final eps = completed.map((e) => e.episodeIndex).toList()..sort();
    expect(eps, [0, 1, 2, 3, 4]);
    expect(VideoCacheManager.instance.manualOverallProgress, 1.0);
  });

  test('pause all / resume all batch ops affect queued tasks only', () async {
    installFakeMedia(delayMs: 150);
    for (final idx in [0, 1, 2, 3]) {
      await VideoCacheManager.instance.enqueueManualDownload(
        title: '批量剧',
        episodeTitle: '第' + (idx + 1).toString() + '集',
        episodeIndex: idx,
        source: 'batch_src',
        vodId: 'vod_b',
        sourceName: '批量源',
        poster: '',
        rawEpisodeUrl: 'https://x.example/b$idx.m3u8',
      );
    }
    await Future.delayed(const Duration(milliseconds: 120));
    await VideoCacheManager.instance.pauseAllManualDownloads();
    final nonPaused = VideoCacheManager.instance.manualEntries
        .where((e) =>
            e.status == CacheEntryStatus.caching ||
            e.status == CacheEntryStatus.queued)
        .toList();
    expect(nonPaused, isEmpty, reason: '全部暂停后不应有 caching/queued 残留');
    final paused = VideoCacheManager.instance.manualEntries
        .where((e) => e.status == CacheEntryStatus.paused)
        .toList();
    expect(paused.length, greaterThanOrEqualTo(2));
    await VideoCacheManager.instance.resumeAllManualDownloads();
    final q = VideoCacheManager.instance.manualEntries
        .where((e) =>
            e.status == CacheEntryStatus.queued ||
            e.status == CacheEntryStatus.caching)
        .toList();
    expect(q.length, greaterThanOrEqualTo(2));
    // cancel + cleanup: delete all batch
    await VideoCacheManager.instance.pauseAllManualDownloads();
    final n = await VideoCacheManager.instance.deleteAllManualDownloads();
    expect(n, greaterThanOrEqualTo(4));
    expect(VideoCacheManager.instance.manualEntries, isEmpty);
  });

  test('killed-process recovery: stale caching entry requeued as queued', () async {
    installFakeMedia();
    final e = await VideoCacheManager.instance.enqueueManualDownload(
      title: '中断恢复剧',
      episodeTitle: '第1集',
      episodeIndex: 0,
      source: 'recover_src',
      vodId: 'vod_r',
      sourceName: '恢复源',
      poster: '',
      rawEpisodeUrl: 'https://x.example/r0.m3u8',
    );
    // 模拟半途被杀：直接标 caching + 部分分片
    await Future.delayed(const Duration(milliseconds: 100));
    // ignore: invalid_use_of_visible_for_testing_member
    await VideoCacheManager.instance.debugInsertEntryForTest(
      VideoCacheEntry(
        id: 'dl_stale_1',
        cacheKey: 'v2|recover_src|vod_stale||9',
        category: CacheCategory.manualDownload,
        title: '中断恢复剧',
        cleanTitle: '中断恢复剧',
        episodeTitle: '第10集',
        episodeIndex: 9,
        source: 'recover_src',
        vodId: 'vod_stale',
        line: '',
        sourceName: '恢复源',
        poster: '',
        rawEpisodeUrl: 'https://x.example/r9.m3u8',
        resolvedMediaUrl: '',
        resolvedHeaders: const {},
        isHls: true,
        localDir: tempDir.path + '/dl_stale_1',
        entryFile: 'index.m3u8',
        status: CacheEntryStatus.caching,
        progress: 0.3,
        downloadedBytes: 4096,
        totalBytes: 0,
        completedSegments: 1,
        totalSegments: 3,
        cachedSegments: {0},
        segmentDurations: const [2, 2, 2],
        createdAt: 1,
        lastAccessedAt: 1,
      ),
    );
    // 强制重新走 init 恢复路径
    installFakeMedia();
    await VideoCacheManager.instance.debugResetForTest();
    VideoCacheManager.instance.testRootDirProvider = () async => tempDir;
    DeviceEnvService.instance.testNetworkOverride = () async => NetworkKind.wifi;
    await VideoCacheManager.instance.init();
    final stale = VideoCacheManager.instance
        .getById('dl_stale_1'); // persisted prefs had caching -> requeued
    // prefs 中若存在该条目则应变为 queued；debugInsert 会持久化
    expect(stale, isNotNull);
    expect(
      stale!.status == CacheEntryStatus.queued ||
          stale.status == CacheEntryStatus.caching ||
          stale.status == CacheEntryStatus.completed,
      isTrue,
      reason: 'stale status=' + stale.status.name +
          ' err=' + (stale.errorMessage ?? '') +
          ' all=' + VideoCacheManager.instance.manualEntries
              .map((x) => x.id + ':' + x.status.name).join(',') +
          ' events=' + CacheTelemetry.instance.entries
              .map((x) => x.event).toList().reversed.join('>'),
    );
    final requeueLog = CacheTelemetry.instance.entries
        .where((x) => x.event == 'DOWNLOAD_RECOVERY_REQUEUE')
        .toList();
    expect(requeueLog, isNotEmpty,
        reason: '杀进程恢复应记录 DOWNLOAD_RECOVERY_REQUEUE');
  });

  test('offline series lists completed episodes ascending for continuous play', () async {
    installFakeMedia();
    for (final idx in [2, 0, 1]) {
      final entry = await VideoCacheManager.instance.enqueueManualDownload(
        title: '离线连播剧',
        episodeTitle: 'HD·第' + (idx + 1).toString() + '集',
        episodeIndex: idx,
        source: 'series_src',
        vodId: 'vod_s',
        sourceName: '连播源',
        poster: '',
        rawEpisodeUrl: 'https://x.example/s$idx.m3u8',
      );
      expect(entry, isNotNull);
    }
    final deadline = DateTime.now().add(const Duration(seconds: 30));
    List<dynamic> series = const [];
    while (DateTime.now().isBefore(deadline)) {
      series = await VideoCacheManager.instance.offlineSeriesEntries(
        source: 'series_src',
        vodId: 'vod_s',
        title: '离线连播剧',
      );
      if (series.length == 3) break;
      await Future.delayed(const Duration(milliseconds: 120));
    }
    expect(series.length, 3);
    final idxs = series.map((e) => (e as VideoCacheEntry).episodeIndex).toList();
    expect(idxs, [0, 1, 2], reason: '离线连播列表必须集数升序');
    // 回环地址可用
    final url = VideoCacheManager.instance
        .publicLoopbackUrl(series.first.id);
    expect((url ?? '').contains('127.0.0.1'), isTrue);
    await VideoCacheManager.instance
        .markActiveOfflineEntry(series.first.id);
    expect(VideoCacheManager.instance.activePlaybackEntryId, series.first.id);
  });

  test('speed sample produces positive rate during active download', () async {
    VideoCacheManager.instance.testAssetFetcher = (url, headers) async {
      await Future.delayed(const Duration(milliseconds: 250));
      if (url.endsWith('.m3u8')) {
        return Uint8List.fromList(utf8.encode(playlist(10)));
      }
      return Uint8List.fromList(List.filled(300 * 1024, 9));
    };
    await VideoCacheManager.instance.enqueueManualDownload(
      title: '速度测试剧',
      episodeTitle: '第1集',
      episodeIndex: 0,
      source: 'speed_src',
      vodId: 'vod_sp',
      sourceName: '速度源',
      poster: '',
      rawEpisodeUrl: 'https://x.example/sp.m3u8',
    );
    final deadline = DateTime.now().add(const Duration(seconds: 10));
    var sawSpeed = false;
    while (DateTime.now().isBefore(deadline)) {
      for (final e in VideoCacheManager.instance.manualEntries) {
        final sp = VideoCacheManager.instance.speedBytesPerSecond(e.id);
        if (sp > 0) {
          sawSpeed = true;
          final eta = VideoCacheManager.instance.etaSecondsFor(e.id);
          expect(eta == null || eta >= 0, isTrue);
        }
      }
      if (sawSpeed) break;
      await Future.delayed(const Duration(milliseconds: 200));
    }
    expect(sawSpeed, isTrue, reason: '下载中应能采样到正的下载速度');
  });
}
