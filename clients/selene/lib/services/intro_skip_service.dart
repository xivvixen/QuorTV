import 'api_service.dart';

/// 一段可跳过的区间（片头 / 回顾 / 片尾）
class IntroSegment {
  final String type; // intro | recap | outro
  final int startMs;
  final int? endMs;

  const IntroSegment({
    required this.type,
    required this.startMs,
    this.endMs,
  });

  bool contains(int positionMs, int durationMs) {
    if (positionMs < startMs) return false;
    final end = endMs ?? durationMs;
    return positionMs < end;
  }

  int resolveEnd(int durationMs) => endMs ?? durationMs;

  factory IntroSegment.fromJson(Map<String, dynamic> json) {
    return IntroSegment(
      type: (json['type'] ?? 'intro').toString(),
      startMs: (json['startMs'] as num?)?.toInt() ?? 0,
      endMs: (json['endMs'] as num?)?.toInt(),
    );
  }
}

/// 片头片尾时间段：客户端只负责拿 imdb_id，真正的查询走引擎 /intro/segments
/// （IntroDB 官方接口，引擎侧缓存 30 天）。
class IntroSkipService {
  static final Map<String, List<IntroSegment>> _cache = {};
  static const int _cacheLimit = 100;

  static String _key(String imdb, int season, int episode) =>
      '$imdb|$season|$episode';

  static Future<List<IntroSegment>> fetch({
    required String imdbId,
    required int season,
    required int episode,
  }) async {
    final imdb = imdbId.trim();
    if (!RegExp(r'^tt\d+$').hasMatch(imdb)) return const [];
    final key = _key(imdb, season, episode);
    final cached = _cache[key];
    if (cached != null) return cached;

    final res = await ApiService.get<List<IntroSegment>>(
      '/api/tvbox/intro/segments',
      queryParameters: {
        'imdb': imdb,
        'season': season.toString(),
        'episode': episode.toString(),
      },
      fromJson: (dynamic data) {
        if (data is! Map) return const <IntroSegment>[];
        final raw = data['segments'];
        if (raw is! List) return const <IntroSegment>[];
        return raw
            .whereType<Map>()
            .map((e) => IntroSegment.fromJson(Map<String, dynamic>.from(e)))
            .where((s) => s.startMs >= 0)
            .toList();
      },
    );

    final list = res.success && res.data != null
        ? res.data!
        : const <IntroSegment>[];
    if (_cache.length >= _cacheLimit) {
      _cache.remove(_cache.keys.first);
    }
    _cache[key] = list;
    return list;
  }

  /// 命中当前播放位置的可跳段（只认片头/回顾，片尾交给下一集逻辑）
  static IntroSegment? pickIntro(List<IntroSegment> segments, int positionMs,
      int durationMs) {
    for (final s in segments) {
      if (s.type == 'outro') continue;
      if (s.contains(positionMs, durationMs)) return s;
    }
    return null;
  }
}
