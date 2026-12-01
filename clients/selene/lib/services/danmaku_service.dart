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

/// 弹幕匹配结果（引擎侧按番剧名匹配 B 站剧集）
class DanmakuMatch {
  final String? mediaTitle;
  final String? episodeTitle;
  final List<DanmakuComment> comments;

  const DanmakuMatch({
    this.mediaTitle,
    this.episodeTitle,
    required this.comments,
  });

  bool get isEmpty => comments.isEmpty;
}

/// B 站弹幕服务：走本机引擎 /danmaku/match（已做番剧与集数匹配）
class DanmakuService {
  static final Map<String, DanmakuMatch> _cache = {};
  static const int _cacheLimit = 40;

  static String _key(String title, int episode, String? episodeTitle) =>
      '$title|$episode|${episodeTitle ?? ''}';

  /// 按片名 + 集数取弹幕；失败返回空结果（不抛异常，播放不应被弹幕拖死）
  static Future<DanmakuMatch> match({
    required String title,
    required int episode,
    String? episodeTitle,
  }) async {
    final trimmed = title.trim();
    if (trimmed.isEmpty) {
      return const DanmakuMatch(comments: []);
    }
    final key = _key(trimmed, episode, episodeTitle);
    final cached = _cache[key];
    if (cached != null) return cached;

    final query = <String, String>{
      'title': trimmed,
      'episode': episode.toString(),
    };
    if (episodeTitle != null && episodeTitle.trim().isNotEmpty) {
      query['episodeTitle'] = episodeTitle.trim();
    }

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
        return DanmakuMatch(
          mediaTitle: data['mediaTitle']?.toString(),
          episodeTitle: data['episodeTitle']?.toString(),
          comments: list,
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

  /// 供调试：清空内存缓存
  static void clearCache() => _cache.clear();

  /// 仅用于日志/调试
  static String describe(DanmakuMatch m) =>
      'media=${m.mediaTitle ?? '-'} ep=${m.episodeTitle ?? '-'} count=${m.comments.length}';
}
