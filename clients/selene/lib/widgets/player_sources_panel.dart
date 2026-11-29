import 'package:flutter/material.dart';
import 'package:cached_network_image/cached_network_image.dart';
import '../models/search_result.dart';
import '../utils/device_utils.dart';
import '../utils/image_url.dart';

class SourceSpeed {
  String quality = '';
  String loadSpeed = '';
  String pingTime = '';
  int episodesCount = 0;
  bool isProbing = false;

  SourceSpeed({
    required this.quality,
    required this.loadSpeed,
    required this.pingTime,
    this.episodesCount = 0,
    this.isProbing = false,
  });
}

class PlayerSourcesPanel extends StatefulWidget {
  final ThemeData theme;
  final List<SearchResult> sources;
  final String currentSource;
  final String currentId;
  final Map<String, SourceSpeed> sourcesSpeed;
  final Function(SearchResult) onSourceTap;
  final Future<void> Function() onRefresh;
  final String videoCover;
  final String videoTitle;
  final Listenable? sourcesListenable;
  final List<SearchResult> Function()? sourcesGetter;
  final Map<String, SourceSpeed> Function()? speedGetter;

  const PlayerSourcesPanel({
    super.key,
    required this.theme,
    required this.sources,
    required this.currentSource,
    required this.currentId,
    required this.sourcesSpeed,
    required this.onSourceTap,
    required this.onRefresh,
    required this.videoCover,
    required this.videoTitle,
    this.sourcesListenable,
    this.sourcesGetter,
    this.speedGetter,
  });

  @override
  State<PlayerSourcesPanel> createState() => _PlayerSourcesPanelState();
}

class _PlayerSourcesPanelState extends State<PlayerSourcesPanel>
    with SingleTickerProviderStateMixin {
  late AnimationController _rotationController;
  bool _isRefreshing = false;
  late ScrollController _scrollController;

  @override
  void initState() {
    super.initState();
    _rotationController = AnimationController(
      duration: const Duration(milliseconds: 1000),
      vsync: this,
    );
    _scrollController = ScrollController();

    // 延迟滚动到当前源
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _scrollToCurrentSource();
    });
  }

  @override
  void dispose() {
    _rotationController.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  void _startRefreshAnimation() {
    _rotationController.repeat();
  }

  void _stopRefreshAnimation() {
    _rotationController.stop();
    _rotationController.reset();
  }

  void _scrollToCurrentSource() {
    if (!_scrollController.hasClients) return;

    // 找到当前源在列表中的索引
    final currentIndex = widget.sources.indexWhere((source) =>
        source.source == widget.currentSource && source.id == widget.currentId);

    if (currentIndex == -1) return;

    // 计算每个项目的高度（包括间距）
    const itemHeight = 100.0; // 每个卡片的高度
    const itemSpacing = 12.0; // 卡片间距
    const totalItemHeight = itemHeight + itemSpacing;

    // 计算目标位置
    final targetOffset = currentIndex * totalItemHeight;

    // 滚动到目标位置
    _scrollController.animateTo(
      targetOffset,
      duration: const Duration(milliseconds: 300),
      curve: Curves.easeInOut,
    );
  }

  Future<void> _handleRefresh() async {
    if (_isRefreshing) return;

    setState(() {
      _isRefreshing = true;
    });
    _startRefreshAnimation();

    try {
      await widget.onRefresh();
    } finally {
      if (!mounted) return;
      setState(() {
        _isRefreshing = false;
      });
      _stopRefreshAnimation();
    }
  }

  @override
  Widget build(BuildContext context) {
    final listenable = widget.sourcesListenable;
    if (listenable != null) {
      return AnimatedBuilder(
        animation: listenable,
        builder: (context, _) => _buildBody(context),
      );
    }
    return _buildBody(context);
  }

  Widget _buildBody(BuildContext context) {
    final isDarkMode = widget.theme.brightness == Brightness.dark;
    final liveSources = widget.sourcesGetter?.call() ?? widget.sources;
    final liveSpeeds = widget.speedGetter?.call() ?? widget.sourcesSpeed;

    return Container(
      decoration: BoxDecoration(
        color: isDarkMode ? const Color(0xFF1c1c1e) : Colors.white,
      ),
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  '换源 (${liveSources.length})',
                  style: widget.theme.textTheme.titleLarge?.copyWith(
                    fontWeight: FontWeight.bold,
                  ),
                ),
                Row(
                  children: [
                    MouseRegion(
                      cursor: (!_isRefreshing)
                          ? SystemMouseCursors.click
                          : MouseCursor.defer,
                      child: IconButton(
                        icon: RotationTransition(
                          turns: _rotationController,
                          child: Icon(
                            Icons.refresh,
                            color: _isRefreshing
                                ? Colors.green
                                : (isDarkMode
                                    ? Colors.grey[400]
                                    : Colors.grey[600]),
                          ),
                        ),
                        onPressed: _isRefreshing ? null : _handleRefresh,
                      ),
                    ),
                    IconButton(
                      icon: const Icon(Icons.close),
                      onPressed: () => Navigator.pop(context),
                    ),
                  ],
                ),
              ],
            ),
          ),
          Expanded(
            child: ListView.builder(
              controller: _scrollController,
              padding: const EdgeInsets.all(16),
              itemCount: liveSources.length,
              itemBuilder: (context, index) {
                final source = liveSources[index];
                final isCurrent = source.source == widget.currentSource &&
                    source.id == widget.currentId;
                final speedInfo =
                    liveSpeeds['${source.source}_${source.id}'];

                return _SourcePanelItemWithHover(
                  isCurrent: isCurrent,
                  isDarkMode: isDarkMode,
                  source: source,
                  fallbackCover: widget.videoCover,
                  speedInfo: speedInfo,
                  theme: widget.theme,
                  onTap: isCurrent ? null : () => widget.onSourceTap(source),
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

/// 带 hover 效果的换源面板项（PC 端专用）
class _SourcePanelItemWithHover extends StatefulWidget {
  final bool isCurrent;
  final bool isDarkMode;
  final SearchResult source;
  final String fallbackCover;
  final SourceSpeed? speedInfo;
  final ThemeData theme;
  final VoidCallback? onTap;

  const _SourcePanelItemWithHover({
    required this.isCurrent,
    required this.isDarkMode,
    required this.source,
    this.fallbackCover = '',
    this.speedInfo,
    required this.theme,
    this.onTap,
  });

  @override
  State<_SourcePanelItemWithHover> createState() =>
      _SourcePanelItemWithHoverState();
}

class _SourcePanelItemWithHoverState extends State<_SourcePanelItemWithHover> {
  bool _isHovering = false;

  @override
  Widget build(BuildContext context) {
    final rawPoster = widget.source.poster.isNotEmpty
        ? widget.source.poster
        : widget.fallbackCover;
    final probedEps = widget.speedInfo?.episodesCount ?? 0;
    final epCount = widget.source.episodes.length > probedEps
        ? widget.source.episodes.length
        : probedEps;
    final bool hasSpeed = widget.speedInfo != null;
    final bool loadTimeout = widget.speedInfo?.loadSpeed.toLowerCase().contains('超时') ?? false;
    final bool pingTimeout = widget.speedInfo?.pingTime.toLowerCase().contains('超时') ?? false;

    return MouseRegion(
      cursor: (DeviceUtils.isPC() && !widget.isCurrent)
          ? SystemMouseCursors.click
          : MouseCursor.defer,
      onEnter: (_) {
        if (DeviceUtils.isPC() && !widget.isCurrent) {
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
          margin: const EdgeInsets.only(bottom: 12),
          decoration: BoxDecoration(
            color: widget.isCurrent
                ? (widget.isDarkMode ? Colors.grey[850] : Colors.grey[200])
                : (_isHovering && DeviceUtils.isPC()
                    ? (widget.isDarkMode
                        ? const Color(0xFF1A3D2E) // 深色模式下的浅绿色
                        : const Color(0xFFE8F5E9)) // 浅色模式下的浅绿色
                    : (widget.isDarkMode
                        ? Colors.grey[850]
                        : Colors.grey[200])),
            borderRadius: BorderRadius.circular(12),
            border: widget.isCurrent
                ? Border.all(color: Colors.green, width: 2)
                : null,
          ),
          child: Padding(
            padding: const EdgeInsets.all(8.0),
            child: SizedBox(
              height: 100,
              child: Stack(
                children: [
                  Row(
                    children: [
                      // Left side: Cover（统一通过 getImageUrl 解析地址 + Cookie 头 + 标题兜底）
                      ClipRRect(
                        borderRadius: BorderRadius.circular(8),
                        child: AspectRatio(
                          aspectRatio: 2 / 3,
                          child: FutureBuilder<String>(
                            future: getImageUrl(
                              rawPoster,
                              widget.source.source,
                              title: widget.source.title,
                            ),
                            builder: (context, snapshot) {
                              final imageUrl = snapshot.data ??
                                  resolveImageUrlSync(
                                    rawPoster,
                                    widget.source.source,
                                    title: widget.source.title,
                                  );
                              final headers = getImageRequestHeaders(
                                  imageUrl, widget.source.source);
                              if (imageUrl.isEmpty) {
                                return Container(
                                  color: widget.isDarkMode
                                      ? const Color(0xFF333333)
                                      : Colors.grey[300],
                                  child: Icon(
                                    Icons.movie,
                                    color: widget.isDarkMode
                                        ? const Color(0xFF666666)
                                        : Colors.grey,
                                    size: 40,
                                  ),
                                );
                              }
                              return CachedNetworkImage(
                                imageUrl: imageUrl,
                                cacheKey: imageUrl,
                                httpHeaders: headers,
                                fit: BoxFit.cover,
                                placeholder: (context, url) => Container(
                                  decoration: BoxDecoration(
                                    color: widget.isDarkMode
                                        ? const Color(0xFF333333)
                                        : Colors.grey[300],
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                ),
                                errorWidget: (context, url, error) => Container(
                                  decoration: BoxDecoration(
                                    color: widget.isDarkMode
                                        ? const Color(0xFF333333)
                                        : Colors.grey[300],
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                  child: Icon(
                                    Icons.movie,
                                    color: widget.isDarkMode
                                        ? const Color(0xFF666666)
                                        : Colors.grey,
                                    size: 40,
                                  ),
                                ),
                                fadeInDuration: const Duration(milliseconds: 200),
                                fadeOutDuration: const Duration(milliseconds: 100),
                              );
                            },
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      // Right side: Info
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            // Title
                            Padding(
                              padding: const EdgeInsets.only(right: 48),
                              child: Text(
                                widget.source.title,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: widget.theme.textTheme.bodyLarge?.copyWith(
                                  fontWeight: FontWeight.bold,
                                ),
                              ),
                            ),
                            const SizedBox(height: 6),
                            // Source Name
                            Container(
                              padding: const EdgeInsets.symmetric(
                                  horizontal: 6, vertical: 3),
                              decoration: BoxDecoration(
                                border: Border.all(
                                    color: widget.isDarkMode
                                        ? Colors.grey[600]!
                                        : Colors.grey[400]!),
                                borderRadius: BorderRadius.circular(4),
                              ),
                              child: Text(
                                widget.source.sourceName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: widget.theme.textTheme.bodyMedium,
                              ),
                            ),
                            const Spacer(),
                            // Bottom row
                            Row(
                              children: [
                                if (hasSpeed && !widget.speedInfo!.isProbing) ...[
                                  if (widget.speedInfo!.loadSpeed.isNotEmpty &&
                                      !loadTimeout &&
                                      widget.speedInfo!.loadSpeed != '未知')
                                    Text(
                                      widget.speedInfo!.loadSpeed,
                                      style: widget.theme.textTheme.bodyMedium
                                          ?.copyWith(color: Colors.green),
                                    ),
                                  if (widget.speedInfo!.loadSpeed.isNotEmpty &&
                                      !loadTimeout &&
                                      widget.speedInfo!.loadSpeed != '未知' &&
                                      widget.speedInfo!.pingTime.isNotEmpty &&
                                      !pingTimeout)
                                    const SizedBox(width: 8),
                                  if (widget.speedInfo!.pingTime.isNotEmpty &&
                                      !pingTimeout)
                                    Text(
                                      widget.speedInfo!.pingTime,
                                      style: widget.theme.textTheme.bodyMedium
                                          ?.copyWith(color: Colors.orange),
                                    ),
                                  if ((loadTimeout || widget.speedInfo!.loadSpeed == '未知') &&
                                      pingTimeout)
                                    Text(
                                      '超时/不可用',
                                      style: widget.theme.textTheme.bodySmall
                                          ?.copyWith(color: Colors.redAccent),
                                    ),
                                ] else
                                  Text(
                                    '测速中...',
                                    style: widget.theme.textTheme.bodySmall?.copyWith(
                                      color: widget.isDarkMode
                                          ? Colors.grey[500]
                                          : Colors.grey[500],
                                    ),
                                  ),
                                const Spacer(),
                                if (epCount > 1)
                                  Text(
                                    '$epCount 集',
                                    style: widget.theme.textTheme.bodyMedium,
                                  ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                  // Resolution tag in top right
                  if (widget.speedInfo != null &&
                      widget.speedInfo!.quality.isNotEmpty &&
                      widget.speedInfo!.quality.toLowerCase() != '未知')
                    Positioned(
                      top: 0,
                      right: 0,
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 5, vertical: 2),
                        decoration: BoxDecoration(
                          color: Colors.green.withValues(alpha: 0.14),
                          borderRadius: BorderRadius.circular(4),
                        ),
                        child: Text(
                          widget.speedInfo!.quality,
                          style: widget.theme.textTheme.bodySmall?.copyWith(
                            color: Colors.green,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
