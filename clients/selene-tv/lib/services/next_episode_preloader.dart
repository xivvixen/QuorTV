import 'dart:async';
import 'dart:io';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';
import 'tvbox_service.dart';
import 'user_data_service.dart';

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

class _CachedEpData {
  final String token;
  final String cacheKey;
  final String rewrittenPlaylist;
  final Map<String, File> cachedFiles; // localName -> cached File
  final Map<String, String> remoteUrlBySeg; // localName -> upstream URL
  final Map<String, String> headers;
  final bool isDirectFile;
  final String directRemoteUrl;
  final File? directPrefixFile;

  _CachedEpData({
    required this.token,
    required this.cacheKey,
    required this.rewrittenPlaylist,
    required this.cachedFiles,
    required this.remoteUrlBySeg,
    required this.headers,
    this.isDirectFile = false,
    this.directRemoteUrl = '',
    this.directPrefixFile,
  });
}

/// 下一集自动预加载与本地回环缓存服务（无侵入、单集滑动缓存上限）
class NextEpisodePreloader {
  NextEpisodePreloader._();
  static final NextEpisodePreloader instance = NextEpisodePreloader._();

  final ValueNotifier<PreloadStatus> statusNotifier =
      ValueNotifier<PreloadStatus>(PreloadStatus.idle);
  final ValueNotifier<String?> readyCacheKeyNotifier =
      ValueNotifier<String?>(null);

  final Dio _dio = Dio(
    BaseOptions(
      connectTimeout: const Duration(seconds: 8),
      receiveTimeout: const Duration(seconds: 15),
      followRedirects: true,
    ),
  );

  HttpServer? _server;
  int _port = 0;
  final Map<String, _CachedEpData> _entriesByToken = {};
  final Map<String, _CachedEpData> _entriesByKey = {};
  String _inFlightKey = '';

  Future<void> _ensureServerStarted() async {
    if (_server != null) return;
    _server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    _port = _server!.port;
    _server!.listen(_handleLoopbackRequest);
  }

  Future<void> _handleLoopbackRequest(HttpRequest req) async {
    try {
      final segments = req.uri.pathSegments;
      if (segments.length < 3 || segments[0] != 'ep') {
        req.response.statusCode = HttpStatus.notFound;
        await req.response.close();
        return;
      }
      final token = segments[1];
      final asset = segments[2];
      final entry = _entriesByToken[token];
      if (entry == null) {
        req.response.statusCode = HttpStatus.notFound;
        await req.response.close();
        return;
      }

      if (asset == 'index.m3u8' && !entry.isDirectFile) {
        req.response.headers.contentType =
            ContentType('application', 'vnd.apple.mpegurl', charset: 'utf-8');
        req.response.write(entry.rewrittenPlaylist);
        await req.response.close();
        return;
      }

      if (entry.isDirectFile && asset == 'media.mp4') {
        final rangeHdr = req.headers.value(HttpHeaders.rangeHeader);
        final prefixFile = entry.directPrefixFile;
        if (prefixFile != null && await prefixFile.exists()) {
          final prefixLen = await prefixFile.length();
          if (rangeHdr != null) {
            final m = RegExp(r'bytes=(\d+)-(\d*)').firstMatch(rangeHdr);
            if (m != null) {
              final start = int.tryParse(m.group(1)!) ?? 0;
              final endParsed = int.tryParse(m.group(2) ?? '');
              if (start == 0 && (endParsed == null || endParsed < prefixLen)) {
                // 让后续完整文件通过上游代理支持任意 Range，若只是开头探针可直接返回已缓存前缀
                if (endParsed != null && endParsed < prefixLen) {
                  final data = await prefixFile.readAsBytes();
                  final slice = data.sublist(0, endParsed + 1);
                  req.response.statusCode = HttpStatus.partialContent;
                  req.response.headers.set('Accept-Ranges', 'bytes');
                  req.response.headers.set('Content-Range', 'bytes 0-$endParsed/*');
                  req.response.headers.contentLength = slice.length;
                  req.response.add(slice);
                  await req.response.close();
                  return;
                }
              }
            }
          }
        }
        await _proxyRemoteStream(req, entry.directRemoteUrl, entry.headers);
        return;
      }

      final cachedFile = entry.cachedFiles[asset];
      if (cachedFile != null && await cachedFile.exists()) {
        final bytes = await cachedFile.readAsBytes();
        req.response.headers.contentType = asset.endsWith('.key')
            ? ContentType.binary
            : ContentType('video', 'mp2t');
        req.response.headers.contentLength = bytes.length;
        req.response.add(bytes);
        await req.response.close();
        return;
      }

      final remoteUrl = entry.remoteUrlBySeg[asset];
      if (remoteUrl != null && remoteUrl.isNotEmpty) {
        await _proxyRemoteStream(req, remoteUrl, entry.headers);
        return;
      }

      req.response.statusCode = HttpStatus.notFound;
      await req.response.close();
    } catch (_) {
      try {
        req.response.statusCode = HttpStatus.badGateway;
        await req.response.close();
      } catch (_) {}
    }
  }

  Future<void> _proxyRemoteStream(
    HttpRequest req,
    String targetUrl,
    Map<String, String> headers,
  ) async {
    final fwdHeaders = Map<String, String>.from(headers);
    final range = req.headers.value(HttpHeaders.rangeHeader);
    if (range != null && range.isNotEmpty) {
      fwdHeaders['Range'] = range;
    }
    final resp = await _dio.get<ResponseBody>(
      targetUrl,
      options: Options(
        headers: fwdHeaders,
        responseType: ResponseType.stream,
        validateStatus: (s) => s != null && s < 500,
      ),
    );
    req.response.statusCode = resp.statusCode ?? 200;
    final ct = resp.headers.value('content-type');
    if (ct != null) req.response.headers.set('Content-Type', ct);
    final cl = resp.headers.value('content-length');
    if (cl != null) req.response.headers.set('Content-Length', cl);
    final cr = resp.headers.value('content-range');
    if (cr != null) req.response.headers.set('Content-Range', cr);
    final ar = resp.headers.value('accept-ranges');
    if (ar != null) req.response.headers.set('Accept-Ranges', ar);
    await resp.data!.stream.forEach((chunk) {
      req.response.add(chunk);
    });
    await req.response.close();
  }

  bool isReady(String cacheKey) => _entriesByKey.containsKey(cacheKey);

  PreloadedEpisodeResult? getPreloaded(String cacheKey) {
    final entry = _entriesByKey[cacheKey];
    if (entry == null || _port <= 0) return null;
    if (entry.isDirectFile) {
      return PreloadedEpisodeResult(
        playUrl: 'http://127.0.0.1:$_port/ep/${entry.token}/media.mp4',
        headers: const {},
      );
    }
    return PreloadedEpisodeResult(
      playUrl: 'http://127.0.0.1:$_port/ep/${entry.token}/index.m3u8',
      headers: const {},
    );
  }

  Future<void> clearAll() async {
    _entriesByToken.clear();
    _entriesByKey.clear();
    _inFlightKey = '';
    statusNotifier.value = PreloadStatus.idle;
    readyCacheKeyNotifier.value = null;
    try {
      final tmp = await getTemporaryDirectory();
      final dir = Directory('${tmp.path}/lunatv_preload_cache');
      if (await dir.exists()) {
        await dir.delete(recursive: true);
      }
    } catch (_) {}
  }

  Future<void> preloadEpisode({
    required String cacheKey,
    required String rawEpisodeUrl,
  }) async {
    if (rawEpisodeUrl.isEmpty || rawEpisodeUrl == 'tvbox:lazy') return;
    if (_entriesByKey.containsKey(cacheKey)) {
      readyCacheKeyNotifier.value = cacheKey;
      statusNotifier.value = PreloadStatus.ready;
      return;
    }
    if (_inFlightKey == cacheKey) return;
    _inFlightKey = cacheKey;
    statusNotifier.value = PreloadStatus.preloading;

    try {
      await _ensureServerStarted();
      String playUrl = rawEpisodeUrl;
      Map<String, String> headers = {};

      if (TvboxService.isLazyPlayUrl(playUrl)) {
        final resolved = await TvboxService.resolvePlayUrl(playUrl)
            .timeout(const Duration(seconds: 9));
        if (resolved.isPanLoginRequired) {
          throw Exception('需登录网盘');
        }
        playUrl = resolved.playUrl;
        headers = Map<String, String>.from(resolved.headers);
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

      if (playUrl.isEmpty || playUrl == 'tvbox:lazy') {
        throw Exception('无效播放地址');
      }

      // 保持最多 2 条缓存记录，清理更老缓存
      while (_entriesByKey.length >= 2) {
        final oldestKey = _entriesByKey.keys.first;
        final old = _entriesByKey.remove(oldestKey);
        if (old != null) _entriesByToken.remove(old.token);
      }

      final token = 'tok_${DateTime.now().millisecondsSinceEpoch}';
      final tmp = await getTemporaryDirectory();
      final epDir = Directory('${tmp.path}/lunatv_preload_cache/$token');
      await epDir.create(recursive: true);

      final looksHls = !playUrl.contains('/proxy/remux') &&
          (playUrl.toLowerCase().contains('.m3u8') ||
              playUrl.contains('/api/tvbox/proxy'));

      if (looksHls) {
        final resp = await _dio.get<String>(
          playUrl,
          options: Options(headers: headers, responseType: ResponseType.plain),
        );
        String playlistText = resp.data ?? '';
        String baseUrl = resp.realUri.toString().isNotEmpty
            ? resp.realUri.toString()
            : playUrl;
        if (playlistText.trimLeft().startsWith('#EXTM3U')) {
          final variant = _pickHighestVariantUrl(playlistText, baseUrl);
          if (variant != null) {
            final sub = await _dio.get<String>(
              variant,
              options:
                  Options(headers: headers, responseType: ResponseType.plain),
            );
            if ((sub.data ?? '').trimLeft().startsWith('#EXTM3U')) {
              playlistText = sub.data!;
              baseUrl = sub.realUri.toString().isNotEmpty
                  ? sub.realUri.toString()
                  : variant;
            }
          }

          final entry = await _buildHlsPreloadEntry(
            token: token,
            cacheKey: cacheKey,
            playlistText: playlistText,
            baseUrl: baseUrl,
            headers: headers,
            epDir: epDir,
          );
          _entriesByToken[token] = entry;
          _entriesByKey[cacheKey] = entry;
          readyCacheKeyNotifier.value = cacheKey;
          statusNotifier.value = PreloadStatus.ready;
          return;
        }
      }

      // Direct MP4 / Remux：预取前 1.5MB 并建立回环代理入口
      final prefixFile = File('${epDir.path}/prefix.bin');
      final r = await _dio.get<List<int>>(
        playUrl,
        options: Options(
          headers: {...headers, 'Range': 'bytes=0-1572863'},
          responseType: ResponseType.bytes,
          validateStatus: (s) => s != null && s < 400,
        ),
      );
      if ((r.data ?? const []).isNotEmpty) {
        await prefixFile.writeAsBytes(Uint8List.fromList(r.data!));
      }
      final entry = _CachedEpData(
        token: token,
        cacheKey: cacheKey,
        rewrittenPlaylist: '',
        cachedFiles: const {},
        remoteUrlBySeg: const {},
        headers: headers,
        isDirectFile: true,
        directRemoteUrl: playUrl,
        directPrefixFile: prefixFile,
      );
      _entriesByToken[token] = entry;
      _entriesByKey[cacheKey] = entry;
      readyCacheKeyNotifier.value = cacheKey;
      statusNotifier.value = PreloadStatus.ready;
    } catch (_) {
      statusNotifier.value = PreloadStatus.failed;
    } finally {
      if (_inFlightKey == cacheKey) _inFlightKey = '';
    }
  }

  Future<_CachedEpData> _buildHlsPreloadEntry({
    required String token,
    required String cacheKey,
    required String playlistText,
    required String baseUrl,
    required Map<String, String> headers,
    required Directory epDir,
  }) async {
    final lines = playlistText.split(RegExp(r'\r?\n'));
    final rewritten = <String>[];
    final remoteUrlBySeg = <String, String>{};
    final toPrefetch = <String, String>{};
    int segIdx = 0;
    int keyIdx = 0;
    final tagUriRe = RegExp(r'^(#EXT-X-(?:KEY|MAP)):(.*)$', caseSensitive: false);
    final attrUriRe = RegExp('URI\\s*=\\s*["\']([^"\']+)["\']', caseSensitive: false);

    for (final raw in lines) {
      final line = raw.trim();
      if (line.isEmpty) {
        rewritten.add('');
        continue;
      }
      final tagMatch = tagUriRe.firstMatch(line);
      if (tagMatch != null) {
        final attrMatch = attrUriRe.firstMatch(tagMatch.group(2)!);
        if (attrMatch != null) {
          final abs = _resolveAbsoluteUrl(attrMatch.group(1)!, baseUrl);
          if (abs.startsWith('http')) {
            final name = 'key_${keyIdx++}.key';
            remoteUrlBySeg[name] = abs;
            toPrefetch[name] = abs;
            final localUrl = 'http://127.0.0.1:$_port/ep/$token/$name';
            final replaced = line.replaceRange(
              tagMatch.start + tagMatch.group(1)!.length + 1 + attrMatch.start,
              tagMatch.start + tagMatch.group(1)!.length + 1 + attrMatch.end,
              'URI="$localUrl"',
            );
            rewritten.add(replaced);
            continue;
          }
        }
        rewritten.add(line);
        continue;
      }
      if (line.startsWith('#')) {
        rewritten.add(line);
        continue;
      }
      final abs = _resolveAbsoluteUrl(line, baseUrl);
      if (abs.startsWith('http')) {
        final name = 'seg_${segIdx++}.ts';
        remoteUrlBySeg[name] = abs;
        if (segIdx <= 4) {
          toPrefetch[name] = abs;
        }
        rewritten.add('http://127.0.0.1:$_port/ep/$token/$name');
      } else {
        rewritten.add(line);
      }
    }

    final cachedFiles = <String, File>{};
    await Future.wait(
      toPrefetch.entries.map((e) async {
        try {
          final r = await _dio.get<List<int>>(
            e.value,
            options: Options(headers: headers, responseType: ResponseType.bytes),
          );
          if (r.data != null && r.data!.isNotEmpty) {
            final f = File('${epDir.path}/${e.key}');
            await f.writeAsBytes(Uint8List.fromList(r.data!));
            cachedFiles[e.key] = f;
          }
        } catch (_) {}
      }),
    );

    return _CachedEpData(
      token: token,
      cacheKey: cacheKey,
      rewrittenPlaylist: rewritten.join('\n'),
      cachedFiles: cachedFiles,
      remoteUrlBySeg: remoteUrlBySeg,
      headers: headers,
    );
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
