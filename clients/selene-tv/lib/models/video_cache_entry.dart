enum CacheCategory {
  manualDownload,
  autoStreamCache,
}

enum CacheEntryStatus {
  queued,
  caching,
  playable,
  completed,
  paused,
  failed,
  cancelled,
}

class CacheIntegrityReport {
  final bool valid;
  final String filePath;
  final bool exists;
  final int fileSizeBytes;
  final int missingSegments;
  final int totalSegments;
  final String reason;

  const CacheIntegrityReport({
    required this.valid,
    required this.filePath,
    required this.exists,
    required this.fileSizeBytes,
    this.missingSegments = 0,
    this.totalSegments = 0,
    this.reason = '',
  });
}

class VideoCacheEntry {
  final String id;
  final String cacheKey;
  final CacheCategory category;
  final String title;
  final String cleanTitle;
  final String episodeTitle;
  final int episodeIndex;
  final String source;
  final String vodId;
  final String line;
  final String sourceName;
  final String poster;
  final String rawEpisodeUrl;
  final String resolvedMediaUrl;
  final Map<String, String> resolvedHeaders;
  final bool isHls;
  final String localDir;
  final String entryFile;
  final CacheEntryStatus status;
  final double progress;
  final int downloadedBytes;
  final int totalBytes;
  final int completedSegments;
  final int totalSegments;
  final Set<int> cachedSegments;
  final List<double> segmentDurations;
  final String? errorMessage;
  final int createdAt;
  final int lastAccessedAt;
  final int? completedAt;

  const VideoCacheEntry({
    required this.id,
    required this.cacheKey,
    required this.category,
    required this.title,
    required this.cleanTitle,
    required this.episodeTitle,
    required this.episodeIndex,
    required this.source,
    required this.vodId,
    required this.line,
    required this.sourceName,
    required this.poster,
    required this.rawEpisodeUrl,
    this.resolvedMediaUrl = '',
    this.resolvedHeaders = const {},
    this.isHls = true,
    required this.localDir,
    required this.entryFile,
    required this.status,
    required this.progress,
    required this.downloadedBytes,
    required this.totalBytes,
    required this.completedSegments,
    required this.totalSegments,
    this.cachedSegments = const {},
    this.segmentDurations = const [],
    this.errorMessage,
    required this.createdAt,
    required this.lastAccessedAt,
    this.completedAt,
  });

  static String cleanTitleText(String raw) => raw
      .replaceAll(RegExp(r'\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）'), ' ')
      .replaceAll(
        RegExp(
          r'\b(4K|2K|1080P|720P|HD|BD|WEB-?DL|HEVC|X265|H264)\b',
          caseSensitive: false,
        ),
        ' ',
      )
      .replaceAll(RegExp(r'\s+'), '')
      .toLowerCase()
      .trim();

  static String buildCacheKey({
    required String source,
    required String vodId,
    required String line,
    required int episodeIndex,
  }) =>
      'v2|$source|$vodId|$line|$episodeIndex';

  String get localEntryPath =>
      (localDir.isNotEmpty && entryFile.isNotEmpty)
          ? '$localDir/$entryFile'
          : '';

  bool get hasPlayableCache =>
      status == CacheEntryStatus.completed ||
      status == CacheEntryStatus.playable ||
      (completedSegments > 0 && downloadedBytes > 0);

  String get statusDisplayText {
    switch (status) {
      case CacheEntryStatus.completed:
        return '已完成 · 可回看';
      case CacheEntryStatus.caching:
        return '缓存中';
      case CacheEntryStatus.playable:
        return '可回看';
      case CacheEntryStatus.paused:
        return '已暂停';
      case CacheEntryStatus.queued:
        return '排队中';
      case CacheEntryStatus.cancelled:
        return '已取消';
      case CacheEntryStatus.failed:
        return '失败';
    }
  }

  String get displaySize {
    if (downloadedBytes <= 0) return '0 KB';
    if (downloadedBytes >= 1024 * 1024 * 1024) {
      return '${(downloadedBytes / (1024 * 1024 * 1024)).toStringAsFixed(2)} GB';
    }
    if (downloadedBytes >= 1024 * 1024) {
      return '${(downloadedBytes / (1024 * 1024)).toStringAsFixed(1)} MB';
    }
    return '${(downloadedBytes / 1024).toStringAsFixed(0)} KB';
  }

  VideoCacheEntry copyWith({
    CacheCategory? category,
    String? resolvedMediaUrl,
    Map<String, String>? resolvedHeaders,
    bool? isHls,
    String? localDir,
    String? entryFile,
    CacheEntryStatus? status,
    double? progress,
    int? downloadedBytes,
    int? totalBytes,
    int? completedSegments,
    int? totalSegments,
    Set<int>? cachedSegments,
    List<double>? segmentDurations,
    String? errorMessage,
    bool clearError = false,
    int? lastAccessedAt,
    int? completedAt,
  }) {
    return VideoCacheEntry(
      id: id,
      cacheKey: cacheKey,
      category: category ?? this.category,
      title: title,
      cleanTitle: cleanTitle,
      episodeTitle: episodeTitle,
      episodeIndex: episodeIndex,
      source: source,
      vodId: vodId,
      line: line,
      sourceName: sourceName,
      poster: poster,
      rawEpisodeUrl: rawEpisodeUrl,
      resolvedMediaUrl: resolvedMediaUrl ?? this.resolvedMediaUrl,
      resolvedHeaders: resolvedHeaders ?? this.resolvedHeaders,
      isHls: isHls ?? this.isHls,
      localDir: localDir ?? this.localDir,
      entryFile: entryFile ?? this.entryFile,
      status: status ?? this.status,
      progress: progress ?? this.progress,
      downloadedBytes: downloadedBytes ?? this.downloadedBytes,
      totalBytes: totalBytes ?? this.totalBytes,
      completedSegments: completedSegments ?? this.completedSegments,
      totalSegments: totalSegments ?? this.totalSegments,
      cachedSegments: cachedSegments ?? this.cachedSegments,
      segmentDurations: segmentDurations ?? this.segmentDurations,
      errorMessage: clearError ? null : (errorMessage ?? this.errorMessage),
      createdAt: createdAt,
      lastAccessedAt: lastAccessedAt ?? this.lastAccessedAt,
      completedAt: completedAt ?? this.completedAt,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'cacheKey': cacheKey,
        'category': category.name,
        'title': title,
        'cleanTitle': cleanTitle,
        'episodeTitle': episodeTitle,
        'episodeIndex': episodeIndex,
        'source': source,
        'vodId': vodId,
        'line': line,
        'sourceName': sourceName,
        'poster': poster,
        'rawEpisodeUrl': rawEpisodeUrl,
        'resolvedMediaUrl': resolvedMediaUrl,
        'resolvedHeaders': resolvedHeaders,
        'isHls': isHls,
        'localDir': localDir,
        'entryFile': entryFile,
        'status': status.name,
        'progress': progress,
        'downloadedBytes': downloadedBytes,
        'totalBytes': totalBytes,
        'completedSegments': completedSegments,
        'totalSegments': totalSegments,
        'cachedSegments': cachedSegments.toList()..sort(),
        'segmentDurations': segmentDurations,
        'errorMessage': errorMessage,
        'createdAt': createdAt,
        'lastAccessedAt': lastAccessedAt,
        'completedAt': completedAt,
      };

  factory VideoCacheEntry.fromJson(Map<String, dynamic> json) {
    final catName = (json['category'] ?? '').toString();
    final cat = catName == CacheCategory.autoStreamCache.name
        ? CacheCategory.autoStreamCache
        : CacheCategory.manualDownload;

    final statusName = (json['status'] ?? 'queued').toString();
    var st = CacheEntryStatus.values.firstWhere(
      (e) => e.name == statusName,
      orElse: () => CacheEntryStatus.failed,
    );

    final cachedSegs = <int>{};
    if (json['cachedSegments'] is List) {
      for (final x in (json['cachedSegments'] as List)) {
        if (x is num) cachedSegs.add(x.toInt());
      }
    }

    final segDurs = <double>[];
    if (json['segmentDurations'] is List) {
      for (final x in (json['segmentDurations'] as List)) {
        if (x is num) segDurs.add(x.toDouble());
      }
    }

    final hdrs = <String, String>{};
    if (json['resolvedHeaders'] is Map) {
      (json['resolvedHeaders'] as Map).forEach((k, v) {
        hdrs[k.toString()] = v.toString();
      });
    }

    // 应用重启后：手动下载保留 caching/queued 原状态，由 VideoCacheManager
    // 的队列恢复逻辑（_requeueInterruptedManualDownloads）自动重新入队断点续传；
    // 自动边看边缓存有分段则归一为 playable（等待再次播放触发），否则 paused。
    if ((st == CacheEntryStatus.caching || st == CacheEntryStatus.queued) &&
        cat == CacheCategory.autoStreamCache) {
      final compSeg = (json['completedSegments'] as num?)?.toInt() ?? 0;
      st = compSeg > 0 ? CacheEntryStatus.playable : CacheEntryStatus.paused;
    }

    final title = (json['title'] ?? '').toString();
    return VideoCacheEntry(
      id: (json['id'] ?? '').toString(),
      cacheKey: (json['cacheKey'] ?? '').toString(),
      category: cat,
      title: title,
      cleanTitle: (json['cleanTitle'] ?? '').toString().isNotEmpty
          ? json['cleanTitle'].toString()
          : cleanTitleText(title),
      episodeTitle: (json['episodeTitle'] ?? '').toString(),
      episodeIndex: (json['episodeIndex'] as num?)?.toInt() ?? 0,
      source: (json['source'] ?? '').toString(),
      vodId: (json['vodId'] ?? '').toString(),
      line: (json['line'] ?? '').toString(),
      sourceName: (json['sourceName'] ?? '').toString(),
      poster: (json['poster'] ?? '').toString(),
      rawEpisodeUrl: (json['rawEpisodeUrl'] ?? '').toString(),
      resolvedMediaUrl: (json['resolvedMediaUrl'] ?? '').toString(),
      resolvedHeaders: hdrs,
      isHls: json['isHls'] is bool ? json['isHls'] as bool : true,
      localDir: (json['localDir'] ?? '').toString(),
      entryFile: (json['entryFile'] ?? '').toString(),
      status: st,
      progress: (json['progress'] as num?)?.toDouble() ?? 0.0,
      downloadedBytes: (json['downloadedBytes'] as num?)?.toInt() ?? 0,
      totalBytes: (json['totalBytes'] as num?)?.toInt() ?? 0,
      completedSegments: (json['completedSegments'] as num?)?.toInt() ?? 0,
      totalSegments: (json['totalSegments'] as num?)?.toInt() ?? 0,
      cachedSegments: cachedSegs,
      segmentDurations: segDurs,
      errorMessage: json['errorMessage']?.toString(),
      createdAt: (json['createdAt'] as num?)?.toInt() ??
          DateTime.now().millisecondsSinceEpoch,
      lastAccessedAt: (json['lastAccessedAt'] as num?)?.toInt() ??
          DateTime.now().millisecondsSinceEpoch,
      completedAt: (json['completedAt'] as num?)?.toInt(),
    );
  }
}
