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

Future<(int status, String body)> _httpGet(String url) async {
  final client = HttpClient();
  try {
    final req = await client.getUrl(Uri.parse(url));
    final resp = await req.close();
    final bytes = await resp.fold<List<int>>([], (a, b) => a..addAll(b));
    return (resp.statusCode, utf8.decode(bytes));
  } finally {
    client.close();
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  HttpOverrides.global = null;

  late Directory tempDir;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    tempDir = await Directory.systemTemp.createTemp('selene_cache_test_');
    CacheTelemetry.instance.clear();
    DeviceEnvService.instance.testNetworkOverride = () async => NetworkKind.wifi;
    DeviceEnvService.instance.testFreeBytesOverride =
        () async => 10 * 1024 * 1024 * 1024;
    VideoCacheManager.instance.testRootDirProvider = () async => tempDir;
    VideoCacheManager.instance.testAssetFetcher = null;
    await CacheSettingsService.instance.updateSettings(const CacheSettings());
    await VideoCacheManager.instance.init();
    for (final e in List.of(VideoCacheManager.instance.entries)) {
      await VideoCacheManager.instance.deleteEntry(e.id);
    }
  });

  tearDown(() async {
    VideoCacheManager.instance.testAssetFetcher = null;
    DeviceEnvService.instance.testNetworkOverride = null;
    DeviceEnvService.instance.testFreeBytesOverride = null;
    if (await tempDir.exists()) {
      await tempDir.delete(recursive: true);
    }
  });

  test('offline missing file fails cleanly and logs OFFLINE_PLAY_ERROR', () async {
    final fakePath = '${tempDir.path}/missing_ep/index.m3u8';
    final res = await VideoCacheManager.instance.resolveOfflinePlayback(
      localFilePath: fakePath,
    );
    expect(res.isOk, isFalse);
    expect(res.sourceType, 'error');
    final errLogs = CacheTelemetry.instance.entries
        .where((e) => e.event == 'OFFLINE_PLAY_ERROR')
        .toList();
    expect(errLogs, isNotEmpty);
    expect(errLogs.first.payload['filePath'], fakePath);
    expect(errLogs.first.payload['fileSizeBytes'], 0);
  });

  test('manual download serves loopback HLS and is hit by search lookup', () async {
    final fetchCounts = <String, int>{};
    VideoCacheManager.instance.testAssetFetcher = (url, headers) async {
      fetchCounts[url] = (fetchCounts[url] ?? 0) + 1;
      if (url.endsWith('/playlist.m3u8')) {
        return Uint8List.fromList(utf8.encode(
          '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nseg0.ts\n#EXTINF:4.0,\nseg1.ts\n#EXT-X-ENDLIST\n',
        ));
      }
      return Uint8List.fromList(utf8.encode('TS:$url'));
    };

    final task = await VideoCacheManager.instance.enqueueManualDownload(
      title: '狂飙神豪[1080P]',
      episodeTitle: '第1集',
      episodeIndex: 0,
      source: 'ffzy',
      vodId: 'vod123',
      sourceName: '非凡资源',
      poster: '',
      rawEpisodeUrl: 'https://cdn.example.com/a/playlist.m3u8',
      line: '高清线',
    );

    for (int i = 0; i < 120; i++) {
      final cur = VideoCacheManager.instance.getById(task.id);
      if (cur?.status == CacheEntryStatus.completed) break;
      await Future.delayed(const Duration(milliseconds: 50));
    }

    final completed = VideoCacheManager.instance.getById(task.id);
    expect(completed?.status, CacheEntryStatus.completed);
    expect(completed?.completedSegments, 2);

    // 1) Offline playback opens loopback URL
    final offline = await VideoCacheManager.instance.resolveOfflinePlayback(
      entryId: task.id,
    );
    expect(offline.isOk, isTrue);
    expect(offline.isLocalCache, isTrue);
    expect(offline.sourceType, 'manual_offline');
    expect(offline.playbackUrl, startsWith('http://127.0.0.1:'));

    final (code, m3u8Body) = await _httpGet(offline.playbackUrl);
    expect(code, 200);
    expect(m3u8Body, contains('seg_00000.ts'));
    expect(m3u8Body, contains('seg_00001.ts'));

    // 2) Search enters with another source/id -> cleaned title matches manual download
    CacheTelemetry.instance.clear();
    final searchTarget =
        await VideoCacheManager.instance.resolvePlaybackForEpisode(
      scene: 'search_entry',
      title: '狂飙神豪',
      episodeTitle: '第1集',
      episodeIndex: 0,
      source: 'other_src',
      vodId: 'vod999',
      line: '',
      sourceName: '备用源',
      poster: '',
      rawEpisodeUrl: 'https://cdn.example.com/b/playlist.m3u8',
    );
    expect(searchTarget.isOk, isTrue);
    expect(searchTarget.isLocalCache, isTrue);
    expect(searchTarget.hitTier, 'manual_title');
    expect(
      CacheTelemetry.instance.entries.any(
        (e) =>
            e.event == 'CACHE_LOOKUP' &&
            e.payload['hit'] == true &&
            e.payload['hitTier'] == 'manual_title',
      ),
      isTrue,
    );
  });

  test('stream-while-watching avoids duplicate fetches on cached seek and caches uncached seek once',
      () async {
    final fetchCounts = <String, int>{};
    VideoCacheManager.instance.testAssetFetcher = (url, headers) async {
      fetchCounts[url] = (fetchCounts[url] ?? 0) + 1;
      if (url.endsWith('/stream.m3u8')) {
        return Uint8List.fromList(utf8.encode(
          '#EXTM3U\n#EXT-X-TARGETDURATION:4\n'
          '#EXTINF:4.0,\ns0.ts\n#EXTINF:4.0,\ns1.ts\n'
          '#EXTINF:4.0,\ns2.ts\n#EXTINF:4.0,\ns3.ts\n'
          '#EXTINF:4.0,\ns4.ts\n#EXT-X-ENDLIST\n',
        ));
      }
      return Uint8List.fromList(utf8.encode('DATA:$url'));
    };

    // Cellular pauses background worker, allowing precise deterministic check on loopback serving
    DeviceEnvService.instance.testNetworkOverride =
        () async => NetworkKind.cellular;

    final target = await VideoCacheManager.instance.resolvePlaybackForEpisode(
      scene: 'player_episode_load',
      title: '测试剧集',
      episodeTitle: '第1集',
      episodeIndex: 0,
      source: 's1',
      vodId: 'v1',
      line: 'line1',
      sourceName: '源1',
      poster: '',
      rawEpisodeUrl: 'https://cdn.example.com/live/stream.m3u8',
    );
    expect(target.isOk, isTrue);
    expect(target.cellularAutoCachePaused, isTrue);
    expect(target.entryId, isNotNull);

    final baseUri = Uri.parse(target.playbackUrl);
    final seg0Url =
        '${baseUri.scheme}://${baseUri.host}:${baseUri.port}/media/${target.entryId}/seg_00000.ts';

    // First seek/read on seg0: remote fetch + write disk
    final (c1, b1) = await _httpGet(seg0Url);
    expect(c1, 200);
    expect(b1, 'DATA:https://cdn.example.com/live/s0.ts');
    expect(fetchCounts['https://cdn.example.com/live/s0.ts'], 1);

    // Second seek backward to seg0: MUST read local disk with zero duplicate network fetch
    final (c2, b2) = await _httpGet(seg0Url);
    expect(c2, 200);
    expect(b2, 'DATA:https://cdn.example.com/live/s0.ts');
    expect(fetchCounts['https://cdn.example.com/live/s0.ts'], 1);
    expect(
      CacheTelemetry.instance.entries.any(
        (e) =>
            e.event == 'SEGMENT_SERVED' &&
            e.payload['asset'] == 'seg_00000.ts' &&
            e.payload['hit'] == 'local_disk',
      ),
      isTrue,
    );
  });

  test('auto-cleanup deletes autoStreamCache only and preserves manualDownload',
      () async {
    VideoCacheManager.instance.testAssetFetcher = (url, headers) async {
      if (url.endsWith('.m3u8')) {
        return Uint8List.fromList(utf8.encode(
          '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\ns0.ts\n#EXT-X-ENDLIST\n',
        ));
      }
      return Uint8List.fromList(List<int>.filled(4096, 65));
    };

    final manual = await VideoCacheManager.instance.enqueueManualDownload(
      title: '手动珍藏片',
      episodeTitle: '第1集',
      episodeIndex: 0,
      source: 's1',
      vodId: 'm1',
      sourceName: '源1',
      poster: '',
      rawEpisodeUrl: 'https://cdn.example.com/m/ep1.m3u8',
    );
    for (int i = 0; i < 40; i++) {
      if (VideoCacheManager.instance.getById(manual.id)?.status ==
          CacheEntryStatus.completed) break;
      await Future.delayed(const Duration(milliseconds: 40));
    }

    final autoRes = await VideoCacheManager.instance.resolvePlaybackForEpisode(
      scene: 'player_episode_load',
      title: '临时缓存片',
      episodeTitle: '第2集',
      episodeIndex: 1,
      source: 's2',
      vodId: 'a2',
      line: '',
      sourceName: '源2',
      poster: '',
      rawEpisodeUrl: 'https://cdn.example.com/a/ep2.m3u8',
    );
    for (int i = 0; i < 40; i++) {
      if (VideoCacheManager.instance.getById(autoRes.entryId!)?.status ==
          CacheEntryStatus.completed) break;
      await Future.delayed(const Duration(milliseconds: 40));
    }

    await VideoCacheManager.instance.onPlaybackExited(autoRes.entryId);
    final cleanup = await VideoCacheManager.instance.runAutoCleanup(
      trigger: CleanupTrigger.onLowStorage,
      forceAllAuto: true,
    );

    expect(cleanup.deletedCount, greaterThanOrEqualTo(1));
    expect(VideoCacheManager.instance.getById(autoRes.entryId!), isNull);
    expect(VideoCacheManager.instance.getById(manual.id), isNotNull);
    expect(
      VideoCacheManager.instance.getById(manual.id)?.status,
      CacheEntryStatus.completed,
    );
  });
}
