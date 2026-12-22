import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../models/download_task.dart';
import '../models/video_cache_entry.dart';
import 'cache_settings_service.dart';
import 'cache_telemetry.dart';
import 'device_env_service.dart';
import 'tvbox_service.dart';
import 'user_data_service.dart';

class ResolvedPlaybackTarget {
  final String playbackUrl;
  final Map<String, String> headers;
  final bool isLocalCache;
  final String sourceType; // manual_offline / auto_stream_cache / online_with_stream_cache / online_direct / error
  final String hitTier;
  final String? entryId;
  final String cacheKey;
  final String? localFilePath;
  final CacheIntegrityReport? integrityReport;
  final bool cellularAutoCachePaused;
  final String? errorMessage;

  const ResolvedPlaybackTarget({
    required this.playbackUrl,
    this.headers = const {},
    required this.isLocalCache,
    required this.sourceType,
    required this.hitTier,
    this.entryId,
    required this.cacheKey,
    this.localFilePath,
    this.integrityReport,
    this.cellularAutoCachePaused = false,
    this.errorMessage,
  });

  bool get isOk => playbackUrl.isNotEmpty && errorMessage == null;
}

/// 统一缓存索引、离线校验、边看边缓存优先调度、回环 HTTP 流代理与自动清理引擎
class VideoCacheManager extends ChangeNotifier {
  VideoCacheManager._();
  static final VideoCacheManager instance = VideoCacheManager._();

  static const String _prefsKey = 'lunatv_unified_cache_v2';
  static const String _legacyDownloadPrefsKey = 'lunatv_downloads_v1';
  static const int _mp4ChunkSize = 1024 * 1024; // 1MB chunk for MP4 seek cache

  final Dio _dio = Dio(
    BaseOptions(
      connectTimeout: const Duration(seconds: 12),
      receiveTimeout: const Duration(seconds: 35),
      followRedirects: true,
    ),
  );

  // 允许单测注入替代默认文档目录和远端下载逻辑
  Future<Directory> Function()? testRootDirProvider;
  Future<Uint8List> Function(String url, Map<String, String> headers)?
      testAssetFetcher;

  final List<VideoCacheEntry> _entries = [];
  final Map<String, Map<String, String>> _remoteAssetsByEntry = {};
  final Map<String, List<String>> _orderedSegAssetsByEntry = {};
  final Map<String, List<String>> _controlAssetsByEntry = {};
  final Map<String, CancelToken> _workerCancelTokens = {};
  final Map<String, int> _focusSegByEntry = {};
  final Map<String, Future<Uint8List?>> _inFlightAssetFetches = {};
  final Set<String> _claimedWorkerSegments = {};

  // === 下载队列调度 / 速度采样 / 批量操作 ===
  static const int manualMaxConcurrent = 2;
  final Map<String, _SpeedSample> _speedSamples = {};
  final Set<String> _activeManualDownloads = {};
  final Set<String> _autoPausedByNetwork = {};
  bool _manualQueuePaused = false;
  Timer? _queueDebounce;
  Timer? _networkWatchdog;

  final ValueNotifier<String?> cellularNoticeNotifier =
      ValueNotifier<String?>(null);
  final ValueNotifier<String?> lowStorageNoticeNotifier =
      ValueNotifier<String?>(null);

  HttpServer? _server;
  int _port = 0;
  bool _initialized = false;
  bool _allowCellularForCurrentSession = false;
  String? _activePlaybackEntryId;
  String? _protectedPreloadEntryId;
  Timer? _periodicCleanupTimer;

  List<VideoCacheEntry> get entries => List.unmodifiable(_entries);

  List<VideoCacheEntry> get manualEntries => _entries
      .where((e) => e.category == CacheCategory.manualDownload)
      .toList();

  List<VideoCacheEntry> get autoStreamEntries => _entries
      .where((e) => e.category == CacheCategory.autoStreamCache)
      .toList();

  int get manualTotalBytes => manualEntries.fold<int>(
        0,
        (sum, e) => sum + e.downloadedBytes,
      );

  int get autoCacheTotalBytes => autoStreamEntries.fold<int>(
        0,
        (sum, e) => sum + e.downloadedBytes,
      );

  String? get activePlaybackEntryId => _activePlaybackEntryId;
  String? get protectedPreloadEntryId => _protectedPreloadEntryId;

  VideoCacheEntry? getById(String id) {
    for (final e in _entries) {
      if (e.id == id) return e;
    }
    return null;
  }

  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;
    await CacheSettingsService.instance.init();
    await _ensureServerStarted();
    await _loadFromPrefsAndMigrate();
    // 杀进程恢复：未完成的手动下载重新入队（断点续传），并启动网络恢复看门狗
    await _requeueInterruptedManualDownloads();
    _startNetworkWatchdog();

    if (CacheSettingsService.instance.settings.cleanupTriggers
        .contains(CleanupTrigger.onAppStart)) {
      await runAutoCleanup(trigger: CleanupTrigger.onAppStart);
    }
    _startPeriodicCleanupTimer();
    notifyListeners();
  }

  void _startPeriodicCleanupTimer() {
    _periodicCleanupTimer?.cancel();
    final hours = CacheSettingsService.instance.settings.cleanupIntervalHours;
    _periodicCleanupTimer = Timer.periodic(
      Duration(hours: hours.clamp(1, 168)),
      (_) async {
        if (CacheSettingsService.instance.settings.cleanupTriggers
            .contains(CleanupTrigger.periodic)) {
          await runAutoCleanup(trigger: CleanupTrigger.periodic);
        }
      },
    );
  }

  Future<Directory> _baseRootDir() async {
    if (testRootDirProvider != null) {
      return await testRootDirProvider!();
    }
    final docs = await getApplicationDocumentsDirectory();
    final dir = Directory('${docs.path}/lunatv_unified_cache');
    if (!await dir.exists()) {
      await dir.create(recursive: true);
    }
    return dir;
  }

  Future<Directory> _entryDir(String id, {bool create = true}) async {
    final root = await _baseRootDir();
    final dir = Directory('${root.path}/$id');
    if (create && !await dir.exists()) {
      await dir.create(recursive: true);
    }
    return dir;
  }

  Future<void> _loadFromPrefsAndMigrate() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_prefsKey);
      _entries.clear();
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is List) {
          for (final item in decoded.whereType<Map>()) {
            _entries.add(
              VideoCacheEntry.fromJson(Map<String, dynamic>.from(item)),
            );
          }
        }
      }

      // 迁移旧版 lunatv_downloads_v1
      final legacyRaw = prefs.getString(_legacyDownloadPrefsKey);
      if (legacyRaw != null && legacyRaw.isNotEmpty) {
        final legacyDecoded = jsonDecode(legacyRaw);
        if (legacyDecoded is List) {
          for (final item in legacyDecoded.whereType<Map>()) {
            final legacy =
                DownloadTask.fromJson(Map<String, dynamic>.from(item));
            final key = VideoCacheEntry.buildCacheKey(
              source: legacy.source,
              vodId: legacy.vodId,
              line: '',
              episodeIndex: legacy.episodeIndex,
            );
            final already = _entries.any((e) =>
                e.id == legacy.id ||
                (e.category == CacheCategory.manualDownload &&
                    e.source == legacy.source &&
                    e.vodId == legacy.vodId &&
                    e.episodeIndex == legacy.episodeIndex));
            if (already) continue;

            final localPath = legacy.localPath;
            final localDir = localPath.isNotEmpty
                ? File(localPath).parent.path
                : (await _entryDir(legacy.id, create: false)).path;
            final entryFile = localPath.isNotEmpty
                ? File(localPath).uri.pathSegments.last
                : 'index.m3u8';
            final isHls = !entryFile.toLowerCase().endsWith('.mp4');
            final migrated = VideoCacheEntry(
              id: legacy.id,
              cacheKey: key,
              category: CacheCategory.manualDownload,
              title: legacy.title,
              cleanTitle: VideoCacheEntry.cleanTitleText(legacy.title),
              episodeTitle: legacy.episodeTitle,
              episodeIndex: legacy.episodeIndex,
              source: legacy.source,
              vodId: legacy.vodId,
              line: '',
              sourceName: legacy.sourceName,
              poster: legacy.poster,
              rawEpisodeUrl: legacy.rawEpisodeUrl,
              isHls: isHls,
              localDir: localDir,
              entryFile: entryFile,
              status: _mapLegacyStatus(legacy.status),
              progress: legacy.progress,
              downloadedBytes: legacy.downloadedBytes,
              totalBytes: legacy.totalBytes,
              completedSegments: legacy.completedSegments,
              totalSegments: legacy.totalSegments,
              errorMessage: legacy.errorMessage,
              createdAt: legacy.createdAt,
              lastAccessedAt: legacy.createdAt,
            );
            _entries.add(migrated);
          }
        }
      }

      // 扫描磁盘同步已缓存分片索引，保证杀进程恢复后断点续传精准
      for (int i = 0; i < _entries.length; i++) {
        _entries[i] = await _resyncDiskSegments(_entries[i]);
      }
      await _persist();
    } catch (e) {
      debugPrint('[SeleneCache] load prefs error: $e');
    }
  }

  CacheEntryStatus _mapLegacyStatus(DownloadStatus st) {
    switch (st) {
      case DownloadStatus.completed:
        return CacheEntryStatus.completed;
      case DownloadStatus.queued:
        return CacheEntryStatus.queued;
      case DownloadStatus.downloading:
        return CacheEntryStatus.paused;
      case DownloadStatus.cancelled:
        return CacheEntryStatus.cancelled;
      case DownloadStatus.paused:
        return CacheEntryStatus.paused;
      case DownloadStatus.failed:
        return CacheEntryStatus.failed;
    }
  }

  Future<VideoCacheEntry> _resyncDiskSegments(VideoCacheEntry entry) async {
    if (entry.localDir.isEmpty) return entry;
    final dir = Directory(entry.localDir);
    if (!await dir.exists()) return entry;

    if (entry.isHls) {
      final m3u8File = File('${entry.localDir}/index.m3u8');
      if (await m3u8File.exists()) {
        try {
          final text = await m3u8File.readAsString();
          _indexHlsLocalLines(entry.id, text);
        } catch (_) {}
      }
      final segNames = _orderedSegAssetsByEntry[entry.id] ?? const [];
      if (segNames.isNotEmpty) {
        final present = <int>{};
        int bytes = 0;
        for (int i = 0; i < segNames.length; i++) {
          final f = File('${entry.localDir}/${segNames[i]}');
          if (await f.exists()) {
            final len = await f.length();
            if (len > 0) {
              present.add(i);
              bytes += len;
            }
          }
        }
        final total = segNames.length;
        final done = present.length;
        final nextStatus = (total > 0 && done >= total)
            ? CacheEntryStatus.completed
            : entry.status;
        return entry.copyWith(
          cachedSegments: present,
          completedSegments: done,
          totalSegments: total,
          downloadedBytes: bytes > 0 ? bytes : entry.downloadedBytes,
          progress: total > 0 ? (done / total).clamp(0.0, 1.0) : entry.progress,
          status: nextStatus,
        );
      }
    } else if (entry.entryFile == 'video.mp4') {
      final mp4 = File('${entry.localDir}/video.mp4');
      if (await mp4.exists()) {
        final len = await mp4.length();
        if (len > 0) {
          return entry.copyWith(
            downloadedBytes: len,
            totalBytes: entry.totalBytes > 0 ? entry.totalBytes : len,
          );
        }
      }
    }
    return entry;
  }

  void _indexHlsLocalLines(String entryId, String playlistText) {
    final segs = <String>[];
    final controls = <String>[];
    final tagUriRe = RegExp(r'^(#EXT-X-(?:KEY|MAP)):(.*)$', caseSensitive: false);
    final attrUriRe =
        RegExp('URI\\s*=\\s*["\']([^"\']+)["\']', caseSensitive: false);

    for (final raw in playlistText.split(RegExp(r'\r?\n'))) {
      final line = raw.trim();
      if (line.isEmpty) continue;
      final tm = tagUriRe.firstMatch(line);
      if (tm != null) {
        final am = attrUriRe.firstMatch(tm.group(2)!);
        if (am != null) {
          final val = am.group(1)!;
          if (!val.startsWith('http://') && !val.startsWith('https://')) {
            controls.add(val);
          }
        }
        continue;
      }
      if (line.startsWith('#')) continue;
      if (!line.startsWith('http://') && !line.startsWith('https://')) {
        segs.add(line);
      }
    }
    if (segs.isNotEmpty) {
      _orderedSegAssetsByEntry[entryId] = segs;
      _controlAssetsByEntry[entryId] = controls;
    }
  }

  Future<void> _persist() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(
        _prefsKey,
        jsonEncode(_entries.map((e) => e.toJson()).toList()),
      );
    } catch (_) {}
  }

  void _updateEntry(String id, VideoCacheEntry Function(VideoCacheEntry) fn) {
    final idx = _entries.indexWhere((e) => e.id == id);
    if (idx == -1) return;
    _entries[idx] = fn(_entries[idx]);
    notifyListeners();
  }

  Future<void> _ensureServerStarted() async {
    if (_server != null) return;
    _server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    _port = _server!.port;
    _server!.listen(_handleMediaRequest);
  }

  String _loopbackUrlForEntry(VideoCacheEntry entry) {
    final file = entry.entryFile.isNotEmpty ? entry.entryFile : 'index.m3u8';
    return 'http://127.0.0.1:$_port/media/${entry.id}/$file';
  }

  /// 确保本地播放服务器已启动后再生成 loopback 地址。
  /// iOS / iPadOS 后台挂起后 HttpServer 可能已失效，直接返回旧端口会得到
  /// "Failed to open http://127.0.0.1:PORT/..." 的 MPV_ERROR。
  Future<String> _ensureLoopbackUrl(VideoCacheEntry entry) async {
    await _ensureServerStarted();
    return _loopbackUrlForEntry(entry);
  }

  Future<void> _handleMediaRequest(HttpRequest req) async {
    try {
      final segs = req.uri.pathSegments;
      if (segs.length < 3 || segs[0] != 'media') {
        req.response.statusCode = HttpStatus.notFound;
        await req.response.close();
        return;
      }
      final entryId = segs[1];
      final asset = segs[2];
      final entry = getById(entryId);
      if (entry == null) {
        req.response.statusCode = HttpStatus.notFound;
        await req.response.close();
        return;
      }

      if (asset == 'index.m3u8') {
        final m3u8File = File('${entry.localDir}/index.m3u8');
        if (!await m3u8File.exists()) {
          // 目录型缓存缺失索引：记录明细便于复现（路径 / 缓存 key / 状态）
          CacheTelemetry.instance.logOfflinePlayError(
            cacheKey: entry.cacheKey,
            filePath: '${entry.localDir}',
            fileSizeBytes: 0,
            status: entry.status.name,
            reason: 'index.m3u8 缺失（localDir=${entry.localDir}, isHls=${entry.isHls}）',
          );
          CacheTelemetry.instance.logOfflinePlayError(
            cacheKey: entry.cacheKey,
            filePath: m3u8File.path,
            fileSizeBytes: 0,
            status: entry.status.name,
            reason: '本地 index.m3u8 文件不存在',
          );
          req.response.statusCode = HttpStatus.notFound;
          await req.response.close();
          return;
        }
        final rawText = await m3u8File.readAsString();
        final rewritten = _rewritePlaylistForLoopback(entry.id, rawText);
        req.response.headers.contentType =
            ContentType('application', 'vnd.apple.mpegurl', charset: 'utf-8');
        req.response.headers.set('Cache-Control', 'no-store');
        req.response.write(rewritten);
        await req.response.close();
        return;
      }

      if (asset == 'video.mp4' && !entry.isHls) {
        await _serveMp4Request(req, entry);
        return;
      }

      // HLS 分片 / Key / Init 请求
      final localFile = File('${entry.localDir}/$asset');
      final segIdx = _parseSegmentIndex(entry.id, asset);

      if (await localFile.exists()) {
        final len = await localFile.length();
        if (len > 0) {
          final bytes = await localFile.readAsBytes();
          req.response.headers.contentType = asset.endsWith('.key')
              ? ContentType.binary
              : ContentType('video', 'mp2t');
          req.response.headers.contentLength = bytes.length;
          req.response.add(bytes);
          await req.response.close();
          CacheTelemetry.instance.logSegmentServed(
            entryId: entry.id,
            asset: asset,
            hit: 'local_disk',
            bytes: bytes.length,
            segIndex: segIdx,
          );
          if (segIdx != null) {
            _onPlayerRequestedSegment(entry.id, segIdx, hitLocal: true);
          }
          return;
        }
      }

      // 未命中本地文件：若为手动离线完成包或无远端 URL，按缺失错误记录并 404
      final remoteUrl = _remoteAssetsByEntry[entry.id]?[asset];
      if ((entry.category == CacheCategory.manualDownload &&
              entry.status == CacheEntryStatus.completed) ||
          remoteUrl == null ||
          remoteUrl.isEmpty) {
        CacheTelemetry.instance.logOfflinePlayError(
          cacheKey: entry.cacheKey,
          filePath: localFile.path,
          fileSizeBytes: 0,
          status: entry.status.name,
          reason: '本地分片缺失且无有效远端源: $asset',
        );
        req.response.statusCode = HttpStatus.notFound;
        await req.response.close();
        return;
      }

      if (segIdx != null) {
        _onPlayerRequestedSegment(entry.id, segIdx, hitLocal: false);
      }

      final bytes = await _fetchAndCacheAssetCoalesced(
        entry: entry,
        assetName: asset,
        remoteUrl: remoteUrl,
        segIdx: segIdx,
      );
      if (bytes == null || bytes.isEmpty) {
        req.response.statusCode = HttpStatus.badGateway;
        await req.response.close();
        return;
      }
      req.response.headers.contentType = asset.endsWith('.key')
          ? ContentType.binary
          : ContentType('video', 'mp2t');
      req.response.headers.contentLength = bytes.length;
      req.response.add(bytes);
      await req.response.close();
      CacheTelemetry.instance.logSegmentServed(
        entryId: entry.id,
        asset: asset,
        hit: 'remote_fetch_and_cache',
        bytes: bytes.length,
        segIndex: segIdx,
      );
    } catch (e) {
      debugPrint('[SeleneCache] loopback proxy error: $e');
      try {
        req.response.statusCode = HttpStatus.badGateway;
        await req.response.close();
      } catch (_) {}
    }
  }

  String _rewritePlaylistForLoopback(String entryId, String rawText) {
    final out = <String>[];
    final tagUriRe = RegExp(r'^(#EXT-X-(?:KEY|MAP)):(.*)$', caseSensitive: false);
    final attrUriRe =
        RegExp('URI\\s*=\\s*["\']([^"\']+)["\']', caseSensitive: false);

    for (final raw in rawText.split(RegExp(r'\r?\n'))) {
      final line = raw.trim();
      if (line.isEmpty) {
        out.add('');
        continue;
      }
      final tm = tagUriRe.firstMatch(line);
      if (tm != null) {
        final am = attrUriRe.firstMatch(tm.group(2)!);
        if (am != null) {
          final uri = am.group(1)!;
          if (!uri.startsWith('http://') && !uri.startsWith('https://')) {
            final abs = 'http://127.0.0.1:$_port/media/$entryId/$uri';
            final prefixLen = tm.group(1)!.length + 1;
            out.add(
              line.replaceRange(
                prefixLen + am.start,
                prefixLen + am.end,
                'URI="$abs"',
              ),
            );
            continue;
          }
        }
        out.add(line);
        continue;
      }
      if (line.startsWith('#')) {
        out.add(line);
        continue;
      }
      if (!line.startsWith('http://') && !line.startsWith('https://')) {
        out.add('http://127.0.0.1:$_port/media/$entryId/$line');
      } else {
        out.add(line);
      }
    }
    return out.join('\n');
  }

  int? _parseSegmentIndex(String entryId, String asset) {
    final list = _orderedSegAssetsByEntry[entryId];
    if (list != null) {
      final idx = list.indexOf(asset);
      if (idx >= 0) return idx;
    }
    final m = RegExp(r'seg_(\d+)\.ts').firstMatch(asset);
    if (m != null) return int.tryParse(m.group(1)!);
    return null;
  }

  void _onPlayerRequestedSegment(
    String entryId,
    int segIdx, {
    required bool hitLocal,
  }) {
    final prevFocus = _focusSegByEntry[entryId] ?? 0;
    _focusSegByEntry[entryId] = segIdx;
    if ((segIdx - prevFocus).abs() > 2) {
      final entry = getById(entryId);
      int posSec = 0;
      if (entry != null &&
          entry.segmentDurations.isNotEmpty &&
          segIdx < entry.segmentDurations.length) {
        double sum = 0;
        for (int i = 0; i < segIdx; i++) {
          sum += entry.segmentDurations[i];
        }
        posSec = sum.round();
      }
      CacheTelemetry.instance.logSeekCacheEvent(
        entryId: entryId,
        targetSegment: segIdx,
        hitLocal: hitLocal,
        positionSec: posSec,
      );
    }
  }

  Future<void> _serveMp4Request(HttpRequest req, VideoCacheEntry entry) async {
    final fullFile = File('${entry.localDir}/video.mp4');
    if (await fullFile.exists()) {
      final fileLen = await fullFile.length();
      if (fileLen > 0) {
        await _serveLocalFileWithRange(req, fullFile, fileLen, 'video/mp4');
        CacheTelemetry.instance.logSegmentServed(
          entryId: entry.id,
          asset: 'video.mp4',
          hit: 'local_disk',
          bytes: fileLen,
        );
        return;
      }
    }

    // 边看边缓存分块或远端代理透传 MP4（带 Range 透传）
    if (entry.resolvedMediaUrl.isEmpty) {
      CacheTelemetry.instance.logOfflinePlayError(
        cacheKey: entry.cacheKey,
        filePath: fullFile.path,
        fileSizeBytes: 0,
        status: entry.status.name,
        reason: '本地 MP4 文件不存在且无远端源',
      );
      req.response.statusCode = HttpStatus.notFound;
      await req.response.close();
      return;
    }

    // 若首 1MB 块已缓存且 Range 在首块内，直接返回；否则代理透传并异步缓存
    final rangeHdr = req.headers.value(HttpHeaders.rangeHeader);
    if (rangeHdr != null && entry.totalBytes > 0) {
      final m = RegExp(r'bytes=(\d+)-(\d*)').firstMatch(rangeHdr);
      if (m != null) {
        final start = int.tryParse(m.group(1)!) ?? 0;
        final chunkIdx = start ~/ _mp4ChunkSize;
        final chunkOffset = chunkIdx * _mp4ChunkSize;
        final chunkFile = File(
            '${entry.localDir}/chunk_${chunkIdx.toString().padLeft(5, '0')}.bin');
        if (await chunkFile.exists()) {
          final chunkBytes = await chunkFile.readAsBytes();
          final localStart = start - chunkOffset;
          if (localStart < chunkBytes.length) {
            final endRequested = int.tryParse(m.group(2) ?? '');
            final maxEnd = chunkOffset + chunkBytes.length - 1;
            final actualEnd =
                endRequested != null ? math.min(endRequested, maxEnd) : maxEnd;
            final slice = chunkBytes.sublist(
              localStart,
              actualEnd - chunkOffset + 1,
            );
            req.response.statusCode = HttpStatus.partialContent;
            req.response.headers.set('Content-Type', 'video/mp4');
            req.response.headers.set('Accept-Ranges', 'bytes');
            req.response.headers
                .set('Content-Range', 'bytes $start-$actualEnd/${entry.totalBytes}');
            req.response.headers.contentLength = slice.length;
            req.response.add(slice);
            await req.response.close();
            CacheTelemetry.instance.logSegmentServed(
              entryId: entry.id,
              asset: 'chunk_$chunkIdx.bin',
              hit: 'local_disk',
              bytes: slice.length,
              segIndex: chunkIdx,
            );
            return;
          }
        }
      }
    }

    // 透传 Range 到上游并尝试保存对齐块
    final fwdHeaders = Map<String, String>.from(entry.resolvedHeaders);
    if (rangeHdr != null && rangeHdr.isNotEmpty) {
      fwdHeaders['Range'] = rangeHdr;
    }
    final resp = await _dio.get<ResponseBody>(
      entry.resolvedMediaUrl,
      options: Options(
        headers: fwdHeaders,
        responseType: ResponseType.stream,
        validateStatus: (s) => s != null && s < 500,
      ),
    );
    req.response.statusCode = resp.statusCode ?? 200;
    for (final h in [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges'
    ]) {
      final v = resp.headers.value(h);
      if (v != null) req.response.headers.set(h, v);
    }
    await resp.data!.stream.forEach((chunk) {
      req.response.add(chunk);
    });
    await req.response.close();
    CacheTelemetry.instance.logSegmentServed(
      entryId: entry.id,
      asset: 'video.mp4',
      hit: 'remote_stream',
    );
  }

  Future<void> _serveLocalFileWithRange(
    HttpRequest req,
    File file,
    int fileLen,
    String contentType,
  ) async {
    final rangeHdr = req.headers.value(HttpHeaders.rangeHeader);
    int start = 0;
    int end = fileLen - 1;
    bool isPartial = false;

    if (rangeHdr != null) {
      final m = RegExp(r'bytes=(\d*)-(\d*)').firstMatch(rangeHdr);
      if (m != null) {
        final sStr = m.group(1) ?? '';
        final eStr = m.group(2) ?? '';
        if (sStr.isNotEmpty) {
          start = int.tryParse(sStr) ?? 0;
          end = eStr.isNotEmpty ? (int.tryParse(eStr) ?? (fileLen - 1)) : (fileLen - 1);
          isPartial = true;
        } else if (eStr.isNotEmpty) {
          final suffix = int.tryParse(eStr) ?? 0;
          start = math.max(0, fileLen - suffix);
          end = fileLen - 1;
          isPartial = true;
        }
      }
    }

    start = start.clamp(0, math.max(0, fileLen - 1));
    end = end.clamp(start, math.max(start, fileLen - 1));
    final sliceLen = end - start + 1;

    req.response.statusCode =
        isPartial ? HttpStatus.partialContent : HttpStatus.ok;
    req.response.headers.set('Content-Type', contentType);
    req.response.headers.set('Accept-Ranges', 'bytes');
    if (isPartial) {
      req.response.headers.set('Content-Range', 'bytes $start-$end/$fileLen');
    }
    req.response.headers.contentLength = sliceLen;

    final raf = await file.open(mode: FileMode.read);
    try {
      await raf.setPosition(start);
      int remaining = sliceLen;
      const bufSize = 64 * 1024;
      while (remaining > 0) {
        final toRead = remaining < bufSize ? remaining : bufSize;
        final bytes = await raf.read(toRead);
        if (bytes.isEmpty) break;
        req.response.add(bytes);
        remaining -= bytes.length;
      }
    } finally {
      await raf.close();
    }
    await req.response.close();
  }

  Future<Uint8List?> _fetchAndCacheAssetCoalesced({
    required VideoCacheEntry entry,
    required String assetName,
    required String remoteUrl,
    int? segIdx,
  }) async {
    final flightKey = '${entry.id}/$assetName';
    final existing = _inFlightAssetFetches[flightKey];
    if (existing != null) {
      return await existing;
    }

    final future = () async {
      try {
        final bytes = await _fetchBytes(remoteUrl, entry.resolvedHeaders);
        if (bytes.isEmpty) return null;

        final canPersist = await _canPersistBytes(
          entry,
          bytes.length,
          allowManualAlways: entry.category == CacheCategory.manualDownload,
        );
        if (canPersist) {
          final dir = await _entryDir(entry.id, create: true);
          final tmp = File('${dir.path}/$assetName.tmp');
          final target = File('${dir.path}/$assetName');
          await tmp.writeAsBytes(bytes, flush: true);
          await tmp.rename(target.path);

          _recordSample(entry.id, entry.downloadedBytes + bytes.length);
          _updateEntry(entry.id, (cur) {
            final nextSegs = Set<int>.from(cur.cachedSegments);
            if (segIdx != null) nextSegs.add(segIdx);
            final doneCount = nextSegs.length;
            final total = cur.totalSegments > 0 ? cur.totalSegments : 1;
            final allDone = cur.totalSegments > 0 && doneCount >= cur.totalSegments;
            final nextBytes = cur.downloadedBytes + bytes.length;
            return cur.copyWith(
              cachedSegments: nextSegs,
              completedSegments: doneCount,
              downloadedBytes: nextBytes,
              progress: allDone
                  ? 1.0
                  : (doneCount / total).clamp(0.0, 0.99),
              status: allDone
                  ? CacheEntryStatus.completed
                  : (cur.category == CacheCategory.autoStreamCache && doneCount > 0
                      ? CacheEntryStatus.caching
                      : cur.status),
              completedAt: allDone ? DateTime.now().millisecondsSinceEpoch : null,
            );
          });
          unawaited(_persist());
        }
        return bytes;
      } catch (e) {
        debugPrint('[SeleneCache] fetch asset failed ($assetName): $e');
        return null;
      } finally {
        _inFlightAssetFetches.remove(flightKey);
      }
    }();

    _inFlightAssetFetches[flightKey] = future;
    return await future;
  }

  Future<Uint8List> _fetchBytes(
    String url,
    Map<String, String> headers, {
    CancelToken? cancelToken,
  }) async {
    if (testAssetFetcher != null) {
      return await testAssetFetcher!(url, headers);
    }
    final resp = await _dio.get<List<int>>(
      url,
      cancelToken: cancelToken,
      options: Options(
        headers: headers,
        responseType: ResponseType.bytes,
        receiveTimeout: const Duration(seconds: 25),
      ),
    );
    return Uint8List.fromList(resp.data ?? const []);
  }

  Future<bool> _canPersistBytes(
    VideoCacheEntry entry,
    int incomingBytes, {
    bool allowManualAlways = false,
  }) async {
    final settings = CacheSettingsService.instance.settings;
    if (!allowManualAlways && entry.category == CacheCategory.autoStreamCache) {
      final singleCapBytes = settings.maxSingleEpisodeMb * 1024 * 1024;
      if (entry.downloadedBytes + incomingBytes > singleCapBytes) {
        return false;
      }
    }
    final freeBytes = await DeviceEnvService.instance.getAvailableStorageBytes();
    if (freeBytes >= 0) {
      final minFreeBytes = settings.minFreeDiskMb * 1024 * 1024;
      if (freeBytes - incomingBytes < minFreeBytes) {
        if (!allowManualAlways &&
            settings.cleanupTriggers.contains(CleanupTrigger.onLowStorage)) {
          await runAutoCleanup(trigger: CleanupTrigger.onLowStorage);
          final freeAfter =
              await DeviceEnvService.instance.getAvailableStorageBytes();
          if (freeAfter >= 0 && freeAfter - incomingBytes < minFreeBytes) {
            lowStorageNoticeNotifier.value =
                '设备可用空间不足 ${settings.minFreeDiskMb}MB，已暂停自动边看边缓存';
            CacheTelemetry.instance.logStorageWarning(
              reason: 'low_disk_space',
              freeMb: freeAfter ~/ (1024 * 1024),
              minRequiredMb: settings.minFreeDiskMb,
              autoCacheMb: autoCacheTotalBytes ~/ (1024 * 1024),
            );
            return false;
          }
        } else {
          lowStorageNoticeNotifier.value =
              '设备可用空间不足 ${settings.minFreeDiskMb}MB，已暂停缓存保存';
          CacheTelemetry.instance.logStorageWarning(
            reason: 'low_disk_space',
            freeMb: freeBytes ~/ (1024 * 1024),
            minRequiredMb: settings.minFreeDiskMb,
            autoCacheMb: autoCacheTotalBytes ~/ (1024 * 1024),
          );
          return false;
        }
      }
    }
    if (!allowManualAlways && entry.category == CacheCategory.autoStreamCache) {
      final totalCapBytes = settings.maxTotalCacheMb * 1024 * 1024;
      if (autoCacheTotalBytes + incomingBytes > totalCapBytes) {
        await runAutoCleanup(trigger: CleanupTrigger.onLowStorage);
      }
    }
    return true;
  }

  /// 完整离线包校验（文件路径、存在性、大小、分片完整度）
  Future<CacheIntegrityReport> verifyIntegrity(VideoCacheEntry entry) async {
    final filePath = entry.localEntryPath;
    if (filePath.isEmpty) {
      return CacheIntegrityReport(
        valid: false,
        filePath: filePath,
        exists: false,
        fileSizeBytes: 0,
        reason: '缓存入口文件路径为空',
      );
    }
    final entryF = File(filePath);
    if (!await entryF.exists()) {
      return CacheIntegrityReport(
        valid: false,
        filePath: filePath,
        exists: false,
        fileSizeBytes: 0,
        reason: '本地入口文件不存在',
      );
    }
    final size = await entryF.length();
    if (size <= 0) {
      return CacheIntegrityReport(
        valid: false,
        filePath: filePath,
        exists: true,
        fileSizeBytes: 0,
        reason: '本地入口文件为空 (0 字节)',
      );
    }

    if (entry.isHls) {
      final text = await entryF.readAsString();
      if (!text.trimLeft().startsWith('#EXTM3U')) {
        return CacheIntegrityReport(
          valid: false,
          filePath: filePath,
          exists: true,
          fileSizeBytes: size,
          reason: 'M3U8 文件头无效',
        );
      }
      _indexHlsLocalLines(entry.id, text);
      final segs = _orderedSegAssetsByEntry[entry.id] ?? const [];
      final controls = _controlAssetsByEntry[entry.id] ?? const [];
      int missing = 0;
      for (final asset in [...controls, ...segs]) {
        final f = File('${entry.localDir}/$asset');
        if (!await f.exists() || await f.length() <= 0) {
          missing++;
        }
      }
      if (segs.isEmpty) {
        return CacheIntegrityReport(
          valid: false,
          filePath: filePath,
          exists: true,
          fileSizeBytes: size,
          reason: 'M3U8 清单内未解析到视频分片',
        );
      }
      if (missing > 0 && entry.category == CacheCategory.manualDownload) {
        return CacheIntegrityReport(
          valid: false,
          filePath: filePath,
          exists: true,
          fileSizeBytes: size,
          missingSegments: missing,
          totalSegments: segs.length,
          reason: '本地缺失 $missing/${segs.length} 个分片文件',
        );
      }
      return CacheIntegrityReport(
        valid: missing == 0,
        filePath: filePath,
        exists: true,
        fileSizeBytes: size,
        missingSegments: missing,
        totalSegments: segs.length,
        reason: missing == 0 ? 'ok' : '局部缓存 $missing/${segs.length} 待补全',
      );
    }

    return CacheIntegrityReport(
      valid: true,
      filePath: filePath,
      exists: true,
      fileSizeBytes: size,
      reason: 'ok',
    );
  }

  /// 离线管理页点击播放入口：严格走统一回环服务并输出可诊断日志
  Future<ResolvedPlaybackTarget> resolveOfflinePlayback({
    String? entryId,
    String? localFilePath,
  }) async {
    await init();
    VideoCacheEntry? entry;
    if (entryId != null && entryId.isNotEmpty) {
      entry = getById(entryId);
    }
    if (entry == null && localFilePath != null && localFilePath.isNotEmpty) {
      for (final e in _entries) {
        if (e.localEntryPath == localFilePath) {
          entry = e;
          break;
        }
      }
      // 兼容直接传入孤立路径
      if (entry == null) {
        final f = File(localFilePath);
        final exists = await f.exists();
        final len = exists ? await f.length() : 0;
        final tempId = 'legacy_${localFilePath.hashCode.abs()}';
        final tempEntry = VideoCacheEntry(
          id: tempId,
          cacheKey: 'legacy|$localFilePath',
          category: CacheCategory.manualDownload,
          title: f.uri.pathSegments.last,
          cleanTitle: '',
          episodeTitle: '离线播放',
          episodeIndex: 0,
          source: 'local_offline',
          vodId: localFilePath,
          line: '',
          sourceName: '本地离线缓存',
          poster: '',
          rawEpisodeUrl: '',
          isHls: localFilePath.toLowerCase().endsWith('.m3u8'),
          localDir: f.parent.path,
          entryFile: f.uri.pathSegments.last,
          status: CacheEntryStatus.completed,
          progress: 1.0,
          downloadedBytes: len,
          totalBytes: len,
          completedSegments: 1,
          totalSegments: 1,
          createdAt: DateTime.now().millisecondsSinceEpoch,
          lastAccessedAt: DateTime.now().millisecondsSinceEpoch,
        );
        final report = await verifyIntegrity(tempEntry);
        if (!report.valid) {
          CacheTelemetry.instance.logOfflinePlayError(
            cacheKey: tempEntry.cacheKey,
            filePath: localFilePath,
            fileSizeBytes: report.fileSizeBytes,
            status: 'invalid',
            reason: report.reason,
            missingSegments: report.missingSegments,
          );
          return ResolvedPlaybackTarget(
            playbackUrl: '',
            isLocalCache: true,
            sourceType: 'error',
            hitTier: 'offline_invalid',
            cacheKey: tempEntry.cacheKey,
            localFilePath: localFilePath,
            integrityReport: report,
            errorMessage: '离线文件校验失败: ${report.reason}',
          );
        }
        if (_entries.every((e) => e.id != tempId)) {
          _entries.add(tempEntry);
        }
        entry = tempEntry;
      }
    }

    if (entry == null) {
      CacheTelemetry.instance.logOfflinePlayError(
        cacheKey: entryId ?? localFilePath ?? 'unknown',
        filePath: localFilePath ?? '',
        fileSizeBytes: 0,
        status: 'not_found',
        reason: '缓存索引中未找到对应记录',
      );
      return ResolvedPlaybackTarget(
        playbackUrl: '',
        isLocalCache: true,
        sourceType: 'error',
        hitTier: 'offline_missing',
        cacheKey: entryId ?? '',
        localFilePath: localFilePath,
        errorMessage: '未找到对应的本地离线缓存记录',
      );
    }

    final report = await verifyIntegrity(entry);
    final hasAnyLocal =
        entry.category == CacheCategory.autoStreamCache && entry.hasPlayableCache;

    if (!report.valid && !hasAnyLocal) {
      CacheTelemetry.instance.logOfflinePlayError(
        cacheKey: entry.cacheKey,
        filePath: entry.localEntryPath,
        fileSizeBytes: report.fileSizeBytes,
        status: entry.status.name,
        reason: report.reason,
        missingSegments: report.missingSegments,
      );
      return ResolvedPlaybackTarget(
        playbackUrl: '',
        isLocalCache: true,
        sourceType: 'error',
        hitTier: 'offline_invalid',
        entryId: entry.id,
        cacheKey: entry.cacheKey,
        localFilePath: entry.localEntryPath,
        integrityReport: report,
        errorMessage: '离线缓存不完整或已损坏: ${report.reason}',
      );
    }

    _activePlaybackEntryId = entry.id;
    _updateEntry(
      entry.id,
      (e) => e.copyWith(lastAccessedAt: DateTime.now().millisecondsSinceEpoch),
    );
    await _persist();

    final loopback = await _ensureLoopbackUrl(entry);
    final srcType = entry.category == CacheCategory.manualDownload
        ? 'manual_offline'
        : 'auto_stream_cache';

    CacheTelemetry.instance.logCacheLookup(
      scene: 'offline_manager',
      cacheKey: entry.cacheKey,
      title: entry.title,
      episodeIndex: entry.episodeIndex,
      hitTier: srcType,
      hit: true,
      entryId: entry.id,
      category: entry.category.name,
      status: entry.status.name,
    );
    CacheTelemetry.instance.logPlaySourceSelected(
      title: entry.title,
      episodeIndex: entry.episodeIndex,
      cacheKey: entry.cacheKey,
      sourceType: srcType,
      isLocalCache: true,
      playbackUrl: loopback,
      entryId: entry.id,
      localFilePath: entry.localEntryPath,
      cachedSegments: entry.completedSegments,
      totalSegments: entry.totalSegments,
    );

    // 若是从「边看边缓存」未完集继续回看，准备远端映射支持拖到未缓存段时边下边播
    if (entry.category == CacheCategory.autoStreamCache &&
        !report.valid &&
        entry.rawEpisodeUrl.isNotEmpty) {
      unawaited(_prepareAndResumeAutoCache(entry));
    }

    return ResolvedPlaybackTarget(
      playbackUrl: loopback,
      isLocalCache: true,
      sourceType: srcType,
      hitTier: srcType,
      entryId: entry.id,
      cacheKey: entry.cacheKey,
      localFilePath: entry.localEntryPath,
      integrityReport: report,
    );
  }

  /// 统一查找缓存索引（区分精确源命中与清洗片名回退命中）
  Future<({VideoCacheEntry? entry, String hitTier})> findMatchingEntry({
    required String source,
    required String vodId,
    required String line,
    required int episodeIndex,
    required String title,
  }) async {
    final clean = VideoCacheEntry.cleanTitleText(title);

    // 1) 手动下载（精确 key / 同源同剧集 / 片名回退）
    for (final e in _entries) {
      if (e.category != CacheCategory.manualDownload ||
          e.status != CacheEntryStatus.completed) continue;
      if (e.source == source &&
          e.vodId == vodId &&
          e.episodeIndex == episodeIndex &&
          (line.isEmpty || e.line.isEmpty || e.line == line)) {
        final rep = await verifyIntegrity(e);
        if (rep.valid) return (entry: e, hitTier: 'manual_exact');
      }
    }
    if (clean.isNotEmpty) {
      for (final e in _entries) {
        if (e.category != CacheCategory.manualDownload ||
            e.status != CacheEntryStatus.completed) continue;
        if (e.cleanTitle == clean && e.episodeIndex == episodeIndex) {
          final rep = await verifyIntegrity(e);
          if (rep.valid) return (entry: e, hitTier: 'manual_title');
        }
      }
    }

    // 2) 自动边看边缓存（含未完断点续传或已完成可回看）
    for (final e in _entries) {
      if (e.category != CacheCategory.autoStreamCache) continue;
      if (e.status == CacheEntryStatus.cancelled ||
          e.status == CacheEntryStatus.failed) continue;
      if (e.source == source &&
          e.vodId == vodId &&
          e.episodeIndex == episodeIndex &&
          (line.isEmpty || e.line.isEmpty || e.line == line)) {
        if (e.status == CacheEntryStatus.completed) {
          final rep = await verifyIntegrity(e);
          if (rep.valid) return (entry: e, hitTier: 'stream_exact');
        }
        if (e.hasPlayableCache || e.isHls) {
          return (entry: e, hitTier: 'stream_resume');
        }
      }
    }
    if (clean.isNotEmpty) {
      for (final e in _entries) {
        if (e.category != CacheCategory.autoStreamCache ||
            e.status != CacheEntryStatus.completed) continue;
        if (e.cleanTitle == clean && e.episodeIndex == episodeIndex) {
          final rep = await verifyIntegrity(e);
          if (rep.valid) return (entry: e, hitTier: 'stream_title');
        }
      }
    }
    return (entry: null, hitTier: 'miss');
  }

  /// 搜索 / 首页 / 选集切集统一取流入口
  Future<ResolvedPlaybackTarget> resolvePlaybackForEpisode({
    required String scene,
    required String title,
    required String episodeTitle,
    required int episodeIndex,
    required String source,
    required String vodId,
    required String line,
    required String sourceName,
    required String poster,
    required String rawEpisodeUrl,
    bool allowCellularOnce = false,
  }) async {
    await init();
    if (allowCellularOnce) {
      _allowCellularForCurrentSession = true;
    }
    final cacheKey = VideoCacheEntry.buildCacheKey(
      source: source,
      vodId: vodId,
      line: line,
      episodeIndex: episodeIndex,
    );

    final match = await findMatchingEntry(
      source: source,
      vodId: vodId,
      line: line,
      episodeIndex: episodeIndex,
      title: title,
    );

    if (match.entry != null) {
      final hitEntry = match.entry!;
      _activePlaybackEntryId = hitEntry.id;
      _updateEntry(
        hitEntry.id,
        (e) => e.copyWith(lastAccessedAt: DateTime.now().millisecondsSinceEpoch),
      );
      await _persist();

      final isCompleteLocal = hitEntry.status == CacheEntryStatus.completed;
      final loopback = await _ensureLoopbackUrl(hitEntry);
      final srcType = hitEntry.category == CacheCategory.manualDownload
          ? 'manual_offline'
          : (isCompleteLocal ? 'auto_stream_cache' : 'auto_stream_resume');

      CacheTelemetry.instance.logCacheLookup(
        scene: scene,
        cacheKey: cacheKey,
        title: title,
        episodeIndex: episodeIndex,
        hitTier: match.hitTier,
        hit: true,
        entryId: hitEntry.id,
        category: hitEntry.category.name,
        status: hitEntry.status.name,
      );
      CacheTelemetry.instance.logPlaySourceSelected(
        title: title,
        episodeIndex: episodeIndex,
        cacheKey: cacheKey,
        sourceType: srcType,
        isLocalCache: isCompleteLocal || hitEntry.completedSegments > 0,
        playbackUrl: loopback,
        entryId: hitEntry.id,
        localFilePath: hitEntry.localEntryPath,
        cachedSegments: hitEntry.completedSegments,
        totalSegments: hitEntry.totalSegments,
      );

      bool pausedByCellular = false;
      if (hitEntry.category == CacheCategory.autoStreamCache &&
          !isCompleteLocal) {
        pausedByCellular = await _prepareAndResumeAutoCache(
          hitEntry,
          rawOverrideUrl: rawEpisodeUrl,
        );
      }

      return ResolvedPlaybackTarget(
        playbackUrl: loopback,
        isLocalCache: true,
        sourceType: srcType,
        hitTier: match.hitTier,
        entryId: hitEntry.id,
        cacheKey: cacheKey,
        localFilePath: hitEntry.localEntryPath,
        cellularAutoCachePaused: pausedByCellular,
      );
    }

    // 缓存未命中 -> 解析在线地址
    CacheTelemetry.instance.logCacheLookup(
      scene: scene,
      cacheKey: cacheKey,
      title: title,
      episodeIndex: episodeIndex,
      hitTier: 'miss_online',
      hit: false,
    );

    final resolved = await _resolveRemotePlayUrl(rawEpisodeUrl);
    if (resolved == null) {
      return ResolvedPlaybackTarget(
        playbackUrl: '',
        isLocalCache: false,
        sourceType: 'error',
        hitTier: 'miss_resolve_failed',
        cacheKey: cacheKey,
        errorMessage: '未获取到有效播放地址',
      );
    }
    if (resolved.needPanLogin) {
      return ResolvedPlaybackTarget(
        playbackUrl: '',
        isLocalCache: false,
        sourceType: 'pan_login',
        hitTier: 'miss_pan_login',
        cacheKey: cacheKey,
        errorMessage: '需先在 Web 管理后台登录对应网盘账号',
      );
    }

    final playUrl = resolved.playUrl;
    final headers = resolved.headers;
    final settings = CacheSettingsService.instance.settings;

    if (!settings.streamCacheEnabled ||
        !playUrl.startsWith('http')) {
      CacheTelemetry.instance.logPlaySourceSelected(
        title: title,
        episodeIndex: episodeIndex,
        cacheKey: cacheKey,
        sourceType: 'online_direct',
        isLocalCache: false,
        playbackUrl: playUrl,
      );
      return ResolvedPlaybackTarget(
        playbackUrl: playUrl,
        headers: headers,
        isLocalCache: false,
        sourceType: 'online_direct',
        hitTier: 'miss_online',
        cacheKey: cacheKey,
      );
    }

    // 初始化「边看边缓存」条目并走统一回环地址
    try {
      final entry = await _createOrPrepareStreamCacheEntry(
        cacheKey: cacheKey,
        title: title,
        episodeTitle: episodeTitle,
        episodeIndex: episodeIndex,
        source: source,
        vodId: vodId,
        line: line,
        sourceName: sourceName,
        poster: poster,
        rawEpisodeUrl: rawEpisodeUrl,
        resolvedPlayUrl: playUrl,
        headers: headers,
        playType: resolved.playType,
      );
      if (entry != null) {
        _activePlaybackEntryId = entry.id;
        final loopback = await _ensureLoopbackUrl(entry);
        final pausedByCellular = await _maybeStartAutoCacheWorker(entry.id);
        CacheTelemetry.instance.logPlaySourceSelected(
          title: title,
          episodeIndex: episodeIndex,
          cacheKey: cacheKey,
          sourceType: 'online_with_stream_cache',
          isLocalCache: false,
          playbackUrl: loopback,
          entryId: entry.id,
          localFilePath: entry.localEntryPath,
          cachedSegments: entry.completedSegments,
          totalSegments: entry.totalSegments,
        );
        return ResolvedPlaybackTarget(
          playbackUrl: loopback,
          isLocalCache: false,
          sourceType: 'online_with_stream_cache',
          hitTier: 'miss_online',
          entryId: entry.id,
          cacheKey: cacheKey,
          localFilePath: entry.localEntryPath,
          cellularAutoCachePaused: pausedByCellular,
        );
      }
    } catch (e) {
      debugPrint('[SeleneCache] stream cache prepare fallback to direct: $e');
    }

    // 若准备 M3U8 清单失败（如直链流或上游暂时不可解析清单），回退直连播放
    CacheTelemetry.instance.logPlaySourceSelected(
      title: title,
      episodeIndex: episodeIndex,
      cacheKey: cacheKey,
      sourceType: 'online_direct',
      isLocalCache: false,
      playbackUrl: playUrl,
    );
    return ResolvedPlaybackTarget(
      playbackUrl: playUrl,
      headers: headers,
      isLocalCache: false,
      sourceType: 'online_direct',
      hitTier: 'miss_online',
      cacheKey: cacheKey,
    );
  }

  /// 预加载下一集（与边看边缓存共享同一套缓存索引和分片目录）
  Future<bool> preloadNextEpisode({
    required String title,
    required String episodeTitle,
    required int episodeIndex,
    required String source,
    required String vodId,
    required String line,
    required String sourceName,
    required String poster,
    required String rawEpisodeUrl,
  }) async {
    await init();
    final cacheKey = VideoCacheEntry.buildCacheKey(
      source: source,
      vodId: vodId,
      line: line,
      episodeIndex: episodeIndex,
    );

    final match = await findMatchingEntry(
      source: source,
      vodId: vodId,
      line: line,
      episodeIndex: episodeIndex,
      title: title,
    );
    if (match.entry != null) {
      _protectedPreloadEntryId = match.entry!.id;
      if (match.entry!.completedSegments >= 4 ||
          match.entry!.status == CacheEntryStatus.completed) {
        return true;
      }
    }

    final resolved = await _resolveRemotePlayUrl(rawEpisodeUrl);
    if (resolved == null || resolved.needPanLogin) return false;

    final entry = await _createOrPrepareStreamCacheEntry(
      cacheKey: cacheKey,
      title: title,
      episodeTitle: episodeTitle,
      episodeIndex: episodeIndex,
      source: source,
      vodId: vodId,
      line: line,
      sourceName: sourceName,
      poster: poster,
      rawEpisodeUrl: rawEpisodeUrl,
      resolvedPlayUrl: resolved.playUrl,
      headers: resolved.headers,
      playType: resolved.playType,
    );
    if (entry == null) return false;
    _protectedPreloadEntryId = entry.id;

    // 预加载仅下载控制密钥 + 前 4 个分片（约 8~12 秒画面）
    if (entry.isHls) {
      final controls = _controlAssetsByEntry[entry.id] ?? const [];
      final segs = _orderedSegAssetsByEntry[entry.id] ?? const [];
      final remote = _remoteAssetsByEntry[entry.id] ?? const {};
      final toFetch = <String>[
        ...controls,
        ...segs.take(4),
      ];
      await Future.wait(
        toFetch.map((name) {
          final url = remote[name];
          if (url == null || url.isEmpty) return Future.value(null);
          return _fetchAndCacheAssetCoalesced(
            entry: getById(entry.id) ?? entry,
            assetName: name,
            remoteUrl: url,
            segIdx: _parseSegmentIndex(entry.id, name),
          );
        }),
      );
      _updateEntry(
        entry.id,
        (e) => e.copyWith(
          status: e.status == CacheEntryStatus.completed
              ? CacheEntryStatus.completed
              : (e.completedSegments > 0
                  ? CacheEntryStatus.playable
                  : e.status),
        ),
      );
      await _persist();
      return (getById(entry.id)?.completedSegments ?? 0) > 0;
    }

    return true;
  }

  Future<bool> _prepareAndResumeAutoCache(
    VideoCacheEntry entry, {
    String? rawOverrideUrl,
  }) async {
    if (entry.isHls && (_remoteAssetsByEntry[entry.id] == null)) {
      String mediaUrl = entry.resolvedMediaUrl;
      Map<String, String> headers = Map<String, String>.from(entry.resolvedHeaders);
      if (mediaUrl.isEmpty && (rawOverrideUrl ?? entry.rawEpisodeUrl).isNotEmpty) {
        final resolved =
            await _resolveRemotePlayUrl(rawOverrideUrl ?? entry.rawEpisodeUrl);
        if (resolved != null && !resolved.needPanLogin) {
          mediaUrl = resolved.playUrl;
          headers = resolved.headers;
        }
      }
      if (mediaUrl.isNotEmpty) {
        try {
          await _populateRemoteHlsMap(entry.id, mediaUrl, headers);
        } catch (_) {}
      }
    }
    return await _maybeStartAutoCacheWorker(entry.id);
  }

  Future<({String playUrl, Map<String, String> headers, bool needPanLogin, String playType})?>
      _resolveRemotePlayUrl(String rawEpisodeUrl) async {
    if (rawEpisodeUrl.isEmpty || rawEpisodeUrl == 'tvbox:lazy') return null;
    String playUrl = rawEpisodeUrl;
    Map<String, String> headers = {};
    String playType = '';
    if (TvboxService.isLazyPlayUrl(playUrl)) {
      final resolved = await TvboxService.resolvePlayUrl(playUrl)
          .timeout(const Duration(seconds: 9));
      if (resolved.isPanLoginRequired) {
        return (playUrl: '', headers: <String, String>{}, needPanLogin: true, playType: '');
      }
      playUrl = resolved.playUrl;
      headers = Map<String, String>.from(resolved.headers);
      playType = resolved.type.trim().toLowerCase();
    } else if (playUrl.startsWith('/api/tvbox/')) {
      final base = await UserDataService.getServerUrl() ?? '';
      final cookies = await UserDataService.getCookies();
      final cleanBase =
          base.endsWith('/') ? base.substring(0, base.length - 1) : base;
      playUrl = '$cleanBase$playUrl';
      if (cookies != null && cookies.isNotEmpty) {
        headers['Cookie'] = cookies;
      }
    }
    if (playUrl.isEmpty || playUrl == 'tvbox:lazy') return null;
    return (playUrl: playUrl, headers: headers, needPanLogin: false, playType: playType);
  }

  /// 安全判断媒体地址是否为 HLS（m3u8）：
  /// - 避免把 `/api/tvbox/proxy` 代理的夸克/网盘大 MP4 误判为 m3u8 并触发全量文本 GET 导致卡死/OOM
  Future<bool> _shouldProbeAsHls(
    String url,
    Map<String, String> headers, {
    String playType = '',
  }) async {
    final lowerUrl = url.toLowerCase();
    final t = playType.trim().toLowerCase();
    if (lowerUrl.contains('/proxy/remux')) return false;
    if (t == 'mp4' || t == 'mkv' || t == 'flv' || t == 'mov' || t == 'webm' || t == 'ts') {
      return false;
    }
    if (RegExp(r'\.(mp4|mkv|flv|mov|webm)(\?|$)', caseSensitive: false).hasMatch(url)) {
      return false;
    }
    if (t == 'hls' || t == 'm3u8' || lowerUrl.contains('.m3u8')) {
      return true;
    }
    if (!lowerUrl.contains('/api/tvbox/proxy')) {
      return false;
    }
    // 未知类型的 /api/tvbox/proxy 先用 HEAD 探测 content-type，禁止盲目全量 GET
    try {
      final headResp = await _dio.head(
        url,
        options: Options(
          headers: headers,
          validateStatus: (s) => s != null && s < 400,
        ),
      );
      final ct = (headResp.headers.value('content-type') ?? '').toLowerCase();
      if (ct.contains('video/') || ct.contains('octet-stream')) {
        return false;
      }
      if (ct.contains('mpegurl') || ct.contains('m3u')) {
        return true;
      }
    } catch (_) {}
    // HEAD 不支持时退回 64 字节 Range 探测
    try {
      final probeResp = await _dio.get<List<int>>(
        url,
        options: Options(
          headers: {...headers, 'Range': 'bytes=0-63'},
          responseType: ResponseType.bytes,
          validateStatus: (s) => s != null && s < 400,
        ),
      );
      final ct = (probeResp.headers.value('content-type') ?? '').toLowerCase();
      if (ct.contains('video/')) return false;
      final bytes = probeResp.data ?? const [];
      if (bytes.isEmpty) return false;
      final prefix = utf8.decode(bytes, allowMalformed: true).trimLeft();
      return prefix.startsWith('#EXTM3U');
    } catch (_) {
      return false;
    }
  }

  Future<VideoCacheEntry?> _createOrPrepareStreamCacheEntry({
    required String cacheKey,
    required String title,
    required String episodeTitle,
    required int episodeIndex,
    required String source,
    required String vodId,
    required String line,
    required String sourceName,
    required String poster,
    required String rawEpisodeUrl,
    required String resolvedPlayUrl,
    required Map<String, String> headers,
    String playType = '',
  }) async {
    final existingIdx = _entries.indexWhere((e) =>
        e.category == CacheCategory.autoStreamCache &&
        e.cacheKey == cacheKey);
    if (existingIdx != -1) {
      final ex = _entries[existingIdx];
      if (ex.isHls && _remoteAssetsByEntry[ex.id] == null) {
        await _populateRemoteHlsMap(ex.id, resolvedPlayUrl, headers);
      }
      return getById(ex.id);
    }

    final id = 'sc_${DateTime.now().millisecondsSinceEpoch}_$episodeIndex';
    final dir = await _entryDir(id, create: true);
    final now = DateTime.now().millisecondsSinceEpoch;
    final looksHls = await _shouldProbeAsHls(
      resolvedPlayUrl,
      headers,
      playType: playType,
    );

    if (looksHls) {
      final hlsMeta =
          await _fetchAndParseHls(id, resolvedPlayUrl, headers, dir);
      if (hlsMeta != null) {
        final entry = VideoCacheEntry(
          id: id,
          cacheKey: cacheKey,
          category: CacheCategory.autoStreamCache,
          title: title,
          cleanTitle: VideoCacheEntry.cleanTitleText(title),
          episodeTitle: episodeTitle,
          episodeIndex: episodeIndex,
          source: source,
          vodId: vodId,
          line: line,
          sourceName: sourceName,
          poster: poster,
          rawEpisodeUrl: rawEpisodeUrl,
          resolvedMediaUrl: hlsMeta.effectiveUrl,
          resolvedHeaders: headers,
          isHls: true,
          localDir: dir.path,
          entryFile: 'index.m3u8',
          status: CacheEntryStatus.caching,
          progress: 0.0,
          downloadedBytes: 0,
          totalBytes: 0,
          completedSegments: 0,
          totalSegments: hlsMeta.totalSegments,
          cachedSegments: const {},
          segmentDurations: hlsMeta.durations,
          createdAt: now,
          lastAccessedAt: now,
        );
        _entries.insert(0, entry);
        await _persist();
        notifyListeners();
        return entry;
      }
    }

    // 直链 MP4 探测长度，准备回环块缓存
    int totalLen = 0;
    try {
      final headResp = await _dio.head(
        resolvedPlayUrl,
        options: Options(headers: headers, validateStatus: (s) => s != null && s < 400),
      );
      totalLen = int.tryParse(headResp.headers.value('content-length') ?? '') ?? 0;
    } catch (_) {}

    final entry = VideoCacheEntry(
      id: id,
      cacheKey: cacheKey,
      category: CacheCategory.autoStreamCache,
      title: title,
      cleanTitle: VideoCacheEntry.cleanTitleText(title),
      episodeTitle: episodeTitle,
      episodeIndex: episodeIndex,
      source: source,
      vodId: vodId,
      line: line,
      sourceName: sourceName,
      poster: poster,
      rawEpisodeUrl: rawEpisodeUrl,
      resolvedMediaUrl: resolvedPlayUrl,
      resolvedHeaders: headers,
      isHls: false,
      localDir: dir.path,
      entryFile: 'video.mp4',
      status: CacheEntryStatus.caching,
      progress: 0.0,
      downloadedBytes: 0,
      totalBytes: totalLen,
      completedSegments: 0,
      totalSegments: totalLen > 0 ? (totalLen / _mp4ChunkSize).ceil() : 0,
      cachedSegments: const {},
      createdAt: now,
      lastAccessedAt: now,
    );
    _entries.insert(0, entry);
    await _persist();
    notifyListeners();
    return entry;
  }

  Future<({String text, String url})> _fetchPlaylist(
    String url,
    Map<String, String> headers,
  ) async {
    if (testAssetFetcher != null) {
      final bytes = await testAssetFetcher!(url, headers);
      return (text: utf8.decode(bytes), url: url);
    }
    final resp = await _dio.get<String>(
      url,
      options: Options(
        headers: headers,
        responseType: ResponseType.plain,
        validateStatus: (s) => s != null && s < 400,
      ),
    );
    final real = resp.realUri.toString();
    return (text: resp.data ?? '', url: real.isNotEmpty ? real : url);
  }

  Future<({String effectiveUrl, int totalSegments, List<double> durations})?>
      _fetchAndParseHls(
    String entryId,
    String playUrl,
    Map<String, String> headers,
    Directory dir,
  ) async {
    final resp = await _fetchPlaylist(playUrl, headers);
    var bodyText = resp.text;
    var curBase = resp.url;
    if (!bodyText.trimLeft().startsWith('#EXTM3U')) return null;

    final variant = _pickHighestVariantUrl(bodyText, curBase);
    if (variant != null) {
      final sub = await _fetchPlaylist(variant, headers);
      if (sub.text.trimLeft().startsWith('#EXTM3U')) {
        bodyText = sub.text;
        curBase = sub.url;
      }
    }

    final parsed = _parsePlaylistToLocalTemplate(bodyText, curBase);
    if (parsed.segNames.isEmpty) return null;

    _remoteAssetsByEntry[entryId] = parsed.remoteByName;
    _orderedSegAssetsByEntry[entryId] = parsed.segNames;
    _controlAssetsByEntry[entryId] = parsed.controlNames;

    final localM3u8 = File('${dir.path}/index.m3u8');
    await localM3u8.writeAsString(parsed.localPlaylist);

    return (
      effectiveUrl: curBase,
      totalSegments: parsed.segNames.length,
      durations: parsed.durations,
    );
  }

  Future<void> _populateRemoteHlsMap(
    String entryId,
    String playUrl,
    Map<String, String> headers,
  ) async {
    final entry = getById(entryId);
    if (entry == null) return;
    final dir = await _entryDir(entryId, create: true);
    final localM3u8 = File('${dir.path}/index.m3u8');
    // 若本地已有 index.m3u8，需要保持相同的 seg_XXXXX 映射，只补充远端 URL 表
    final resp = await _fetchPlaylist(playUrl, headers);
    var bodyText = resp.text;
    var curBase = resp.url;
    if (!bodyText.trimLeft().startsWith('#EXTM3U')) return;
    final variant = _pickHighestVariantUrl(bodyText, curBase);
    if (variant != null) {
      final sub = await _fetchPlaylist(variant, headers);
      if (sub.text.trimLeft().startsWith('#EXTM3U')) {
        bodyText = sub.text;
        curBase = sub.url;
      }
    }
    final parsed = _parsePlaylistToLocalTemplate(bodyText, curBase);
    _remoteAssetsByEntry[entryId] = parsed.remoteByName;
    _orderedSegAssetsByEntry[entryId] = parsed.segNames;
    _controlAssetsByEntry[entryId] = parsed.controlNames;
    if (!await localM3u8.exists()) {
      await localM3u8.writeAsString(parsed.localPlaylist);
    }
  }

  ({
    String localPlaylist,
    Map<String, String> remoteByName,
    List<String> segNames,
    List<String> controlNames,
    List<double> durations,
  }) _parsePlaylistToLocalTemplate(String playlistText, String baseUrl) {
    final rawLines = playlistText.split(RegExp(r'\r?\n'));
    final localLines = <String>[];
    final remoteByName = <String, String>{};
    final segNames = <String>[];
    final controlNames = <String>[];
    final durations = <double>[];

    int segCounter = 0;
    int keyCounter = 0;
    double pendingDuration = 6.0;

    final tagUriRe = RegExp(r'^(#EXT-X-(?:KEY|MAP)):(.*)$', caseSensitive: false);
    final attrUriRe =
        RegExp('URI\\s*=\\s*["\']([^"\']+)["\']', caseSensitive: false);
    final extinfRe = RegExp(r'^#EXTINF:([\d.]+)', caseSensitive: false);

    for (final raw in rawLines) {
      final line = raw.trim();
      if (line.isEmpty) {
        localLines.add('');
        continue;
      }
      final em = extinfRe.firstMatch(line);
      if (em != null) {
        pendingDuration = double.tryParse(em.group(1)!) ?? 6.0;
        localLines.add(line);
        continue;
      }
      final tm = tagUriRe.firstMatch(line);
      if (tm != null) {
        final am = attrUriRe.firstMatch(tm.group(2)!);
        if (am != null) {
          final abs = _resolveAbsoluteUrl(am.group(1)!, baseUrl);
          if (abs.startsWith('http')) {
            final isMap = tm.group(1)!.toUpperCase().contains('MAP');
            final name = isMap
                ? 'init_${keyCounter++}.mp4'
                : 'key_${keyCounter++}.key';
            remoteByName[name] = abs;
            controlNames.add(name);
            final prefixLen = tm.group(1)!.length + 1;
            localLines.add(
              line.replaceRange(
                prefixLen + am.start,
                prefixLen + am.end,
                'URI="$name"',
              ),
            );
            continue;
          }
        }
        localLines.add(line);
        continue;
      }
      if (line.startsWith('#')) {
        localLines.add(line);
        continue;
      }
      final segAbs = _resolveAbsoluteUrl(line, baseUrl);
      if (segAbs.startsWith('http')) {
        final idxStr = (segCounter++).toString().padLeft(5, '0');
        final localName = 'seg_$idxStr.ts';
        remoteByName[localName] = segAbs;
        segNames.add(localName);
        durations.add(pendingDuration);
        localLines.add(localName);
      } else {
        localLines.add(line);
      }
    }

    return (
      localPlaylist: localLines.join('\n'),
      remoteByName: remoteByName,
      segNames: segNames,
      controlNames: controlNames,
      durations: durations,
    );
  }

  Future<bool> _maybeStartAutoCacheWorker(String entryId) async {
    final settings = CacheSettingsService.instance.settings;
    if (!settings.streamCacheEnabled) return false;

    final entry = getById(entryId);
    if (entry == null || entry.status == CacheEntryStatus.completed) {
      return false;
    }

    final netKind = await DeviceEnvService.instance.getNetworkKind();
    if (netKind == NetworkKind.none) {
      CacheTelemetry.instance.logNetworkPolicy(
        action: 'pause_offline',
        networkKind: netKind.name,
        wifiOnly: settings.wifiOnlyAutoCache,
        title: entry.title,
      );
      return false;
    }
    if (settings.wifiOnlyAutoCache &&
        netKind == NetworkKind.cellular &&
        !_allowCellularForCurrentSession) {
      _updateEntry(
        entryId,
        (e) => e.copyWith(
          status: e.completedSegments > 0
              ? CacheEntryStatus.playable
              : CacheEntryStatus.paused,
        ),
      );
      await _persist();
      cellularNoticeNotifier.value = '当前处于移动网络，仅 Wi-Fi 自动缓存已暂停。点击可继续本次缓存';
      CacheTelemetry.instance.logNetworkPolicy(
        action: 'pause_cellular',
        networkKind: netKind.name,
        wifiOnly: settings.wifiOnlyAutoCache,
        title: entry.title,
      );
      return true;
    }

    if (_workerCancelTokens.containsKey(entryId)) return false;
    if (entry.isHls) {
      _startHlsPriorityWorker(entryId, concurrency: 2);
    }
    return false;
  }

  /// 用户点击移动网络下“仍要继续本次缓存”
  Future<void> allowCellularForSession(String? entryId) async {
    _allowCellularForCurrentSession = true;
    cellularNoticeNotifier.value = null;
    if (entryId != null && entryId.isNotEmpty) {
      await _maybeStartAutoCacheWorker(entryId);
    }
  }

  /// 更新播放进度焦点，驱动优先前后分片窗口预取与拖动缓存观测
  void updatePlaybackPosition(
    String? entryId,
    Duration position,
    Duration duration,
  ) {
    if (entryId == null || entryId.isEmpty) return;
    final entry = getById(entryId);
    if (entry == null || entry.totalSegments <= 0) return;

    int targetSeg = 0;
    if (entry.segmentDurations.isNotEmpty) {
      double acc = 0;
      final targetSec = position.inMilliseconds / 1000.0;
      for (int i = 0; i < entry.segmentDurations.length; i++) {
        acc += entry.segmentDurations[i];
        if (acc >= targetSec) {
          targetSeg = i;
          break;
        }
        targetSeg = i;
      }
    } else if (duration.inMilliseconds > 0) {
      targetSeg = ((position.inMilliseconds / duration.inMilliseconds) *
              entry.totalSegments)
          .floor()
          .clamp(0, entry.totalSegments - 1);
    }

    final prevFocus = _focusSegByEntry[entryId] ?? 0;
    _focusSegByEntry[entryId] = targetSeg;
    if ((targetSeg - prevFocus).abs() > 2) {
      final hitLocal = entry.cachedSegments.contains(targetSeg);
      CacheTelemetry.instance.logSeekCacheEvent(
        entryId: entryId,
        targetSegment: targetSeg,
        hitLocal: hitLocal,
        positionSec: position.inSeconds,
      );
    }
  }

  void _startHlsPriorityWorker(String entryId, {required int concurrency}) {
    final token = CancelToken();
    _workerCancelTokens[entryId] = token;

    () async {
      try {
        final cur0 = getById(entryId);
        if (cur0 == null) return;

        // 控制文件（密钥 / init_mp4）先补全
        final controls = _controlAssetsByEntry[entryId] ?? const [];
        final remote = _remoteAssetsByEntry[entryId] ?? const {};
        for (final name in controls) {
          if (token.isCancelled) break;
          final f = File('${cur0.localDir}/$name');
          if (await f.exists() && await f.length() > 0) continue;
          final url = remote[name];
          if (url != null && url.isNotEmpty) {
            await _fetchAndCacheAssetCoalesced(
              entry: cur0,
              assetName: name,
              remoteUrl: url,
            );
          }
        }

        Future<void> worker() async {
          while (!token.isCancelled) {
            final cur = getById(entryId);
            if (cur == null || cur.status == CacheEntryStatus.cancelled) break;

            // 检查自动缓存网络策略（手动下载不受仅 Wi-Fi 限制）
            if (cur.category == CacheCategory.autoStreamCache) {
              final settings = CacheSettingsService.instance.settings;
              if (!settings.streamCacheEnabled) break;
              final net = await DeviceEnvService.instance.getNetworkKind();
              if (net == NetworkKind.none ||
                  (settings.wifiOnlyAutoCache &&
                      net == NetworkKind.cellular &&
                      !_allowCellularForCurrentSession)) {
                _autoPausedByNetwork.add(entryId);
                _updateEntry(
                  entryId,
                  (e) => e.copyWith(
                    status: e.completedSegments > 0
                        ? CacheEntryStatus.playable
                        : CacheEntryStatus.paused,
                  ),
                );
                break;
              }
            }

            final nextIdx = _pickNextSegmentIndex(entryId);
            if (nextIdx == null) break;
            final claimKey = '$entryId#$nextIdx';
            if (_claimedWorkerSegments.contains(claimKey)) {
              await Future.delayed(const Duration(milliseconds: 20));
              continue;
            }
            _claimedWorkerSegments.add(claimKey);
            try {
              final segNames = _orderedSegAssetsByEntry[entryId] ?? const [];
              if (nextIdx >= segNames.length) break;
              final assetName = segNames[nextIdx];
              final existingFile = File('${cur.localDir}/$assetName');
              if (await existingFile.exists() &&
                  await existingFile.length() > 0) {
                final len = await existingFile.length();
                _updateEntry(entryId, (e) {
                  if (e.cachedSegments.contains(nextIdx)) return e;
                  final nextSet = Set<int>.from(e.cachedSegments)..add(nextIdx);
                  final done = nextSet.length;
                  final total = e.totalSegments > 0 ? e.totalSegments : 1;
                  final allDone =
                      e.totalSegments > 0 && done >= e.totalSegments;
                  return e.copyWith(
                    cachedSegments: nextSet,
                    completedSegments: done,
                    downloadedBytes: e.downloadedBytes + len,
                    progress: allDone ? 1.0 : (done / total).clamp(0.0, 0.99),
                    status: allDone ? CacheEntryStatus.completed : e.status,
                    completedAt: allDone
                        ? DateTime.now().millisecondsSinceEpoch
                        : null,
                  );
                });
                continue;
              }

              final remoteUrl = remote[assetName];
              if (remoteUrl == null || remoteUrl.isEmpty) break;
              final resBytes = await _fetchAndCacheAssetCoalesced(
                entry: cur,
                assetName: assetName,
                remoteUrl: remoteUrl,
                segIdx: nextIdx,
              );
              if (resBytes == null) {
                // 自动缓存配额触发或网络短暂出错则暂停，支持后续断点续传
                if (cur.category == CacheCategory.autoStreamCache) {
                  _updateEntry(
                    entryId,
                    (e) => e.copyWith(
                      status: e.completedSegments > 0
                          ? CacheEntryStatus.playable
                          : CacheEntryStatus.paused,
                    ),
                  );
                  break;
                } else {
                  throw Exception('分片下载失败: $assetName');
                }
              }
            } finally {
              _claimedWorkerSegments.remove(claimKey);
            }
          }
        }

        await Future.wait(List.generate(concurrency, (_) => worker()));

        final after = getById(entryId);
        if (after != null &&
            after.category == CacheCategory.manualDownload) {
          _activeManualDownloads.remove(entryId);
          _syncKeepAlive();
          CacheTelemetry.instance.record('DOWNLOAD_TASK_DONE', payload: {
            'entryId': entryId,
            'bytes': after.downloadedBytes,
            'segments': after.completedSegments.toString() + '/' + after.totalSegments.toString(),
            'mode': 'hls',
            'cancelled': token.isCancelled,
          });
        }
        if (after != null && !token.isCancelled) {
          if (after.totalSegments > 0 &&
              after.completedSegments >= after.totalSegments) {
            final rep = await verifyIntegrity(after);
            _updateEntry(
              entryId,
              (e) => e.copyWith(
                status: rep.valid
                    ? CacheEntryStatus.completed
                    : CacheEntryStatus.failed,
                progress: rep.valid ? 1.0 : e.progress,
                completedAt:
                    rep.valid ? DateTime.now().millisecondsSinceEpoch : null,
                errorMessage: rep.valid ? null : rep.reason,
                clearError: rep.valid,
              ),
            );
          } else if (after.category == CacheCategory.autoStreamCache &&
              after.completedSegments > 0 &&
              after.status == CacheEntryStatus.caching) {
            _updateEntry(
              entryId,
              (e) => e.copyWith(status: CacheEntryStatus.playable),
            );
          }
          await _persist();
        }
      } catch (e) {
        final cur = getById(entryId);
        if (cur != null && !token.isCancelled) {
          _updateEntry(
            entryId,
            (x) => x.copyWith(
              status: CacheEntryStatus.failed,
              errorMessage: e.toString().replaceFirst('Exception: ', ''),
            ),
          );
          await _persist();
        }
      } finally {
        _workerCancelTokens.remove(entryId);
      }
    }();
  }

  int? _pickNextSegmentIndex(String entryId) {
    final entry = getById(entryId);
    final segs = _orderedSegAssetsByEntry[entryId] ?? const [];
    if (entry == null || segs.isEmpty) return null;
    final total = segs.length;
    final focus = (_focusSegByEntry[entryId] ?? 0).clamp(0, total - 1);

    bool needs(int idx) =>
        idx >= 0 &&
        idx < total &&
        !entry.cachedSegments.contains(idx) &&
        !_claimedWorkerSegments.contains('$entryId#$idx');

    for (int i = focus; i <= math.min(total - 1, focus + 6); i++) {
      if (needs(i)) return i;
    }
    for (int i = math.max(0, focus - 2); i < focus; i++) {
      if (needs(i)) return i;
    }
    for (int i = focus + 7; i < total; i++) {
      if (needs(i)) return i;
    }
    for (int i = 0; i < focus - 2; i++) {
      if (needs(i)) return i;
    }
    return null;
  }

  /// 退出播放时释放保护并根据设置决定暂停缓存（保留已缓存分片断点）或清理
  Future<void> onPlaybackExited(String? entryId) async {
    if (_activePlaybackEntryId == entryId) {
      _activePlaybackEntryId = null;
    }
    final settings = CacheSettingsService.instance.settings;
    if (entryId != null) {
      final cur = getById(entryId);
      if (cur != null &&
          cur.category == CacheCategory.autoStreamCache &&
          !settings.continueCacheOnExit &&
          cur.status == CacheEntryStatus.caching) {
        _workerCancelTokens[entryId]?.cancel('playback exited');
        _workerCancelTokens.remove(entryId);
        _updateEntry(
          entryId,
          (e) => e.copyWith(
            status: e.completedSegments > 0
                ? CacheEntryStatus.playable
                : CacheEntryStatus.paused,
          ),
        );
        await _persist();
      }
    }
    if (settings.cleanupTriggers.contains(CleanupTrigger.onExitPlayback)) {
      await runAutoCleanup(trigger: CleanupTrigger.onExitPlayback);
    }
  }

  /// 手动下载任务入队（持久化 `CacheCategory.manualDownload`，永不被自动清理误删）
  Future<VideoCacheEntry> enqueueManualDownload({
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
    await init();
    for (final e in _entries) {
      if (e.category == CacheCategory.manualDownload &&
          e.source == source &&
          e.vodId == vodId &&
          e.episodeIndex == episodeIndex) {
        if (e.status == CacheEntryStatus.completed) {
          final rep = await verifyIntegrity(e);
          if (rep.valid) return e;
        }
        if (e.status == CacheEntryStatus.caching ||
            e.status == CacheEntryStatus.queued) {
          return e;
        }
        if (e.status == CacheEntryStatus.paused ||
            e.status == CacheEntryStatus.failed ||
            e.status == CacheEntryStatus.cancelled) {
          await resumeOrRetryEntry(e.id);
          return getById(e.id) ?? e;
        }
      }
    }

    final id = 'dl_${DateTime.now().millisecondsSinceEpoch}_$episodeIndex';
    final cacheKey = VideoCacheEntry.buildCacheKey(
      source: source,
      vodId: vodId,
      line: line,
      episodeIndex: episodeIndex,
    );
    final dir = await _entryDir(id, create: true);
    final now = DateTime.now().millisecondsSinceEpoch;
    final entry = VideoCacheEntry(
      id: id,
      cacheKey: cacheKey,
      category: CacheCategory.manualDownload,
      title: title,
      cleanTitle: VideoCacheEntry.cleanTitleText(title),
      episodeTitle: episodeTitle,
      episodeIndex: episodeIndex,
      source: source,
      vodId: vodId,
      line: line,
      sourceName: sourceName,
      poster: poster,
      rawEpisodeUrl: rawEpisodeUrl,
      localDir: dir.path,
      entryFile: 'index.m3u8',
      status: CacheEntryStatus.queued,
      progress: 0.0,
      downloadedBytes: 0,
      totalBytes: 0,
      completedSegments: 0,
      totalSegments: 0,
      createdAt: now,
      lastAccessedAt: now,
    );
    _entries.insert(0, entry);
    await _persist();
    notifyListeners();
    CacheTelemetry.instance.record('DOWNLOAD_ENQUEUED', payload: {
      'entryId': entry.id,
      'title': entry.title,
      'episodeIndex': entry.episodeIndex,
      'source': entry.source,
      'vodId': entry.vodId,
    });
    _scheduleQueueDispatch();
    return entry;
  }

  /// 队列调度：按集数 episodeIndex 升序（同集数按加入时间）依次执行，
  /// 并发上限 manualMaxConcurrent，保证「一次选多集时优先下载第 1 集」。
  /// 250ms 防抖窗口：批量入队时合并调度，确保按完整集数顺序排队。
  /// 队列有活动任务时维持系统级下载保活（前台服务），空闲时释放
  void _syncKeepAlive() {
    final pending = manualPendingCount;
    if (pending > 0) {
      final speed = manualAggregateSpeedBytesPerSec;
      final eta = manualAggregateEtaSeconds;
      final detail = (speed > 0
              ? '下载中 ' +
                  (speed >= 1048576
                      ? (speed / 1048576).toStringAsFixed(1) + ' MB/s'
                      : (speed / 1024).toStringAsFixed(0) + ' KB/s')
              : '等待中') +
          (eta != null ? ' · 剩余约' + (eta >= 60 ? (eta ~/ 60).toString() + '分钟' : eta.toString() + '秒') : '') +
          ' · 共' + pending.toString() + '个任务';
      unawaited(DeviceEnvService.instance
          .startDownloadKeepAlive('离线下载进行中', detail));
    } else {
      unawaited(DeviceEnvService.instance.stopDownloadKeepAlive());
    }
  }

  void _scheduleQueueDispatch() {
    _queueDebounce?.cancel();
    _queueDebounce = Timer(const Duration(milliseconds: 250), () {
      unawaited(_dispatchManualQueue());
    });
  }

  Future<void> _dispatchManualQueue() async {
    _syncKeepAlive();
    while (!_manualQueuePaused) {
      final freeSlots = manualMaxConcurrent - _activeManualDownloads.length;
      if (freeSlots <= 0) return;
      final pending = _entries
          .where((e) =>
              e.category == CacheCategory.manualDownload &&
              e.status == CacheEntryStatus.queued &&
              !_activeManualDownloads.contains(e.id))
          .toList(growable: false);
      if (pending.isEmpty) return;
      pending.sort((a, b) {
        final byEp = a.episodeIndex.compareTo(b.episodeIndex);
        if (byEp != 0) return byEp;
        return a.createdAt.compareTo(b.createdAt);
      });
      final take = pending.take(freeSlots).toList(growable: false);
      CacheTelemetry.instance.record('DOWNLOAD_QUEUE_DISPATCH', payload: {
        'order': take.map((e) => '#' + (e.episodeIndex + 1).toString()).join(','),
        'pendingTotal': pending.length,
        'concurrency': manualMaxConcurrent,
      });
      for (final e in take) {
        _activeManualDownloads.add(e.id);
        unawaited(_runManualDownloadAndRelease(e.id));
      }
      if (_activeManualDownloads.length >= manualMaxConcurrent) return;
    }
  }

  Future<void> _runManualDownloadAndRelease(String entryId) async {
    try {
      await _startManualEntryDownload(entryId);
      // HLS 分片 worker 为后台长跑任务：占用队列槽位直到 worker 的 CancelToken 释放
      var guard = 0;
      while (_workerCancelTokens.containsKey(entryId) && guard < 3600) {
        await Future.delayed(const Duration(milliseconds: 500));
        guard++;
      }
    } catch (e) {
      final x = getById(entryId);
      if (x != null && x.status == CacheEntryStatus.queued) {
        _updateEntry(entryId, (cur) => cur.copyWith(
            status: CacheEntryStatus.failed, errorMessage: e.toString()));
        await _persist();
      }
    } finally {
      _activeManualDownloads.remove(entryId);
      unawaited(_dispatchManualQueue());
    }
  }

  /// 启动一个手动下载条目：已有 HLS 断点则续传分片，否则从头解析下载
  Future<void> _startManualEntryDownload(String entryId) async {
    final entry = getById(entryId);
    if (entry == null) return;
    _recordSample(entryId, entry.downloadedBytes);
    if (entry.isHls &&
        entry.resolvedMediaUrl.isNotEmpty &&
        await File(entry.localDir + '/index.m3u8').exists()) {
      await _populateRemoteHlsMap(
          entryId, entry.resolvedMediaUrl, entry.resolvedHeaders);
      _updateEntry(
        entryId,
        (e) => e.copyWith(status: CacheEntryStatus.caching, clearError: true),
      );
      _startHlsPriorityWorker(entryId, concurrency: 4);
      return;
    }
    await _executeManualDownload(entryId);
  }

  /// 杀进程恢复：把中断的 caching/queued 任务重新入队
  Future<void> _requeueInterruptedManualDownloads() async {
    var requeued = 0;
    for (final e in _entries) {
      if (e.category != CacheCategory.manualDownload) continue;
      if (e.status == CacheEntryStatus.caching ||
          e.status == CacheEntryStatus.queued) {
        _updateEntry(
          e.id,
          (x) => x.copyWith(
            status: CacheEntryStatus.queued,
            clearError: true,
            errorMessage: e.status == CacheEntryStatus.caching
                ? '上次下载被中断，已自动恢复断点续传'
                : e.errorMessage,
          ),
        );
        requeued++;
      }
    }
    if (requeued > 0) {
      await _persist();
      CacheTelemetry.instance.record('DOWNLOAD_RECOVERY_REQUEUE', payload: {
        'count': requeued,
        'note': '杀进程/重启后自动恢复排队（断点续传）',
      });
      _scheduleQueueDispatch();
    }
  }

  /// 网络恢复看门狗：断网期间的暂停任务在网络恢复后自动续跑
  void _startNetworkWatchdog() {
    _networkWatchdog?.cancel();
    _networkWatchdog = Timer.periodic(const Duration(seconds: 10), (_) async {
      final net = await DeviceEnvService.instance.getNetworkKind();
      if (net == NetworkKind.none) return;
      var changed = false;
      for (final id in _autoPausedByNetwork.toList()) {
        final e = getById(id);
        if (e == null) {
          _autoPausedByNetwork.remove(id);
          continue;
        }
        if (net == NetworkKind.cellular &&
            CacheSettingsService.instance.settings.wifiOnlyAutoCache &&
            !_allowCellularForCurrentSession) {
          continue;
        }
        if (e.category == CacheCategory.autoStreamCache &&
            (e.status == CacheEntryStatus.paused ||
                e.status == CacheEntryStatus.playable)) {
          _autoPausedByNetwork.remove(id);
          unawaited(_maybeStartAutoCacheWorker(id));
          changed = true;
        }
      }
      for (final e in _entries) {
        if (e.category == CacheCategory.manualDownload &&
            e.status == CacheEntryStatus.paused &&
            (e.errorMessage ?? '').contains('网络')) {
          _updateEntry(e.id, (x) => x.copyWith(status: CacheEntryStatus.queued));
          changed = true;
        }
      }
      if (changed) {
        await _persist();
        unawaited(_dispatchManualQueue());
      }
    });
  }

  // ===== 速度 / 剩余时间采样 =====
  void _recordSample(String entryId, int bytes) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final prev = _speedSamples[entryId];
    if (prev == null) {
      _speedSamples[entryId] = _SpeedSample(now, bytes, 0);
      return;
    }
    final dtMs = now - prev.lastMs;
    if (dtMs < 800) return;
    final db = bytes - prev.lastBytes;
    final inst = db > 0 ? db * 1000.0 / dtMs : 0.0;
    var smoothed = prev.bytesPerSec <= 0
        ? inst
        : prev.bytesPerSec * 0.6 + inst * 0.4;
    if (db <= 0 && now - prev.lastMs > 15000) {
      smoothed = smoothed * 0.5;
      if (smoothed < 1024) smoothed = 0;
    }
    _speedSamples[entryId] = _SpeedSample(now, bytes, smoothed);
    _syncKeepAlive();
  }

  double speedBytesPerSecond(String entryId) =>
      _speedSamples[entryId]?.bytesPerSec ?? 0.0;

  int? etaSecondsFor(String entryId) {
    final e = getById(entryId);
    if (e == null || e.status == CacheEntryStatus.completed) return null;
    final speed = speedBytesPerSecond(entryId);
    if (speed <= 0) return null;
    int remaining = 0;
    if (e.totalBytes > e.downloadedBytes) {
      remaining = e.totalBytes - e.downloadedBytes;
    } else if (e.isHls &&
        e.totalSegments > 0 &&
        e.completedSegments < e.totalSegments) {
      final avg = e.completedSegments > 0
          ? e.downloadedBytes ~/ e.completedSegments
          : 512 * 1024;
      remaining = (e.totalSegments - e.completedSegments) * avg;
    }
    if (remaining <= 0) return null;
    return (remaining / speed).ceil();
  }

  // ===== 批量操作 =====
  Future<void> pauseAllManualDownloads() async {
    _manualQueuePaused = true;
    var n = 0;
    for (final e in _entries) {
      if (e.category != CacheCategory.manualDownload) continue;
      if (e.status == CacheEntryStatus.caching) {
        _workerCancelTokens[e.id]?.cancel('pause all');
        _workerCancelTokens.remove(e.id);
        _activeManualDownloads.remove(e.id);
      }
      if (e.status == CacheEntryStatus.caching ||
          e.status == CacheEntryStatus.queued) {
        _updateEntry(e.id, (x) => x.copyWith(
            status: CacheEntryStatus.paused, errorMessage: '已暂停（全部）'));
        n++;
      }
    }
    await _persist();
    CacheTelemetry.instance
        .record('DOWNLOAD_BATCH_OP', payload: {'op': 'pause_all', 'affected': n});
    _syncKeepAlive();
    notifyListeners();
  }

  Future<void> resumeAllManualDownloads() async {
    _manualQueuePaused = false;
    var n = 0;
    for (final e in _entries) {
      if (e.category != CacheCategory.manualDownload) continue;
      if (e.status == CacheEntryStatus.paused ||
          e.status == CacheEntryStatus.cancelled ||
          e.status == CacheEntryStatus.failed) {
        _updateEntry(e.id,
            (x) => x.copyWith(status: CacheEntryStatus.queued, clearError: true));
        n++;
      }
    }
    await _persist();
    CacheTelemetry.instance
        .record('DOWNLOAD_BATCH_OP', payload: {'op': 'resume_all', 'affected': n});
    _scheduleQueueDispatch();
    _syncKeepAlive();
    notifyListeners();
  }

  Future<int> deleteManualEntries(List<String> ids) async {
    var n = 0;
    for (final id in ids) {
      final e = getById(id);
      if (e == null || e.category != CacheCategory.manualDownload) continue;
      await deleteEntry(id);
      n++;
    }
    CacheTelemetry.instance
        .record('DOWNLOAD_BATCH_OP', payload: {'op': 'delete_batch', 'affected': n});
    return n;
  }

  Future<int> deleteAllManualDownloads() async {
    final ids = _entries
        .where((e) => e.category == CacheCategory.manualDownload)
        .map((e) => e.id)
        .toList(growable: false);
    final n = await deleteManualEntries(ids);
    CacheTelemetry.instance.record('DOWNLOAD_BATCH_OP',
        payload: {'op': 'delete_all', 'affected': n, 'autoCacheKept': true});
    return n;
  }

  /// 公开：按条目 id 取统一回环播放地址（离线连播复用同一取流逻辑）
  String? publicLoopbackUrl(String entryId) {
    final e = getById(entryId);
    if (e == null) return null;
    return _loopbackUrlForEntry(e);
  }

  /// 标记当前离线连播激活条目（用于清理保护与埋点定位）
  Future<void> markActiveOfflineEntry(String? entryId) async {
    _activePlaybackEntryId = entryId;
    if (entryId != null) {
      _updateEntry(entryId,
          (e) => e.copyWith(lastAccessedAt: DateTime.now().millisecondsSinceEpoch));
      await _persist();
    }
  }

  /// 同一部剧已完整下载的集数（离线连播/选集专用，按集数升序）
  Future<List<VideoCacheEntry>> offlineSeriesEntries({
    required String source,
    required String vodId,
    required String title,
  }) async {
    await init();
    final all = downloadedEpisodesOfSeries(
      source: source,
      vodId: vodId,
      title: title,
    );
    final list = <VideoCacheEntry>[];
    for (final e in all) {
      if (e.status != CacheEntryStatus.completed) continue;
      final rep = await verifyIntegrity(e);
      if (rep.valid) list.add(e);
    }
    return list;
  }

  /// 同一部剧已下载/可回看的集数（离线连播与选集用）
  List<VideoCacheEntry> downloadedEpisodesOfSeries({
    required String source,
    required String vodId,
    required String title,
  }) {
    final clean = VideoCacheEntry.cleanTitleText(title);
    final list = _entries.where((e) {
      if (e.category != CacheCategory.manualDownload) return false;
      if (!e.hasPlayableCache && e.status != CacheEntryStatus.completed) {
        return false;
      }
      final exact = source.isNotEmpty &&
          vodId.isNotEmpty &&
          e.source == source &&
          e.vodId == vodId;
      final byTitle = !exact && clean.isNotEmpty && e.cleanTitle == clean;
      return exact || byTitle;
    }).toList()
      ..sort((a, b) => a.episodeIndex.compareTo(b.episodeIndex));
    return list;
  }

  double get manualOverallProgress {
    final all = _entries
        .where((e) => e.category == CacheCategory.manualDownload)
        .toList(growable: false);
    if (all.isEmpty) return 0;
    int done = 0, total = 0;
    for (final e in all) {
      final t = e.totalBytes > 0
          ? e.totalBytes
          : (e.totalSegments * 512 * 1024);
      if (t <= 0) continue;
      total += t;
      done += (t * e.progress.clamp(0.0, 1.0)).round();
    }
    return total > 0 ? (done / total).clamp(0.0, 1.0) : 0;
  }

  int get manualAggregateSpeedBytesPerSec {
    var sum = 0.0;
    for (final e in _entries) {
      if (e.category == CacheCategory.manualDownload &&
          e.status == CacheEntryStatus.caching) {
        sum += speedBytesPerSecond(e.id);
      }
    }
    return sum.round();
  }

  int? get manualAggregateEtaSeconds {
    final speed = manualAggregateSpeedBytesPerSec;
    if (speed <= 0) return null;
    var remainingBytes = 0;
    for (final e in _entries) {
      if (e.category != CacheCategory.manualDownload) continue;
      if (e.status == CacheEntryStatus.completed) continue;
      final t = e.totalBytes > 0
          ? e.totalBytes
          : (e.totalSegments > 0 ? e.totalSegments * 512 * 1024 : 0);
      remainingBytes += (t * (1 - e.progress.clamp(0.0, 1.0))).round();
    }
    if (remainingBytes <= 0) return null;
    return (remainingBytes / speed).ceil();
  }

  bool get manualQueuePaused => _manualQueuePaused;

  int get manualPendingCount => _entries
      .where((e) =>
          e.category == CacheCategory.manualDownload &&
          (e.status == CacheEntryStatus.caching ||
              e.status == CacheEntryStatus.queued))
      .length;

  Future<void> _executeManualDownload(String entryId) async {
    final entry = getById(entryId);
    if (entry == null) return;
    final cancelToken = CancelToken();
    _workerCancelTokens[entryId] = cancelToken;
    _updateEntry(
      entryId,
      (e) => e.copyWith(status: CacheEntryStatus.caching, clearError: true),
    );
    try {
      String mediaUrl = entry.resolvedMediaUrl;
      Map<String, String> headers =
          Map<String, String>.from(entry.resolvedHeaders);
      String playType = '';
      if (mediaUrl.isEmpty) {
        final resolved = await _resolveRemotePlayUrl(entry.rawEpisodeUrl);
        if (resolved == null) throw Exception('未获取到有效播放地址');
        if (resolved.needPanLogin) throw Exception('需先在后台登录网盘账号');
        mediaUrl = resolved.playUrl;
        headers = resolved.headers;
        playType = resolved.playType;
      }

      final dir = await _entryDir(entryId, create: true);
      final looksHls = await _shouldProbeAsHls(
        mediaUrl,
        headers,
        playType: playType,
      );

      if (looksHls) {
        final hlsMeta = await _fetchAndParseHls(entryId, mediaUrl, headers, dir);
        if (hlsMeta != null) {
          _updateEntry(
            entryId,
            (e) => e.copyWith(
              resolvedMediaUrl: hlsMeta.effectiveUrl,
              resolvedHeaders: headers,
              isHls: true,
              entryFile: 'index.m3u8',
              totalSegments: hlsMeta.totalSegments,
              segmentDurations: hlsMeta.durations,
            ),
          );
          _workerCancelTokens.remove(entryId);
          _startHlsPriorityWorker(entryId, concurrency: 4);
          return;
        }
      }

      // MP4 直链下载
      final filePath = '${dir.path}/video.mp4';
      _updateEntry(
        entryId,
        (e) => e.copyWith(
          resolvedMediaUrl: mediaUrl,
          resolvedHeaders: headers,
          isHls: false,
          entryFile: 'video.mp4',
        ),
      );
      await _dio.download(
        mediaUrl,
        filePath,
        cancelToken: cancelToken,
        options: Options(headers: headers),
        onReceiveProgress: (received, total) {
          _recordSample(entryId, received);
          _updateEntry(
            entryId,
            (e) => e.copyWith(
              downloadedBytes: received,
              totalBytes: total > 0 ? total : e.totalBytes,
              progress: total > 0 ? (received / total).clamp(0.0, 0.99) : 0.0,
            ),
          );
        },
      );
      final size = await File(filePath).length();
      _updateEntry(
        entryId,
        (e) => e.copyWith(
          status: CacheEntryStatus.completed,
          progress: 1.0,
          downloadedBytes: size,
          totalBytes: size,
          completedSegments: 1,
          totalSegments: 1,
          completedAt: DateTime.now().millisecondsSinceEpoch,
        ),
      );
      await _persist();
      CacheTelemetry.instance.record('DOWNLOAD_TASK_DONE', payload: {
        'entryId': entryId,
        'bytes': size,
        'mode': 'mp4',
      });
    } catch (e) {
      _updateEntry(
        entryId,
        (x) => x.copyWith(
          status: cancelToken.isCancelled
              ? CacheEntryStatus.cancelled
              : CacheEntryStatus.failed,
          errorMessage: cancelToken.isCancelled
              ? '已取消'
              : e.toString().replaceFirst('Exception: ', ''),
        ),
      );
      await _persist();
    } finally {
      _workerCancelTokens.remove(entryId);
    }
  }

  Future<void> cancelEntry(String id) async {
    _workerCancelTokens[id]?.cancel('user cancelled');
    _workerCancelTokens.remove(id);
    _updateEntry(
      id,
      (e) => e.copyWith(
        status: e.category == CacheCategory.autoStreamCache &&
                e.completedSegments > 0
            ? CacheEntryStatus.playable
            : CacheEntryStatus.cancelled,
        errorMessage: '已暂停',
      ),
    );
    await _persist();
  }

  Future<void> resumeOrRetryEntry(String id) async {
    final entry = getById(id);
    if (entry == null) return;
    if (entry.category == CacheCategory.manualDownload) {
      _manualQueuePaused = false;
      _updateEntry(id,
          (e) => e.copyWith(status: CacheEntryStatus.queued, clearError: true));
      await _persist();
      _scheduleQueueDispatch();
      return;
    }
    _allowCellularForCurrentSession = true;
    await _prepareAndResumeAutoCache(entry);
  }

  Future<void> deleteEntry(String id) async {
    _workerCancelTokens[id]?.cancel('deleted');
    _workerCancelTokens.remove(id);
    final entry = getById(id);
    _entries.removeWhere((e) => e.id == id);
    _speedSamples.remove(id);
    _activeManualDownloads.remove(id);
    _autoPausedByNetwork.remove(id);
    _remoteAssetsByEntry.remove(id);
    _orderedSegAssetsByEntry.remove(id);
    _controlAssetsByEntry.remove(id);
    _focusSegByEntry.remove(id);
    if (entry != null && entry.localDir.isNotEmpty) {
      try {
        final d = Directory(entry.localDir);
        if (await d.exists()) await d.delete(recursive: true);
      } catch (_) {}
    }
    await _persist();
    notifyListeners();
  }

  /// 自动清理（严格只删除 autoStreamCache 且避开正在播放 & 下一集预缓存保护项）
  Future<({int deletedCount, int freedBytes})> runAutoCleanup({
    required CleanupTrigger trigger,
    bool forceAllAuto = false,
  }) async {
    await init();
    final settings = CacheSettingsService.instance.settings;
    final now = DateTime.now().millisecondsSinceEpoch;
    final expireMs = settings.retentionHours * 3600 * 1000;
    final totalCapBytes = settings.maxTotalCacheMb * 1024 * 1024;

    final protectedIds = <String>{
      if (_activePlaybackEntryId != null) _activePlaybackEntryId!,
      if (_protectedPreloadEntryId != null) _protectedPreloadEntryId!,
    };
    final protectedKeys = <String>[];
    for (final pid in protectedIds) {
      final p = getById(pid);
      if (p != null) protectedKeys.add(p.cacheKey);
    }

    int manualUntouched = manualEntries.length;
    final toDelete = <VideoCacheEntry>[];

    // 1) 过期 / 失败 / 全清候选（严格排除 manualDownload 和受保护条目）
    for (final e in _entries) {
      if (e.category != CacheCategory.autoStreamCache) continue;
      if (protectedIds.contains(e.id)) continue;
      final expired = (now - e.lastAccessedAt) > expireMs;
      final dead = e.status == CacheEntryStatus.failed ||
          e.status == CacheEntryStatus.cancelled;
      if (forceAllAuto || expired || dead) {
        toDelete.add(e);
      }
    }

    // 2) 若自动缓存总量超配额或磁盘低于阈值，按 LRU（优先删已看完/最久未访问）继续淘汰
    int remainingAutoBytes = autoStreamEntries
        .where((e) => !toDelete.contains(e))
        .fold<int>(0, (s, e) => s + e.downloadedBytes);

    final freeDisk = await DeviceEnvService.instance.getAvailableStorageBytes();
    final minFreeBytes = settings.minFreeDiskMb * 1024 * 1024;
    final lowDiskNeedBytes =
        (freeDisk >= 0 && freeDisk < minFreeBytes) ? (minFreeBytes - freeDisk) : 0;

    if (remainingAutoBytes > totalCapBytes || lowDiskNeedBytes > 0) {
      final lruCandidates = _entries
          .where((e) =>
              e.category == CacheCategory.autoStreamCache &&
              !protectedIds.contains(e.id) &&
              !toDelete.contains(e))
          .toList()
        ..sort((a, b) => a.lastAccessedAt.compareTo(b.lastAccessedAt));

      int extraFreed = 0;
      for (final c in lruCandidates) {
        if (remainingAutoBytes <= totalCapBytes &&
            extraFreed >= lowDiskNeedBytes) {
          break;
        }
        toDelete.add(c);
        remainingAutoBytes -= c.downloadedBytes;
        extraFreed += c.downloadedBytes;
      }
    }

    int freedBytes = 0;
    for (final victim in toDelete) {
      freedBytes += victim.downloadedBytes;
      await deleteEntry(victim.id);
    }

    CacheTelemetry.instance.logAutoCleanupRun(
      trigger: forceAllAuto ? 'manual_clear_auto' : trigger.name,
      deletedCount: toDelete.length,
      freedBytes: freedBytes,
      manualUntouchedCount: manualUntouched,
      protectedKeys: protectedKeys,
    );
    return (deletedCount: toDelete.length, freedBytes: freedBytes);
  }

  /// 仅用于测试：完整重置单例状态（模拟冷启动）
  @visibleForTesting
  Future<void> debugResetForTest() async {
    for (final t in _workerCancelTokens.values) {
      t.cancel('reset');
    }
    _workerCancelTokens.clear();
    _queueDebounce?.cancel();
    _networkWatchdog?.cancel();
    _networkWatchdog = null;
    _entries.clear();
    _remoteAssetsByEntry.clear();
    _orderedSegAssetsByEntry.clear();
    _controlAssetsByEntry.clear();
    _focusSegByEntry.clear();
    _inFlightAssetFetches.clear();
    _claimedWorkerSegments.clear();
    _speedSamples.clear();
    _activeManualDownloads.clear();
    _autoPausedByNetwork.clear();
    _manualQueuePaused = false;
    _allowCellularForCurrentSession = false;
    _activePlaybackEntryId = null;
    _protectedPreloadEntryId = null;
    _initialized = false;
  }

  /// 仅用于测试预置条目与清理校验
  @visibleForTesting
  Future<void> debugInsertEntryForTest(
    VideoCacheEntry entry, {
    String? activePlaybackId,
    String? protectedPreloadId,
  }) async {
    _entries.removeWhere((e) => e.id == entry.id);
    _entries.add(entry);
    if (activePlaybackId != null) _activePlaybackEntryId = activePlaybackId;
    if (protectedPreloadId != null) _protectedPreloadEntryId = protectedPreloadId;
    await _persist();
  }

  String? _pickHighestVariantUrl(String text, String baseUrl) {
    final lines = text.split(RegExp(r'\r?\n')).map((l) => l.trim()).toList();
    int bestBw = -1;
    String? bestUrl;
    for (int i = 0; i < lines.length; i++) {
      final line = lines[i];
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        final bwMatch = RegExp(r'BANDWIDTH\s*=\s*(\d+)', caseSensitive: false)
            .firstMatch(line);
        final bw = int.tryParse(bwMatch?.group(1) ?? '0') ?? 0;
        for (int j = i + 1; j < lines.length; j++) {
          if (lines[j].isEmpty || lines[j].startsWith('#')) continue;
          if (bw >= bestBw) {
            bestBw = bw;
            bestUrl = _resolveAbsoluteUrl(lines[j], baseUrl);
          }
          break;
        }
      }
    }
    return bestUrl;
  }

  String _resolveAbsoluteUrl(String ref, String baseUrl) {
    final trimmed = ref.trim();
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return trimmed;
    }
    try {
      return Uri.parse(baseUrl).resolve(trimmed).toString();
    } catch (_) {
      return trimmed;
    }
  }
}

/// 速度采样：指数平滑样本
class _SpeedSample {
  final int lastMs;
  final int lastBytes;
  final double bytesPerSec;
  const _SpeedSample(this.lastMs, this.lastBytes, this.bytesPerSec);
}
