import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'api_service.dart';
import 'user_data_service.dart';

class TvboxRepo {
  final String id;
  final String name;
  final String kind;
  final String sourceUrl;
  final String parentId;
  final int siteCount;
  final bool enabled;
  final List<TvboxRepo> children;

  TvboxRepo({
    required this.id,
    required this.name,
    required this.kind,
    required this.sourceUrl,
    required this.parentId,
    required this.siteCount,
    required this.enabled,
    this.children = const [],
  });

  factory TvboxRepo.fromJson(Map<String, dynamic> json) {
    final rawChildren = json['children'];
    final List<TvboxRepo> childList = rawChildren is List
        ? rawChildren
            .whereType<Map>()
            .map((e) => TvboxRepo.fromJson(Map<String, dynamic>.from(e)))
            .toList()
        : const [];
    return TvboxRepo(
      id: (json['id'] ?? '').toString(),
      name: (json['name'] ?? json['id'] ?? '未命名仓库').toString(),
      kind: (json['kind'] ?? 'single').toString(),
      sourceUrl: (json['source_url'] ?? '').toString(),
      parentId: (json['parent_id'] ?? '').toString(),
      siteCount: (json['site_count'] is num)
          ? (json['site_count'] as num).toInt()
          : int.tryParse('${json['site_count'] ?? 0}') ?? 0,
      enabled: json['enabled'] == true || json['enabled'] == 1,
      children: childList,
    );
  }

  bool get isMulti => kind == 'multi' || kind == 'warehouse';
}

class TvboxSite {
  final String key;
  final String name;
  final String type;
  final String repoId;
  final bool enabled;
  final bool searchable;
  final bool? probeOk;
  final int? probeLatencyMs;

  TvboxSite({
    required this.key,
    required this.name,
    required this.type,
    required this.repoId,
    required this.enabled,
    required this.searchable,
    this.probeOk,
    this.probeLatencyMs,
  });

  factory TvboxSite.fromJson(Map<String, dynamic> json) {
    final probe = json['probe'];
    bool? ok;
    int? ms;
    if (probe is Map) {
      if (probe.containsKey('ok')) ok = probe['ok'] == true;
      if (probe['latency_ms'] is num) {
        ms = (probe['latency_ms'] as num).toInt();
      }
    }
    return TvboxSite(
      key: (json['key'] ?? '').toString(),
      name: (json['name'] ?? json['key'] ?? '未命名线路').toString(),
      type: (json['type'] ?? 'cms').toString(),
      repoId: (json['repo_id'] ?? '').toString(),
      enabled: json['enabled'] == true || json['enabled'] == 1,
      searchable: json['searchable'] == true || json['searchable'] == 1,
      probeOk: ok,
      probeLatencyMs: ms,
    );
  }

  String get engineBadge {
    switch (type) {
      case 'spider_jar':
        return 'JAR';
      case 'spider_js':
        return 'JS';
      case 'spider_py':
        return 'PY';
      case 'tvbox_t4':
        return 'T4';
      case 'quark':
        return '网盘';
      case 'm3u8':
        return 'M3U8';
      case 'cms_xml':
        return 'XML';
      case 'cms_html':
        return 'HTML';
      default:
        return 'CMS';
    }
  }
}

class TvboxCategory {
  final String typeId;
  final String typeName;

  TvboxCategory({required this.typeId, required this.typeName});

  factory TvboxCategory.fromJson(Map<String, dynamic> json) {
    return TvboxCategory(
      typeId: (json['type_id'] ?? '').toString(),
      typeName: (json['type_name'] ?? '').toString(),
    );
  }
}

class TvboxVodItem {
  final String vodId;
  final String vodName;
  final String vodPic;
  final String vodRemarks;
  final String vodYear;
  final String typeName;

  TvboxVodItem({
    required this.vodId,
    required this.vodName,
    required this.vodPic,
    required this.vodRemarks,
    required this.vodYear,
    required this.typeName,
  });

  factory TvboxVodItem.fromJson(Map<String, dynamic> json) {
    return TvboxVodItem(
      vodId: (json['vod_id'] ?? '').toString(),
      vodName: (json['vod_name'] ?? '').toString(),
      vodPic: (json['vod_pic'] ?? '').toString(),
      vodRemarks: (json['vod_remarks'] ?? '').toString(),
      vodYear: (json['vod_year'] ?? '').toString(),
      typeName: (json['type_name'] ?? '').toString(),
    );
  }
}

class TvboxHomeResult {
  final List<TvboxCategory> classes;
  final List<TvboxVodItem> list;
  final Map<String, dynamic> filters;

  TvboxHomeResult({
    required this.classes,
    required this.list,
    required this.filters,
  });
}

class TvboxCategoryResult {
  final int page;
  final int pagecount;
  final List<TvboxVodItem> list;

  TvboxCategoryResult({
    required this.page,
    required this.pagecount,
    required this.list,
  });
}

class TvboxResolvedPlay {
  final String playUrl;
  final String directUrl;
  final Map<String, String> headers;
  final String type;
  final bool isPanLoginRequired;

  TvboxResolvedPlay({
    required this.playUrl,
    required this.directUrl,
    required this.headers,
    this.type = '',
    this.isPanLoginRequired = false,
  });
}

class TvboxService {
  static dynamic _unwrap(dynamic raw) {
    if (raw is Map && raw.containsKey('ok') && raw.containsKey('data')) {
      if (raw['ok'] != true) {
        final err = raw['error'];
        final msg = err is Map ? (err['message'] ?? '请求失败') : '请求失败';
        throw Exception(msg.toString());
      }
      return raw['data'];
    }
    return raw;
  }

  static Future<String> _cleanServerUrl() async {
    final s = await UserDataService.getServerUrl();
    if (s == null || s.isEmpty) return '';
    return s.endsWith('/') ? s.substring(0, s.length - 1) : s;
  }

  static Future<List<TvboxRepo>> getRepos({BuildContext? context}) async {
    final resp = await ApiService.get<dynamic>(
      '/api/tvbox/repos',
      context: context,
    );
    if (!resp.success || resp.data == null) {
      throw Exception(resp.message ?? '获取仓库列表失败');
    }
    final data = _unwrap(resp.data);
    if (data is List) {
      return data
          .whereType<Map>()
          .map((e) => TvboxRepo.fromJson(Map<String, dynamic>.from(e)))
          .toList();
    }
    return const [];
  }

  static Future<void> expandRepo(String repoId, {BuildContext? context}) async {
    final resp = await ApiService.post<dynamic>(
      '/api/tvbox/repos/${Uri.encodeComponent(repoId)}/expand',
      body: const {},
      context: context,
    );
    if (!resp.success) {
      throw Exception(resp.message ?? '展开子仓失败');
    }
    _unwrap(resp.data);
  }

  static Future<void> importRepo({
    required String url,
    String? name,
    bool expandFirst = true,
    BuildContext? context,
  }) async {
    final resp = await ApiService.post<dynamic>(
      '/api/tvbox/repos/import',
      body: {
        'url': url.trim(),
        if (name != null && name.trim().isNotEmpty) 'name': name.trim(),
        'expandFirst': expandFirst,
      },
      context: context,
    );
    if (!resp.success) {
      throw Exception(resp.message ?? '导入仓库失败');
    }
    _unwrap(resp.data);
  }

  static Future<List<TvboxSite>> getSites({
    String? repoId,
    bool enabledOnly = true,
    BuildContext? context,
  }) async {
    final qp = <String, String>{};
    if (repoId != null && repoId.isNotEmpty) qp['repo_id'] = repoId;
    if (enabledOnly) qp['enabled'] = '1';

    final resp = await ApiService.get<dynamic>(
      '/api/tvbox/sites',
      queryParameters: qp,
      context: context,
    );
    if (!resp.success || resp.data == null) {
      throw Exception(resp.message ?? '获取线路列表失败');
    }
    final data = _unwrap(resp.data);
    if (data is List) {
      return data
          .whereType<Map>()
          .map((e) => TvboxSite.fromJson(Map<String, dynamic>.from(e)))
          .toList();
    }
    return const [];
  }

  static const String _shelfCacheKey = 'selene_tvbox_shelf_v1';
  static const int _shelfTtlMs = 6 * 60 * 60 * 1000;

  static Future<Map<String, dynamic>?> loadShelfSnapshot() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_shelfCacheKey);
      if (raw == null || raw.isEmpty) return null;
      final dec = jsonDecode(raw);
      if (dec is! Map) return null;
      final savedAt = (dec['savedAt'] as num?)?.toInt() ?? 0;
      if (DateTime.now().millisecondsSinceEpoch - savedAt > _shelfTtlMs) {
        return null;
      }
      final reposRaw = dec['repos'] as List? ?? const [];
      final sitesRaw = dec['sites'] as List? ?? const [];
      final repos = reposRaw
          .whereType<Map>()
          .map((e) => TvboxRepo.fromJson(Map<String, dynamic>.from(e)))
          .toList();
      final sites = sitesRaw
          .whereType<Map>()
          .map((e) => TvboxSite.fromJson(Map<String, dynamic>.from(e)))
          .toList();
      final hasQuark = dec['hasQuark'] == true;
      return {'repos': repos, 'sites': sites, 'hasQuark': hasQuark};
    } catch (_) {
      return null;
    }
  }

  static Future<void> saveShelfSnapshot({
    required List<Map<String, dynamic>> rawRepos,
    required List<Map<String, dynamic>> rawSites,
    required bool hasQuark,
  }) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(
        _shelfCacheKey,
        jsonEncode({
          'savedAt': DateTime.now().millisecondsSinceEpoch,
          'repos': rawRepos,
          'sites': rawSites,
          'hasQuark': hasQuark,
        }),
      );
    } catch (_) {}
  }

  static Future<void> clearShelfSnapshot() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_shelfCacheKey);
    } catch (_) {}
  }

  static Future<bool> hasQuarkLoggedIn() async {
    try {
      final resp = await ApiService.get<dynamic>('/api/tvbox/pan/providers');
      if (!resp.success || resp.data == null) return false;
      final data = _unwrap(resp.data);
      if (data is List) {
        return data.any(
            (e) => e is Map && e['id'] == 'quark' && e['logged_in'] == true);
      }
    } catch (_) {}
    return false;
  }

  static Future<bool> resetLineCooldown(String siteKey) async {
    if (siteKey.isEmpty) return false;
    final resp = await ApiService.post<dynamic>(
      '/api/tvbox/lines/cooldown/reset?site=${Uri.encodeComponent(siteKey)}',
      body: const {},
    );
    return resp.success;
  }

  static Future<TvboxHomeResult> getSiteHome(
    String siteKey, {
    bool nocache = false,
    BuildContext? context,
  }) async {
    final qp = <String, String>{'site': siteKey};
    if (nocache) qp['nocache'] = '1';
    final resp = await ApiService.get<dynamic>(
      '/api/tvbox/home',
      queryParameters: qp,
      context: context,
    );
    if (!resp.success || resp.data == null) {
      throw Exception(resp.message ?? '加载线路首页失败');
    }
    final data = _unwrap(resp.data) as Map<String, dynamic>;
    final rawClasses = data['class'] as List? ?? const [];
    final rawList = data['list'] as List? ?? const [];
    final filters = data['filters'] is Map
        ? Map<String, dynamic>.from(data['filters'] as Map)
        : <String, dynamic>{};

    return TvboxHomeResult(
      classes: rawClasses
          .whereType<Map>()
          .map((e) => TvboxCategory.fromJson(Map<String, dynamic>.from(e)))
          .toList(),
      list: rawList
          .whereType<Map>()
          .map((e) => TvboxVodItem.fromJson(Map<String, dynamic>.from(e)))
          .toList(),
      filters: filters,
    );
  }

  static Future<TvboxCategoryResult> getSiteCategory(
    String siteKey,
    String tid, {
    int page = 1,
    Map<String, String>? extend,
    bool nocache = false,
    BuildContext? context,
  }) async {
    final qp = <String, String>{
      'site': siteKey,
      'tid': tid,
      'page': page.toString(),
    };
    if (extend != null && extend.isNotEmpty) {
      qp['extend'] = jsonEncode(extend);
    }
    if (nocache) qp['nocache'] = '1';
    final resp = await ApiService.get<dynamic>(
      '/api/tvbox/category',
      queryParameters: qp,
      context: context,
    );
    if (!resp.success || resp.data == null) {
      throw Exception(resp.message ?? '加载分类失败');
    }
    final data = _unwrap(resp.data) as Map<String, dynamic>;
    final rawList = data['list'] as List? ?? const [];
    return TvboxCategoryResult(
      page: (data['page'] is num) ? (data['page'] as num).toInt() : page,
      pagecount:
          (data['pagecount'] is num) ? (data['pagecount'] as num).toInt() : 1,
      list: rawList
          .whereType<Map>()
          .map((e) => TvboxVodItem.fromJson(Map<String, dynamic>.from(e)))
          .toList(),
    );
  }

  static Future<List<TvboxVodItem>> searchSite(
    String siteKey,
    String wd, {
    BuildContext? context,
  }) async {
    final resp = await ApiService.get<dynamic>(
      '/api/tvbox/search',
      queryParameters: {
        'sites': siteKey,
        'wd': wd.trim(),
      },
      context: context,
    );
    if (!resp.success || resp.data == null) {
      throw Exception(resp.message ?? '站内搜索失败');
    }
    final data = _unwrap(resp.data) as Map<String, dynamic>;
    final rawList = data['list'] as List? ?? const [];
    return rawList
        .whereType<Map>()
        .map((e) => TvboxVodItem.fromJson(Map<String, dynamic>.from(e)))
        .toList();
  }

  /// 上报一次播放：线路键、解析耗时、一次偏好计数。
  /// 服务端按成功率/速度/偏好/新鲜度加权，下次自动选线与搜索结果排序会更偏向这条线路。
  /// 失败一律静默，绝不影响播放。
  static void reportPlay(String siteKey, {bool ok = true, int ms = 0}) {
    if (siteKey.isEmpty) return;
    unawaited(
      ApiService.post<dynamic>(
        '/api/tvbox/lines/record',
        body: {'site': siteKey, 'ok': ok, 'ms': ms, 'plays': ok ? 1 : 0},
      ).catchError((_) => ApiResponse<dynamic>(success: false, message: '')),
    );
  }

  static bool isLazyPlayUrl(String rawUrl) {
    return rawUrl.startsWith('/api/tvbox/play') ||
        rawUrl.contains('/api/tvbox/play?');
  }

  /// 解析 TVBox 惰性播放地址 `/api/tvbox/play?...`
  static Future<TvboxResolvedPlay> resolvePlayUrl(String rawUrl) async {
    if (!isLazyPlayUrl(rawUrl)) {
      return TvboxResolvedPlay(
        playUrl: rawUrl,
        directUrl: rawUrl,
        headers: const {},
      );
    }

    String endpoint = rawUrl;
    final idx = rawUrl.indexOf('/api/tvbox/play');
    if (idx > 0) {
      endpoint = rawUrl.substring(idx);
    }

    final stopwatch = Stopwatch()..start();
    final siteKey = Uri.tryParse(endpoint)?.queryParameters['site'] ?? '';
    final ApiResponse<dynamic> resp;
    try {
      resp = await ApiService.get<dynamic>(endpoint);
    } catch (e) {
      reportPlay(siteKey, ok: false);
      rethrow;
    }
    if (!resp.success || resp.data == null) {
      reportPlay(siteKey, ok: false);
      throw Exception(resp.message ?? '解析播放地址失败');
    }
    reportPlay(siteKey, ok: true, ms: stopwatch.elapsedMilliseconds);
    final data = _unwrap(resp.data) as Map<String, dynamic>;
    final directUrl = (data['url'] ?? '').toString();
    final proxyUrl = (data['proxy_url'] ?? '').toString();
    final playType = (data['type'] ?? '').toString();
    final parseVal = data['parse'];
    final isPanLogin = parseVal == 'pan_login';

    final Map<String, String> headers = {};
    if (data['headers'] is Map) {
      (data['headers'] as Map).forEach((k, v) {
        if (v != null) headers[k.toString()] = v.toString();
      });
    }

    final baseUrl = await _cleanServerUrl();
    final cookies = await UserDataService.getCookies();

    String finalPlayUrl = directUrl;
    Map<String, String> finalHeaders = headers;

    if (proxyUrl.isNotEmpty) {
      if (proxyUrl.startsWith('/')) {
        finalPlayUrl = baseUrl.isNotEmpty ? '$baseUrl$proxyUrl' : proxyUrl;
      } else {
        finalPlayUrl = proxyUrl;
      }
      finalHeaders = {
        if (cookies != null && cookies.isNotEmpty) 'Cookie': cookies,
      };
    }

    return TvboxResolvedPlay(
      playUrl: finalPlayUrl,
      directUrl: directUrl.isNotEmpty ? directUrl : finalPlayUrl,
      headers: finalHeaders,
      type: playType,
      isPanLoginRequired: isPanLogin,
    );
  }

  /// 构建可访问的绝对图片地址（支持 `/api/tvbox/img?...` 与外链代理兜底）并同步 Cookie 缓存
  static Future<String> resolveImageUrl(String rawUrl, {String? title}) async {
    await UserDataService.getCookies();
    final base = await _cleanServerUrl();
    final raw = rawUrl.trim();
    final safeTitle = (title ?? '').trim();

    if (raw.isEmpty) {
      if (base.isNotEmpty && safeTitle.isNotEmpty) {
        return '$base/api/tvbox/img?title=${Uri.encodeComponent(safeTitle)}';
      }
      return '';
    }
    if (raw.startsWith('/api/tvbox/')) {
      var u = raw;
      if (safeTitle.isNotEmpty &&
          u.startsWith('/api/tvbox/img?') &&
          !u.contains('&title=') &&
          !u.contains('?title=')) {
        u = '$u&title=${Uri.encodeComponent(safeTitle)}';
      }
      return base.isNotEmpty ? '$base$u' : u;
    }
    final norm = raw.startsWith('//') ? 'https:$raw' : raw;
    if (base.isNotEmpty && norm.startsWith('http')) {
      final tp = safeTitle.isNotEmpty ? '&title=${Uri.encodeComponent(safeTitle)}' : '';
      return '$base/api/tvbox/img?url=${Uri.encodeComponent(norm)}$tp';
    }
    return norm;
  }

  /// 线路排行：服务端 line_stats 统计（成功率/取址速度/使用偏好/新鲜度加权），按综合分降序
  static Future<List<Map<String, dynamic>>> getLineRank() async {
    try {
      final resp = await ApiService.get<dynamic>(
        '/api/tvbox/lines/rank',
        fromJson: (dynamic raw) {
          final body = raw is Map ? raw : const {};
          final inner = body['data'];
          final lines = inner is Map ? inner['lines'] : null;
          if (lines is List) {
            return lines
                .whereType<Map>()
                .map((e) => Map<String, dynamic>.from(e))
                .toList();
          }
          return <Map<String, dynamic>>[];
        },
      );
      final data = resp.data;
      if (!resp.success || data is! List) return const [];
      return data.cast<Map<String, dynamic>>();
    } catch (_) {
      return const [];
    }
  }

  /// 调用后端 `/api/tvbox/probe-stream` 快速检测延迟、速率与真实分辨率
  static Future<Map<String, dynamic>?> probeStream({
    String? siteKey,
    String? id,
    String? url,
  }) async {
    final qp = <String, String>{};
    if (siteKey != null && siteKey.isNotEmpty && id != null && id.isNotEmpty) {
      qp['site'] = siteKey.replaceFirst('tvbox:', '');
      qp['id'] = id;
    } else if (url != null && url.isNotEmpty) {
      qp['url'] = url;
    } else {
      return null;
    }
    final resp = await ApiService.get<dynamic>(
      '/api/tvbox/probe-stream',
      queryParameters: qp,
    );
    if (!resp.success || resp.data == null) return null;
    final data = _unwrap(resp.data);
    if (data is Map) return Map<String, dynamic>.from(data);
    return null;
  }

  static Map<String, String>? authHeadersForUrl(String url) {
    if (!url.contains('/api/tvbox/')) return null;
    final cookies = UserDataService.getCookiesSync();
    if (cookies != null && cookies.isNotEmpty) {
      return {'Cookie': cookies};
    }
    return null;
  }
}
