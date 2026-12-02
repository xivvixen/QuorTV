import 'api_service.dart';

/// 一条弹幕（时间轴 + 样式 + 文本）
class DanmakuComment {
  final int timeMs;
  final int mode;
  final int color;
  final String content;

  const DanmakuComment({
    required this.timeMs,
    required this.mode,
    required this.color,
    required this.content,
  });

  factory DanmakuComment.fromJson(Map<String, dynamic> json) {
    return DanmakuComment(
      timeMs: (json['timeMs'] as num?)?.toInt() ?? 0,
      mode: (json['mode'] as num?)?.toInt() ?? 1,
      color: (json['color'] as num?)?.toInt() ?? 0xFFFFFF,
      content: (json['content'] ?? '').toString(),
    );
  }
}

class DanmakuCandidate {
  final String provider;
  final String display;
  final String mediaId;
  final String title;
  final int? year;
  final double matchScore;

  const DanmakuCandidate({
    required this.provider,
    this.display = '',
    required this.mediaId,
    required this.title,
    this.year,
    this.matchScore = 0,
  });

  factory DanmakuCandidate.fromJson(Map<String, dynamic> json) {
    return DanmakuCandidate(
      provider: (json['provider'] ?? '').toString(),
      display: (json['display'] ?? json['provider'] ?? '').toString(),
      mediaId: (json['mediaId'] ?? '').toString(),
      title: (json['title'] ?? '').toString(),
      year: (json['year'] as num?)?.toInt(),
      matchScore: (json['matchScore'] as num?)?.toDouble() ?? 0,
    );
  }
}

class DanmakuSettingsData {
  final bool enabled;
  final double area; // 0.33 | 0.5 | 1.0
  final double opacity; // 0.4 ~ 1.0
  final double speed; // 0.5 | 0.75 | 1.0 | 1.5 | 2.0
  final double fontSize; // 0.7 | 0.85 | 1.0 | 1.2 | 1.4
  final double density; // 0.25 | 0.5 | 0.75 | 1.0
  final bool preventOverlap;
  final List<String> enabledSources;

  static const List<String> allSources = [
    'bilibili',
    'tencent',
    'iqiyi',
    'youku',
    'mgtv',
    'letv',
  ];

  static const Map<String, String> sourceDisplayMap = {
    'bilibili': '哔哩哔哩',
    'tencent': '腾讯视频',
    'iqiyi': '爱奇艺',
    'youku': '优酷',
    'mgtv': '芒果TV',
    'letv': '乐视视频',
  };

  const DanmakuSettingsData({
    this.enabled = true,
    this.area = 0.5,
    this.opacity = 0.85,
    this.speed = 1.0,
    this.fontSize = 1.0,
    this.density = 1.0,
    this.preventOverlap = true,
    this.enabledSources = allSources,
  });

  DanmakuSettingsData copyWith({
    bool? enabled,
    double? area,
    double? opacity,
    double? speed,
    double? fontSize,
    double? density,
    bool? preventOverlap,
    List<String>? enabledSources,
  }) {
    return DanmakuSettingsData(
      enabled: enabled ?? this.enabled,
      area: area ?? this.area,
      opacity: opacity ?? this.opacity,
      speed: speed ?? this.speed,
      fontSize: fontSize ?? this.fontSize,
      density: density ?? this.density,
      preventOverlap: preventOverlap ?? this.preventOverlap,
      enabledSources: enabledSources ?? this.enabledSources,
    );
  }

  Map<String, dynamic> toJson() => {
        'enabled': enabled,
        'area': area,
        'opacity': opacity,
        'speed': speed,
        'fontSize': fontSize,
        'density': density,
        'preventOverlap': preventOverlap,
        'enabledSources': enabledSources,
      };

  factory DanmakuSettingsData.fromJson(Map<String, dynamic> json) {
    final rawSrc = json['enabledSources'];
    final srcs = rawSrc is List
        ? rawSrc.map((e) => e.toString()).where((s) => s.isNotEmpty).toList()
        : allSources;
    return DanmakuSettingsData(
      enabled: json['enabled'] is bool ? json['enabled'] as bool : true,
      area: (json['area'] as num?)?.toDouble() ?? 0.5,
      opacity: (json['opacity'] as num?)?.toDouble() ?? 0.85,
      speed: (json['speed'] as num?)?.toDouble() ?? 1.0,
      fontSize: (json['fontSize'] as num?)?.toDouble() ?? 1.0,
      density: (json['density'] as num?)?.toDouble() ?? 1.0,
      preventOverlap:
          json['preventOverlap'] is bool ? json['preventOverlap'] as bool : true,
      enabledSources: srcs.isEmpty ? allSources : srcs,
    );
  }
}

/// 弹幕匹配结果（引擎侧 6 平台聚合）
class DanmakuMatch {
  final String? provider;
  final String? display;
  final String? mediaTitle;
  final String? episodeTitle;
  final List<DanmakuComment> comments;
  final List<DanmakuCandidate> candidates;

  const DanmakuMatch({
    this.provider,
    this.display,
    this.mediaTitle,
    this.episodeTitle,
    required this.comments,
    this.candidates = const [],
  });

  bool get isEmpty => comments.isEmpty;
}

/// 6 平台弹幕服务：走服务端 /api/danmaku/* 聚合接口
class DanmakuService {
  static final Map<String, DanmakuMatch> _cache = {};
  static const int _cacheLimit = 40;

  static String _key(String title, int episode, String? episodeTitle,
          String? sources, String? provider, String? mediaId) =>
      '$title|$episode|${episodeTitle ?? ''}|${sources ?? ''}|${provider ?? ''}|${mediaId ?? ''}';

  /// 列出可用弹幕平台
  static Future<List<Map<String, String>>> listSources() async {
    final res = await ApiService.get<List<Map<String, String>>>(
      '/api/danmaku/sources',
      fromJson: (dynamic data) {
        if (data is! Map || data['sources'] is! List) {
          return <Map<String, String>>[];
        }
        return (data['sources'] as List)
            .whereType<Map>()
            .map((e) => {
                  'key': (e['key'] ?? '').toString(),
                  'display': (e['display'] ?? e['key'] ?? '').toString(),
                })
            .toList();
      },
    );
    return res.success && res.data != null ? res.data! : const [];
  }

  /// 手动关键词搜候选节目
  static Future<List<DanmakuCandidate>> search({
    required String title,
    List<String>? sources,
  }) async {
    final trimmed = title.trim();
    if (trimmed.isEmpty) return const [];
    final query = <String, String>{'title': trimmed};
    if (sources != null && sources.isNotEmpty) {
      query['sources'] = sources.join(',');
    }
    final res = await ApiService.get<List<DanmakuCandidate>>(
      '/api/danmaku/search',
      queryParameters: query,
      fromJson: (dynamic data) {
        if (data is! Map || data['media'] is! List) {
          return <DanmakuCandidate>[];
        }
        return (data['media'] as List)
            .whereType<Map>()
            .map((e) =>
                DanmakuCandidate.fromJson(Map<String, dynamic>.from(e)))
            .toList();
      },
    );
    return res.success && res.data != null ? res.data! : const [];
  }

  /// 按片名 + 集数（或显式 provider+mediaId）取弹幕
  static Future<DanmakuMatch> match({
    required String title,
    required int episode,
    String? episodeTitle,
    List<String>? sources,
    String? provider,
    String? mediaId,
  }) async {
    final trimmed = title.trim();
    if (trimmed.isEmpty && (provider == null || mediaId == null)) {
      return const DanmakuMatch(comments: []);
    }
    final sourcesStr =
        (sources != null && sources.isNotEmpty) ? sources.join(',') : null;
    final key =
        _key(trimmed, episode, episodeTitle, sourcesStr, provider, mediaId);
    final cached = _cache[key];
    if (cached != null) return cached;

    final query = <String, String>{
      'title': trimmed,
      'episode': episode.toString(),
    };
    if (episodeTitle != null && episodeTitle.trim().isNotEmpty) {
      query['episodeTitle'] = episodeTitle.trim();
    }
    if (sourcesStr != null) query['sources'] = sourcesStr;
    if (provider != null && provider.isNotEmpty) query['provider'] = provider;
    if (mediaId != null && mediaId.isNotEmpty) query['mediaId'] = mediaId;

    final res = await ApiService.get<DanmakuMatch>(
      '/api/danmaku/match',
      queryParameters: query,
      fromJson: (dynamic data) {
        if (data is! Map) return const DanmakuMatch(comments: []);
        final rawList = data['comments'];
        final list = rawList is List
            ? rawList
                .whereType<Map>()
                .map((e) =>
                    DanmakuComment.fromJson(Map<String, dynamic>.from(e)))
                .toList()
            : <DanmakuComment>[];
        final rawCands = data['candidates'];
        final cands = rawCands is List
            ? rawCands
                .whereType<Map>()
                .map((e) =>
                    DanmakuCandidate.fromJson(Map<String, dynamic>.from(e)))
                .toList()
            : <DanmakuCandidate>[];
        return DanmakuMatch(
          provider: data['provider']?.toString(),
          display: data['display']?.toString(),
          mediaTitle: data['mediaTitle']?.toString(),
          episodeTitle: data['episodeTitle']?.toString(),
          comments: list,
          candidates: cands,
        );
      },
    );

    final result = res.success && res.data != null
        ? res.data!
        : const DanmakuMatch(comments: []);
    if (_cache.length >= _cacheLimit) {
      _cache.remove(_cache.keys.first);
    }
    _cache[key] = result;
    return result;
  }

  static void clearCache() => _cache.clear();

  static String describe(DanmakuMatch m) =>
      'provider=${m.display ?? m.provider ?? '-'} media=${m.mediaTitle ?? '-'} ep=${m.episodeTitle ?? '-'} count=${m.comments.length}';
}
