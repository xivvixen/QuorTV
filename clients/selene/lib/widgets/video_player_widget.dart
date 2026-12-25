import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:media_kit/media_kit.dart';
import 'package:media_kit_video/media_kit_video.dart';
import 'package:pip/pip.dart';
import '../utils/device_utils.dart';
import '../services/user_data_service.dart';
import 'mobile_player_controls.dart';
import 'pc_player_controls.dart';
import 'video_player_surface.dart';

class VideoPlayerWidget extends StatefulWidget {
  final VideoPlayerSurface surface;
  final String? url;
  final Map<String, String>? headers;
  final VoidCallback? onBackPressed;
  final Function(VideoPlayerWidgetController)? onControllerCreated;
  final VoidCallback? onReady;
  final VoidCallback? onNextEpisode;
  final VoidCallback? onPreviousEpisode;
  final VoidCallback? onVideoCompleted;
  final VoidCallback? onPause;
  final bool isFirstEpisode;
  final bool isLastEpisode;
  final void Function(String code, String message)? onPlaybackError;
  final Function(dynamic)? onCastStarted;
  final String? videoTitle;
  final int? currentEpisodeIndex;
  final int? totalEpisodes;
  final String? sourceName;
  final Function(bool isWebFullscreen)? onWebFullscreenChanged;
  final VoidCallback? onExitFullScreen;
  final bool live;
  final Function(bool isPipMode)? onPipModeChanged;
  final ValueChanged<double?>? onVideoAspectRatioChanged;

  const VideoPlayerWidget({
    super.key,
    this.surface = VideoPlayerSurface.mobile,
    this.url,
    this.headers,
    this.onBackPressed,
    this.onControllerCreated,
    this.onReady,
    this.onNextEpisode,
    this.onPreviousEpisode,
    this.onVideoCompleted,
    this.onPause,
    this.isFirstEpisode = true,
    this.isLastEpisode = false,
    this.onPlaybackError,
    this.onCastStarted,
    this.videoTitle,
    this.currentEpisodeIndex,
    this.totalEpisodes,
    this.sourceName,
    this.onWebFullscreenChanged,
    this.onExitFullScreen,
    this.live = false,
    this.onPipModeChanged,
    this.onVideoAspectRatioChanged,
  });

  @override
  State<VideoPlayerWidget> createState() => _VideoPlayerWidgetState();
}

class VideoPlayerWidgetController {
  VideoPlayerWidgetController._(this._state);
  final _VideoPlayerWidgetState _state;

  Future<void> updateDataSource(
    String url, {
    Duration? startAt,
    Map<String, String>? headers,
  }) async {
    await _state._updateDataSource(
      url,
      startAt: startAt,
      headers: headers,
    );
  }

  Future<void> seekTo(Duration position) async {
    await _state._player?.seek(position);
  }

  Duration? get currentPosition => _state._player?.state.position;

  Duration? get duration => _state._player?.state.duration;

  bool get isPlaying => _state._player?.state.playing ?? false;

  Future<void> pause() async {
    await _state._player?.pause();
  }

  Future<void> play() async {
    await _state._player?.play();
  }

  void addProgressListener(VoidCallback listener) {
    _state._addProgressListener(listener);
  }

  void removeProgressListener(VoidCallback listener) {
    _state._removeProgressListener(listener);
  }

  Future<void> setSpeed(double speed) async {
    await _state._setPlaybackSpeed(speed);
  }

  double get playbackSpeed => _state._playbackSpeed.value;

  Future<void> setVolume(double volume) async {
    await _state._player?.setVolume(volume);
  }

  double? get volume => _state._player?.state.volume;

  void exitWebFullscreen() {
    _state._exitWebFullscreen();
  }

  Future<void> dispose() async {
    await _state._externalDispose();
  }

  bool get isPipMode => _state._isPipMode;

  String get aspectMode => _state._aspectMode;

  Future<void> setAspectMode(String mode) async {
    await _state._setAspectMode(mode);
  }
}

class _VideoPlayerWidgetState extends State<VideoPlayerWidget>
    with WidgetsBindingObserver {
  Player? _player;
  VideoController? _videoController;
  bool _isInitialized = false;
  bool _hasCompleted = false;
  bool _isLoadingVideo = false;
  String? _currentUrl;
  Map<String, String>? _currentHeaders;
  final List<VoidCallback> _progressListeners = [];
  StreamSubscription<Duration>? _positionSubscription;
  StreamSubscription<bool>? _playingSubscription;
  StreamSubscription<bool>? _completedSubscription;
  StreamSubscription<Duration>? _durationSubscription;
  StreamSubscription<VideoParams>? _videoParamsSubscription;
  StreamSubscription<int?>? _widthSubscription;
  StreamSubscription<int?>? _heightSubscription;
  StreamSubscription<String>? _errorSubscription;
  final ValueNotifier<double> _playbackSpeed = ValueNotifier<double>(1.0);
  bool _playerDisposed = false;
  VoidCallback? _exitWebFullscreenCallback;
  final Pip _pip = Pip();
  bool _isPipMode = false;
  double? _videoAspectRatio;
  int _videoWidth = 0;
  int _videoHeight = 0;
  bool _isInFullscreen = false;
  bool _isPortraitFullscreen = false;
  bool? _manualFullscreenPortraitOverride;
  bool _wasTabletBeforeFullscreen = false;
  bool _deviceWasPortraitBeforeFullscreen = true;
  String _aspectMode = 'contain';

  BoxFit get _boxFit {
    switch (_aspectMode) {
      case 'cover':
        return BoxFit.cover;
      case 'fill':
        return BoxFit.fill;
      default:
        return BoxFit.contain;
    }
  }

  Future<void> _setAspectMode(String mode) async {
    final normalized = (mode == 'cover' || mode == 'fill') ? mode : 'contain';
    await UserDataService.saveAspectRatioMode(normalized);
    if (mounted) {
      setState(() {
        _aspectMode = normalized;
      });
    }
  }

  String _cycleAspectMode() {
    switch (_aspectMode) {
      case 'contain':
        return 'cover';
      case 'cover':
        return 'fill';
      default:
        return 'contain';
    }
  }

  bool get _isVerticalVideo =>
      _videoAspectRatio != null && _videoAspectRatio! < 0.92;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _currentUrl = widget.url;
    _currentHeaders = widget.headers;
    _loadInitialPrefs();
    _initializePlayer();
    _setupPip();
    _registerPipObserver();
    widget.onControllerCreated?.call(VideoPlayerWidgetController._(this));
  }

  Future<void> _loadInitialPrefs() async {
    final mode = await UserDataService.getAspectRatioMode();
    if (mounted) {
      setState(() {
        _aspectMode = mode;
      });
    }
  }

  @override
  void didUpdateWidget(covariant VideoPlayerWidget oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.headers != oldWidget.headers && widget.headers != null) {
      _currentHeaders = widget.headers;
    }
    if (widget.url != oldWidget.url && widget.url != null) {
      unawaited(_updateDataSource(widget.url!));
    }
  }

  Future<void> _initializePlayer() async {
    if (_playerDisposed) {
      return;
    }
    final decodeMode = await UserDataService.getDecodeMode();
    if (_playerDisposed) {
      return;
    }
    final isHardware = decodeMode != 'software';
    _player = Player();
    try {
      await (_player!.platform as dynamic)
          .setProperty('hwdec', isHardware ? 'auto-safe' : 'no');
    } catch (_) {}
    _videoController = VideoController(
      _player!,
      configuration: VideoControllerConfiguration(
        enableHardwareAcceleration: isHardware,
      ),
    );
    _setupPlayerListeners();
    if (_currentUrl != null) {
      await _openCurrentMedia();
    }
    if (!mounted || _playerDisposed) return;
    setState(() {
      _isInitialized = true;
    });
  }

  Future<void> _openCurrentMedia({Duration? startAt}) async {
    if (_playerDisposed || _player == null || _currentUrl == null) {
      return;
    }
    _resetVideoGeometryState();
    setState(() {
      _isLoadingVideo = true;
    });
    try {
      await _player!.open(
        Media(
          _currentUrl!,
          start: startAt,
          httpHeaders: _currentHeaders ?? const <String, String>{},
        ),
        play: true,
      );
      if (!mounted || _playerDisposed || _player == null) return;
      await _player!.setRate(_playbackSpeed.value);
      if (!mounted || _playerDisposed) return;
      setState(() {
        _hasCompleted = false;
        // _isLoadingVideo = false;
      });
      // widget.onReady?.call();
    } catch (error) {
      debugPrint('VideoPlayerWidget: failed to open media $error');
      widget.onPlaybackError?.call('OPEN_FAILED', error.toString());
      if (mounted) {
        setState(() {
          _isLoadingVideo = false;
        });
      }
    }
  }

  void _setupPlayerListeners() {
    if (_player == null) {
      return;
    }
    _positionSubscription?.cancel();
    _playingSubscription?.cancel();
    _completedSubscription?.cancel();
    _durationSubscription?.cancel();
    _videoParamsSubscription?.cancel();
    _widthSubscription?.cancel();
    _heightSubscription?.cancel();
    _errorSubscription?.cancel();

    _errorSubscription = _player!.stream.error.listen((err) {
      if (!mounted || err.trim().isEmpty) return;
      debugPrint('VideoPlayerWidget: mpv error: $err');
      if (mounted && _isLoadingVideo) {
        setState(() => _isLoadingVideo = false);
      }
      widget.onPlaybackError?.call('MPV_ERROR', err);
    });

    _positionSubscription = _player!.stream.position.listen((_) {
      for (final listener in List<VoidCallback>.from(_progressListeners)) {
        try {
          listener();
        } catch (error) {
          debugPrint('VideoPlayerWidget: progress listener error $error');
        }
      }
    });

    _playingSubscription = _player!.stream.playing.listen((playing) {
      if (!mounted) return;
      if (!playing) {
        setState(() {
          _hasCompleted = false;
        });
        _updatePipOptions(autoEnter: false);
      } else {
        _updatePipOptions(autoEnter: true);
      }
    });

    if (!widget.live) {
      _completedSubscription = _player!.stream.completed.listen((completed) {
        if (!mounted) return;
        if (completed && !_hasCompleted) {
          _hasCompleted = true;
          widget.onVideoCompleted?.call();
        }
      });
    }

    _durationSubscription = _player!.stream.duration.listen((duration) {
      if (!mounted) return;
      if (duration != Duration.zero) {
        if (_isLoadingVideo) {
          setState(() {
            _isLoadingVideo = false;
          });
        }
        widget.onReady?.call();
      }
    });

    _videoParamsSubscription = _player!.stream.videoParams.listen((params) {
      _handleVideoGeometryChanged(params: params);
    });
    _widthSubscription = _player!.stream.width.listen((w) {
      _handleVideoGeometryChanged(width: w, height: _player?.state.height);
    });
    _heightSubscription = _player!.stream.height.listen((h) {
      _handleVideoGeometryChanged(width: _player?.state.width, height: h);
    });
  }

  void _resetVideoGeometryState() {
    _videoAspectRatio = null;
    _manualFullscreenPortraitOverride = null;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        widget.onVideoAspectRatioChanged?.call(null);
      }
    });
  }

  double? _computeDisplayAspectRatio({
    VideoParams? params,
    int? width,
    int? height,
  }) {
    final p = params ?? _player?.state.videoParams;
    double? ratio;
    if (p?.dw != null && p?.dh != null && p!.dw! > 0 && p.dh! > 0) {
      ratio = p.dw! / p.dh!;
    } else if (p?.aspect != null && p!.aspect! > 0) {
      ratio = p.aspect!;
    } else if (p?.w != null && p?.h != null && p!.w! > 0 && p.h! > 0) {
      ratio = p.w! / p.h!;
    } else {
      final w = width ?? _player?.state.width;
      final h = height ?? _player?.state.height;
      if (w != null && h != null && w > 0 && h > 0) {
        ratio = w / h;
      }
    }
    if (ratio == null || ratio <= 0) return null;
    final rotate = p?.rotate;
    if (rotate != null && (rotate == 90 || rotate == 270)) {
      // 部分封装只上报原始宽高 + 旋转角度；仅在宽高比尚未翻转时反转
      if (ratio > 1.0) {
        ratio = 1.0 / ratio;
      }
    }
    return ratio;
  }

  String get _resolutionLabel {
    if (_videoWidth <= 0 || _videoHeight <= 0) return '';
    final String tag;
    if (_videoHeight >= 2100 || _videoWidth >= 3800) {
      tag = '4K';
    } else if (_videoHeight >= 1400 || _videoWidth >= 2500) {
      tag = '2K';
    } else if (_videoHeight >= 1000 || _videoWidth >= 1900) {
      tag = '1080P';
    } else if (_videoHeight >= 700 || _videoWidth >= 1200) {
      tag = '720P';
    } else {
      tag = '';
    }
    return tag.isNotEmpty
        ? '$tag · $_videoWidth×$_videoHeight'
        : '$_videoWidth×$_videoHeight';
  }

  void _handleVideoGeometryChanged({
    VideoParams? params,
    int? width,
    int? height,
  }) {
    if (!mounted || _playerDisposed) return;
    final p = params ?? _player?.state.videoParams;
    final nextW = (width ?? _player?.state.width ?? p?.w ?? 0).toInt();
    final nextH = (height ?? _player?.state.height ?? p?.h ?? 0).toInt();
    final sizeChanged =
        nextW > 0 && nextH > 0 && (nextW != _videoWidth || nextH != _videoHeight);
    final nextRatio = _computeDisplayAspectRatio(
      params: params,
      width: width,
      height: height,
    );
    if (nextRatio == null) {
      if (sizeChanged) {
        setState(() {
          _videoWidth = nextW;
          _videoHeight = nextH;
        });
      }
      return;
    }
    final prevRatio = _videoAspectRatio;
    if (prevRatio != null && (nextRatio - prevRatio).abs() < 0.02) {
      if (sizeChanged) {
        setState(() {
          _videoWidth = nextW;
          _videoHeight = nextH;
        });
      }
      return;
    }

    setState(() {
      _videoAspectRatio = nextRatio;
      if (nextW > 0 && nextH > 0) {
        _videoWidth = nextW;
        _videoHeight = nextH;
      }
    });
    widget.onVideoAspectRatioChanged?.call(nextRatio);
    _updatePipOptions(autoEnter: _player?.state.playing ?? false);

    // 若已在全屏但宽高比稍后才就绪且用户尚未手动锁定方向，自动重新校正全屏方向
    if (_isInFullscreen &&
        _manualFullscreenPortraitOverride == null &&
        (Platform.isAndroid || Platform.isIOS)) {
      final shouldPortrait = _shouldUsePortraitFullscreen(
        isTablet: _wasTabletBeforeFullscreen,
        deviceIsPortrait: _deviceWasPortraitBeforeFullscreen,
      );
      if (shouldPortrait != _isPortraitFullscreen) {
        unawaited(
          _applyFullscreenOrientation(
            portrait: shouldPortrait,
            isTablet: _wasTabletBeforeFullscreen,
          ),
        );
      }
    }
  }

  bool _shouldUsePortraitFullscreen({
    required bool isTablet,
    required bool deviceIsPortrait,
  }) {
    if (_manualFullscreenPortraitOverride != null) {
      return _manualFullscreenPortraitOverride!;
    }
    // 自动竖屏严格要求视频本身必须是竖屏
    if (!_isVerticalVideo) {
      return false;
    }
    if (!isTablet) {
      return true;
    }
    if (!DeviceUtils.isPC()) {
      return deviceIsPortrait;
    }
    return false;
  }

  Future<void> _applyFullscreenOrientation({
    required bool portrait,
    required bool isTablet,
  }) async {
    if (!Platform.isAndroid && !Platform.isIOS) return;
    _isPortraitFullscreen = portrait;
    try {
      await SystemChrome.setEnabledSystemUIMode(
        SystemUiMode.immersiveSticky,
        overlays: const [],
      );
      if (portrait) {
        await SystemChrome.setPreferredOrientations(
          isTablet
              ? const [
                  DeviceOrientation.portraitUp,
                  DeviceOrientation.portraitDown,
                ]
              : const [
                  DeviceOrientation.portraitUp,
                ],
        );
      } else {
        await SystemChrome.setPreferredOrientations(const [
          DeviceOrientation.landscapeLeft,
          DeviceOrientation.landscapeRight,
        ]);
      }
    } catch (e) {
      debugPrint('VideoPlayerWidget: apply fullscreen orientation failed: $e');
    }
  }

  Future<void> _handleEnterNativeFullscreen() async {
    if (!Platform.isAndroid && !Platform.isIOS) {
      await defaultEnterNativeFullscreen();
      return;
    }
    if (mounted) {
      final mq = MediaQuery.of(context);
      _wasTabletBeforeFullscreen = DeviceUtils.isTablet(context);
      _deviceWasPortraitBeforeFullscreen =
          mq.orientation == Orientation.portrait;
    }
    _isInFullscreen = true;
    final usePortrait = _shouldUsePortraitFullscreen(
      isTablet: _wasTabletBeforeFullscreen,
      deviceIsPortrait: _deviceWasPortraitBeforeFullscreen,
    );
    await _applyFullscreenOrientation(
      portrait: usePortrait,
      isTablet: _wasTabletBeforeFullscreen,
    );
  }

  Future<void> _handleExitNativeFullscreen() async {
    if (!Platform.isAndroid && !Platform.isIOS) {
      await defaultExitNativeFullscreen();
      return;
    }
    final isTablet = mounted
        ? DeviceUtils.isTablet(context)
        : _wasTabletBeforeFullscreen;
    _isInFullscreen = false;
    _manualFullscreenPortraitOverride = null;
    _isPortraitFullscreen = false;
    try {
      await SystemChrome.setEnabledSystemUIMode(
        SystemUiMode.manual,
        overlays: SystemUiOverlay.values,
      );
      if (isTablet) {
        await SystemChrome.setPreferredOrientations(const [
          DeviceOrientation.portraitUp,
          DeviceOrientation.portraitDown,
          DeviceOrientation.landscapeLeft,
          DeviceOrientation.landscapeRight,
        ]);
      } else {
        await SystemChrome.setPreferredOrientations(const [
          DeviceOrientation.portraitUp,
          DeviceOrientation.portraitDown,
        ]);
      }
    } catch (e) {
      debugPrint('VideoPlayerWidget: exit fullscreen orientation failed: $e');
    }
  }

  Future<String?> _handleToggleOrientation(VideoState videoState) async {
    if (!Platform.isAndroid && !Platform.isIOS) return null;
    final bool isTablet = DeviceUtils.isTablet(context);
    final bool currentlyPortrait =
        MediaQuery.of(context).orientation == Orientation.portrait;

    if (videoState.isFullscreen() || _isInFullscreen) {
      final bool nextPortrait = !currentlyPortrait;
      _manualFullscreenPortraitOverride = nextPortrait;
      await _applyFullscreenOrientation(
        portrait: nextPortrait,
        isTablet: isTablet,
      );
      return nextPortrait ? '已切换为竖屏' : '已切换为横屏';
    }

    if (isTablet && !DeviceUtils.isPC()) {
      final bool nextPortrait = !currentlyPortrait;
      if (nextPortrait) {
        await SystemChrome.setPreferredOrientations(const [
          DeviceOrientation.portraitUp,
          DeviceOrientation.portraitDown,
        ]);
      } else {
        await SystemChrome.setPreferredOrientations(const [
          DeviceOrientation.landscapeLeft,
          DeviceOrientation.landscapeRight,
        ]);
      }
      // 短暂锁定使旋转生效后，释放为平板全向自由旋转，避免后续锁死设备旋转
      Future.delayed(const Duration(milliseconds: 600), () {
        if (mounted && !_isInFullscreen && DeviceUtils.isTablet(context)) {
          SystemChrome.setPreferredOrientations(const [
            DeviceOrientation.portraitUp,
            DeviceOrientation.portraitDown,
            DeviceOrientation.landscapeLeft,
            DeviceOrientation.landscapeRight,
          ]);
        }
      });
      return nextPortrait ? '已切换为竖屏' : '已切换为横屏';
    }

    // 手机非全屏下点击旋转画面：按另一方向直接进入全屏
    final bool nextPortrait = !_isVerticalVideo;
    _manualFullscreenPortraitOverride = nextPortrait;
    videoState.enterFullscreen();
    return nextPortrait ? '已切换为竖屏全屏' : '已切换为横屏全屏';
  }

  Future<void> _updateDataSource(
    String url, {
    Duration? startAt,
    Map<String, String>? headers,
  }) async {
    if (_playerDisposed) {
      return;
    }
    _currentUrl = url;
    if (headers != null) {
      _currentHeaders = headers;
    }

    if (_player == null) {
      await _initializePlayer();
      return;
    }

    _resetVideoGeometryState();
    setState(() {
      _isLoadingVideo = true;
    });

    try {
      final currentSpeed = _player!.state.rate;
      await _player!.open(
        Media(
          url,
          start: startAt,
          httpHeaders: _currentHeaders ?? const <String, String>{},
        ),
        play: true,
      );
      _playbackSpeed.value = currentSpeed;
      await _player!.setRate(currentSpeed);
      if (mounted) {
        setState(() {
          _hasCompleted = false;
          // _isLoadingVideo = false;
        });
      }
      // widget.onReady?.call();
    } catch (error) {
      debugPrint('VideoPlayerWidget: error while changing source $error');
      widget.onPlaybackError?.call('UPDATE_SOURCE_FAILED', error.toString());
      if (mounted) {
        setState(() {
          _isLoadingVideo = false;
        });
      }
    }
  }

  void _addProgressListener(VoidCallback listener) {
    if (!_progressListeners.contains(listener)) {
      _progressListeners.add(listener);
    }
  }

  void _removeProgressListener(VoidCallback listener) {
    _progressListeners.remove(listener);
  }

  Future<void> _setPlaybackSpeed(double speed) async {
    _playbackSpeed.value = speed;
    await _player?.setRate(speed);
  }

  void _exitWebFullscreen() {
    _exitWebFullscreenCallback?.call();
  }

  void _updatePipOptions({required bool autoEnter}) {
    if (!Platform.isAndroid && !Platform.isIOS) {
      return;
    }
    final bool vertical = _isVerticalVideo;
    _pip.setup(PipOptions(
      autoEnterEnabled: autoEnter,
      aspectRatioX: vertical ? 9 : 16,
      aspectRatioY: vertical ? 16 : 9,
      preferredContentWidth: vertical ? 270 : 480,
      preferredContentHeight: vertical ? 480 : 270,
      controlStyle: 2,
    ));
  }

  void _setupPip() {
    _updatePipOptions(autoEnter: true);
  }

  void _registerPipObserver() {
    if (!Platform.isAndroid && !Platform.isIOS) {
      return;
    }
    _pip.registerStateChangedObserver(PipStateChangedObserver(
      onPipStateChanged: (state, error) {
        if (!mounted) return;
        switch (state) {
          case PipState.pipStateStarted:
            debugPrint('PiP started successfully');
            if (mounted) {
              setState(() => _isPipMode = true);
              widget.onPipModeChanged?.call(true);
            }
            break;
          case PipState.pipStateStopped:
            debugPrint('PiP stopped');
            if (mounted) {
              setState(() {
                _isPipMode = false;
              });
              widget.onPipModeChanged?.call(false);
            }
            break;
          case PipState.pipStateFailed:
            debugPrint('PiP failed: $error');
            if (mounted) {
              setState(() => _isPipMode = false);
              widget.onPipModeChanged?.call(false);
            }
            break;
        }
      },
    ));
  }

  Future<void> _enterPipMode() async {
    debugPrint('_enterPipMode');
    try {
      var support = await _pip.isSupported();
      if (!support) {
        debugPrint('Device does not support PiP!');
        return;
      }
      await _player?.play();
      await _pip.start();
    } catch (e) {
      debugPrint('Failed to enter PiP mode: $e');
      _setupPip();
    }
  }

  Future<void> _externalDispose() async {
    if (!mounted || _playerDisposed) {
      return;
    }
    await _disposePlayer();
  }

  Future<void> _disposePlayer() async {
    if (_playerDisposed) {
      return;
    }
    _playerDisposed = true;
    _positionSubscription?.cancel();
    _playingSubscription?.cancel();
    _completedSubscription?.cancel();
    _durationSubscription?.cancel();
    _videoParamsSubscription?.cancel();
    _widthSubscription?.cancel();
    _heightSubscription?.cancel();
    _errorSubscription?.cancel();
    _progressListeners.clear();
    await _player?.dispose();
    _player = null;
    _videoController = null;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    super.didChangeAppLifecycleState(state);
    if (_player == null) {
      return;
    }
    switch (state) {
      case AppLifecycleState.paused:
      case AppLifecycleState.inactive:
      case AppLifecycleState.hidden:
        break;
      case AppLifecycleState.resumed:
        break;
      case AppLifecycleState.detached:
        break;
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    if (Platform.isAndroid || Platform.isIOS) {
      _pip.unregisterStateChangedObserver();
      _pip.dispose();
    }
    _disposePlayer();
    _playbackSpeed.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      color: Colors.black,
      child: _isInitialized && _videoController != null
          ? Stack(
              fit: StackFit.expand,
              children: [
                Video(
              controller: _videoController!,
              fit: _boxFit,
              onEnterFullscreen: _handleEnterNativeFullscreen,
              onExitFullscreen: _handleExitNativeFullscreen,
              controls: (state) {
                return widget.surface == VideoPlayerSurface.desktop
                    ? PCPlayerControls(
                        state: state,
                        player: _player!,
                        onBackPressed: widget.onBackPressed,
                        onNextEpisode: widget.onNextEpisode,
                        onPause: widget.onPause,
                        videoUrl: _currentUrl ?? '',
                        isLastEpisode: widget.isLastEpisode,
                        isLoadingVideo: _isLoadingVideo,
                        onCastStarted: widget.onCastStarted,
                        videoTitle: widget.videoTitle,
                        currentEpisodeIndex: widget.currentEpisodeIndex,
                        totalEpisodes: widget.totalEpisodes,
                        sourceName: widget.sourceName,
                        onWebFullscreenChanged: widget.onWebFullscreenChanged,
                        onExitWebFullscreenCallbackReady: (callback) {
                          _exitWebFullscreenCallback = callback;
                        },
                        onExitFullScreen: widget.onExitFullScreen,
                        live: widget.live,
                        playbackSpeedListenable: _playbackSpeed,
                        onSetSpeed: _setPlaybackSpeed,
                        aspectMode: _aspectMode,
                        onCycleAspectMode: () => _setAspectMode(_cycleAspectMode()),
                      )
                    : MobilePlayerControls(
                        player: _player!,
                        state: state,
                        onControlsVisibilityChanged: (_) {},
                        onBackPressed: widget.onBackPressed,
                        onFullscreenChange: (_) {},
                        onNextEpisode: widget.onNextEpisode,
                        onPreviousEpisode: widget.onPreviousEpisode,
                        onPause: widget.onPause,
                        videoUrl: _currentUrl ?? '',
                        isFirstEpisode: widget.isFirstEpisode,
                        isLastEpisode: widget.isLastEpisode,
                        isLoadingVideo: _isLoadingVideo,
                        onCastStarted: widget.onCastStarted,
                        videoTitle: widget.videoTitle,
                        currentEpisodeIndex: widget.currentEpisodeIndex,
                        totalEpisodes: widget.totalEpisodes,
                        sourceName: widget.sourceName,
                        onExitFullScreen: widget.onExitFullScreen,
                        live: widget.live,
                        playbackSpeedListenable: _playbackSpeed,
                        onSetSpeed: _setPlaybackSpeed,
                        onEnterPipMode: _enterPipMode,
                        isPipMode: _isPipMode,
                        onToggleOrientation: () =>
                            _handleToggleOrientation(state),
                        isVerticalVideo: _isVerticalVideo,
                        isPortraitFullscreen: _isPortraitFullscreen,
                        aspectMode: _aspectMode,
                        onCycleAspectMode: () => _setAspectMode(_cycleAspectMode()),
                      );
              },
                ),
                if (_resolutionLabel.isNotEmpty)
                  Positioned(
                    top: 10,
                    left: 10,
                    child: IgnorePointer(
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 8, vertical: 3),
                        decoration: BoxDecoration(
                          color: Colors.black.withValues(alpha: 0.55),
                          borderRadius: BorderRadius.circular(999),
                          border: Border.all(
                            color: Colors.white.withValues(alpha: 0.2),
                          ),
                        ),
                        child: Text(
                          _resolutionLabel,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 11,
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                      ),
                    ),
                  ),
              ],
            )
          : const Center(
              child: CircularProgressIndicator(
                color: Colors.white,
              ),
            ),
    );
  }
}
