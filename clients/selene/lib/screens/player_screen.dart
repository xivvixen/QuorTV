import 'dart:async';
import 'dart:math' as math;
import 'dart:io' show Platform;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../widgets/video_player_surface.dart';
import '../widgets/video_player_widget.dart';
import '../widgets/video_card.dart';
import '../services/api_service.dart';
import '../services/tvbox_service.dart';
import '../services/m3u8_service.dart';
import '../services/douban_service.dart';
import '../services/user_data_service.dart';
import '../services/search_service.dart';
import '../services/download_service.dart';
import '../services/next_episode_preloader.dart';
import '../services/danmaku_service.dart';
import '../services/intro_skip_service.dart';
import '../services/local_mode_storage_service.dart';
import '../services/video_cache_manager.dart';
import '../services/cache_telemetry.dart';
import '../models/download_task.dart';
import '../models/video_cache_entry.dart';
import '../models/search_result.dart';
import 'downloads_screen.dart';
import 'cache_settings_screen.dart';
import '../models/douban_movie.dart';
import '../models/play_record.dart';
import '../services/page_cache_service.dart';
import '../widgets/switch_loading_overlay.dart';
import '../widgets/dlna_player.dart';
import '../widgets/dlna_device_dialog.dart';
import '../utils/device_utils.dart';
import '../utils/title_matcher.dart';
import '../widgets/danmaku_overlay.dart';
import '../widgets/danmaku_settings_sheet.dart';
import '../widgets/player_details_panel.dart';
import '../widgets/player_episodes_panel.dart';
import '../widgets/player_sources_panel.dart';
import '../widgets/windows_title_bar.dart';

class PlayerScreen extends StatefulWidget {
  final String? source;
  final String? id;
  final String title;
  final String? year;
  final String? stitle;
  final String? stype;
  final String? prefer;
  final String? localFilePath;
  final String? cacheEntryId;

  const PlayerScreen({
    super.key,
    this.source,
    this.id,
    required this.title,
    this.year,
    this.stitle,
    this.stype,
    this.prefer,
    this.localFilePath,
    this.cacheEntryId,
  });

  @override
  State<PlayerScreen> createState() => _PlayerScreenState();
}

class _PlayerScreenState extends State<PlayerScreen>
    with TickerProviderStateMixin, WidgetsBindingObserver {
  late SystemUiOverlayStyle _originalStyle;
  bool _isInitialized = false;
  String? _errorMessage;
  bool _showError = false;

  // 缓存设备类型，避免分辨率变化时改变布局
  late bool _isTablet;
  late bool _isPortraitTablet;
  double? _videoAspectRatio;

  // 加载状态
  bool _isLoading = true;
  String _loadingMessage = '正在搜索播放源...';
  String _loadingEmoji = '🔍'; // 加载图标 emoji
  double _loadingProgress = 0.0; // 加载进度百分比 (0.0 - 1.0)
  late AnimationController _loadingAnimationController;
  late AnimationController _textAnimationController;

  // 播放信息
  SearchResult? currentDetail;
  String searchTitle = '';
  String videoTitle = '';
  String videoDesc = '';
  String videoYear = '';
  String videoCover = '';
  int videoDoubanID = 0;
  String currentSource = '';
  String currentID = '';
  bool needPrefer = false;
  int totalEpisodes = 0;
  int currentEpisodeIndex = 0;

  // 豆瓣详情数据
  DoubanMovieDetails? doubanDetails;

  // 所有源信息
  List<SearchResult> allSources = [];
  // 所有源测速结果
  Map<String, SourceSpeed> allSourcesSpeed = {};

  // VideoPlayerWidget 的控制器
  VideoPlayerWidgetController? _videoPlayerController;

  // 收藏状态
  bool _isFavorite = false;

  // 切换播放源/集数时的加载蒙版状态
  bool _showSwitchLoadingOverlay = false;
  String _switchLoadingMessage = '切换播放源...';
  late AnimationController _switchLoadingAnimationController;

  // 投屏状态
  bool _isCasting = false;
  dynamic _dlnaDevice;
  Duration? _castStartPosition;
  Duration? _dlnaCurrentPosition; // DLNA 当前播放位置
  Duration? _dlnaCurrentDuration; // DLNA 视频总时长
  DLNAPlayerController? _dlnaPlayerController;

  // 选集相关状态
  bool _isEpisodesReversed = false;
  final ScrollController _episodesScrollController = ScrollController();

  // 换源相关状态
  final ScrollController _sourcesScrollController = ScrollController();

  // TVBox 多线路切换状态
  String? _activeTvboxLine;

  // 超时自动切源/换线看门狗状态
  bool _autoSwitchEnabled = true;
  int _autoSwitchTimeoutSec = 10;
  int? _autoSwitchCountdown;
  String? _autoSwitchNotice;
  Timer? _playbackWatchdogTimer;
  final Set<String> _triedTvboxLines = {};
  final Set<String> _triedSources = {};
  int _failoverHops = 0;
  int _lineFailoverHops = 0;
  int _switchGen = 0;
  bool _isManualSwitching = false;
  bool _failoverInProgress = false;
  Future<List<SearchResult>>? _altSearchFuture;

  // 刷新相关状态
  bool _isRefreshing = false;
  late AnimationController _refreshAnimationController;

  // 下一集自动预缓存 & 统一缓存/离线状态
  bool _preloadNextEnabled = true;

  // ── 弹幕 / 跳过片头片尾 / 跨源迁移 ────────────────────────────────
  DanmakuSettingsData _danmakuSettings = const DanmakuSettingsData();
  bool get _danmakuEnabled => _danmakuSettings.enabled;
  List<DanmakuComment> _danmakuComments = const [];
  String _danmakuProvider = '';
  String _danmakuMediaTitle = '';
  List<DanmakuCandidate> _danmakuCandidates = const [];
  String _danmakuKey = '';
  bool _danmakuLoading = false;
  List<IntroSegment> _introSegments = const [];
  bool _introSkipped = false;
  bool _outroSkipped = false;
  String _skipMode = 'auto'; // 'auto' | 'manual'
  bool _manualSkipEnabled = false;
  double _manualIntroSec = 0;
  double _manualOutroSec = 0; // 负数表示片尾前多少秒
  String? _activeSkipLabel;
  int _activeSkipTargetMs = 0;
  bool _activeSkipIsOutro = false;
  PlayRecord? _migrateCandidate;
  Timer? _preloadDelayTimer;
  final ValueNotifier<int> _sourcesChangedNotifier = ValueNotifier<int>(0);
  bool _isBackgroundProbing = false;

  String? _pendingPlaybackUrl;
  Map<String, String>? _pendingPlaybackHeaders;
  Duration? _pendingPlaybackStartAt;
  String? _activeCacheEntryId;
  String? _activeCacheKey;
  /// 离线连播：与 currentDetail.episodes 一一对应的缓存条目 id 列表
  List<String> _offlineEntryIds = [];
  bool _cellularCachePaused = false;
  String? _offlineFatalError;

  bool get _isOfflineMode =>
      (widget.localFilePath != null && widget.localFilePath!.isNotEmpty) ||
      (widget.cacheEntryId != null && widget.cacheEntryId!.isNotEmpty);

  String _preloadCacheKeyForEpisode(int epIdx) =>
      '$currentSource|$currentID|${_activeTvboxLine ?? ''}|$epIdx';

  // 保存进度相关状态
  DateTime? _lastSaveTime;
  int? _lastSavePosition; // 上次保存的播放位置（秒）
  static const Duration _saveProgressInterval = Duration(seconds: 10);
  Duration? _resumeStartAt;

  // 网页全屏状态
  bool _isWebFullscreen = false;

  // 播放器的 GlobalKey，用于保持播放器状态
  final GlobalKey _playerKey = GlobalKey();
  int _loadGeneration = 0;

  bool _isActiveLoad(int generation) =>
      mounted && generation == _loadGeneration;

  @override
  void initState() {
    super.initState();
    _refreshAnimationController = AnimationController(
      duration: const Duration(milliseconds: 1000),
      vsync: this,
    );
    _loadingAnimationController = AnimationController(
      duration: const Duration(milliseconds: 1000),
      vsync: this,
    )..repeat();
    _textAnimationController = AnimationController(
      duration: const Duration(milliseconds: 1000),
      vsync: this,
    )..repeat(reverse: true);
    _switchLoadingAnimationController = AnimationController(
      duration: const Duration(milliseconds: 1500),
      vsync: this,
    )..repeat();
    // 添加应用生命周期监听器
    WidgetsBinding.instance.addObserver(this);
    UserDataService.getAutoSwitchTimeoutEnabled().then((v) {
      if (mounted) setState(() => _autoSwitchEnabled = v);
    });
    UserDataService.getAutoSwitchTimeoutSeconds().then((s) {
      if (mounted) setState(() => _autoSwitchTimeoutSec = s);
    });
    UserDataService.getPreloadNextEnabled().then((v) {
      if (mounted) setState(() => _preloadNextEnabled = v);
    });
    UserDataService.getSkipMode().then((v) {
      if (mounted) setState(() => _skipMode = v);
    });
    UserDataService.getDanmakuSettings().then((raw) {
      if (mounted && raw.isNotEmpty) {
        setState(() => _danmakuSettings = DanmakuSettingsData.fromJson(raw));
      }
    });
    VideoCacheManager.instance.init();
    VideoCacheManager.instance.addListener(_onDownloadServiceUpdated);
    VideoCacheManager.instance.cellularNoticeNotifier
        .addListener(_onCellularNoticeChanged);
    VideoCacheManager.instance.lowStorageNoticeNotifier
        .addListener(_onLowStorageNoticeChanged);
    NextEpisodePreloader.instance.statusNotifier.addListener(_onPreloadStatusUpdated);
  }

  void _onCellularNoticeChanged() {
    final msg = VideoCacheManager.instance.cellularNoticeNotifier.value;
    if (!mounted || msg == null || msg.isEmpty) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(msg),
        duration: const Duration(seconds: 5),
        action: SnackBarAction(
          label: '本次继续缓存',
          onPressed: () async {
            await VideoCacheManager.instance
                .allowCellularForSession(_activeCacheEntryId);
            if (mounted) {
              setState(() => _cellularCachePaused = false);
            }
          },
        ),
      ),
    );
  }

  void _onLowStorageNoticeChanged() {
    final msg = VideoCacheManager.instance.lowStorageNoticeNotifier.value;
    if (!mounted || msg == null || msg.isEmpty) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(msg),
        duration: const Duration(seconds: 4),
        action: SnackBarAction(
          label: '清理设置',
          onPressed: () {
            Navigator.push(
              context,
              MaterialPageRoute(builder: (_) => const CacheSettingsScreen()),
            );
          },
        ),
      ),
    );
  }

  Future<void> _applyPlaybackTarget(
    String url, {
    Duration? startAt,
    Map<String, String>? headers,
  }) async {
    if (_videoPlayerController == null) {
      _pendingPlaybackUrl = url;
      _pendingPlaybackStartAt = startAt;
      _pendingPlaybackHeaders = headers;
      return;
    }
    _pendingPlaybackUrl = null;
    _pendingPlaybackStartAt = null;
    _pendingPlaybackHeaders = null;
    await _videoPlayerController!.updateDataSource(
      url,
      startAt: startAt,
      headers: headers,
    );
  }

  void _onDownloadServiceUpdated() {
    if (mounted) setState(() {});
  }

  void _onPreloadStatusUpdated() {
    if (mounted) setState(() {});
  }

  /// 设置竖屏方向
  void _setPortraitOrientation() {
    SystemChrome.setPreferredOrientations([
      DeviceOrientation.portraitUp,
    ]);
  }

  /// 计算非全屏状态下的内联播放器高度（竖屏视频仅在确认视频为竖屏时适配增高）
  double _computeInlinePlayerHeight(BuildContext context) {
    final size = MediaQuery.of(context).size;
    final statusBarHeight = MediaQuery.maybeOf(context)?.padding.top ?? 0;
    final macOSPadding = DeviceUtils.isMacOS() ? 32.0 : 0.0;
    final topOffset = statusBarHeight + macOSPadding;
    final bool isVertical =
        _videoAspectRatio != null && _videoAspectRatio! < 0.92;

    if (_isTablet && !_isPortraitTablet) {
      final leftWidth = size.width * 0.65;
      return leftWidth / (16 / 9);
    } else if (_isPortraitTablet) {
      final available = (size.height - topOffset).clamp(240.0, size.height);
      return available * (isVertical ? 0.58 : 0.50);
    } else {
      final defaultHeight = size.width / (16 / 9);
      if (!isVertical) {
        return defaultHeight;
      }
      final clampedRatio = _videoAspectRatio!.clamp(0.56, 0.92);
      final targetHeight = size.width / clampedRatio;
      final maxHeight = (size.height - topOffset) * 0.58;
      return targetHeight.clamp(defaultHeight, maxHeight > defaultHeight ? maxHeight : defaultHeight);
    }
  }

  /// 恢复所有方向
  void _restoreOrientation() {
    SystemChrome.setPreferredOrientations([
      DeviceOrientation.portraitUp,
      DeviceOrientation.portraitDown,
      DeviceOrientation.landscapeLeft,
      DeviceOrientation.landscapeRight,
    ]);
  }

  void initParam() {
    currentSource = widget.source ?? '';
    currentID = widget.id ?? '';
    videoTitle = widget.title;
    videoYear = widget.year ?? '';
    needPrefer = widget.prefer != null && widget.prefer == 'true';
    searchTitle = widget.stitle ?? '';

    print('=== PlayerScreen 初始化参数 ===');
    print('currentSource: $currentSource');
    print('currentID: $currentID');
    print('videoTitle: $videoTitle');
    print('videoYear: $videoYear');
    print('needPrefer: $needPrefer');
    print('stitle: ${widget.stitle}');
    print('stype: ${widget.stype}');
    print('prefer: ${widget.prefer}');
  }

  void initVideoData() async {
    final loadGeneration = ++_loadGeneration;

    if (_isOfflineMode) {
      initParam();
      var resolved = await VideoCacheManager.instance.resolveOfflinePlayback(
        entryId: widget.cacheEntryId,
        localFilePath: widget.localFilePath,
      );
      if (!mounted) return;
      final matchedEntry = resolved.entryId != null
          ? VideoCacheManager.instance.getById(resolved.entryId!)
          : null;
      final displayId = matchedEntry?.vodId.isNotEmpty == true
          ? matchedEntry!.vodId
          : (widget.localFilePath ?? resolved.cacheKey);

      // 离线连播：识别同一部剧的全部已下载集，统一走同一套缓存索引与回环取流
      final series = matchedEntry != null
          ? await VideoCacheManager.instance.offlineSeriesEntries(
              source: matchedEntry.source,
              vodId: matchedEntry.vodId,
              title: matchedEntry.title,
            )
          : <dynamic>[];
      final epUrls = <String>[];
      final epTitles = <String>[];
      final entryIds = <String>[];
      if (series.length > 1) {
        for (final e in series) {
          final url = VideoCacheManager.instance.publicLoopbackUrl(e.id);
          if (url == null || url.isEmpty) continue;
          epUrls.add(url);
          epTitles.add(e.episodeTitle.isNotEmpty
              ? e.episodeTitle
              : '第' + (e.episodeIndex + 1).toString() + '集');
          entryIds.add(e.id);
        }
      }
      if (epUrls.isEmpty) {
        epUrls.add(resolved.playbackUrl.isNotEmpty
            ? resolved.playbackUrl
            : (widget.localFilePath ?? ''));
        epTitles.add(matchedEntry?.episodeTitle.isNotEmpty == true
            ? matchedEntry!.episodeTitle
            : '离线播放');
        entryIds.add(resolved.entryId ?? '');
      }
      var startIdx = 0;
      if (resolved.entryId != null) {
        final pos = entryIds.indexOf(resolved.entryId!);
        if (pos >= 0) startIdx = pos;
      }
      CacheTelemetry.instance.record('OFFLINE_SERIES_RESOLVED', payload: {
        'title': matchedEntry?.title ?? widget.title,
        'downloadedCount': entryIds.length,
        'startEntry': resolved.entryId ?? '',
        'order': epTitles.join(','),
      });
      final detail = SearchResult(
        id: displayId,
        title: matchedEntry?.title.isNotEmpty == true
            ? matchedEntry!.title
            : widget.title,
        poster: matchedEntry?.poster ?? '',
        episodes: epUrls,
        episodesTitles: epTitles,
        source: matchedEntry?.source.isNotEmpty == true
            ? matchedEntry!.source
            : 'local_offline',
        sourceName: matchedEntry?.sourceName.isNotEmpty == true
            ? matchedEntry!.sourceName
            : '本地离线缓存',
        year: widget.year ?? '',
      );
      allSources = [detail];
      currentDetail = detail;
      setInfosByDetail(detail);
      _offlineEntryIds = entryIds;
      currentEpisodeIndex = startIdx;
      _activeCacheEntryId =
          entryIds[startIdx].isEmpty ? resolved.entryId : entryIds[startIdx];
      _activeCacheKey = resolved.cacheKey;
      unawaited(VideoCacheManager.instance
          .markActiveOfflineEntry(_activeCacheEntryId));
      if (!resolved.isOk) {
        // 校验失败：保持原始错误结果，下方 _offlineFatalError 分支处理
        if (_offlineEntryIds.isEmpty) {
          _offlineEntryIds = <String>[];
        }
      } else {
        resolved = ResolvedPlaybackTarget(
          playbackUrl: epUrls[startIdx],
          isLocalCache: true,
          sourceType: resolved.sourceType,
          hitTier: resolved.hitTier,
          entryId: _activeCacheEntryId,
          cacheKey: resolved.cacheKey,
          localFilePath: resolved.localFilePath,
          integrityReport: resolved.integrityReport,
        );
      }
      updateLoadingProgress(1.0);
      if (!resolved.isOk) {
        setState(() {
          _offlineFatalError = resolved.errorMessage ?? '离线缓存文件损坏或不存在';
          _isLoading = false;
          _showSwitchLoadingOverlay = false;
        });
        return;
      }
      setState(() {
        _offlineFatalError = null;
        _isLoading = false;
        _showSwitchLoadingOverlay = false;
      });
      await _applyPlaybackTarget(resolved.playbackUrl);
      return;
    }

    if (widget.source == null &&
        widget.id == null &&
        widget.title.isEmpty &&
        widget.stitle == null) {
      showError('缺少必要参数');
      return;
    }

    // 读取优选测速配置
    final preferSpeedTest = await UserDataService.getPreferSpeedTest();
    if (!_isActiveLoad(loadGeneration)) return;

    if (!preferSpeedTest ||
        (widget.source != null &&
            widget.id != null &&
            (widget.prefer == null || widget.prefer != 'true'))) {
      updateLoadingMessage('正在获取播放源详情...');
      updateLoadingProgress(0.5);
      updateLoadingEmoji('🔍');
    } else {
      updateLoadingMessage('正在搜索播放源...');
      updateLoadingProgress(0.33);
      updateLoadingEmoji('🔍');
    }

    // 初始化参数
    initParam();

    // 执行查询
    if (currentSource.startsWith('tvbox:') && currentID.isNotEmpty) {
      allSources = await fetchSourceDetail(currentSource, currentID);
      if (!_isActiveLoad(loadGeneration)) return;
      final searchKey = (searchTitle.isNotEmpty)
          ? searchTitle
          : (allSources.isNotEmpty && allSources.first.title.isNotEmpty
              ? allSources.first.title
              : videoTitle);
      if (allSources.isEmpty && searchKey.isNotEmpty) {
        allSources = await fetchSourcesData(searchKey);
        if (!_isActiveLoad(loadGeneration)) return;
      } else if (allSources.isNotEmpty && searchKey.isNotEmpty) {
        _altSearchFuture = _fetchAlternativeSources(allSources.first, searchKey);
      }
    } else {
      allSources = await fetchSourcesData(
          (searchTitle.isNotEmpty) ? searchTitle : videoTitle);
      if (!_isActiveLoad(loadGeneration)) return;

      if (currentSource.isNotEmpty &&
          currentID.isNotEmpty &&
          !allSources.any((source) =>
              source.source == currentSource && source.id == currentID)) {
        final detailList = await fetchSourceDetail(currentSource, currentID);
        if (!_isActiveLoad(loadGeneration)) return;
        allSources = [...detailList, ...allSources];
      } else if (allSources.length <= 2) {
        final sk = searchTitle.isNotEmpty ? searchTitle : videoTitle;
        if (sk.isNotEmpty && allSources.isNotEmpty) {
          _altSearchFuture = _fetchAlternativeSources(allSources.first, sk);
        }
      }
    }
    if (allSources.isEmpty) {
      showError('未找到匹配结果');
      return;
    }
    _sourcesChangedNotifier.value++;
    _probeSourcesInBackground();

    // 指定源和id且无需优选
    currentDetail = allSources.first;
    if (currentSource.isNotEmpty && currentID.isNotEmpty && !needPrefer) {
      final target = allSources.where(
          (source) => source.source == currentSource && source.id == currentID);
      currentDetail = target.isNotEmpty ? target.first : null;
    }
    if (currentDetail == null) {
      showError('未找到匹配结果');
      return;
    }

    // 未指定源和 id/需要优选，且优选测速开关打开时，执行优选
    if ((currentSource.isEmpty || currentID.isEmpty || needPrefer) &&
        preferSpeedTest) {
      updateLoadingMessage('正在优选最佳播放源...');
      updateLoadingProgress(0.66);
      updateLoadingEmoji('⚡');
      currentDetail = await preferBestSource();
      if (!_isActiveLoad(loadGeneration)) return;
    }

    // 展开 TVBox 懒加载条目获取真实选集与多线路，避免传入占位 'tvbox:lazy'
    if (currentDetail != null &&
        currentDetail!.source.startsWith('tvbox:') &&
        (currentDetail!.episodes.isEmpty ||
            currentDetail!.episodes.first == 'tvbox:lazy')) {
      updateLoadingMessage('正在解析剧集与线路...');
      SearchResult? expanded = await _expandTvboxDetail(currentDetail!);
      if (!_isActiveLoad(loadGeneration)) return;
      if (expanded == null) {
        for (final alt in allSources.take(6)) {
          if (alt.source == currentDetail!.source && alt.id == currentDetail!.id) {
            continue;
          }
          if (alt.source.startsWith('tvbox:')) {
            expanded = await _expandTvboxDetail(alt);
            if (!_isActiveLoad(loadGeneration)) return;
            if (expanded != null) break;
          } else if (alt.episodes.isNotEmpty) {
            expanded = alt;
            break;
          }
        }
      }
      if (expanded == null) {
        showError('未能获取到可播放剧集，请尝试其他搜索结果');
        return;
      }
      currentDetail = expanded;
    }

    setInfosByDetail(currentDetail!);

    // 检查收藏状态
    _checkFavoriteStatus();

    // 获取播放记录
    int playEpisodeIndex = 0;
    int playTime = 0;
    PlayRecord? migrateHit;
    if (mounted) {
      final allPlayRecords = await PageCacheService().getPlayRecords(context);
      if (!_isActiveLoad(loadGeneration)) return;
      // 查找是否有当前视频的播放记录
      if (allPlayRecords.success && allPlayRecords.data != null) {
        final matchingRecords = allPlayRecords.data!.where((record) =>
            record.id == currentID && record.source == currentSource);
        if (matchingRecords.isNotEmpty) {
          playEpisodeIndex = matchingRecords.first.index - 1;
          playTime = matchingRecords.first.playTime;
        } else {
          final normCur = _normTitle(videoTitle);
          if (normCur.isNotEmpty) {
            final maxEps = currentDetail?.episodes.length ?? 999;
            for (final rec in allPlayRecords.data!) {
              if (rec.source == currentSource && rec.id == currentID) continue;
              if (_normTitle(rec.title) == normCur &&
                  rec.index >= 1 &&
                  rec.index <= maxEps) {
                migrateHit = rec;
                break;
              }
            }
          }
        }
      }
    }
    if (mounted) {
      setState(() => _migrateCandidate = migrateHit);
    }
    unawaited(_loadManualSkipConfig());

    // 设置进度为 100%
    updateLoadingProgress(1.0);
    updateLoadingMessage('准备就绪，即将开始播放...');
    updateLoadingEmoji('✨');

    if (mounted) {
      setState(() {
        _showSwitchLoadingOverlay = true;
        _switchLoadingMessage = '视频加载中...';
      });
    }

    // 延时 1 秒后隐藏加载界面
    Future.delayed(const Duration(seconds: 1), () {
      if (_isActiveLoad(loadGeneration)) {
        setState(() {
          _isLoading = false;
        });
      }
    });

    // 设置播放
    if (!_isActiveLoad(loadGeneration)) return;
    startPlay(playEpisodeIndex, playTime);
  }

  void startPlay(int targetIndex, int playTime) {
    if (targetIndex >= currentDetail!.episodes.length) {
      targetIndex = 0;
      return;
    }
    if (mounted) {
      setState(() {
        currentEpisodeIndex = targetIndex;
      });
    }
    // 重置上次保存的位置，因为切换了集数
    _lastSavePosition = null;
    // 弹幕 + 片头（异步，失败不影响播放）
    unawaited(_loadDanmakuAndIntro());
    // 将 playTime 转换为 Duration 并传递给 updateVideoUrl
    final startAt = playTime > 0 ? Duration(seconds: playTime) : null;
    _resumeStartAt = startAt;
    if (_isOfflineMode && targetIndex < _offlineEntryIds.length) {
      _activeCacheEntryId = _offlineEntryIds[targetIndex];
      unawaited(VideoCacheManager.instance
          .markActiveOfflineEntry(_activeCacheEntryId));
      CacheTelemetry.instance.record('OFFLINE_EPISODE_SWITCH', payload: {
        'entryId': _activeCacheEntryId,
        'ep': (targetIndex + 1).toString() + '/' + _offlineEntryIds.length.toString(),
      });
    }
    updateVideoUrl(currentDetail!.episodes[targetIndex], startAt: null);
    _scrollToCurrentEpisode();
  }

  void setInfosByDetail(SearchResult detail) {
    videoTitle = detail.title;
    videoDesc = detail.desc ?? '';
    videoYear = detail.year;
    videoCover = detail.poster;
    currentSource = detail.source;
    currentID = detail.id;
    totalEpisodes = detail.episodes.length;
    if (detail.tvboxLines.isNotEmpty) {
      _activeTvboxLine = (detail.tvboxActiveLine != null &&
              detail.tvboxActiveLine!.isNotEmpty)
          ? detail.tvboxActiveLine
          : detail.tvboxLines.first;
    } else {
      _activeTvboxLine = null;
    }

    // 保存旧的豆瓣ID用于比较
    int oldVideoDoubanID = videoDoubanID;

    // 设置当前豆瓣 ID
    if (detail.doubanId != null && detail.doubanId! > 0) {
      // 如果当前 searchResult 有有效的 doubanID，直接使用
      videoDoubanID = detail.doubanId!;
    } else {
      // 否则统计出现次数最多的 doubanID
      Map<int, int> doubanIDCount = {};
      for (var result in allSources) {
        int? tmpDoubanID = result.doubanId;
        if (tmpDoubanID == null || tmpDoubanID == 0) {
          continue;
        }
        doubanIDCount[tmpDoubanID] = (doubanIDCount[tmpDoubanID] ?? 0) + 1;
      }
      videoDoubanID = doubanIDCount.entries.isEmpty
          ? 0
          : doubanIDCount.entries
              .reduce((a, b) => a.value > b.value ? a : b)
              .key;
    }

    // 如果豆瓣ID发生变化且有效，获取豆瓣详情
    if (videoDoubanID != oldVideoDoubanID && videoDoubanID > 0) {
      _fetchDoubanDetails();
    }

    // 延迟调用自动滚动，确保UI已更新
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _scrollToCurrentEpisode();
      _scrollToCurrentSource();
    });
  }

  /// 获取豆瓣详情数据
  Future<void> _fetchDoubanDetails() async {
    if (videoDoubanID <= 0) {
      doubanDetails = null;
      return;
    }

    try {
      final requestDoubanId = videoDoubanID.toString();
      final response = await DoubanService.getDoubanDetails(
        context,
        doubanId: requestDoubanId,
      );
      if (!mounted || videoDoubanID.toString() != requestDoubanId) return;

      if (response.success && response.data != null) {
        setState(() {
          doubanDetails = response.data;
          // 如果当前视频描述为空或是"暂无简介"，使用豆瓣的描述
          if ((videoDesc.isEmpty || videoDesc == '暂无简介') &&
              response.data!.summary != null &&
              response.data!.summary!.isNotEmpty) {
            videoDesc = response.data!.summary!;
          }
        });
      } else {
        print('获取豆瓣详情失败: ${response.message}');
      }
    } catch (e) {
      print('获取豆瓣详情异常: $e');
    }
  }

  Future<SearchResult> preferBestSource() async {
    final m3u8Service = M3U8Service();
    final result = await m3u8Service.preferBestSource(allSources);

    // 更新测速结果
    final speedResults = result['allSourcesSpeed'] as Map<String, dynamic>;
    for (final entry in speedResults.entries) {
      final speedData = entry.value as Map<String, dynamic>;
      allSourcesSpeed[entry.key] = SourceSpeed(
        quality: speedData['quality'] as String,
        loadSpeed: speedData['loadSpeed'] as String,
        pingTime: speedData['pingTime'] as String,
      );
    }

    return result['bestSource'] as SearchResult;
  }

  // 处理返回按钮点击
  void _onBackPressed() async {
    // 如果正在投屏，停止投屏
    if (_isCasting && _dlnaDevice != null) {
      try {
        // 显示弹窗让用户选择
        final shouldStop = await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
            title: const Text('停止投屏'),
            content: const Text('DLNA 设备可继续保持播放，是否需要停止？\n\n（保持播放时无法同步进度和播放记录）'),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context, false),
                child: const Text('保持'),
              ),
              TextButton(
                onPressed: () => Navigator.pop(context, true),
                child: const Text('停止'),
              ),
            ],
          ),
        );
        if (!mounted) return;

        // 如果用户选择停止，才调用 stop
        if (shouldStop == true) {
          try {
            _dlnaDevice.stop();
            debugPrint('用户选择停止投屏');
          } catch (e) {
            debugPrint('停止投屏失败: $e');
          }
        } else {
          debugPrint('用户选择保持播放');
        }
      } catch (e) {
        debugPrint('停止投屏失败: $e');
      }
    }

    // 关闭页面前保存进度
    if (!mounted) return;
    _saveProgress(force: true, scene: '返回按钮');
    Navigator.of(context).pop();
  }

  // 退出网页全屏
  void _exitWebFullscreen() {
    if (!DeviceUtils.isPC()) {
      return;
    }
    // 通知播放器控件退出网页全屏
    // 播放器控件会通过 onWebFullscreenChanged 回调来更新 _isWebFullscreen 状态
    if (_videoPlayerController != null) {
      _videoPlayerController!.exitWebFullscreen();
    }
  }

  /// 保存播放进度（同步函数，提前获取参数避免异步问题）
  void _saveProgress({bool force = false, required String scene}) {
    try {
      if (currentDetail == null) return;

      // 获取当前播放位置和总时长
      Duration? currentPosition;
      Duration? duration;

      if (_isCasting) {
        // 投屏状态：从 DLNA 播放器获取
        currentPosition = _dlnaCurrentPosition;
        duration = _dlnaCurrentDuration;
      } else {
        // 本地播放：根据设备类型从对应播放器获取
        if (_videoPlayerController == null) return;
        currentPosition = _videoPlayerController!.currentPosition;
        duration = _videoPlayerController!.duration;
      }

      if (currentPosition == null || duration == null) return;

      // 如果播放进度小于 1 s，则不保存
      if (currentPosition.inSeconds < 1) {
        return;
      }

      final playTime = currentPosition.inSeconds;
      final totalTime = duration.inSeconds;
      // 如果不是强制保存，检查时间间隔和进度变化
      if (!force) {
        final now = DateTime.now();
        // 检查时间间隔
        if (_lastSaveTime != null &&
            now.difference(_lastSaveTime!) < _saveProgressInterval) {
          return; // 时间间隔不够，跳过保存
        }
        // 检查进度是否发生变化（允许1秒的误差）
        if (_lastSavePosition != null && playTime == _lastSavePosition!) {
          return; // 进度没有明显变化，跳过保存
        }
      }

      // 更新最后保存时间和位置
      _lastSaveTime = DateTime.now();
      _lastSavePosition = playTime;

      // 提前获取所有需要的参数，避免异步执行时参数被改变
      final currentIDSnapshot = currentID;
      final currentSourceSnapshot = currentSource;
      final videoTitleSnapshot = videoTitle;
      final videoYearSnapshot = videoYear;
      final videoCoverSnapshot = videoCover;
      final currentEpisodeIndexSnapshot = currentEpisodeIndex;
      final totalEpisodesSnapshot = totalEpisodes;
      final searchTitleSnapshot = searchTitle;
      final sourceNameSnapshot = currentDetail?.sourceName ?? currentSource;

      // 创建播放记录对象
      final playRecord = PlayRecord(
        id: currentIDSnapshot,
        source: currentSourceSnapshot,
        title: videoTitleSnapshot,
        sourceName: sourceNameSnapshot,
        year: videoYearSnapshot,
        cover: videoCoverSnapshot,
        index: currentEpisodeIndexSnapshot + 1, // 转换为1开始的索引
        totalEpisodes: totalEpisodesSnapshot,
        playTime: playTime,
        totalTime: totalTime,
        saveTime: DateTime.now().millisecondsSinceEpoch, // 当前时间戳（毫秒）
        searchTitle: searchTitleSnapshot,
      );

      // 异步保存播放记录（不等待结果）
      PageCacheService().savePlayRecord(playRecord, context).then((_) {
        debugPrint(
            '保存播放进度 [场景: $scene]: source: $currentSourceSnapshot, id: $currentIDSnapshot, 第${currentEpisodeIndexSnapshot + 1}集, 时间: ${playTime}秒');
      }).catchError((e) {
        debugPrint('保存播放进度失败 [场景: $scene]: $e');
      });
    } catch (e) {
      debugPrint('保存播放进度失败: $e');
    }
  }

  /// 检查并保存进度（基于时间间隔）
  void _checkAndSaveProgress() {
    _saveProgress(scene: '定时保存');
  }

  /// 应用生命周期状态变化
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    super.didChangeAppLifecycleState(state);

    switch (state) {
      case AppLifecycleState.paused:
      case AppLifecycleState.inactive:
      case AppLifecycleState.detached:
        if (DeviceUtils.isPC()) {
          break;
        }
        // 应用进入后台前保存进度
        _saveProgress(force: true, scene: '应用进入后台');
        break;
      case AppLifecycleState.resumed:
        if (DeviceUtils.isPC()) {
          break;
        }
        _lastSaveTime = null;
        _lastSavePosition = null;
        break;
      case AppLifecycleState.hidden:
        break;
    }
  }

  /// 显示错误信息
  void showError(String message) {
    if (mounted) {
      setState(() {
        _errorMessage = message;
        _showError = true;
        _isLoading = false;
      });
    }
  }

  /// 隐藏错误信息
  void hideError() {
    if (mounted) {
      setState(() {
        _showError = false;
        _errorMessage = null;
      });
    }
  }

  void updateLoadingMessage(String message) {
    if (mounted) {
      setState(() {
        _loadingMessage = message;
      });
    }
  }

  /// 更新加载进度
  void updateLoadingProgress(double progress) {
    if (mounted) {
      setState(() {
        _loadingProgress = progress.clamp(0.0, 1.0);
      });
    }
  }

  /// 更新加载 emoji
  void updateLoadingEmoji(String emoji) {
    if (mounted) {
      setState(() {
        _loadingEmoji = emoji;
      });
    }
  }

  /// 切换 TVBox 多条播放线路（play_from）
  void _switchTvboxLine(String lineName, {bool isManual = false}) {
    if (currentDetail == null) return;
    final list = currentDetail!.tvboxEpisodesBySrc[lineName];
    if (list == null || list.isEmpty) return;

    if (isManual) {
      _switchGen += 1;
      _lineFailoverHops = 0;
      _stopPlaybackWatchdog();
      _autoSwitchNotice = null;
      _autoSwitchCountdown = null;
    }

    final newUrls = list.map((e) => e['url'] ?? '').toList();
    final newTitles = list.map((e) => e['name'] ?? '').toList();
    final updated = currentDetail!.copyWith(
      episodes: newUrls,
      episodesTitles: newTitles,
      tvboxActiveLine: lineName,
    );

    final nextEpIdx = math.min(
      currentEpisodeIndex,
      math.max(0, newUrls.length - 1),
    );
    setState(() {
      _activeTvboxLine = lineName;
      currentDetail = updated;
      totalEpisodes = newUrls.length;
      _showSwitchLoadingOverlay = true;
      _switchLoadingMessage = '切换线路: $lineName...';
    });
    startPlay(nextEpIdx, 0);
  }

  Future<SearchResult?> _expandTvboxDetail(SearchResult item) async {
    if (!item.source.startsWith('tvbox:')) return item;
    if (item.episodes.isNotEmpty && item.episodes.first != 'tvbox:lazy') {
      return item;
    }
    try {
      final list = await fetchSourceDetail(item.source, item.id)
          .timeout(const Duration(seconds: 8));
      if (list.isNotEmpty &&
          list.first.episodes.isNotEmpty &&
          list.first.episodes.first != 'tvbox:lazy') {
        return list.first;
      }
    } catch (_) {}
    return null;
  }

  void _stopPlaybackWatchdog() {
    _playbackWatchdogTimer?.cancel();
    _playbackWatchdogTimer = null;
  }

  void _startPlaybackWatchdog(int generation) {
    _stopPlaybackWatchdog();
    if (!_autoSwitchEnabled) {
      if (mounted && _autoSwitchCountdown != null) {
        setState(() => _autoSwitchCountdown = null);
      }
      return;
    }
    final timeoutSec = _autoSwitchTimeoutSec;
    final startedAt = DateTime.now();
    var lastProgressAt = startedAt;
    var lastPosMs = -1;

    _playbackWatchdogTimer =
        Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted || generation != _loadGeneration || !_autoSwitchEnabled) {
        timer.cancel();
        return;
      }
      if (_isCasting || _isLoading) return;

      final posMs = _videoPlayerController?.currentPosition?.inMilliseconds ?? 0;
      final isPlaying = _videoPlayerController?.isPlaying ?? false;

      if (posMs > 300) {
        _failoverHops = 0;
        _lineFailoverHops = 0;
        if (_autoSwitchCountdown != null) {
          setState(() => _autoSwitchCountdown = null);
        }
        if (!isPlaying) {
          lastProgressAt = DateTime.now();
          return;
        }
        if ((posMs - lastPosMs).abs() > 100) {
          lastPosMs = posMs;
          lastProgressAt = DateTime.now();
          return;
        }
        final stalled = DateTime.now().difference(lastProgressAt).inSeconds;
        final remain = math.max(0, timeoutSec - stalled);
        if (stalled >= 3 && remain > 0) {
          setState(() => _autoSwitchCountdown = remain);
        }
        if (stalled >= timeoutSec) {
          timer.cancel();
          setState(() => _autoSwitchCountdown = null);
          _tryAutoFailover('缓冲卡顿超时 ${timeoutSec}s');
        }
        return;
      }

      final elapsed = DateTime.now().difference(startedAt).inSeconds;
      final remain = math.max(0, timeoutSec - elapsed);
      if (elapsed >= 2 && remain > 0) {
        setState(() => _autoSwitchCountdown = remain);
      }
      if (elapsed >= timeoutSec) {
        timer.cancel();
        setState(() => _autoSwitchCountdown = null);
        _tryAutoFailover('超时 ${timeoutSec}s 未出画');
      }
    });
  }

  String _cleanTitleText(String raw) => raw
      .replaceAll(RegExp(r'\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）'), ' ')
      .replaceAll(RegExp(r'\b(4K|2K|1080P|720P|HD|BD|WEB-?DL|HEVC|X265|H264)\b', caseSensitive: false), ' ')
      .replaceAll(RegExp(r'(?:第[一二三四五六七八九十\d]+[季部番期]|全\d+集|全集|国语|粤语|日语|中字|双语|未删减|修复版|重制版|完结)$', caseSensitive: false), ' ')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();

  Future<List<SearchResult>> _fetchAlternativeSources(
      SearchResult baseDetail, String rawQuery) async {
    final cleaned = _cleanTitleText(rawQuery);
    final queries = <String>[
      if (cleaned.isNotEmpty) cleaned,
      if (rawQuery.trim().isNotEmpty && rawQuery.trim() != cleaned)
        rawQuery.trim(),
      if (rawQuery.contains('海贼王')) '航海王',
      if (rawQuery.contains('航海王')) '海贼王',
    ];
    final seen = <String>{'${baseDetail.source}|${baseDetail.id}'};
    final seenNameTitle = <String>{
      '${baseDetail.sourceName}|${_cleanTitleText(baseDetail.title).toLowerCase()}'
    };
    final merged = <SearchResult>[baseDetail];
    for (final q in queries.take(3)) {
      try {
        final found = await fetchSourcesData(q);
        for (final item in found) {
          final k = '${item.source}|${item.id}';
          final nt = '${item.sourceName}|${_cleanTitleText(item.title).toLowerCase()}';
          if (seen.contains(k) || seenNameTitle.contains(nt)) continue;
          seen.add(k);
          seenNameTitle.add(nt);
          merged.add(item);
          if (merged.length >= 30) break;
        }
        if (merged.length >= 24) break;
      } catch (_) {}
    }
    if (mounted) {
      setState(() {
        allSources = merged;
      });
    } else {
      allSources = merged;
    }
    _sourcesChangedNotifier.value++;
    _probeSourcesInBackground();
    return merged;
  }

  Future<void> _probeSourcesInBackground({bool forceReset = false}) async {
    if (_isOfflineMode || _isBackgroundProbing || allSources.isEmpty) return;
    final pending = forceReset
        ? List<SearchResult>.from(allSources)
        : allSources.where((s) {
            final key = '${s.source}_${s.id}';
            return !allSourcesSpeed.containsKey(key);
          }).toList();
    if (pending.isEmpty) return;

    _isBackgroundProbing = true;
    try {
      final m3u8Service = M3U8Service();
      await m3u8Service.testSourcesWithCallback(
        pending,
        (String sourceId, Map<String, dynamic> speedData) {
          if (!mounted) return;
          setState(() {
            allSourcesSpeed[sourceId] = SourceSpeed(
              quality: (speedData['quality'] ?? '未知').toString(),
              loadSpeed: (speedData['loadSpeed'] ?? '超时').toString(),
              pingTime: (speedData['pingTime'] ?? '超时').toString(),
              episodesCount: (speedData['episodesCount'] is num)
                  ? (speedData['episodesCount'] as num).toInt()
                  : 0,
            );
          });
          _sourcesChangedNotifier.value++;
        },
        timeout: const Duration(seconds: 10),
      );
    } catch (_) {
    } finally {
      _isBackgroundProbing = false;
    }
  }

  Future<bool> _tryAutoFailover(String reason, {bool forceManual = false}) async {
    if (!forceManual && (!_autoSwitchEnabled || _isManualSwitching)) return false;
    if (_failoverInProgress || _failoverHops >= 12 || !mounted) return false;
    _failoverInProgress = true;
    final startGen = _switchGen;
    _stopPlaybackWatchdog();
    setState(() => _autoSwitchCountdown = null);

    try {
      final detail = currentDetail;
      final curLine = _activeTvboxLine ??
          (detail?.tvboxLines.isNotEmpty == true ? detail!.tvboxLines.first : '');
      if (curLine.isNotEmpty && currentSource.isNotEmpty && currentID.isNotEmpty) {
        _triedTvboxLines.add('$currentSource|$currentID|$curLine');
      }

      // 1) 优先同源内切下一条可用线路（单源最多连续 6 条线路）
      if (detail != null && detail.tvboxLines.length > 1 && _lineFailoverHops < 6) {
        for (final line in detail.tvboxLines) {
          if (line.isEmpty || line == curLine) continue;
          final lk = '$currentSource|$currentID|$line';
          if (_triedTvboxLines.contains(lk)) continue;
          final eps = detail.tvboxEpisodesBySrc[line];
          if (eps != null && eps.isNotEmpty) {
            if (!forceManual && startGen != _switchGen) return false;
            _lineFailoverHops += 1;
            _triedTvboxLines.add(lk);
            setState(() {
              _autoSwitchNotice = '当前线路「$curLine」$reason，已切换至「$line」';
            });
            _switchTvboxLine(line, isManual: false);
            return true;
          }
        }
      }

      // 2) 跨源切换下一条可用源（必要时等待/补充跨源搜索）
      _failoverHops += 1;
      _lineFailoverHops = 0;
      if (currentSource.isNotEmpty && currentID.isNotEmpty) {
        _triedSources.add('$currentSource|$currentID');
      }
      List<SearchResult> findCandidates() => allSources.where((alt) {
            final sk = '${alt.source}|${alt.id}';
            if (alt.source == currentSource && alt.id == currentID) return false;
            return !_triedSources.contains(sk);
          }).toList();

      var candidates = findCandidates();
      if (candidates.isEmpty && _altSearchFuture != null) {
        setState(() {
          _autoSwitchNotice = '当前线路$reason，正在查找备用播放源...';
        });
        await _altSearchFuture;
        if (!mounted || (!forceManual && startGen != _switchGen)) return false;
        candidates = findCandidates();
      } else if (candidates.isEmpty && _altSearchFuture == null && detail != null) {
        final q = searchTitle.isNotEmpty ? searchTitle : (detail.title.isNotEmpty ? detail.title : videoTitle);
        if (q.isNotEmpty) {
          _altSearchFuture = _fetchAlternativeSources(detail, q);
          await _altSearchFuture;
          if (!mounted || (!forceManual && startGen != _switchGen)) return false;
          candidates = findCandidates();
        }
      }

      for (final alt in candidates) {
        if (!forceManual && startGen != _switchGen) return false;
        final sk = '${alt.source}|${alt.id}';
        _triedSources.add(sk);

        final expanded = await _expandTvboxDetail(alt);
        if (!mounted || (!forceManual && startGen != _switchGen)) return false;
        if (expanded == null || expanded.episodes.isEmpty) continue;
        setState(() {
          _autoSwitchNotice =
              '已${forceManual ? '手动' : '自动'}切换至「${expanded.sourceName}」（原因：$reason）';
        });
        _switchSource(expanded, isManual: false);
        return true;
      }

      setState(() {
        _showSwitchLoadingOverlay = false;
        _autoSwitchNotice = '暂无更多可用备用源（$reason）';
      });
      return false;
    } finally {
      _failoverInProgress = false;
    }
  }

  Future<void> _enqueueCurrentEpisodeDownload() async {
    if (currentDetail == null ||
        currentEpisodeIndex >= currentDetail!.episodes.length) {
      return;
    }
    final epUrl = currentDetail!.episodes[currentEpisodeIndex];
    final epTitle = (currentEpisodeIndex < currentDetail!.episodesTitles.length &&
            currentDetail!.episodesTitles[currentEpisodeIndex].isNotEmpty)
        ? currentDetail!.episodesTitles[currentEpisodeIndex]
        : (totalEpisodes > 1 ? '第${currentEpisodeIndex + 1}集' : '正片');

    final existing = DownloadService.instance
        .getCompletedTask(currentSource, currentID, currentEpisodeIndex);
    if (existing != null) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text('《$videoTitle - $epTitle》已离线保存'),
          action: SnackBarAction(
            label: '查看下载',
            onPressed: () {
              Navigator.push(
                context,
                MaterialPageRoute(builder: (_) => const DownloadsScreen()),
              );
            },
          ),
        ),
      );
      return;
    }

    await DownloadService.instance.enqueueDownload(
      title: videoTitle,
      episodeTitle: epTitle,
      episodeIndex: currentEpisodeIndex,
      source: currentSource,
      vodId: currentID,
      sourceName: currentDetail!.sourceName,
      poster: videoCover,
      rawEpisodeUrl: epUrl,
      line: _activeTvboxLine ?? '',
    );
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text('已开始下载：$videoTitle - $epTitle'),
        action: SnackBarAction(
          label: '下载管理',
          onPressed: () {
            Navigator.push(
              context,
              MaterialPageRoute(builder: (_) => const DownloadsScreen()),
            );
          },
        ),
      ),
    );
  }

  void _showBatchDownloadSheet() {
    if (currentDetail == null || currentDetail!.episodes.isEmpty) return;
    final selected = <int>{currentEpisodeIndex};
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (ctx) {
        final isDark = Theme.of(ctx).brightness == Brightness.dark;
        return StatefulBuilder(
          builder: (ctx, setSheetState) {
            final eps = currentDetail!.episodes;
            final titles = currentDetail!.episodesTitles;
            return SafeArea(
              child: Container(
                height: MediaQuery.of(ctx).size.height * 0.62,
                padding: const EdgeInsets.all(16),
                color: isDark ? const Color(0xFF1C1C1E) : Colors.white,
                child: Column(
                  children: [
                    Row(
                      children: [
                        Text(
                          '批量缓存选集 (${selected.length}/${eps.length})',
                          style: Theme.of(ctx).textTheme.titleMedium?.copyWith(
                                fontWeight: FontWeight.bold,
                              ),
                        ),
                        const Spacer(),
                        TextButton(
                          onPressed: () {
                            setSheetState(() {
                              selected
                                ..clear()
                                ..addAll(List.generate(eps.length, (i) => i));
                            });
                          },
                          child: const Text('全选下载'),
                        ),
                        TextButton(
                          onPressed: () {
                            Navigator.pop(ctx);
                            Navigator.push(
                              context,
                              MaterialPageRoute(
                                  builder: (_) => const DownloadsScreen()),
                            );
                          },
                          child: const Text('下载管理'),
                        ),
                        ElevatedButton(
                          style: ElevatedButton.styleFrom(
                            backgroundColor: const Color(0xFF27AE60),
                            foregroundColor: Colors.white,
                          ),
                          onPressed: selected.isEmpty
                              ? null
                              : () async {
                                  final sorted = selected.toList()..sort();
                                  Navigator.pop(ctx);
                                  for (final idx in sorted) {
                                    final t = (idx < titles.length &&
                                            titles[idx].isNotEmpty)
                                        ? titles[idx]
                                        : '第${idx + 1}集';
                                    await DownloadService.instance
                                        .enqueueDownload(
                                      title: videoTitle,
                                      episodeTitle: t,
                                      episodeIndex: idx,
                                      source: currentSource,
                                      vodId: currentID,
                                      sourceName: currentDetail!.sourceName,
                                      poster: videoCover,
                                      rawEpisodeUrl: eps[idx],
                                      line: _activeTvboxLine ?? '',
                                    );
                                  }
                                  if (mounted) {
                                    _showToast(
                                        '已添加 ${sorted.length} 集到离线下载队列');
                                  }
                                },
                          child: Text('下载 (${selected.length})'),
                        ),
                      ],
                    ),
                    const Divider(),
                    Expanded(
                      child: GridView.builder(
                        gridDelegate:
                            const SliverGridDelegateWithFixedCrossAxisCount(
                          crossAxisCount: 3,
                          mainAxisSpacing: 8,
                          crossAxisSpacing: 8,
                          childAspectRatio: 2.4,
                        ),
                        itemCount: eps.length,
                        itemBuilder: (_, idx) {
                          final task = DownloadService.instance
                              .findTask(currentSource, currentID, idx);
                          final isDone =
                              task?.status == DownloadStatus.completed;
                          final isChecked = selected.contains(idx);
                          final label =
                              (idx < titles.length && titles[idx].isNotEmpty)
                                  ? titles[idx]
                                  : '第${idx + 1}集';
                          return InkWell(
                            borderRadius: BorderRadius.circular(8),
                            onTap: isDone
                                ? null
                                : () {
                                    setSheetState(() {
                                      if (isChecked) {
                                        selected.remove(idx);
                                      } else {
                                        selected.add(idx);
                                      }
                                    });
                                  },
                            child: Container(
                              alignment: Alignment.center,
                              padding:
                                  const EdgeInsets.symmetric(horizontal: 6),
                              decoration: BoxDecoration(
                                color: isDone
                                    ? const Color(0xFF27AE60)
                                        .withValues(alpha: 0.16)
                                    : (isChecked
                                        ? const Color(0xFF27AE60)
                                        : (isDark
                                            ? const Color(0xFF2C2C2E)
                                            : const Color(0xFFF3F4F6))),
                                borderRadius: BorderRadius.circular(8),
                              ),
                              child: Text(
                                isDone ? '$label ✓' : label,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 12,
                                  color: isDone
                                      ? const Color(0xFF27AE60)
                                      : (isChecked
                                          ? Colors.white
                                          : (isDark
                                              ? Colors.white
                                              : Colors.black87)),
                                  fontWeight: FontWeight.w500,
                                ),
                              ),
                            ),
                          );
                        },
                      ),
                    ),
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  /// 构建 TVBox 多线路、下载、下一集预缓存与超时自动切源控制栏
  Widget _buildTvboxLinesSection(ThemeData theme) {
    final isDarkMode = theme.brightness == Brightness.dark;
    if (_isOfflineMode) {
      final activeEntry = _activeCacheEntryId != null
          ? VideoCacheManager.instance.getById(_activeCacheEntryId!)
          : null;
      final isComplete = activeEntry == null ||
          activeEntry.status == CacheEntryStatus.completed;
      return Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
        child: Wrap(
          spacing: 8,
          runSpacing: 6,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(
                color: const Color(0xFF27AE60).withValues(alpha: 0.14),
                borderRadius: BorderRadius.circular(18),
                border: Border.all(color: const Color(0xFF27AE60)),
              ),
              child: Text(
                isComplete
                    ? '✓ 本地离线播放（统一缓存索引）'
                    : '● 离线可回看 ${(activeEntry.progress * 100).round()}%',
                style: const TextStyle(
                  fontSize: 12,
                  color: Color(0xFF27AE60),
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
            GestureDetector(
              onTap: () {
                Navigator.push(
                  context,
                  MaterialPageRoute(
                      builder: (_) => const CacheSettingsScreen()),
                );
              },
              child: Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                decoration: BoxDecoration(
                  color: isDarkMode
                      ? const Color(0xFF252525)
                      : const Color(0xFFF0F2F5),
                  borderRadius: BorderRadius.circular(18),
                  border: Border.all(
                    color: isDarkMode
                        ? const Color(0xFF3A3A3A)
                        : const Color(0xFFD8DEE4),
                  ),
                ),
                child: Text(
                  '⚙ 缓存设置',
                  style: theme.textTheme.bodySmall?.copyWith(fontSize: 12),
                ),
              ),
            ),
          ],
        ),
      );
    }

    final detail = currentDetail;
    final hasMultipleLines = detail != null && detail.tvboxLines.length > 1;
    const timeouts = [8, 10, 15, 20];
    final currentTask = DownloadService.instance
        .findTask(currentSource, currentID, currentEpisodeIndex);
    final activeStreamEntry = _activeCacheEntryId != null
        ? VideoCacheManager.instance.getById(_activeCacheEntryId!)
        : null;
    final isDlCompleted = currentTask?.status == DownloadStatus.completed;
    final isDlActive = currentTask?.status == DownloadStatus.downloading ||
        currentTask?.status == DownloadStatus.queued;
    final nextReady = totalEpisodes > 1 &&
        currentEpisodeIndex + 1 < totalEpisodes &&
        NextEpisodePreloader.instance
            .isReady(_preloadCacheKeyForEpisode(currentEpisodeIndex + 1));
    final nextLoading = totalEpisodes > 1 &&
        currentEpisodeIndex + 1 < totalEpisodes &&
        NextEpisodePreloader.instance.statusNotifier.value ==
            PreloadStatus.preloading &&
        !nextReady;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        // 超时自动切源开关 + 时长 + 快速换源 + 下载 + 下一集预缓存
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
          child: Wrap(
            spacing: 8,
            runSpacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              GestureDetector(
                onTap: () {
                  final next = !_autoSwitchEnabled;
                  setState(() {
                    _autoSwitchEnabled = next;
                    if (!next) {
                      _stopPlaybackWatchdog();
                      _autoSwitchCountdown = null;
                    } else {
                      _startPlaybackWatchdog(_loadGeneration);
                    }
                  });
                  UserDataService.saveAutoSwitchTimeoutEnabled(next);
                },
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                  decoration: BoxDecoration(
                    color: _autoSwitchEnabled
                        ? const Color(0xFF27AE60).withValues(alpha: 0.14)
                        : (isDarkMode ? const Color(0xFF252525) : const Color(0xFFF0F2F5)),
                    borderRadius: BorderRadius.circular(18),
                    border: Border.all(
                      color: _autoSwitchEnabled
                          ? const Color(0xFF27AE60)
                          : (isDarkMode ? const Color(0xFF3A3A3A) : const Color(0xFFD8DEE4)),
                    ),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        '超时自动切源',
                        style: theme.textTheme.bodySmall?.copyWith(
                          fontSize: 12,
                          color: _autoSwitchEnabled
                              ? const Color(0xFF27AE60)
                              : (isDarkMode ? Colors.grey[300] : Colors.black87),
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                      const SizedBox(width: 6),
                      Icon(
                        _autoSwitchEnabled ? Icons.toggle_on : Icons.toggle_off,
                        size: 20,
                        color: _autoSwitchEnabled
                            ? const Color(0xFF27AE60)
                            : Colors.grey,
                      ),
                    ],
                  ),
                ),
              ),
              if (_autoSwitchEnabled)
                GestureDetector(
                  onTap: () {
                    final idx = timeouts.indexOf(_autoSwitchTimeoutSec);
                    final nextSec = timeouts[(idx + 1) % timeouts.length];
                    setState(() => _autoSwitchTimeoutSec = nextSec);
                    UserDataService.saveAutoSwitchTimeoutSeconds(nextSec);
                  },
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                    decoration: BoxDecoration(
                      color: isDarkMode ? const Color(0xFF252525) : const Color(0xFFF0F2F5),
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(
                        color: isDarkMode ? const Color(0xFF3A3A3A) : const Color(0xFFD8DEE4),
                      ),
                    ),
                    child: Text(
                      '${_autoSwitchTimeoutSec}秒超时 ↻',
                      style: theme.textTheme.bodySmall?.copyWith(fontSize: 12),
                    ),
                  ),
                ),
              GestureDetector(
                onTap: () => _tryAutoFailover('手动切换', forceManual: true),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                  decoration: BoxDecoration(
                    color: isDarkMode ? const Color(0xFF252525) : const Color(0xFFF0F2F5),
                    borderRadius: BorderRadius.circular(18),
                    border: Border.all(
                      color: isDarkMode ? const Color(0xFF3A3A3A) : const Color(0xFFD8DEE4),
                    ),
                  ),
                  child: Text(
                    '↻ 换下一源',
                    style: theme.textTheme.bodySmall?.copyWith(fontSize: 12),
                  ),
                ),
              ),
              GestureDetector(
                onTap: isDlActive
                    ? () {
                        Navigator.push(
                          context,
                          MaterialPageRoute(
                              builder: (_) => const DownloadsScreen()),
                        );
                      }
                    : _enqueueCurrentEpisodeDownload,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                  decoration: BoxDecoration(
                    color: isDlCompleted
                        ? const Color(0xFF27AE60).withValues(alpha: 0.14)
                        : (isDarkMode ? const Color(0xFF252525) : const Color(0xFFF0F2F5)),
                    borderRadius: BorderRadius.circular(18),
                    border: Border.all(
                      color: isDlCompleted
                          ? const Color(0xFF27AE60)
                          : (isDarkMode ? const Color(0xFF3A3A3A) : const Color(0xFFD8DEE4)),
                    ),
                  ),
                  child: Text(
                    isDlCompleted
                        ? '✓ 已下载到本地'
                        : (isDlActive
                            ? '⬇ 下载中 ${((currentTask?.progress ?? 0) * 100).round()}%'
                            : '⬇ 下载本集'),
                    style: theme.textTheme.bodySmall?.copyWith(
                      fontSize: 12,
                      color: isDlCompleted
                          ? const Color(0xFF27AE60)
                          : (isDarkMode ? Colors.grey[200] : Colors.black87),
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ),
              ),
              if (totalEpisodes > 1)
                GestureDetector(
                  onTap: _showBatchDownloadSheet,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                    decoration: BoxDecoration(
                      color: isDarkMode ? const Color(0xFF252525) : const Color(0xFFF0F2F5),
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(
                        color: isDarkMode ? const Color(0xFF3A3A3A) : const Color(0xFFD8DEE4),
                      ),
                    ),
                    child: Text(
                      '缓存选集',
                      style: theme.textTheme.bodySmall?.copyWith(fontSize: 12),
                    ),
                  ),
                ),
                GestureDetector(
                  onTap: _showSkipConfigDialog,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                    decoration: BoxDecoration(
                      color: (_manualSkipEnabled || _introSegments.isNotEmpty)
                          ? const Color(0xFF27AE60).withValues(alpha: 0.14)
                          : (isDarkMode ? const Color(0xFF252525) : const Color(0xFFF0F2F5)),
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(
                        color: (_manualSkipEnabled || _introSegments.isNotEmpty)
                            ? const Color(0xFF27AE60)
                            : (isDarkMode ? const Color(0xFF3A3A3A) : const Color(0xFFD8DEE4)),
                      ),
                    ),
                    child: Text(
                      '跳过片头: ${_skipMode == 'auto' ? '自动' : '按钮'}',
                      style: theme.textTheme.bodySmall?.copyWith(fontSize: 12),
                    ),
                  ),
                ),
              if (totalEpisodes > 1)
                GestureDetector(
                  onTap: () {
                    final next = !_preloadNextEnabled;
                    setState(() => _preloadNextEnabled = next);
                    UserDataService.savePreloadNextEnabled(next);
                    if (!next) {
                      _preloadDelayTimer?.cancel();
                    } else if (currentEpisodeIndex + 1 < totalEpisodes &&
                        currentDetail != null) {
                      final nextIdx = currentEpisodeIndex + 1;
                      final nextEp = currentDetail!.episodes[nextIdx];
                      final nextEpTitle =
                          (nextIdx < currentDetail!.episodesTitles.length &&
                                  currentDetail!.episodesTitles[nextIdx].isNotEmpty)
                              ? currentDetail!.episodesTitles[nextIdx]
                              : '第${nextIdx + 1}集';
                      NextEpisodePreloader.instance.preloadEpisode(
                        cacheKey: _preloadCacheKeyForEpisode(nextIdx),
                        rawEpisodeUrl: nextEp,
                        title: videoTitle,
                        episodeTitle: nextEpTitle,
                        episodeIndex: nextIdx,
                        source: currentSource,
                        vodId: currentID,
                        line: _activeTvboxLine ?? '',
                        sourceName: currentDetail!.sourceName,
                        poster: videoCover,
                      );
                    }
                  },
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                    decoration: BoxDecoration(
                      color: _preloadNextEnabled
                          ? const Color(0xFF27AE60).withValues(alpha: 0.14)
                          : (isDarkMode ? const Color(0xFF252525) : const Color(0xFFF0F2F5)),
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(
                        color: _preloadNextEnabled
                            ? const Color(0xFF27AE60)
                            : (isDarkMode ? const Color(0xFF3A3A3A) : const Color(0xFFD8DEE4)),
                      ),
                    ),
                    child: Text(
                      !_preloadNextEnabled
                          ? '预缓存下一集:关'
                          : (nextReady
                              ? '✓ 下一集已缓存'
                              : (nextLoading ? '⏳ 预缓存下一集...' : '✓ 自动缓存下一集')),
                      style: theme.textTheme.bodySmall?.copyWith(
                        fontSize: 12,
                        color: _preloadNextEnabled
                            ? const Color(0xFF27AE60)
                            : (isDarkMode ? Colors.grey[300] : Colors.black87),
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ),
                ),
              if (activeStreamEntry != null &&
                  activeStreamEntry.category == CacheCategory.autoStreamCache)
                GestureDetector(
                  onTap: _cellularCachePaused
                      ? () async {
                          await VideoCacheManager.instance
                              .allowCellularForSession(_activeCacheEntryId);
                          if (mounted) {
                            setState(() => _cellularCachePaused = false);
                          }
                        }
                      : () {
                          Navigator.push(
                            context,
                            MaterialPageRoute(
                              builder: (_) =>
                                  const DownloadsScreen(initialTab: 1),
                            ),
                          );
                        },
                  child: Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                    decoration: BoxDecoration(
                      color: _cellularCachePaused
                          ? Colors.orange.withValues(alpha: 0.14)
                          : const Color(0xFF27AE60).withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(
                        color: _cellularCachePaused
                            ? Colors.orange
                            : const Color(0xFF27AE60).withValues(alpha: 0.6),
                      ),
                    ),
                    child: Text(
                      _cellularCachePaused
                          ? '⏸ 移动网络已暂停边看边缓存(点此继续)'
                          : (activeStreamEntry.status ==
                                  CacheEntryStatus.completed
                              ? '✓ 本集已缓存 · 可回看'
                              : '● 边看边缓存 ${(activeStreamEntry.progress * 100).round()}%'),
                      style: TextStyle(
                        fontSize: 12,
                        color: _cellularCachePaused
                            ? (isDarkMode ? Colors.amber[300] : Colors.orange[900])
                            : const Color(0xFF27AE60),
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ),
        if (_autoSwitchCountdown != null && _autoSwitchEnabled)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 6),
            child: Text(
              '⏳ 当前线路加载较慢，${_autoSwitchCountdown}s 后无画面将自动切换...',
              style: const TextStyle(fontSize: 12, color: Color(0xFF27AE60)),
            ),
          ),
        if (_autoSwitchNotice != null && _autoSwitchNotice!.isNotEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 6),
            child: Text(
              '⚡ $_autoSwitchNotice',
              style: TextStyle(
                fontSize: 12,
                color: isDarkMode ? Colors.amber[300] : Colors.orange[800],
              ),
            ),
          ),
        if (hasMultipleLines) ...[
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            child: Text(
              '播放线路',
              style: theme.textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.bold,
              ),
            ),
          ),
          SizedBox(
            height: 36,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 16),
              itemCount: detail.tvboxLines.length,
              separatorBuilder: (_, __) => const SizedBox(width: 8),
              itemBuilder: (context, index) {
                final line = detail.tvboxLines[index];
                final isSelected = (_activeTvboxLine ?? detail.tvboxLines.first) == line;
                return GestureDetector(
                  onTap: isSelected ? null : () => _switchTvboxLine(line, isManual: true),
                  child: Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                    decoration: BoxDecoration(
                      color: isSelected
                          ? const Color(0xFF27AE60)
                          : (isDarkMode
                              ? const Color(0xFF252525)
                              : const Color(0xFFF0F2F5)),
                      borderRadius: BorderRadius.circular(18),
                      border: Border.all(
                        color: isSelected
                            ? const Color(0xFF27AE60)
                            : (isDarkMode
                                ? const Color(0xFF3A3A3A)
                                : const Color(0xFFD8DEE4)),
                      ),
                    ),
                    alignment: Alignment.center,
                    child: Text(
                      line,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: isSelected
                            ? Colors.white
                            : (isDarkMode ? Colors.grey[200] : Colors.black87),
                        fontWeight:
                            isSelected ? FontWeight.w600 : FontWeight.normal,
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
          const SizedBox(height: 8),
        ],
      ],
    );
  }

  /// 动态更新视频数据源（统一经过 VideoCacheManager 缓存索引与回环取流）
  Future<void> updateVideoUrl(String newUrl, {Duration? startAt}) async {
    print("newUrl: $newUrl, startAt: $startAt");
    final reqGen = _loadGeneration;
    _startPlaybackWatchdog(reqGen);
    try {
      String targetUrl = newUrl;

      if (targetUrl == 'tvbox:lazy' && currentDetail != null) {
        final expanded = await _expandTvboxDetail(currentDetail!);
        if (!mounted || reqGen != _loadGeneration) return;
        if (expanded != null) {
          setInfosByDetail(expanded);
          setState(() => currentDetail = expanded);
          targetUrl = expanded.episodes.isNotEmpty ? expanded.episodes.first : '';
        }
      }

      if (targetUrl.isEmpty || targetUrl == 'tvbox:lazy') {
        throw Exception('未获取到有效播放地址');
      }

      final detail = currentDetail;
      final epTitle = (detail != null &&
              currentEpisodeIndex < detail.episodesTitles.length &&
              detail.episodesTitles[currentEpisodeIndex].isNotEmpty)
          ? detail.episodesTitles[currentEpisodeIndex]
          : (totalEpisodes > 1 ? '第${currentEpisodeIndex + 1}集' : '正片');

      final resolvedTarget =
          await VideoCacheManager.instance.resolvePlaybackForEpisode(
        scene: 'player_episode_load',
        title: videoTitle,
        episodeTitle: epTitle,
        episodeIndex: currentEpisodeIndex,
        source: currentSource,
        vodId: currentID,
        line: _activeTvboxLine ?? '',
        sourceName: detail?.sourceName ?? currentSource,
        poster: videoCover,
        rawEpisodeUrl: targetUrl,
      );
      if (!mounted || reqGen != _loadGeneration) return;

      if (resolvedTarget.sourceType == 'pan_login') {
        final switched = await _tryAutoFailover('网盘需登录');
        if (!switched && mounted) {
          setState(() {
            _showSwitchLoadingOverlay = false;
          });
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('需要先在 Web 管理后台登录对应网盘账号后再播放'),
            ),
          );
        }
        return;
      }

      if (!resolvedTarget.isOk) {
        throw Exception(resolvedTarget.errorMessage ?? '未获取到有效播放地址');
      }

      if (mounted) {
        setState(() {
          _activeCacheEntryId = resolvedTarget.entryId;
          _activeCacheKey = resolvedTarget.cacheKey;
          _cellularCachePaused = resolvedTarget.cellularAutoCachePaused;
          _offlineFatalError = null;
        });
      }

      String finalUrl = resolvedTarget.playbackUrl;
      final Map<String, String>? headers =
          resolvedTarget.headers.isNotEmpty ? resolvedTarget.headers : null;

      // 仅对直连在线流应用 M3U8 代理（不包裹本地回环或已有 /api/tvbox/proxy）
      if (resolvedTarget.sourceType == 'online_direct') {
        final m3u8ProxyUrl = await UserDataService.getM3u8ProxyUrl();
        if (m3u8ProxyUrl.isNotEmpty &&
            !finalUrl.contains('/api/tvbox/proxy') &&
            !finalUrl.startsWith('http://127.0.0.1:')) {
          final encodedUrl = Uri.encodeComponent(finalUrl);
          finalUrl = '$m3u8ProxyUrl$encodedUrl';
          print("使用 M3U8 代理: $finalUrl");
        }
      }

      if (_isCasting) {
        final sourceName = currentDetail?.sourceName ?? currentSource;
        String formattedTitle;
        if (totalEpisodes > 1) {
          final episodeNumber = currentEpisodeIndex + 1;
          formattedTitle = '$videoTitle - 第 $episodeNumber 集 - $sourceName';
        } else {
          formattedTitle = '$videoTitle - $sourceName';
        }
        _dlnaPlayerController?.updateVideoUrl(finalUrl, formattedTitle,
            startAt: startAt);
      } else {
        await _applyPlaybackTarget(
          finalUrl,
          startAt: startAt,
          headers: headers,
        );
      }
    } catch (e) {
      debugPrint('updateVideoUrl error: $e');
      if (_autoSwitchEnabled) {
        final switched = await _tryAutoFailover('解析播放地址失败');
        if (switched) return;
      }
      if (mounted) {
        setState(() {
          _showSwitchLoadingOverlay = false;
        });
      }
    }
  }

  /// 跳转到指定进度
  Future<void> seekToProgress(Duration position) async {
    try {
      await _videoPlayerController?.seekTo(position);
    } catch (e) {
      // 静默处理错误
    }
  }

  /// 跳转到指定秒数
  Future<void> seekToSeconds(double seconds) async {
    await seekToProgress(Duration(seconds: seconds.round()));
  }

  /// 获取当前播放位置
  Duration? get currentPosition {
    if (_isCasting) {
      // 投屏状态：从 DLNA 播放器获取
      return _dlnaCurrentPosition;
    } else {
      return _videoPlayerController?.currentPosition;
    }
  }

  /// 处理视频播放器 ready 事件
  void _onVideoPlayerReady() {
    if (!mounted) return;

    // 视频播放器准备就绪时的处理逻辑
    debugPrint('Video player is ready!');

    setState(() {
      // 隐藏切换加载蒙版
      _showSwitchLoadingOverlay = false;
    });

    // 重置最后保存时间，允许立即保存
    _lastSaveTime = null;

    // 添加视频播放状态监听器来触发保存检查
    _addVideoProgressListener();

    // 延时 2 秒后台自动预缓存下一集（清单与前几段视频分片）
    _preloadDelayTimer?.cancel();
    if (!_isOfflineMode &&
        _preloadNextEnabled &&
        currentDetail != null &&
        currentEpisodeIndex + 1 < currentDetail!.episodes.length) {
      final nextIdx = currentEpisodeIndex + 1;
      final nextEpUrl = currentDetail!.episodes[nextIdx];
      final nextEpTitle = (nextIdx < currentDetail!.episodesTitles.length &&
              currentDetail!.episodesTitles[nextIdx].isNotEmpty)
          ? currentDetail!.episodesTitles[nextIdx]
          : '第${nextIdx + 1}集';
      final cacheKey = _preloadCacheKeyForEpisode(nextIdx);
      _preloadDelayTimer = Timer(const Duration(seconds: 2), () {
        if (!mounted || currentEpisodeIndex + 1 != nextIdx) return;
        NextEpisodePreloader.instance.preloadEpisode(
          cacheKey: cacheKey,
          rawEpisodeUrl: nextEpUrl,
          title: videoTitle,
          episodeTitle: nextEpTitle,
          episodeIndex: nextIdx,
          source: currentSource,
          vodId: currentID,
          line: _activeTvboxLine ?? '',
          sourceName: currentDetail?.sourceName ?? currentSource,
          poster: videoCover,
        );
      });
    }

    // 延时三秒 seek 到 _resumeStartAt
    if (_resumeStartAt != null) {
      final tmpStartAt = _resumeStartAt;
      _resumeStartAt = null;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && tmpStartAt != null) {
          seekToProgress(tmpStartAt);
        }
      });
    }
  }

  /// 添加视频播放进度监听器
  void _addVideoProgressListener() {
    if (_videoPlayerController != null) {
      // 添加进度监听器
      _videoPlayerController!.addProgressListener(_onVideoProgressUpdate);
    }
  }

  String _normTitle(String s) => s
      .toLowerCase()
      .replaceAll(RegExp(r'\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）'), '')
      .replaceAll(RegExp(r'''[\s·\-_:：()（）【】\[\]'"《》/]+'''), '')
      .trim();

  String _fmtSec(double s) {
    final total = s.abs().round();
    final m = total ~/ 60;
    final sec = total % 60;
    return '${m.toString().padLeft(2, '0')}:${sec.toString().padLeft(2, '0')}';
  }

  Future<void> _loadManualSkipConfig() async {
    if (currentSource.isEmpty || currentID.isEmpty) return;
    final isLocal = await UserDataService.getIsLocalMode();
    final cfg = isLocal
        ? await LocalModeStorageService.getSkipConfig(currentSource, currentID)
        : await ApiService.getSkipConfig(currentSource, currentID,
            context: mounted ? context : null);
    if (!mounted || cfg == null) return;
    setState(() {
      _manualSkipEnabled = cfg['enable'] == true;
      _manualIntroSec = (cfg['intro_time'] as num?)?.toDouble() ?? 0;
      _manualOutroSec = (cfg['outro_time'] as num?)?.toDouble() ?? 0;
    });
  }

  Future<void> _saveManualSkipConfig({
    required bool enable,
    required double introSec,
    required double outroSec,
  }) async {
    setState(() {
      _manualSkipEnabled = enable;
      _manualIntroSec = introSec;
      _manualOutroSec = outroSec;
    });
    final isLocal = await UserDataService.getIsLocalMode();
    if (!enable && introSec == 0 && outroSec == 0) {
      if (isLocal) {
        await LocalModeStorageService.deleteSkipConfig(
            currentSource, currentID);
      } else if (mounted) {
        await ApiService.deleteSkipConfig(currentSource, currentID,
            context: context);
      }
      return;
    }
    final payload = {
      'enable': enable,
      'intro_time': introSec,
      'outro_time': outroSec,
    };
    if (isLocal) {
      await LocalModeStorageService.saveSkipConfig(
          currentSource, currentID, payload);
    } else if (mounted) {
      await ApiService.saveSkipConfig(currentSource, currentID, payload,
          context: context);
    }
  }

  Future<void> _showSkipConfigDialog() async {
    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDlg) => AlertDialog(
          title: const Text('跳过片头 / 片尾设置'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('启用手动跳过时间'),
                subtitle: Text(
                  '片头: ${_fmtSec(_manualIntroSec)} · 片尾: ${_manualOutroSec < 0 ? '-${_fmtSec(_manualOutroSec)}' : '未设'}',
                ),
                value: _manualSkipEnabled,
                onChanged: (v) async {
                  await _saveManualSkipConfig(
                    enable: v,
                    introSec: _manualIntroSec,
                    outroSec: _manualOutroSec,
                  );
                  if (ctx.mounted) setDlg(() {});
                },
              ),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  OutlinedButton(
                    onPressed: () async {
                      final cur =
                          (_videoPlayerController?.currentPosition?.inSeconds ??
                                  0)
                              .toDouble();
                      if (cur <= 0) return;
                      await _saveManualSkipConfig(
                        enable: true,
                        introSec: cur,
                        outroSec: _manualOutroSec,
                      );
                      if (ctx.mounted) setDlg(() {});
                    },
                    child: const Text('设当前为片头'),
                  ),
                  OutlinedButton(
                    onPressed: () async {
                      final cur =
                          (_videoPlayerController?.currentPosition?.inSeconds ??
                                  0)
                              .toDouble();
                      final dur =
                          (_videoPlayerController?.duration?.inSeconds ?? 0)
                              .toDouble();
                      if (dur <= cur || cur <= 0) return;
                      await _saveManualSkipConfig(
                        enable: true,
                        introSec: _manualIntroSec,
                        outroSec: -(dur - cur),
                      );
                      if (ctx.mounted) setDlg(() {});
                    },
                    child: const Text('设当前为片尾'),
                  ),
                  TextButton(
                    onPressed: () async {
                      await _saveManualSkipConfig(
                        enable: false,
                        introSec: 0,
                        outroSec: 0,
                      );
                      if (ctx.mounted) setDlg(() {});
                    },
                    child: const Text('清除配置',
                        style: TextStyle(color: Colors.redAccent)),
                  ),
                ],
              ),
              const Divider(height: 20),
              const Text('触发方式（无手动配置时自动查 IntroDB）',
                  style: TextStyle(fontSize: 12, color: Colors.grey)),
              const SizedBox(height: 6),
              SegmentedButton<String>(
                segments: const [
                  ButtonSegment(value: 'auto', label: Text('自动跳过')),
                  ButtonSegment(value: 'manual', label: Text('显示跳过按钮')),
                ],
                selected: {_skipMode},
                onSelectionChanged: (s) async {
                  final mode = s.first;
                  await UserDataService.saveSkipMode(mode);
                  if (mounted) {
                    setState(() {
                      _skipMode = mode;
                      _activeSkipLabel = null;
                    });
                  }
                  if (ctx.mounted) setDlg(() {});
                },
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('关闭'),
            ),
          ],
        ),
      ),
    );
  }

  /// 拉取当前集的 6 平台弹幕与片头时间段（best-effort）
  Future<void> _loadDanmakuAndIntro() async {
    final key =
        '$videoTitle|$currentSource|$currentEpisodeIndex|${_danmakuSettings.enabledSources.join(',')}';
    if (key == _danmakuKey) return;
    _danmakuKey = key;
    _introSkipped = false;
    _outroSkipped = false;
    if (mounted) {
      setState(() {
        _danmakuComments = const [];
        _introSegments = const [];
        _activeSkipLabel = null;
      });
    }

    final epTitle =
        (currentDetail != null &&
                currentEpisodeIndex < currentDetail!.episodesTitles.length)
            ? currentDetail!.episodesTitles[currentEpisodeIndex]
            : null;

    if (_danmakuEnabled) {
      _danmakuLoading = true;
      final match = await DanmakuService.match(
        title: videoTitle,
        episode: currentEpisodeIndex + 1,
        episodeTitle: epTitle,
        sources: _danmakuSettings.enabledSources,
      );
      _danmakuLoading = false;
      if (mounted && key == _danmakuKey) {
        setState(() {
          _danmakuComments = match.comments;
          _danmakuProvider = match.display ?? match.provider ?? '';
          _danmakuMediaTitle = match.mediaTitle ?? '';
          _danmakuCandidates = match.candidates;
        });
      }
    }

    final doubanId = videoDoubanID;
    if (doubanId == null || doubanId.toString().isEmpty) return;
    if (!mounted) return;
    try {
      String? imdb;
      try {
        final res = await DoubanService.getDoubanDetails(
          context,
          doubanId: doubanId.toString(),
        );
        imdb = res.data?.imdbId;
      } catch (_) {}
      final segs = await IntroSkipService.fetch(
        imdbId: imdb,
        doubanId: doubanId.toString(),
        title: videoTitle,
        episode: currentEpisodeIndex + 1,
      );
      if (mounted && key == _danmakuKey && segs.isNotEmpty) {
        setState(() => _introSegments = segs);
      }
    } catch (_) {
      // 片头信息拿不到就算了
    }
  }

  /// 移除视频播放进度监听器
  void _removeVideoProgressListener() {
    if (_videoPlayerController != null) {
      _videoPlayerController!.removeProgressListener(_onVideoProgressUpdate);
    }
  }

  void _updateSkipPrompt(String? label, int targetMs, bool isOutro) {
    if (!mounted) return;
    if (_activeSkipLabel == label &&
        _activeSkipTargetMs == targetMs &&
        _activeSkipIsOutro == isOutro) {
      return;
    }
    setState(() {
      _activeSkipLabel = label;
      _activeSkipTargetMs = targetMs;
      _activeSkipIsOutro = isOutro;
    });
  }

  void _triggerSkipAction(int targetMs, bool isOutro, String notice) {
    _updateSkipPrompt(null, 0, false);
    if (isOutro) {
      if (currentDetail != null &&
          currentEpisodeIndex < currentDetail!.episodes.length - 1) {
        _onNextEpisode();
      } else {
        _videoPlayerController?.pause();
      }
    } else {
      unawaited(
        _videoPlayerController?.seekTo(Duration(milliseconds: targetMs)) ??
            Future<void>.value(),
      );
    }
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(notice), duration: const Duration(seconds: 2)),
      );
    }
  }

  /// 视频播放进度更新回调
  void _onVideoProgressUpdate() {
    final pos = _videoPlayerController?.currentPosition;
    final dur = _videoPlayerController?.duration;
    if (pos != null && dur != null) {
      VideoCacheManager.instance
          .updatePlaybackPosition(_activeCacheEntryId, pos, dur);
    }

    if (pos != null && dur != null && dur.inMilliseconds > 0) {
      final posMs = pos.inMilliseconds;
      final durMs = dur.inMilliseconds;
      final hasManual = _manualSkipEnabled &&
          (_manualIntroSec > 0 || _manualOutroSec < 0);
      if (hasManual) {
        final introMs = (_manualIntroSec * 1000).round();
        final outroStartMs = durMs + (_manualOutroSec * 1000).round();
        if (introMs > 0 && posMs < introMs && introMs > posMs + 800) {
          if (_skipMode == 'manual') {
            _updateSkipPrompt('跳过片头 (${_fmtSec(_manualIntroSec)})', introMs, false);
          } else if (!_introSkipped) {
            _introSkipped = true;
            _triggerSkipAction(introMs, false, '已自动跳过片头');
          }
        } else if (_manualOutroSec < 0 && posMs > outroStartMs) {
          if (_skipMode == 'manual') {
            _updateSkipPrompt('跳过片尾', durMs, true);
          } else if (!_outroSkipped) {
            _outroSkipped = true;
            _triggerSkipAction(durMs, true, '已自动跳过片尾');
          }
        } else {
          _updateSkipPrompt(null, 0, false);
        }
      } else if (_introSegments.isNotEmpty) {
        final seg = IntroSkipService.pickSegment(_introSegments, posMs, durMs);
        if (seg != null) {
          final endMs = seg.resolveEnd(durMs);
          final isOutro = seg.type == 'outro';
          final typeText =
              seg.type == 'recap' ? '前情回顾' : (isOutro ? '片尾' : '片头');
          if (_skipMode == 'manual') {
            _updateSkipPrompt('跳过$typeText', endMs, isOutro);
          } else if (isOutro && !_outroSkipped) {
            _outroSkipped = true;
            _triggerSkipAction(endMs, true, '已自动跳过片尾');
          } else if (!isOutro && !_introSkipped && endMs > posMs + 1000) {
            _introSkipped = true;
            _triggerSkipAction(endMs, false, '已自动跳过$typeText');
          }
        } else {
          _updateSkipPrompt(null, 0, false);
        }
      }
    }
    // 检查并保存进度（基于时间间隔）
    _checkAndSaveProgress();
  }

  Future<bool> _hasEpisodeLocalCache(int epIndex) async {
    if (NextEpisodePreloader.instance
        .isReady(_preloadCacheKeyForEpisode(epIndex))) {
      return true;
    }
    if (DownloadService.instance
            .getCompletedTask(currentSource, currentID, epIndex) !=
        null) {
      return true;
    }
    final m = await VideoCacheManager.instance.findMatchingEntry(
      source: currentSource,
      vodId: currentID,
      line: _activeTvboxLine ?? '',
      episodeIndex: epIndex,
      title: videoTitle,
    );
    return m.entry != null && m.entry!.completedSegments > 0;
  }

  /// 处理上一集切换（支持竖屏短剧下滑切上一集）
  Future<void> _onPreviousEpisode() async {
    if (currentDetail == null) return;
    if (currentEpisodeIndex <= 0) {
      _showToast('已经是第一集了');
      return;
    }
    final prevIndex = currentEpisodeIndex - 1;
    final hasCached = await _hasEpisodeLocalCache(prevIndex);
    if (!mounted) return;
    if (!hasCached) {
      setState(() {
        _showSwitchLoadingOverlay = true;
        _switchLoadingMessage = '切换上一集...';
      });
    } else {
      _showToast('⚡ 已从本地缓存切回上一集');
    }
    _saveProgress(force: true, scene: '上一集');
    startPlay(prevIndex, 0);
  }

  void _onPlaybackError(String code, String message) {
    final activeEntry = _activeCacheEntryId != null
        ? VideoCacheManager.instance.getById(_activeCacheEntryId!)
        : null;
    CacheTelemetry.instance.logOfflinePlayError(
      cacheKey: _activeCacheKey ?? activeEntry?.cacheKey ?? '',
      filePath: activeEntry?.localEntryPath ?? (widget.localFilePath ?? ''),
      fileSizeBytes: activeEntry?.downloadedBytes ?? 0,
      status: activeEntry?.status.name ?? (_isOfflineMode ? 'offline' : 'online'),
      reason: '播放器报错',
      playerErrorCode: code,
      playerErrorMessage: message,
    );
    if (!mounted) return;
    if (_isOfflineMode) {
      setState(() {
        _offlineFatalError = '本地播放失败 [$code]: $message';
        _showSwitchLoadingOverlay = false;
      });
    } else if (_autoSwitchEnabled) {
      _tryAutoFailover('播放器错误 $code');
    }
  }

  /// 处理下一集按钮点击
  void _onNextEpisode() {
    if (currentDetail == null) return;

    // 检查是否为最后一集
    if (currentEpisodeIndex >= currentDetail!.episodes.length - 1) {
      _showToast('已经是最后一集了');
      return;
    }

    final nextIndex = currentEpisodeIndex + 1;
    final hasCached = NextEpisodePreloader.instance
            .isReady(_preloadCacheKeyForEpisode(nextIndex)) ||
        DownloadService.instance
                .getCompletedTask(currentSource, currentID, nextIndex) !=
            null;

    if (!hasCached) {
      setState(() {
        _showSwitchLoadingOverlay = true;
        _switchLoadingMessage = '切换选集...';
      });
    } else {
      _showToast('⚡ 已从预缓存无缝切换下一集');
    }

    // 集数切换前保存进度
    _saveProgress(force: true, scene: '下一集按钮');

    // 播放下一集
    startPlay(nextIndex, 0);
  }

  /// 处理视频播放完成
  void _onVideoCompleted() {
    if (currentDetail == null) return;

    // 检查是否为最后一集
    if (currentEpisodeIndex >= currentDetail!.episodes.length - 1) {
      if (_isOfflineMode && _offlineEntryIds.length > 1) {
        _showToast('已播完全部已下载集数（共' +
            _offlineEntryIds.length.toString() +
            '集），后续集数需联网下载');
        CacheTelemetry.instance.record('OFFLINE_PLAYBOUNDARY', payload: {
          'episode': 'last',
          'downloadedTotal': _offlineEntryIds.length,
        });
      } else {
        _showToast('播放完成');
      }
      return;
    }
    if (_isOfflineMode) {
      // 离线连播仅在已下载集之间进行，不会误拉在线资源
      CacheTelemetry.instance.record('OFFLINE_AUTO_CONTINUE', payload: {
        'from': (currentEpisodeIndex + 1).toString(),
        'to': (currentEpisodeIndex + 2).toString(),
        'totalDownloaded': _offlineEntryIds.length,
      });
    }

    final nextIndex = currentEpisodeIndex + 1;
    final hasCached = NextEpisodePreloader.instance
            .isReady(_preloadCacheKeyForEpisode(nextIndex)) ||
        DownloadService.instance
                .getCompletedTask(currentSource, currentID, nextIndex) !=
            null;

    if (!hasCached) {
      setState(() {
        _showSwitchLoadingOverlay = true;
        _switchLoadingMessage = '自动播放下一集...';
      });
    } else {
      _showToast('⚡ 已从预缓存无缝连播下一集');
    }

    // 集数切换前保存进度
    _saveProgress(force: true, scene: '自动播放下一集');

    // 自动播放下一集
    startPlay(nextIndex, 0);
  }

  /// 显示Toast消息
  void _showToast(String message) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        duration: const Duration(seconds: 2),
        behavior: SnackBarBehavior.floating,
        margin: const EdgeInsets.all(16),
      ),
    );
  }

  /// 检查收藏状态
  void _checkFavoriteStatus() {
    if (currentSource.isNotEmpty && currentID.isNotEmpty) {
      final cacheService = PageCacheService();
      final isFavorited =
          cacheService.isFavoritedSync(currentSource, currentID);
      if (mounted) {
        setState(() {
          _isFavorite = isFavorited;
        });
      }
    }
  }

  /// 切换收藏状态
  void _toggleFavorite() async {
    if (currentSource.isEmpty || currentID.isEmpty) return;

    final cacheService = PageCacheService();

    if (_isFavorite) {
      // 取消收藏
      final result =
          await cacheService.removeFavorite(currentSource, currentID, context);
      if (!mounted) return;
      if (result.success) {
        setState(() {
          _isFavorite = false;
        });
      }
    } else {
      // 添加收藏
      final favoriteData = {
        'cover': videoCover,
        'save_time': DateTime.now().millisecondsSinceEpoch,
        'source_name': currentDetail?.sourceName ?? '',
        'title': videoTitle,
        'total_episodes': totalEpisodes,
        'year': videoYear,
      };

      final result = await cacheService.addFavorite(
          currentSource, currentID, favoriteData, context);
      if (!mounted) return;
      if (result.success) {
        setState(() {
          _isFavorite = true;
        });
      }
    }
  }

  /// 切换选集排序
  void _toggleEpisodesOrder() {
    setState(() {
      _isEpisodesReversed = !_isEpisodesReversed;
    });
    // 切换排序后自动滚动到当前集数
    _scrollToCurrentEpisode();
  }

  /// 滚动到当前源
  void _scrollToCurrentSource() {
    if (currentDetail == null) return;

    // 换源已收起，直接执行滚动
    _performScrollToCurrentSource();
  }

  /// 执行滚动到当前源的具体逻辑
  void _performScrollToCurrentSource() {
    if (!mounted ||
        currentDetail == null ||
        !_sourcesScrollController.hasClients) {
      return;
    }

    // 找到当前源在allSources中的索引
    final currentSourceIndex = allSources.indexWhere(
        (source) => source.source == currentSource && source.id == currentID);

    if (currentSourceIndex == -1) return;

    // 动态计算卡片宽度
    // 在平板横屏模式下，需要考虑左侧区域只占65%的宽度
    final screenWidth = MediaQuery.of(context).size.width;
    final effectiveWidth = (_isTablet && !_isPortraitTablet)
        ? screenWidth * 0.65 // 平板横屏：只使用左侧65%的宽度
        : screenWidth; // 其他情况：使用全屏宽度

    const listViewPadding = 16.0; // ListView的左右padding
    const itemMargin = 6.0; // 每个item的右边距
    final availableWidth =
        effectiveWidth - (listViewPadding * 2); // 减去左右padding
    final cardsPerView = _isTablet ? 6.2 : 3.2;
    final cardWidth = (availableWidth / cardsPerView) - itemMargin; // 减去右边距

    // 计算选中项在可视区域中央的偏移量
    // 可视区域中心 = (有效宽度 - ListView左右padding) / 2
    // 选中项应该位于这个中心位置
    final visibleAreaWidth = effectiveWidth - (listViewPadding * 2);
    final visibleCenter = visibleAreaWidth / 2;
    final itemCenter = cardWidth / 2;

    // 计算需要滚动的距离，使选中项的中心对准可视区域的中心
    // 注意：要减去第一个item的左边距（因为ListView有左padding）
    final targetOffset = (currentSourceIndex * (cardWidth + itemMargin)) -
        (visibleCenter - itemCenter - listViewPadding);

    // 确保不滚动到负值或超出范围
    final maxScrollExtent = _sourcesScrollController.position.maxScrollExtent;
    final clampedOffset = targetOffset.clamp(0.0, maxScrollExtent);

    _sourcesScrollController.animateTo(
      clampedOffset,
      duration: const Duration(milliseconds: 300),
      curve: Curves.easeInOut,
    );
  }

  /// 切换视频源
  void _switchSource(SearchResult newSource, {bool isManual = true}) async {
    if (!mounted) return;
    final myGen = isManual ? ++_switchGen : _switchGen;
    if (isManual) {
      _isManualSwitching = true;
      _stopPlaybackWatchdog();
      _failoverHops = 0;
      _lineFailoverHops = 0;
      _triedTvboxLines.clear();
      _triedSources.remove('${newSource.source}|${newSource.id}');
    }

    try {
      // 显示切换加载蒙版
      setState(() {
        if (isManual) {
          _autoSwitchNotice = null;
          _autoSwitchCountdown = null;
        }
        _showSwitchLoadingOverlay = true;
        _switchLoadingMessage = '切换播放源...';
      });

      // 保存当前播放进度
      final currentProgress = currentPosition?.inSeconds ?? 0;
      final currentEpisode = currentEpisodeIndex;

      // 记录旧的源信息，用于删除播放记录
      final oldSource = currentSource;
      final oldID = currentID;

      SearchResult resolvedSource = newSource;
      if (resolvedSource.source.startsWith('tvbox:') &&
          (resolvedSource.episodes.isEmpty ||
              resolvedSource.episodes.first == 'tvbox:lazy')) {
        final expanded = await _expandTvboxDetail(resolvedSource);
        if (!mounted || myGen != _switchGen) return;
        if (expanded != null) {
          resolvedSource = expanded;
        }
      }

      if (myGen != _switchGen) return;
      setState(() {
        currentDetail = resolvedSource;
        currentSource = resolvedSource.source;
        currentID = resolvedSource.id;
        currentEpisodeIndex = currentEpisode; // 保持当前集数
        totalEpisodes = resolvedSource.episodes.length;
        _isEpisodesReversed = false;
      });

      // 删除之前的播放记录（如果源发生了变化）
      if (oldSource.isNotEmpty &&
          oldID.isNotEmpty &&
          (oldSource != resolvedSource.source || oldID != resolvedSource.id)) {
        try {
          await PageCacheService().deletePlayRecord(oldSource, oldID, context);
          if (!mounted || myGen != _switchGen) return;
          debugPrint('删除旧源播放记录: $oldSource+$oldID');
        } catch (e) {
          debugPrint('删除旧源播放记录失败: $e');
          if (!mounted || myGen != _switchGen) return;
        }
      }

      // 更新视频信息
      setInfosByDetail(resolvedSource);

      // 重新检查收藏状态（因为源和ID可能已改变）
      _checkFavoriteStatus();

      // 开始播放新源，使用当前播放器的进度
      startPlay(currentEpisode, currentProgress);

      // 延迟滚动到当前源，等待UI更新完成
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        _scrollToCurrentSource();
      });
    } finally {
      if (isManual && myGen == _switchGen) {
        _isManualSwitching = false;
      }
    }
  }

  /// 自动滚动到当前集数
  void _scrollToCurrentEpisode() {
    if (currentDetail == null) return;

    // 如果选集展开，先收起选集，然后滚动到当前集数
    _performScrollToCurrentEpisode();
  }

  /// 执行滚动到当前集数的具体逻辑
  void _performScrollToCurrentEpisode() {
    if (!mounted ||
        currentDetail == null ||
        !_episodesScrollController.hasClients) {
      return;
    }

    // 动态计算按钮宽度
    // 在平板横屏模式下，需要考虑左侧区域只占65%的宽度
    final screenWidth = MediaQuery.of(context).size.width;
    final effectiveWidth = (_isTablet && !_isPortraitTablet)
        ? screenWidth * 0.65 // 平板横屏：只使用左侧65%的宽度
        : screenWidth; // 其他情况：使用全屏宽度

    const listViewPadding = 16.0; // ListView的左右padding
    const itemMargin = 6.0; // 每个item的右边距
    final availableWidth =
        effectiveWidth - (listViewPadding * 2); // 减去左右padding
    final cardsPerView = _isTablet ? 6.2 : 3.2;
    final buttonWidth = (availableWidth / cardsPerView) - itemMargin; // 减去右边距

    final targetIndex = _isEpisodesReversed
        ? currentDetail!.episodes.length - 1 - currentEpisodeIndex
        : currentEpisodeIndex;

    // 计算选中项在可视区域中央的偏移量
    // 可视区域中心 = (有效宽度 - ListView左右padding) / 2
    // 选中项应该位于这个中心位置
    final visibleAreaWidth = effectiveWidth - (listViewPadding * 2);
    final visibleCenter = visibleAreaWidth / 2;
    final itemCenter = buttonWidth / 2;

    // 计算需要滚动的距离，使选中项的中心对准可视区域的中心
    // 注意：要减去第一个item的左边距（因为ListView有左padding）
    final targetOffset = (targetIndex * (buttonWidth + itemMargin)) -
        (visibleCenter - itemCenter - listViewPadding);

    // 确保不滚动到负值或超出范围
    final maxScrollExtent = _episodesScrollController.position.maxScrollExtent;
    final clampedOffset = targetOffset.clamp(0.0, maxScrollExtent);

    _episodesScrollController.animateTo(
      clampedOffset,
      duration: const Duration(milliseconds: 300),
      curve: Curves.easeInOut,
    );
  }

  /// 构建播放器组件
  Widget _buildPlayerWidget() {
    final isPC = DeviceUtils.isPC();

    return Stack(
      children: [
        if (!_isCasting)
          VideoPlayerWidget(
            surface:
                isPC ? VideoPlayerSurface.desktop : VideoPlayerSurface.mobile,
            url: null,
            onBackPressed: _onBackPressed,
            onControllerCreated: (controller) {
              _videoPlayerController = controller;
              final pendingUrl = _pendingPlaybackUrl;
              if (pendingUrl != null && pendingUrl.isNotEmpty) {
                final pendingStart = _pendingPlaybackStartAt;
                final pendingHeaders = _pendingPlaybackHeaders;
                _pendingPlaybackUrl = null;
                _pendingPlaybackStartAt = null;
                _pendingPlaybackHeaders = null;
                unawaited(controller.updateDataSource(
                  pendingUrl,
                  startAt: pendingStart,
                  headers: pendingHeaders,
                ));
              }
            },
            onReady: _onVideoPlayerReady,
            onNextEpisode: _onNextEpisode,
            onPreviousEpisode: _onPreviousEpisode,
            onVideoCompleted: _onVideoCompleted,
            onPause: () {
              // 暂停时保存进度
              _saveProgress(force: true, scene: '暂停');
            },
            isFirstEpisode: currentEpisodeIndex <= 0,
            isLastEpisode: currentDetail != null &&
                currentEpisodeIndex >= currentDetail!.episodes.length - 1,
            onPlaybackError: _onPlaybackError,
            onCastStarted: _onCastStarted,
            videoTitle: videoTitle,
            currentEpisodeIndex: currentEpisodeIndex,
            totalEpisodes: totalEpisodes,
            sourceName: currentDetail?.sourceName ?? currentSource,
            onWebFullscreenChanged: (isWebFullscreen) {
              setState(() {
                _isWebFullscreen = isWebFullscreen;
              });
            },
            onVideoAspectRatioChanged: (ratio) {
              if (!mounted) return;
              if (_videoAspectRatio != ratio) {
                setState(() {
                  _videoAspectRatio = ratio;
                });
              }
            },
          ),
        if (_isCasting && _dlnaDevice != null)
          DLNAPlayer(
            device: _dlnaDevice,
            onBackPressed: _onBackPressed,
            onNextEpisode: _onNextEpisode,
            onVideoCompleted: _onVideoCompleted,
            isLastEpisode: currentDetail != null &&
                currentEpisodeIndex >= currentDetail!.episodes.length - 1,
            onChangeDevice: _onChangeDevice,
            resumePosition: _castStartPosition,
            onStopCasting: _onStopCasting,
            onProgressUpdate: _onDLNAProgressUpdate,
            onPause: () {
              // 暂停时保存进度
              _saveProgress(force: true, scene: 'DLNA暂停');
            },
            onReady: _onVideoPlayerReady,
            onControllerCreated: (controller) {
              _dlnaPlayerController = controller;
            },
          ),
        // 弹幕层（6 平台服务端聚合，随视频时间轴走；右上角带开关与设置）
        if (!_isCasting)
          Positioned.fill(
            child: DanmakuOverlay(
              controller: _videoPlayerController,
              comments: _danmakuComments,
              enabled: _danmakuEnabled,
              settings: _danmakuSettings,
              onToggle: () {
                final next = _danmakuSettings.copyWith(
                    enabled: !_danmakuSettings.enabled);
                setState(() => _danmakuSettings = next);
                unawaited(UserDataService.saveDanmakuSettings(next.toJson()));
                if (!next.enabled) {
                  setState(() => _danmakuComments = const []);
                } else {
                  _danmakuKey = '';
                  unawaited(_loadDanmakuAndIntro());
                }
              },
              onOpenSettings: () {
                DanmakuSettingsSheet.show(
                  context,
                  isPC: DeviceUtils.isPC(),
                  initialSettings: _danmakuSettings,
                  onSettingsChanged: (next) {
                    final sourcesChanged = next.enabledSources.join(',') !=
                        _danmakuSettings.enabledSources.join(',');
                    setState(() => _danmakuSettings = next);
                    unawaited(
                        UserDataService.saveDanmakuSettings(next.toJson()));
                    if (sourcesChanged && next.enabled) {
                      _danmakuKey = '';
                      unawaited(_loadDanmakuAndIntro());
                    }
                  },
                  currentProvider: _danmakuProvider,
                  currentMediaTitle: _danmakuMediaTitle,
                  commentCount: _danmakuComments.length,
                  candidates: _danmakuCandidates,
                  defaultKeyword: videoTitle,
                  onPickCandidate: (cand) async {
                    final epTitle = (currentDetail != null &&
                            currentEpisodeIndex <
                                currentDetail!.episodesTitles.length)
                        ? currentDetail!.episodesTitles[currentEpisodeIndex]
                        : null;
                    final m = await DanmakuService.match(
                      title: videoTitle.isNotEmpty ? videoTitle : cand.title,
                      episode: currentEpisodeIndex + 1,
                      episodeTitle: epTitle,
                      provider: cand.provider,
                      mediaId: cand.mediaId,
                    );
                    if (mounted) {
                      setState(() {
                        _danmakuComments = m.comments;
                        _danmakuProvider = m.display ?? cand.display;
                        _danmakuMediaTitle = m.mediaTitle ?? cand.title;
                      });
                    }
                  },
                  onSearchKeyword: (kw) => DanmakuService.search(
                    title: kw,
                    sources: _danmakuSettings.enabledSources,
                  ),
                );
              },
            ),
          ),
        // 手动跳过片头/片尾浮动按钮（skipMode == 'manual'）
        if (_activeSkipLabel != null && !_isCasting)
          Positioned(
            right: 14,
            bottom: 58,
            child: ElevatedButton.icon(
              onPressed: () => _triggerSkipAction(
                _activeSkipTargetMs,
                _activeSkipIsOutro,
                '已$_activeSkipLabel',
              ),
              style: ElevatedButton.styleFrom(
                backgroundColor: const Color(0xFF27AE60).withValues(alpha: 0.92),
                foregroundColor: Colors.white,
                padding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(20),
                ),
              ),
              icon: const Icon(Icons.skip_next, size: 16),
              label: Text(_activeSkipLabel!,
                  style: const TextStyle(fontSize: 12)),
            ),
          ),
        // 切换播放源/集数时的加载蒙版（只遮挡播放器）
        SwitchLoadingOverlay(
          isVisible: _showSwitchLoadingOverlay,
          message: _switchLoadingMessage,
          animationController: _switchLoadingAnimationController,
          onBackPressed: _isWebFullscreen ? _exitWebFullscreen : _onBackPressed,
        ),
        if (_offlineFatalError != null)
          Positioned.fill(
            child: Container(
              color: Colors.black87,
              padding: const EdgeInsets.all(20),
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(Icons.error_outline,
                        color: Colors.redAccent, size: 40),
                    const SizedBox(height: 10),
                    Text(
                      _offlineFatalError!,
                      style: const TextStyle(color: Colors.white, fontSize: 13),
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 14),
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        OutlinedButton(
                          onPressed: _onBackPressed,
                          style: OutlinedButton.styleFrom(
                            foregroundColor: Colors.white,
                            side: const BorderSide(color: Colors.white54),
                          ),
                          child: const Text('返回'),
                        ),
                        const SizedBox(width: 12),
                        ElevatedButton(
                          onPressed: () {
                            Navigator.pushReplacement(
                              context,
                              MaterialPageRoute(
                                  builder: (_) => const DownloadsScreen()),
                            );
                          },
                          style: ElevatedButton.styleFrom(
                            backgroundColor: const Color(0xFF27AE60),
                            foregroundColor: Colors.white,
                          ),
                          child: const Text('前往下载管理'),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ),
      ],
    );
  }

  /// 投屏开始回调
  void _onCastStarted(dynamic device) {
    // 保存当前播放位置
    final currentPos = _videoPlayerController?.currentPosition;

    setState(() {
      _isCasting = true;
      _dlnaDevice = device;
      _castStartPosition = currentPos;
      _videoPlayerController?.dispose();
      _videoPlayerController = null;
    });
  }

  /// DLNA 进度更新回调
  void _onDLNAProgressUpdate(Duration position, Duration duration) {
    _dlnaCurrentPosition = position;
    _dlnaCurrentDuration = duration;
    // 检查并保存进度
    _checkAndSaveProgress();
  }

  /// 停止投屏回调
  void _onStopCasting(Duration currentPosition) async {
    // 显示弹窗让用户选择
    final shouldStop = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('停止投屏'),
        content: const Text('DLNA 设备可继续保持播放，是否需要停止？\n\n（保持播放时无法同步进度和播放记录）'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('保持'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('停止'),
          ),
        ],
      ),
    );
    if (!mounted) return;

    // 如果用户选择停止，才调用 stop
    if (shouldStop == true) {
      try {
        _dlnaDevice.stop();
        debugPrint('用户选择停止投屏');
      } catch (e) {
        debugPrint('停止投屏失败: $e');
      }
    } else {
      debugPrint('用户选择保持播放');
    }

    debugPrint('停止投屏，当前位置: ${currentPosition.inSeconds}秒');

    // 先保存需要恢复的位置和集数，避免异步回调中值丢失
    final resumeSeconds = currentPosition.inSeconds;
    final resumeEpisodeIndex = currentEpisodeIndex;

    setState(() {
      _isCasting = false;
      _dlnaDevice = null;
      _castStartPosition = null;
      _dlnaCurrentPosition = null;
      _dlnaCurrentDuration = null;
      _showSwitchLoadingOverlay = true;
      _switchLoadingMessage = '视频加载中...';
    });

    // 等待下一帧，确保 MobileVideoPlayerWidget 已经重新创建
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && currentDetail != null) {
        debugPrint('恢复播放: 第${resumeEpisodeIndex + 1}集, ${resumeSeconds}秒');
        // 调用 startPlay 重新初始化播放器
        startPlay(resumeEpisodeIndex, resumeSeconds);
      }
    });
  }

  /// 换设备回调
  void _onChangeDevice() async {
    if (currentDetail == null) return;

    // 获取当前播放的 URL
    final currentUrl = currentDetail!.episodes[currentEpisodeIndex];

    // 显示设备选择对话框
    await showDialog(
      context: context,
      builder: (context) => DLNADeviceDialog(
        currentUrl: currentUrl,
        currentDevice: _dlnaDevice,
        resumePosition: _castStartPosition,
        videoTitle: videoTitle,
        currentEpisodeIndex: currentEpisodeIndex,
        totalEpisodes: totalEpisodes,
        sourceName: currentDetail?.sourceName ?? currentSource,
        onCastStarted: (device) {
          if (!mounted) return;
          setState(() {
            _dlnaDevice = device;
          });
        },
      ),
    );
  }

  /// 构建视频详情展示区域
  Widget _buildVideoDetailSection(ThemeData theme) {
    final isDarkMode = theme.brightness == Brightness.dark;

    if (currentDetail == null) {
      return Container(
        color: Colors.transparent,
        child: const Center(
          child: Text('加载中...'),
        ),
      );
    }

    return Container(
      color: Colors.transparent,
      child: SingleChildScrollView(
        child: Column(
          children: [
            // 标题和收藏按钮行
            Padding(
              padding: const EdgeInsets.only(
                  left: 16, right: 16, top: 16, bottom: 0),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      videoTitle,
                      style: theme.textTheme.headlineMedium?.copyWith(
                        fontWeight: FontWeight.bold,
                        color:
                            isDarkMode ? Colors.white : const Color(0xFF2c3e50),
                      ),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  const SizedBox(width: 12),
                  GestureDetector(
                    onTap: _toggleFavorite,
                    child: Icon(
                      _isFavorite ? Icons.favorite : Icons.favorite_border,
                      color: _isFavorite
                          ? const Color(0xFFe74c3c)
                          : (isDarkMode ? Colors.grey[400] : Colors.grey[600]),
                      size: 28,
                    ),
                  ),
                ],
              ),
            ),

            if (_migrateCandidate != null)
              Container(
                margin: const EdgeInsets.fromLTRB(16, 10, 16, 0),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: Colors.amber.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: Colors.amber.withValues(alpha: 0.5)),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        '发现「${_migrateCandidate!.sourceName}」第 ${_migrateCandidate!.index} 集（${_fmtSec(_migrateCandidate!.playTime.toDouble())}）进度',
                        style: theme.textTheme.bodySmall?.copyWith(fontSize: 12),
                      ),
                    ),
                    TextButton(
                      onPressed: () async {
                        final rec = _migrateCandidate!;
                        final idx = (rec.index - 1)
                            .clamp(0, (currentDetail?.episodes.length ?? 1) - 1);
                        setState(() => _migrateCandidate = null);
                        startPlay(idx, rec.playTime);
                        _saveProgress(force: true, scene: '迁移记录');
                      },
                      child: const Text('一键迁移', style: TextStyle(fontSize: 12)),
                    ),
                    IconButton(
                      icon: const Icon(Icons.close, size: 16),
                      padding: EdgeInsets.zero,
                      constraints: const BoxConstraints(),
                      onPressed: () => setState(() => _migrateCandidate = null),
                    ),
                  ],
                ),
              ),

            // 源名称、年份和分类信息行
            Padding(
              padding: const EdgeInsets.only(
                  left: 16, right: 16, top: 12, bottom: 16),
              child: Row(
                children: [
                  // 源名称（带边框样式）
                  Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(
                      border: Border.all(
                        color:
                            isDarkMode ? Colors.grey[600]! : Colors.grey[400]!,
                        width: 1,
                      ),
                      borderRadius: BorderRadius.circular(4),
                    ),
                    child: Text(
                      currentDetail!.sourceName,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: isDarkMode ? Colors.grey[300] : Colors.black87,
                      ),
                    ),
                  ),

                  const SizedBox(width: 12),

                  // 年份
                  if (videoYear.isNotEmpty && videoYear != 'unknown')
                    Text(
                      videoYear,
                      style: theme.textTheme.bodyMedium?.copyWith(
                        color: isDarkMode ? Colors.grey[300] : Colors.black87,
                        fontWeight: FontWeight.w500,
                      ),
                    ),

                  if (videoYear.isNotEmpty && videoYear != 'unknown')
                    const SizedBox(width: 12),

                  // 分类信息（绿色文字样式，充满可用空间但不与详情按钮重叠）
                  if (currentDetail!.class_ != null &&
                      currentDetail!.class_!.isNotEmpty)
                    Expanded(
                      child: Text(
                        currentDetail!.class_!,
                        style: theme.textTheme.bodyMedium?.copyWith(
                          color: const Color(0xFF2ecc71),
                          fontWeight: FontWeight.w500,
                        ),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),

                  if (currentDetail!.class_ == null ||
                      currentDetail!.class_!.isEmpty)
                    const Spacer(),

                  const SizedBox(width: 12),

                  // 详情按钮（平板横屏模式下不显示）
                  if (!(_isTablet && !_isPortraitTablet))
                    GestureDetector(
                      onTap: () {
                        _showDetailsPanel();
                      },
                      child: Stack(
                        children: [
                          Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                '详情',
                                style: theme.textTheme.bodyMedium?.copyWith(
                                  color: isDarkMode
                                      ? Colors.grey[400]
                                      : Colors.grey[600],
                                  fontWeight: FontWeight.w300,
                                ),
                              ),
                              const SizedBox(width: 18),
                            ],
                          ),
                          Positioned(
                            right: 0,
                            top: 4,
                            child: Icon(
                              Icons.arrow_forward_ios,
                              size: 14,
                              color: isDarkMode
                                  ? Colors.grey[400]
                                  : Colors.grey[600],
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),

            // 视频描述行
            if (videoDesc.isNotEmpty ||
                (doubanDetails?.summary != null &&
                    doubanDetails!.summary!.isNotEmpty))
              Padding(
                padding: const EdgeInsets.only(
                    left: 16, right: 16, top: 0, bottom: 8),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Text(
                    (videoDesc.isNotEmpty && videoDesc != '暂无简介')
                        ? videoDesc
                        : (doubanDetails?.summary ?? '暂无简介'),
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: isDarkMode ? Colors.grey[400] : Colors.grey[600],
                      fontSize: 12,
                    ),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),

            // TVBox 多线路切换区域
            _buildTvboxLinesSection(theme),

            // 选集区域
            _buildEpisodesSection(theme),

            const SizedBox(height: 16),

            // 换源区域
            if (!_isOfflineMode) ...[
              _buildSourcesSection(theme),
              const SizedBox(height: 16),
            ],

            // 相关推荐区域
            _buildRecommendsSection(theme),
          ],
        ),
      ),
    );
  }

  /// 构建相关推荐区域
  Widget _buildRecommendsSection(ThemeData theme) {
    // 如果没有豆瓣详情或推荐列表为空，不显示此区域
    if (doubanDetails == null || doubanDetails!.recommends.isEmpty) {
      return const SizedBox.shrink();
    }

    return Column(
      children: [
        // 推荐标题行
        Padding(
          padding:
              const EdgeInsets.only(left: 16, right: 16, top: 12, bottom: 0),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.baseline,
            textBaseline: TextBaseline.alphabetic,
            children: [
              Text(
                '相关推荐',
                style: theme.textTheme.titleMedium?.copyWith(
                  fontWeight: FontWeight.bold,
                ),
              ),
            ],
          ),
        ),

        const SizedBox(height: 16),
        // 推荐卡片网格
        _buildRecommendsGrid(theme)
      ],
    );
  }

  /// 构建推荐卡片网格
  Widget _buildRecommendsGrid(ThemeData theme) {
    final recommends = doubanDetails!.recommends;

    return LayoutBuilder(
      builder: (context, constraints) {
        final double screenWidth = constraints.maxWidth;
        final double padding = 16.0;
        final double spacing = 12.0;
        final crossAxisCount = _isTablet ? 6 : 3;
        final double availableWidth =
            screenWidth - (padding * 2) - (spacing * (crossAxisCount - 1));
        final double minItemWidth = 80.0;
        final double calculatedItemWidth = availableWidth / crossAxisCount;
        final double itemWidth = math.max(calculatedItemWidth, minItemWidth);
        final double itemHeight = itemWidth * 2.0;

        return Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: GridView.builder(
            padding: EdgeInsets.zero,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: crossAxisCount,
              childAspectRatio: itemWidth / itemHeight,
              crossAxisSpacing: spacing,
              mainAxisSpacing: 4,
            ),
            itemCount: recommends.length,
            itemBuilder: (context, index) {
              final recommend = recommends[index];
              final videoInfo = recommend.toVideoInfo();

              return VideoCard(
                videoInfo: videoInfo,
                from: 'douban',
                cardWidth: itemWidth,
                onTap: () => _onRecommendTap(recommend),
              );
            },
          ),
        );
      },
    );
  }

  /// 处理推荐卡片点击
  void _onRecommendTap(DoubanRecommendItem recommend) {
    // 投屏状态下，弹窗提示用户先关闭投屏
    if (_isCasting) {
      showDialog(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('提示'),
          content: const Text('请先关闭投屏后再切换视频'),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('确定'),
            ),
          ],
        ),
      );
      return;
    }

    // 本地播放：根据设备类型暂停对应播放器
    if (_videoPlayerController?.isPlaying == true) {
      _videoPlayerController?.pause();
    }

    // 跳转到新的播放页，只传递title参数
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (context) => PlayerScreen(
          title: recommend.title,
        ),
      ),
    );
  }

  /// 构建选集区域
  Widget _buildEpisodesSection(ThemeData theme) {
    final isDarkMode = theme.brightness == Brightness.dark;

    // 如果总集数只有一集，则不展示选集区域
    if (totalEpisodes <= 1) {
      return const SizedBox.shrink();
    }

    return Column(
      children: [
        // 选集标题行
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.baseline,
            textBaseline: TextBaseline.alphabetic,
            children: [
              Text(
                '选集',
                style: theme.textTheme.titleMedium?.copyWith(
                  fontWeight: FontWeight.bold,
                ),
              ),
              const SizedBox(width: 16),

              // 正序/倒序按钮
              _HoverButton(
                onTap: _toggleEpisodesOrder,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.baseline,
                  textBaseline: TextBaseline.alphabetic,
                  children: [
                    Text(
                      _isEpisodesReversed ? '倒序' : '正序',
                      style: theme.textTheme.bodyMedium?.copyWith(
                        color: isDarkMode ? Colors.grey[400] : Colors.grey[600],
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                    const SizedBox(width: 3),
                    Transform.translate(
                      offset: const Offset(0, 3),
                      child: Icon(
                        _isEpisodesReversed
                            ? Icons.arrow_upward
                            : Icons.arrow_downward,
                        size: 16,
                        color: isDarkMode ? Colors.grey[400] : Colors.grey[600],
                      ),
                    ),
                  ],
                ),
              ),

              const Spacer(),

              // 滚动到当前集数按钮
              Transform.translate(
                offset: const Offset(0, 3.5),
                child: _HoverButton(
                  onTap: _scrollToCurrentEpisode,
                  child: Container(
                    width: 18,
                    height: 18,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(
                        color:
                            isDarkMode ? Colors.grey[400]! : Colors.grey[600]!,
                        width: 1,
                      ),
                    ),
                    child: Center(
                      child: Container(
                        width: 6,
                        height: 6,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color:
                              isDarkMode ? Colors.grey[400] : Colors.grey[600],
                        ),
                      ),
                    ),
                  ),
                ),
              ),

              const SizedBox(width: 20),

              // 展开按钮
              _HoverButton(
                onTap: _showEpisodesPanel,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Transform.translate(
                      offset: const Offset(0, -1.2),
                      child: Text(
                        '展开',
                        style: theme.textTheme.bodyMedium?.copyWith(
                          color:
                              isDarkMode ? Colors.grey[400] : Colors.grey[600],
                          fontWeight: FontWeight.w300,
                        ),
                      ),
                    ),
                    const SizedBox(width: 4),
                    Icon(
                      Icons.arrow_forward_ios,
                      size: 14,
                      color: isDarkMode ? Colors.grey[400] : Colors.grey[600],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),

        const SizedBox(height: 2),

        // 集数卡片横向滚动区域
        LayoutBuilder(
          builder: (context, constraints) {
            // 计算按钮宽度：根据设备类型调整
            final screenWidth = constraints.maxWidth;
            final horizontalPadding = 32.0; // 左右各16
            final availableWidth = screenWidth - horizontalPadding;
            final cardsPerView = _isTablet ? 6.2 : 3.2;
            final buttonWidth = (availableWidth / cardsPerView) - 6; // 减去右边距6
            final buttonHeight = buttonWidth * 1.8 / 3; // 稍微减少高度

            return SizedBox(
              height: buttonHeight,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: ListView.builder(
                  controller: _episodesScrollController,
                  scrollDirection: Axis.horizontal,
                  itemCount: currentDetail!.episodes.length,
                  itemBuilder: (context, index) {
                    final episodeIndex = _isEpisodesReversed
                        ? currentDetail!.episodes.length - 1 - index
                        : index;
                    final isCurrentEpisode =
                        episodeIndex == currentEpisodeIndex;

                    // 获取集数名称，如果episodesTitles为空或长度不够，则使用默认格式
                    String episodeTitle = '';
                    if (currentDetail!.episodesTitles.isNotEmpty &&
                        episodeIndex < currentDetail!.episodesTitles.length) {
                      episodeTitle =
                          currentDetail!.episodesTitles[episodeIndex];
                    } else {
                      episodeTitle = '第${episodeIndex + 1}集';
                    }

                    return Container(
                      width: buttonWidth,
                      margin: const EdgeInsets.only(right: 6),
                      child: AspectRatio(
                        aspectRatio: 3 / 2, // 严格保持3:2宽高比
                        child: _EpisodeCardWithHover(
                          isCurrentEpisode: isCurrentEpisode,
                          isDarkMode: isDarkMode,
                          episodeIndex: episodeIndex,
                          episodeTitle: episodeTitle,
                          onTap: isCurrentEpisode
                              ? null
                              : () {
                                  // 显示切换加载蒙版
                                  setState(() {
                                    _showSwitchLoadingOverlay = true;
                                    _switchLoadingMessage = '切换选集...';
                                  });

                                  // 集数切换前保存进度
                                  _saveProgress(force: true, scene: '选集列表点击');

                                  startPlay(episodeIndex, 0);
                                },
                        ),
                      ),
                    );
                  },
                ),
              ),
            );
          },
        ),
      ],
    );
  }

  /// 构建选集底部滑出面板
  void _showEpisodesPanel() {
    final theme = Theme.of(context);
    final screenHeight = MediaQuery.of(context).size.height;
    final screenWidth = MediaQuery.of(context).size.width;
    final statusBarHeight = MediaQuery.of(context).padding.top;

    // 确定列数：竖屏平板4列，横屏平板3列，手机2列
    final crossAxisCount = _isPortraitTablet ? 4 : (_isTablet ? 3 : 2);

    // 平板模式：使用 showGeneralDialog
    if (_isTablet) {
      final panelWidth = _isPortraitTablet ? screenWidth : screenWidth * 0.35;
      final panelHeight = _isPortraitTablet
          ? (screenHeight - statusBarHeight) * 0.5
          : screenHeight;
      final alignment =
          _isPortraitTablet ? Alignment.bottomCenter : Alignment.centerRight;
      final slideBegin =
          _isPortraitTablet ? const Offset(0, 1) : const Offset(1, 0);

      showGeneralDialog(
        context: context,
        barrierDismissible: true,
        barrierLabel: '',
        barrierColor: Colors.transparent,
        transitionDuration: const Duration(milliseconds: 300),
        pageBuilder: (context, animation, secondaryAnimation) {
          return Align(
            alignment: alignment,
            child: Material(
              color: Colors.transparent,
              child: SizedBox(
                width: panelWidth,
                height: panelHeight,
                child: SlideTransition(
                  position: Tween<Offset>(
                    begin: slideBegin,
                    end: Offset.zero,
                  ).animate(CurvedAnimation(
                    parent: animation,
                    curve: Curves.easeInOut,
                  )),
                  child: StatefulBuilder(
                    builder: (BuildContext context, StateSetter setState) {
                      return PlayerEpisodesPanel(
                        theme: theme,
                        episodes: currentDetail!.episodes,
                        episodesTitles: currentDetail!.episodesTitles,
                        currentEpisodeIndex: currentEpisodeIndex,
                        isReversed: _isEpisodesReversed,
                        crossAxisCount: crossAxisCount,
                        onEpisodeTap: (index) {
                          Navigator.pop(context);
                          WidgetsBinding.instance.addPostFrameCallback((_) {
                            this.setState(() {
                              _showSwitchLoadingOverlay = true;
                              _switchLoadingMessage = '切换选集...';
                            });
                          });
                          _saveProgress(force: true, scene: '选集面板点击');
                          startPlay(index, 0);
                        },
                        onToggleOrder: () {
                          setState(() {
                            _isEpisodesReversed = !_isEpisodesReversed;
                          });
                        },
                      );
                    },
                  ),
                ),
              ),
            ),
          );
        },
      );
      return;
    }

    // 手机模式：从底部弹出
    final playerHeight = screenWidth / (16 / 9);
    final panelHeight = screenHeight - statusBarHeight - playerHeight;

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierColor: Colors.transparent,
      enableDrag: false,
      builder: (context) {
        return StatefulBuilder(
          builder: (BuildContext context, StateSetter setState) {
            return Container(
              height: panelHeight,
              width: double.infinity,
              child: PlayerEpisodesPanel(
                theme: theme,
                episodes: currentDetail!.episodes,
                episodesTitles: currentDetail!.episodesTitles,
                currentEpisodeIndex: currentEpisodeIndex,
                isReversed: _isEpisodesReversed,
                crossAxisCount: crossAxisCount,
                onEpisodeTap: (index) {
                  Navigator.pop(context);
                  WidgetsBinding.instance.addPostFrameCallback((_) {
                    this.setState(() {
                      _showSwitchLoadingOverlay = true;
                      _switchLoadingMessage = '切换选集...';
                    });
                  });
                  _saveProgress(force: true, scene: '选集面板点击');
                  startPlay(index, 0);
                },
                onToggleOrder: () {
                  setState(() {
                    _isEpisodesReversed = !_isEpisodesReversed;
                  });
                },
              ),
            );
          },
        );
      },
    );
  }

  /// 构建详情底部滑出面板
  void _showDetailsPanel() {
    final theme = Theme.of(context);
    final screenHeight = MediaQuery.of(context).size.height;
    final screenWidth = MediaQuery.of(context).size.width;
    final statusBarHeight = MediaQuery.of(context).padding.top;

    // 平板模式：使用 showGeneralDialog
    if (_isTablet) {
      final panelWidth = _isPortraitTablet ? screenWidth : screenWidth * 0.35;
      final panelHeight = _isPortraitTablet
          ? (screenHeight - statusBarHeight) * 0.5
          : screenHeight;
      final alignment =
          _isPortraitTablet ? Alignment.bottomCenter : Alignment.centerRight;
      final slideBegin =
          _isPortraitTablet ? const Offset(0, 1) : const Offset(1, 0);

      showGeneralDialog(
        context: context,
        barrierDismissible: true,
        barrierLabel: '',
        barrierColor: Colors.transparent,
        transitionDuration: const Duration(milliseconds: 300),
        pageBuilder: (context, animation, secondaryAnimation) {
          return Align(
            alignment: alignment,
            child: Material(
              color: Colors.transparent,
              child: SizedBox(
                width: panelWidth,
                height: panelHeight,
                child: SlideTransition(
                  position: Tween<Offset>(
                    begin: slideBegin,
                    end: Offset.zero,
                  ).animate(CurvedAnimation(
                    parent: animation,
                    curve: Curves.easeInOut,
                  )),
                  child: PlayerDetailsPanel(
                    theme: theme,
                    doubanDetails: doubanDetails,
                    currentDetail: currentDetail,
                  ),
                ),
              ),
            ),
          );
        },
      );
      return;
    }

    // 手机模式：从底部弹出
    final playerHeight = screenWidth / (16 / 9);
    final panelHeight = screenHeight - statusBarHeight - playerHeight;

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierColor: Colors.transparent,
      enableDrag: false,
      builder: (context) {
        return StatefulBuilder(
          builder: (BuildContext context, StateSetter setState) {
            return Container(
              height: panelHeight,
              width: double.infinity,
              child: PlayerDetailsPanel(
                theme: theme,
                doubanDetails: doubanDetails,
                currentDetail: currentDetail,
              ),
            );
          },
        );
      },
    );
  }

  /// 构建换源区域
  Widget _buildSourcesSection(ThemeData theme) {
    final isDarkMode = theme.brightness == Brightness.dark;

    return Column(
      children: [
        // 换源标题行
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.baseline,
            textBaseline: TextBaseline.alphabetic,
            children: [
              Text(
                '换源 (${allSources.length})',
                style: theme.textTheme.titleMedium?.copyWith(
                  fontWeight: FontWeight.bold,
                ),
              ),

              const Spacer(),

              // 刷新按钮
              Transform.translate(
                offset: const Offset(0, 2.6),
                child: _HoverButton(
                  onTap: _isRefreshing ? null : _refreshSourcesSpeed,
                  enabled: !_isRefreshing,
                  child: RotationTransition(
                    turns: _refreshAnimationController,
                    child: Icon(
                      Icons.refresh,
                      size: 20,
                      color: _isRefreshing
                          ? Colors.green
                          : (isDarkMode ? Colors.grey[400] : Colors.grey[600]),
                    ),
                  ),
                ),
              ),

              const SizedBox(width: 20),

              // 滚动到当前源按钮
              Transform.translate(
                offset: const Offset(0, 3.5),
                child: _HoverButton(
                  onTap: _scrollToCurrentSource,
                  child: Container(
                    width: 18,
                    height: 18,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(
                        color:
                            isDarkMode ? Colors.grey[400]! : Colors.grey[600]!,
                        width: 1,
                      ),
                    ),
                    child: Center(
                      child: Container(
                        width: 6,
                        height: 6,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color:
                              isDarkMode ? Colors.grey[400] : Colors.grey[600],
                        ),
                      ),
                    ),
                  ),
                ),
              ),

              const SizedBox(width: 20),

              // 展开按钮
              _HoverButton(
                onTap: _showSourcesPanel,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Transform.translate(
                      offset: const Offset(0, -1.2),
                      child: Text(
                        '展开',
                        style: theme.textTheme.bodyMedium?.copyWith(
                          color:
                              isDarkMode ? Colors.grey[400] : Colors.grey[600],
                          fontWeight: FontWeight.w300,
                        ),
                      ),
                    ),
                    const SizedBox(width: 4),
                    Icon(
                      Icons.arrow_forward_ios,
                      size: 14,
                      color: isDarkMode ? Colors.grey[400] : Colors.grey[600],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),

        const SizedBox(height: 2),

        // 源卡片横向滚动区域
        _buildSourcesHorizontalScroll(theme),
      ],
    );
  }

  /// 构建源卡片横向滚动区域
  Widget _buildSourcesHorizontalScroll(ThemeData theme) {
    final isDarkMode = theme.brightness == Brightness.dark;

    return LayoutBuilder(
      builder: (context, constraints) {
        // 计算卡片宽度：根据设备类型调整
        final screenWidth = constraints.maxWidth;
        final horizontalPadding = 32.0; // 左右各16
        final availableWidth = screenWidth - horizontalPadding;
        final cardsPerView = _isTablet ? 6.2 : 3.2;
        final cardWidth = (availableWidth / cardsPerView) - 6; // 减去右边距6
        final cardHeight = cardWidth * 1.8 / 3; // 稍微减少高度

        return SizedBox(
          height: cardHeight,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: ListView.builder(
              controller: _sourcesScrollController,
              scrollDirection: Axis.horizontal,
              itemCount: allSources.length,
              itemBuilder: (context, index) {
                final source = allSources[index];
                final isCurrentSource =
                    source.source == currentSource && source.id == currentID;
                final sourceKey = '${source.source}_${source.id}';
                final speedInfo = allSourcesSpeed[sourceKey];

                return Container(
                  width: cardWidth,
                  margin: const EdgeInsets.only(right: 6),
                  child: AspectRatio(
                    aspectRatio: 3 / 2, // 严格保持3:2宽高比
                    child: _SourceCardWithHover(
                      isCurrentSource: isCurrentSource,
                      isDarkMode: isDarkMode,
                      source: source,
                      speedInfo: speedInfo,
                      onTap:
                          isCurrentSource ? null : () => _switchSource(source),
                    ),
                  ),
                );
              },
            ),
          ),
        );
      },
    );
  }

  /// 构建换源列表
  void _showSourcesPanel() {
    final theme = Theme.of(context);
    final screenHeight = MediaQuery.of(context).size.height;
    final screenWidth = MediaQuery.of(context).size.width;
    final statusBarHeight = MediaQuery.of(context).padding.top;

    // 平板模式：使用 showGeneralDialog
    if (_isTablet) {
      final panelWidth = _isPortraitTablet ? screenWidth : screenWidth * 0.35;
      final panelHeight = _isPortraitTablet
          ? (screenHeight - statusBarHeight) * 0.5
          : screenHeight;
      final alignment =
          _isPortraitTablet ? Alignment.bottomCenter : Alignment.centerRight;
      final slideBegin =
          _isPortraitTablet ? const Offset(0, 1) : const Offset(1, 0);

      showGeneralDialog(
        context: context,
        barrierDismissible: true,
        barrierLabel: '',
        barrierColor: Colors.transparent,
        transitionDuration: const Duration(milliseconds: 300),
        pageBuilder: (context, animation, secondaryAnimation) {
          return Align(
            alignment: alignment,
            child: Material(
              color: Colors.transparent,
              child: SizedBox(
                width: panelWidth,
                height: panelHeight,
                child: SlideTransition(
                  position: Tween<Offset>(
                    begin: slideBegin,
                    end: Offset.zero,
                  ).animate(CurvedAnimation(
                    parent: animation,
                    curve: Curves.easeInOut,
                  )),
                  child: StatefulBuilder(
                    builder: (BuildContext context, StateSetter setState) {
                      return PlayerSourcesPanel(
                        theme: theme,
                        sources: allSources,
                        currentSource: currentSource,
                        currentId: currentID,
                        sourcesSpeed: allSourcesSpeed,
                        sourcesListenable: _sourcesChangedNotifier,
                        sourcesGetter: () => allSources,
                        speedGetter: () => allSourcesSpeed,
                        onSourceTap: (source) {
                          this.setState(() {
                            _switchSource(source);
                          });
                          Navigator.pop(context);
                        },
                        onRefresh: () async {
                          await _refreshSourcesSpeed(setState);
                        },
                        videoCover: videoCover,
                        videoTitle: videoTitle,
                      );
                    },
                  ),
                ),
              ),
            ),
          );
        },
      ).then((_) {
        if (mounted) {
          setState(() {});
        }
      });
      return;
    }

    // 手机模式：从底部弹出
    final playerHeight = screenWidth / (16 / 9);
    final panelHeight = screenHeight - statusBarHeight - playerHeight;

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierColor: Colors.transparent,
      enableDrag: false,
      builder: (context) {
        return StatefulBuilder(
          builder: (BuildContext context, StateSetter setState) {
            return Container(
              height: panelHeight,
              width: double.infinity,
              child: PlayerSourcesPanel(
                theme: theme,
                sources: allSources,
                currentSource: currentSource,
                currentId: currentID,
                sourcesSpeed: allSourcesSpeed,
                sourcesListenable: _sourcesChangedNotifier,
                sourcesGetter: () => allSources,
                speedGetter: () => allSourcesSpeed,
                onSourceTap: (source) {
                  this.setState(() {
                    _switchSource(source);
                  });
                  Navigator.pop(context);
                },
                onRefresh: () async {
                  await _refreshSourcesSpeed(setState);
                },
                videoCover: videoCover,
                videoTitle: videoTitle,
              ),
            );
          },
        );
      },
    ).then((_) {
      // 面板关闭后强制更新主界面的源卡片显示
      // 这样测速信息就能立即显示在主界面的源卡片上
      if (mounted) {
        setState(() {});
      }
    });
  }

  /// 刷新所有源的测速结果
  Future<void> _refreshSourcesSpeed([StateSetter? stateSetter]) async {
    if (allSources.isEmpty) return;

    final aSetState = stateSetter ?? setState;

    // 如果是从外部调用（非面板），设置刷新状态
    if (stateSetter == null) {
      setState(() {
        _isRefreshing = true;
      });
      _refreshAnimationController.repeat();
    }

    try {
      // 清空之前的测速结果
      allSourcesSpeed.clear();

      // 立即更新UI显示，让用户看到测速信息被清空
      aSetState(() {});

      // 使用新的实时测速方法
      final m3u8Service = M3U8Service();
      await m3u8Service.testSourcesWithCallback(
        allSources,
        (String sourceId, Map<String, dynamic> speedData) {
          // 每个源测速完成后立即更新
          allSourcesSpeed[sourceId] = SourceSpeed(
            quality: (speedData['quality'] ?? '未知').toString(),
            loadSpeed: (speedData['loadSpeed'] ?? '超时').toString(),
            pingTime: (speedData['pingTime'] ?? '超时').toString(),
            episodesCount: (speedData['episodesCount'] is num)
                ? (speedData['episodesCount'] as num).toInt()
                : 0,
          );

          // 立即更新UI显示
          aSetState(() {});
          _sourcesChangedNotifier.value++;
        },
        timeout: const Duration(seconds: 10), // 自定义超时时间
      );
    } catch (e) {
      // 静默处理错误
    } finally {
      // 如果是从外部调用（非面板），停止刷新状态
      if (stateSetter == null) {
        setState(() {
          _isRefreshing = false;
        });
        _refreshAnimationController.stop();
        _refreshAnimationController.reset();
      }
    }
  }

  /// 构建错误覆盖层
  Widget _buildErrorOverlay(ThemeData theme) {
    final isDarkMode = theme.brightness == Brightness.dark;

    return Container(
      width: double.infinity,
      height: double.infinity,
      decoration: BoxDecoration(
        gradient: isDarkMode
            ? null
            : const LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  Color(0xFFe6f3fb),
                  Color(0xFFeaf3f7),
                  Color(0xFFf7f7f3),
                  Color(0xFFe9ecef),
                  Color(0xFFdbe3ea),
                  Color(0xFFd3dde6),
                ],
                stops: [0.0, 0.18, 0.38, 0.60, 0.80, 1.0],
              ),
        color: isDarkMode ? Colors.black : null,
      ),
      child: Stack(
        children: [
          // 装饰性圆点
          Positioned(
            top: 100,
            left: 40,
            child: Container(
              width: 12,
              height: 12,
              decoration: const BoxDecoration(
                color: Colors.red,
                shape: BoxShape.circle,
              ),
            ),
          ),
          Positioned(
            top: 140,
            left: 60,
            child: Container(
              width: 8,
              height: 8,
              decoration: const BoxDecoration(
                color: Colors.orange,
                shape: BoxShape.circle,
              ),
            ),
          ),
          Positioned(
            top: 120,
            right: 50,
            child: Container(
              width: 10,
              height: 10,
              decoration: const BoxDecoration(
                color: Colors.amber,
                shape: BoxShape.circle,
              ),
            ),
          ),

          // 主要内容
          Center(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                // 错误图标
                Container(
                  width: 120,
                  height: 120,
                  decoration: BoxDecoration(
                    gradient: const LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [Color(0xFFFF8C42), Color(0xFFE74C3C)],
                    ),
                    borderRadius: BorderRadius.circular(20),
                    boxShadow: [
                      BoxShadow(
                        color: Colors.orange.withOpacity(0.3),
                        blurRadius: 20,
                        offset: const Offset(0, 10),
                      ),
                    ],
                  ),
                  child: const Center(
                    child: Text(
                      '😵',
                      style: TextStyle(fontSize: 60),
                    ),
                  ),
                ),
                const SizedBox(height: 32),

                // 错误标题
                Text(
                  '哎呀, 出现了一些问题',
                  style: TextStyle(
                    fontSize: 24,
                    fontWeight: FontWeight.bold,
                    color: isDarkMode ? Colors.white : Colors.black87,
                  ),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 20),

                // 错误信息框
                Container(
                  margin: const EdgeInsets.symmetric(horizontal: 40),
                  padding:
                      const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
                  decoration: BoxDecoration(
                    color: const Color(0xFF8B4513).withOpacity(0.1),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                      color: const Color(0xFF8B4513).withOpacity(0.3),
                      width: 1,
                    ),
                  ),
                  child: Text(
                    _errorMessage!,
                    style: const TextStyle(
                      fontSize: 16,
                      color: Color(0xFFE74C3C),
                      fontWeight: FontWeight.w500,
                    ),
                    textAlign: TextAlign.center,
                  ),
                ),
                const SizedBox(height: 16),

                // 提示文字
                Text(
                  '请检查网络连接或尝试刷新页面',
                  style: TextStyle(
                    fontSize: 14,
                    color: isDarkMode ? Colors.grey[400] : Colors.grey[600],
                  ),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 40),

                // 按钮组
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 40),
                  child: Column(
                    children: [
                      // 返回按钮
                      SizedBox(
                        width: double.infinity,
                        height: 48,
                        child: ElevatedButton(
                          onPressed: () {
                            hideError();
                            _onBackPressed();
                          },
                          style: ElevatedButton.styleFrom(
                            backgroundColor: Colors.green,
                            foregroundColor: Colors.white,
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(8),
                            ),
                            elevation: 0,
                            shadowColor: Colors.transparent,
                          ),
                          child: const Text(
                            '返回上页',
                            style: TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.w500,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 12),

                      // 重试按钮
                      SizedBox(
                        width: double.infinity,
                        height: 48,
                        child: ElevatedButton(
                          onPressed: hideError,
                          style: ElevatedButton.styleFrom(
                            backgroundColor: isDarkMode
                                ? const Color(0xFF2D3748)
                                : const Color(0xFFE2E8F0),
                            foregroundColor: isDarkMode
                                ? Colors.white
                                : const Color(0xFF3182CE),
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(8),
                            ),
                            elevation: 0,
                            shadowColor: Colors.transparent,
                          ),
                          child: Text(
                            '重新尝试',
                            style: TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.w500,
                              color: isDarkMode
                                  ? Colors.white
                                  : const Color(0xFF3182CE),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  /// 获取视频详情
  Future<List<SearchResult>> fetchSourceDetail(String source, String id) async {
    // 检查是否启用本地搜索
    final isLocalSearch = await UserDataService.getLocalSearch();
    if (isLocalSearch) {
      return await SearchService.getDetailSync(source, id);
    } else {
      return await ApiService.fetchSourceDetail(source, id);
    }
  }

  /// 搜索视频源数据（带统一标题归一化与自动降级重试）
  Future<List<SearchResult>> fetchSourcesData(String query) async {
    // 检查是否启用本地搜索
    final isLocalSearch = await UserDataService.getLocalSearch();
    final isLocalMode = await UserDataService.getIsLocalMode();

    final targetTitle =
        widget.title.trim().isNotEmpty ? widget.title : query;
    final targetYear = int.tryParse(widget.year ?? '') ?? 0;

    bool passesMeta(SearchResult result) {
      if (result.id.isEmpty || result.id.startsWith('msearch:')) return false;
      final isTvboxLazy = result.source.startsWith('tvbox:') &&
          result.episodes.isNotEmpty &&
          result.episodes.first == 'tvbox:lazy';
      if (targetYear > 1900 && result.year.isNotEmpty) {
        final ry = int.tryParse(result.year) ?? 0;
        if (ry > 1900 && (ry - targetYear).abs() > 1) return false;
      }
      if (!isTvboxLazy && widget.stype != null) {
        if (widget.stype == 'tv' && result.episodes.length <= 1) return false;
        if (widget.stype == 'movie' && result.episodes.length != 1) return false;
      }
      return true;
    }

    final queries = TitleMatcher.buildFallbackQueries(query).take(3).toList();
    if (queries.isEmpty) return [];

    final tier0 = <SearchResult>[];
    final tier1 = <SearchResult>[];
    final tier2 = <SearchResult>[];
    final seenKeys = <String>{};

    for (final q in queries) {
      List<SearchResult> results;
      if (isLocalSearch || isLocalMode) {
        results = await SearchService.searchSync(q);
      } else {
        results = await ApiService.fetchSourcesData(q);
      }
      for (final r in results) {
        if (!passesMeta(r)) continue;
        final k = '${r.source}|${r.id}';
        if (seenKeys.contains(k)) continue;
        final tier = TitleMatcher.matchTier(
          candidateTitle: r.title,
          targetTitle: targetTitle,
          candidateYear: r.year,
          targetYear: widget.year,
        );
        if (tier < 0) continue;
        seenKeys.add(k);
        if (tier == 0) {
          tier0.add(r);
        } else if (tier == 1) {
          tier1.add(r);
        } else {
          tier2.add(r);
        }
      }
      if (tier0.length + tier1.length >= 3) break;
    }

    return [...tier0, ...tier1, ...tier2];
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_isInitialized) {
      // 缓存设备类型，避免分辨率变化时改变布局
      _isTablet = DeviceUtils.isTablet(context);
      _isPortraitTablet = DeviceUtils.isPortraitTablet(context);

      // 设置屏幕方向（平板除外）
      // 如果是平板，不强制竖屏
      if (!_isTablet) {
        _setPortraitOrientation();
      }
      // 保存当前的系统UI样式
      final theme = Theme.of(context);
      final isDarkMode = theme.brightness == Brightness.dark;
      _originalStyle = SystemUiOverlayStyle(
        statusBarColor: Colors.transparent,
        statusBarIconBrightness:
            isDarkMode ? Brightness.light : Brightness.dark,
        statusBarBrightness: isDarkMode ? Brightness.dark : Brightness.light,
        systemNavigationBarColor: theme.scaffoldBackgroundColor,
        systemNavigationBarIconBrightness:
            isDarkMode ? Brightness.light : Brightness.dark,
      );
      _isInitialized = true;

      // 初始化视频数据
      initVideoData();
    }
  }

  @override
  void dispose() {
    _preloadDelayTimer?.cancel();
    VideoCacheManager.instance.removeListener(_onDownloadServiceUpdated);
    VideoCacheManager.instance.cellularNoticeNotifier
        .removeListener(_onCellularNoticeChanged);
    VideoCacheManager.instance.lowStorageNoticeNotifier
        .removeListener(_onLowStorageNoticeChanged);
    NextEpisodePreloader.instance.statusNotifier
        .removeListener(_onPreloadStatusUpdated);
    unawaited(VideoCacheManager.instance.onPlaybackExited(_activeCacheEntryId));
    _sourcesChangedNotifier.dispose();
    _stopPlaybackWatchdog();
    // 保存进度
    _saveProgress(force: true, scene: '页面销毁');
    // 移除视频进度监听器
    _removeVideoProgressListener();
    // 移除应用生命周期监听器
    WidgetsBinding.instance.removeObserver(this);
    // 恢复屏幕方向
    _restoreOrientation();
    // 恢复原始的系统UI样式
    SystemChrome.setSystemUIOverlayStyle(_originalStyle);
    // 销毁播放器
    _videoPlayerController?.dispose();
    // 释放滚动控制器
    _episodesScrollController.dispose();
    _sourcesScrollController.dispose();
    // 释放动画控制器
    _refreshAnimationController.dispose();
    _loadingAnimationController.dispose();
    _textAnimationController.dispose();
    _switchLoadingAnimationController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    _isTablet = DeviceUtils.isTablet(context);
    _isPortraitTablet = DeviceUtils.isPortraitTablet(context);
    final theme = Theme.of(context);
    final isDarkMode = theme.brightness == Brightness.dark;

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle(
        statusBarColor: Colors.black,
        statusBarIconBrightness: Brightness.light,
        statusBarBrightness: Brightness.dark,
        systemNavigationBarColor:
            isDarkMode ? Colors.black : theme.scaffoldBackgroundColor,
        systemNavigationBarIconBrightness:
            isDarkMode ? Brightness.light : Brightness.dark,
      ),
      child: Scaffold(
        backgroundColor: Colors.transparent,
        body: Container(
          decoration: BoxDecoration(
            gradient: isDarkMode
                ? null
                : const LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      Color(0xFFe6f3fb),
                      Color(0xFFeaf3f7),
                      Color(0xFFf7f7f3),
                      Color(0xFFe9ecef),
                      Color(0xFFdbe3ea),
                      Color(0xFFd3dde6),
                    ],
                    stops: [0.0, 0.18, 0.38, 0.60, 0.80, 1.0],
                  ),
            color: isDarkMode ? theme.scaffoldBackgroundColor : null,
          ),
          child: Column(
            children: [
              // Windows 自定义标题栏（播放页使用纯黑背景）
              if (Platform.isWindows)
                const WindowsTitleBar(
                  customBackgroundColor: Color(0xFF000000),
                ),
              // 主要内容
              Expanded(
                child: Stack(
                  children: [
                    // 主要内容（不包含播放器）
                    if (!_isWebFullscreen)
                      if (_isTablet && !_isPortraitTablet)
                        // 平板横屏模式：左右布局
                        _buildTabletLandscapeLayout(theme)
                      else if (_isPortraitTablet)
                        // 平板竖屏模式：上下布局，播放器占50%高度
                        _buildPortraitTabletLayout(theme)
                      else
                        // 手机模式：保持原有布局
                        _buildPhoneLayout(theme),
                    // 播放器层（使用 Positioned 控制位置和大小）
                    _buildPlayerLayer(theme),
                    // 错误覆盖层
                    if (_showError && _errorMessage != null)
                      _buildErrorOverlay(theme),
                    // 加载覆盖层
                    if (_isLoading) _buildLoadingOverlay(theme),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  /// 构建播放器层（使用 Positioned 控制位置和大小）
  Widget _buildPlayerLayer(ThemeData theme) {
    final statusBarHeight = MediaQuery.maybeOf(context)?.padding.top ?? 0;
    final macOSPadding = DeviceUtils.isMacOS() ? 32.0 : 0.0;
    final topOffset = statusBarHeight + macOSPadding;

    if (_isWebFullscreen) {
      // 网页全屏模式：播放器占据整个屏幕（保留顶部安全区域）
      return Positioned(
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        child: Column(
          children: [
            // 顶部安全区域
            Container(
              height: topOffset,
              color: Colors.black,
            ),
            // 播放器
            Expanded(
              child: Container(
                key: _playerKey,
                color: Colors.black,
                child: _buildPlayerWidget(),
              ),
            ),
          ],
        ),
      );
    } else {
      // 非网页全屏模式：根据不同布局计算播放器位置
      final playerHeight = _computeInlinePlayerHeight(context);
      if (_isTablet && !_isPortraitTablet) {
        // 平板横屏模式：播放器在左侧65%区域
        final screenWidth = MediaQuery.of(context).size.width;
        final leftWidth = screenWidth * 0.65;

        return Positioned(
          top: topOffset,
          left: 0,
          width: leftWidth,
          height: playerHeight,
          child: Container(
            key: _playerKey,
            color: Colors.black,
            child: _buildPlayerWidget(),
          ),
        );
      } else {
        // 手机模式与平板竖屏模式：宽铺满，高度根据视频比例自适应
        return Positioned(
          top: topOffset,
          left: 0,
          right: 0,
          height: playerHeight,
          child: Container(
            key: _playerKey,
            color: Colors.black,
            child: _buildPlayerWidget(),
          ),
        );
      }
    }
  }

  /// 构建手机模式布局（不包含播放器）
  Widget _buildPhoneLayout(ThemeData theme) {
    final statusBarHeight = MediaQuery.maybeOf(context)?.padding.top ?? 0;
    final macOSPadding = DeviceUtils.isMacOS() ? 32.0 : 0.0;
    final playerHeight = _computeInlinePlayerHeight(context);

    return Column(
      children: [
        Container(
          height: statusBarHeight + macOSPadding,
          color: Colors.black,
        ),
        // 播放器占位空间
        SizedBox(height: playerHeight),
        Expanded(
          child: _buildVideoDetailSection(theme),
        ),
      ],
    );
  }

  /// 构建平板竖屏模式布局（不包含播放器）
  Widget _buildPortraitTabletLayout(ThemeData theme) {
    final statusBarHeight = MediaQuery.of(context).padding.top;
    final macOSPadding = DeviceUtils.isMacOS() ? 32.0 : 0.0;
    final playerHeight = _computeInlinePlayerHeight(context);

    return Column(
      children: [
        Container(
          height: statusBarHeight + macOSPadding,
          color: Colors.black,
        ),
        // 播放器占位空间
        SizedBox(height: playerHeight),
        Expanded(
          child: _buildVideoDetailSection(theme),
        ),
      ],
    );
  }

  /// 构建平板横屏模式布局（不包含播放器）
  Widget _buildTabletLandscapeLayout(ThemeData theme) {
    final statusBarHeight = MediaQuery.maybeOf(context)?.padding.top ?? 0;
    final macOSPadding = DeviceUtils.isMacOS() ? 32.0 : 0.0;
    final screenWidth = MediaQuery.of(context).size.width;
    final leftWidth = screenWidth * 0.65;
    final playerHeight = leftWidth / (16 / 9);

    return Column(
      children: [
        Container(
          height: statusBarHeight + macOSPadding,
          color: Colors.black,
        ),
        Expanded(
          child: Row(
            children: [
              // 左侧：播放器和详情（65%）
              Expanded(
                flex: 65,
                child: Column(
                  children: [
                    // 播放器占位空间
                    SizedBox(height: playerHeight),
                    Expanded(
                      child: _buildVideoDetailSection(theme),
                    ),
                  ],
                ),
              ),
              // 右侧：详情面板（35%）
              Expanded(
                flex: 35,
                child: Container(
                  color: Colors.transparent,
                  child: PlayerDetailsPanel(
                    theme: theme,
                    doubanDetails: doubanDetails,
                    currentDetail: currentDetail,
                    showCloseButton: false,
                    showTitle: false,
                  ),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  /// 构建加载覆盖层
  Widget _buildLoadingOverlay(ThemeData theme) {
    final isDarkMode = theme.brightness == Brightness.dark;

    // macOS 下需要额外的顶部 padding 来避免与透明标题栏重叠
    final topPadding = DeviceUtils.isMacOS()
        ? MediaQuery.of(context).padding.top + 32
        : MediaQuery.of(context).padding.top + 8;

    return Container(
      width: double.infinity,
      height: double.infinity,
      decoration: BoxDecoration(
        gradient: isDarkMode
            ? null
            : const LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  Color(0xFFe6f3fb),
                  Color(0xFFeaf3f7),
                  Color(0xFFf7f7f3),
                  Color(0xFFe9ecef),
                  Color(0xFFdbe3ea),
                  Color(0xFFd3dde6),
                ],
                stops: [0.0, 0.18, 0.38, 0.60, 0.80, 1.0],
              ),
        color: isDarkMode ? Colors.black : null,
      ),
      child: Stack(
        children: [
          // PC 端左上角返回按钮
          if (DeviceUtils.isPC())
            Positioned(
              top: topPadding + 4,
              left: 16,
              child: _HoverBackButton(
                onTap: _onBackPressed,
                iconColor: isDarkMode
                    ? const Color(0xFFffffff)
                    : const Color(0xFF2c3e50),
              ),
            ),
          // 中心加载内容
          Center(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Stack(
                  alignment: Alignment.center,
                  children: [
                    // 旋转的背景方块（半透明绿色）
                    RotationTransition(
                      turns: _loadingAnimationController,
                      child: Container(
                        width: 100,
                        height: 100,
                        decoration: BoxDecoration(
                          color: const Color(0xFF2ecc71).withOpacity(0.3),
                          borderRadius: BorderRadius.circular(20),
                        ),
                      ),
                    ),
                    // 中间的图标容器（减小尺寸，删除阴影）
                    Container(
                      width: 80,
                      height: 80,
                      decoration: BoxDecoration(
                        gradient: const LinearGradient(
                          begin: Alignment.topLeft,
                          end: Alignment.bottomRight,
                          colors: [Color(0xFF2ecc71), Color(0xFF27ae60)],
                        ),
                        borderRadius: BorderRadius.circular(16),
                      ),
                      child: Center(
                        child: Text(
                          _loadingEmoji,
                          style: const TextStyle(fontSize: 24),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 40),
                // 进度条
                Container(
                  width: 200,
                  height: 4,
                  decoration: BoxDecoration(
                    color: isDarkMode ? Colors.grey[700] : Colors.grey[300],
                    borderRadius: BorderRadius.circular(2),
                  ),
                  child: FractionallySizedBox(
                    alignment: Alignment.centerLeft,
                    widthFactor: _loadingProgress,
                    child: Container(
                      decoration: BoxDecoration(
                        color: const Color(0xFF2ecc71),
                        borderRadius: BorderRadius.circular(2),
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 20),
                // 加载文案
                AnimatedBuilder(
                  animation: _textAnimationController,
                  builder: (context, child) {
                    return Text(
                      _loadingMessage,
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w500,
                        color: (isDarkMode ? Colors.white70 : Colors.black54)
                            .withOpacity(
                          0.3 + (_textAnimationController.value * 0.7),
                        ),
                      ),
                    );
                  },
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// 带 hover 效果的返回按钮（PC 端专用）
class _HoverBackButton extends StatefulWidget {
  final VoidCallback onTap;
  final Color iconColor;

  const _HoverBackButton({
    required this.onTap,
    required this.iconColor,
  });

  @override
  State<_HoverBackButton> createState() => _HoverBackButtonState();
}

class _HoverBackButtonState extends State<_HoverBackButton> {
  bool _isHovering = false;

  @override
  Widget build(BuildContext context) {
    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _isHovering = true),
      onExit: (_) => setState(() => _isHovering = false),
      child: GestureDetector(
        onTap: widget.onTap,
        behavior: HitTestBehavior.opaque,
        child: Container(
          padding: const EdgeInsets.all(8),
          decoration: _isHovering
              ? BoxDecoration(
                  shape: BoxShape.circle,
                  color: Colors.grey.withValues(alpha: 0.5),
                )
              : null,
          child: Icon(
            Icons.arrow_back,
            color: widget.iconColor,
            size: 24,
          ),
        ),
      ),
    );
  }
}

/// 带 hover 效果的选集卡片（PC 端专用）
class _EpisodeCardWithHover extends StatefulWidget {
  final bool isCurrentEpisode;
  final bool isDarkMode;
  final int episodeIndex;
  final String episodeTitle;
  final VoidCallback? onTap;

  const _EpisodeCardWithHover({
    required this.isCurrentEpisode,
    required this.isDarkMode,
    required this.episodeIndex,
    required this.episodeTitle,
    this.onTap,
  });

  @override
  State<_EpisodeCardWithHover> createState() => _EpisodeCardWithHoverState();
}

class _EpisodeCardWithHoverState extends State<_EpisodeCardWithHover> {
  bool _isHovering = false;

  @override
  Widget build(BuildContext context) {
    return MouseRegion(
      cursor: (DeviceUtils.isPC() && !widget.isCurrentEpisode)
          ? SystemMouseCursors.click
          : MouseCursor.defer,
      onEnter: (_) {
        if (DeviceUtils.isPC() && !widget.isCurrentEpisode) {
          setState(() => _isHovering = true);
        }
      },
      onExit: (_) {
        if (DeviceUtils.isPC()) {
          setState(() => _isHovering = false);
        }
      },
      child: GestureDetector(
        onTap: widget.onTap,
        child: Container(
          decoration: BoxDecoration(
            color: widget.isCurrentEpisode
                ? Colors.green.withOpacity(0.2)
                : (_isHovering && DeviceUtils.isPC()
                    ? (widget.isDarkMode
                        ? const Color(0xFF1A3D2E) // 深色模式下的浅绿色
                        : const Color(0xFFE8F5E9)) // 浅色模式下的浅绿色
                    : (widget.isDarkMode
                        ? Colors.grey[700]
                        : Colors.grey[300])),
            borderRadius: BorderRadius.circular(8),
            border: widget.isCurrentEpisode
                ? Border.all(color: Colors.green, width: 2)
                : null,
          ),
          child: Stack(
            children: [
              // 左上角集数
              Positioned(
                top: 4,
                left: 6,
                child: Text(
                  '${widget.episodeIndex + 1}',
                  style: TextStyle(
                    color: widget.isCurrentEpisode
                        ? Colors.green
                        : (widget.isDarkMode ? Colors.white : Colors.black),
                    fontSize: 10,
                    fontWeight: FontWeight.w400,
                  ),
                ),
              ),
              // 中间集数名称
              Center(
                child: Padding(
                  padding: const EdgeInsets.only(top: 6, left: 4, right: 4),
                  child: Text(
                    widget.episodeTitle,
                    style: TextStyle(
                      color: widget.isCurrentEpisode
                          ? Colors.green
                          : (widget.isDarkMode ? Colors.white : Colors.black),
                      fontSize: 13,
                      fontWeight: FontWeight.w400,
                    ),
                    textAlign: TextAlign.center,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 带 hover 效果的换源卡片（PC 端专用）
class _SourceCardWithHover extends StatefulWidget {
  final bool isCurrentSource;
  final bool isDarkMode;
  final SearchResult source;
  final SourceSpeed? speedInfo;
  final VoidCallback? onTap;

  const _SourceCardWithHover({
    required this.isCurrentSource,
    required this.isDarkMode,
    required this.source,
    this.speedInfo,
    this.onTap,
  });

  @override
  State<_SourceCardWithHover> createState() => _SourceCardWithHoverState();
}

class _SourceCardWithHoverState extends State<_SourceCardWithHover> {
  bool _isHovering = false;

  @override
  Widget build(BuildContext context) {
    return MouseRegion(
      cursor: (DeviceUtils.isPC() && !widget.isCurrentSource)
          ? SystemMouseCursors.click
          : MouseCursor.defer,
      onEnter: (_) {
        if (DeviceUtils.isPC() && !widget.isCurrentSource) {
          setState(() => _isHovering = true);
        }
      },
      onExit: (_) {
        if (DeviceUtils.isPC()) {
          setState(() => _isHovering = false);
        }
      },
      child: GestureDetector(
        onTap: widget.onTap,
        child: Container(
          decoration: BoxDecoration(
            color: widget.isCurrentSource
                ? Colors.green.withOpacity(0.2)
                : (_isHovering && DeviceUtils.isPC()
                    ? (widget.isDarkMode
                        ? const Color(0xFF1A3D2E) // 深色模式下的浅绿色
                        : const Color(0xFFE8F5E9)) // 浅色模式下的浅绿色
                    : (widget.isDarkMode
                        ? Colors.grey[700]
                        : Colors.grey[300])),
            borderRadius: BorderRadius.circular(8),
            border: widget.isCurrentSource
                ? Border.all(color: Colors.green, width: 2)
                : null,
          ),
          child: Stack(
            children: [
              // 右上角集数信息
              if ((widget.speedInfo?.episodesCount ?? 0) > 1 ||
                  widget.source.episodes.length > 1)
                Positioned(
                  top: 4,
                  right: 6,
                  child: Text(
                    '${(widget.speedInfo?.episodesCount ?? 0) > widget.source.episodes.length ? widget.speedInfo!.episodesCount : widget.source.episodes.length}集',
                    style: TextStyle(
                      color: widget.isCurrentSource
                          ? Colors.green
                          : (widget.isDarkMode
                              ? Colors.grey[400]
                              : Colors.grey[600]),
                      fontSize: 10,
                      fontWeight: FontWeight.w400,
                    ),
                  ),
                ),

              // 中间源名称
              Center(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  child: Text(
                    widget.source.sourceName,
                    style: TextStyle(
                      color: widget.isCurrentSource
                          ? Colors.green
                          : (widget.isDarkMode ? Colors.white : Colors.black),
                      fontSize: 13,
                      fontWeight: FontWeight.w400,
                    ),
                    textAlign: TextAlign.center,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),

              // 左下角分辨率信息
              if (widget.speedInfo != null &&
                  widget.speedInfo!.quality.toLowerCase() != '未知')
                Positioned(
                  bottom: 4,
                  left: 6,
                  child: Text(
                    widget.speedInfo!.quality,
                    style: TextStyle(
                      color: widget.isCurrentSource
                          ? Colors.green
                          : (widget.isDarkMode
                              ? Colors.grey[400]
                              : Colors.grey[600]),
                      fontSize: 10,
                      fontWeight: FontWeight.w400,
                    ),
                  ),
                ),

              // 右下角延迟或速率信息
              if (widget.speedInfo != null &&
                  ((widget.speedInfo!.pingTime.isNotEmpty &&
                          !widget.speedInfo!.pingTime
                              .toLowerCase()
                              .contains('超时')) ||
                      (widget.speedInfo!.loadSpeed.isNotEmpty &&
                          !widget.speedInfo!.loadSpeed
                              .toLowerCase()
                              .contains('超时'))))
                Positioned(
                  bottom: 4,
                  right: 6,
                  child: Text(
                    (widget.speedInfo!.pingTime.isNotEmpty &&
                            !widget.speedInfo!.pingTime
                                .toLowerCase()
                                .contains('超时'))
                        ? widget.speedInfo!.pingTime
                        : widget.speedInfo!.loadSpeed,
                    style: TextStyle(
                      color: widget.isCurrentSource
                          ? Colors.green
                          : Colors.orange,
                      fontSize: 10,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 带 hover 效果的按钮组件（PC 端专用）
class _HoverButton extends StatefulWidget {
  final Widget child;
  final VoidCallback? onTap;
  final bool enabled;

  const _HoverButton({
    required this.child,
    this.onTap,
    this.enabled = true,
  });

  @override
  State<_HoverButton> createState() => _HoverButtonState();
}

class _HoverButtonState extends State<_HoverButton> {
  bool _isHovered = false;

  @override
  Widget build(BuildContext context) {
    final isPC = DeviceUtils.isPC();

    return MouseRegion(
      cursor: (isPC && widget.enabled && widget.onTap != null)
          ? SystemMouseCursors.click
          : MouseCursor.defer,
      onEnter: isPC ? (_) => setState(() => _isHovered = true) : null,
      onExit: isPC ? (_) => setState(() => _isHovered = false) : null,
      child: GestureDetector(
        onTap: widget.enabled ? widget.onTap : null,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 200),
          child: ColorFiltered(
            colorFilter: (isPC && _isHovered && widget.enabled)
                ? const ColorFilter.mode(
                    Colors.green,
                    BlendMode.modulate,
                  )
                : const ColorFilter.mode(
                    Colors.white,
                    BlendMode.modulate,
                  ),
            child: widget.child,
          ),
        ),
      ),
    );
  }
}
