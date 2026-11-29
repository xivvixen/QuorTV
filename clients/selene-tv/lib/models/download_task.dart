enum DownloadStatus {
  queued,
  downloading,
  completed,
  failed,
  cancelled,
  paused,
}

String downloadStatusLabel(DownloadStatus s) {
  switch (s) {
    case DownloadStatus.queued:
      return '等待中';
    case DownloadStatus.downloading:
      return '下载中';
    case DownloadStatus.completed:
      return '已完成';
    case DownloadStatus.failed:
      return '失败';
    case DownloadStatus.cancelled:
      return '已取消';
    case DownloadStatus.paused:
      return '已暂停';
  }
}

class DownloadTask {
  final String id;
  final String title;
  final String episodeTitle;
  final int episodeIndex;
  final String source;
  final String vodId;
  final String sourceName;
  final String poster;
  final String rawEpisodeUrl;
  final String localPath;
  final DownloadStatus status;
  final double progress; // 0.0 - 1.0
  final int downloadedBytes;
  final int totalBytes;
  final int completedSegments;
  final int totalSegments;
  final String? errorMessage;
  final int createdAt;
  final double speedBytesPerSec;
  final int? etaSeconds;

  const DownloadTask({
    required this.id,
    required this.title,
    required this.episodeTitle,
    required this.episodeIndex,
    required this.source,
    required this.vodId,
    required this.sourceName,
    required this.poster,
    required this.rawEpisodeUrl,
    required this.localPath,
    required this.status,
    required this.progress,
    required this.downloadedBytes,
    required this.totalBytes,
    required this.completedSegments,
    required this.totalSegments,
    this.errorMessage,
    required this.createdAt,
    this.speedBytesPerSec = 0,
    this.etaSeconds,
  });

  String get identityKey => '${source}|${vodId}|${episodeIndex}';

  String get statusLabel => downloadStatusLabel(status);

  String get speedText {
    if (status != DownloadStatus.downloading || speedBytesPerSec <= 0) {
      return '--';
    }
    final bps = speedBytesPerSec;
    if (bps >= 1024 * 1024) {
      return (bps / (1024 * 1024)).toStringAsFixed(2) + ' MB/s';
    }
    if (bps >= 1024) {
      return (bps / 1024).toStringAsFixed(0) + ' KB/s';
    }
    return bps.toStringAsFixed(0) + ' B/s';
  }

  String get etaText {
    if (status == DownloadStatus.completed) return '已完成';
    final sec = etaSeconds;
    if (sec == null || sec <= 0) {
      return status == DownloadStatus.downloading ? '计算中…' : '--';
    }
    if (sec < 60) return '${sec} 秒';
    final min = sec ~/ 60;
    if (min < 60) {
      final rem = sec % 60;
      return rem > 0 ? '${min} 分 ${rem} 秒' : '${min} 分钟';
    }
    final h = min ~/ 60;
    return '${h} 小时 ${min % 60} 分';
  }

  String get totalSizeText {
    if (totalBytes <= 0) return '未知';
    return _fmt(totalBytes);
  }

  String get downloadedText => _fmt(downloadedBytes);

  static String _fmt(int bytes) {
    if (bytes >= 1024 * 1024 * 1024) {
      return (bytes / (1024 * 1024 * 1024)).toStringAsFixed(2) + ' GB';
    }
    if (bytes >= 1024 * 1024) {
      return (bytes / (1024 * 1024)).toStringAsFixed(1) + ' MB';
    }
    if (bytes >= 1024) {
      return (bytes / 1024).toStringAsFixed(0) + ' KB';
    }
    return bytes.toString() + ' B';
  }

  String get displaySize {
    if (downloadedBytes <= 0) return '0 KB';
    return _fmt(downloadedBytes);
  }

  factory DownloadTask.fromJson(Map<String, dynamic> json) {
    final statusName = (json['status'] ?? 'queued').toString();
    DownloadStatus st;
    switch (statusName) {
      case 'completed':
        st = DownloadStatus.completed;
        break;
      case 'downloading':
        st = DownloadStatus.downloading;
        break;
      case 'failed':
        st = DownloadStatus.failed;
        break;
      case 'paused':
        st = DownloadStatus.paused;
        break;
      case 'cancelled':
        st = DownloadStatus.cancelled;
        break;
      default:
        st = DownloadStatus.queued;
    }
    return DownloadTask(
      id: (json['id'] ?? '').toString(),
      title: (json['title'] ?? '').toString(),
      episodeTitle: (json['episodeTitle'] ?? '').toString(),
      episodeIndex: (json['episodeIndex'] as num?)?.toInt() ?? 0,
      source: (json['source'] ?? '').toString(),
      vodId: (json['vodId'] ?? '').toString(),
      sourceName: (json['sourceName'] ?? '').toString(),
      poster: (json['poster'] ?? '').toString(),
      rawEpisodeUrl: (json['rawEpisodeUrl'] ?? '').toString(),
      localPath: (json['localPath'] ?? '').toString(),
      status: st,
      progress: (json['progress'] as num?)?.toDouble() ?? 0.0,
      downloadedBytes: (json['downloadedBytes'] as num?)?.toInt() ?? 0,
      totalBytes: (json['totalBytes'] as num?)?.toInt() ?? 0,
      completedSegments: (json['completedSegments'] as num?)?.toInt() ?? 0,
      totalSegments: (json['totalSegments'] as num?)?.toInt() ?? 0,
      errorMessage: json['errorMessage']?.toString(),
      createdAt: (json['createdAt'] as num?)?.toInt() ??
          DateTime.now().millisecondsSinceEpoch,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'title': title,
        'episodeTitle': episodeTitle,
        'episodeIndex': episodeIndex,
        'source': source,
        'vodId': vodId,
        'sourceName': sourceName,
        'poster': poster,
        'rawEpisodeUrl': rawEpisodeUrl,
        'localPath': localPath,
        'status': status.name,
        'progress': progress,
        'downloadedBytes': downloadedBytes,
        'totalBytes': totalBytes,
        'completedSegments': completedSegments,
        'totalSegments': totalSegments,
        'errorMessage': errorMessage,
        'createdAt': createdAt,
      };
}
