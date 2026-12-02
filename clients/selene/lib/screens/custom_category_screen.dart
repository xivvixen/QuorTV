import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../models/douban_movie.dart';
import '../models/video_info.dart';
import '../services/douban_service.dart';
import '../services/theme_service.dart';
import '../utils/font_utils.dart';
import '../widgets/capsule_tab_switcher.dart';
import '../widgets/custom_refresh_indicator.dart';
import '../widgets/douban_movies_grid.dart';
import '../widgets/pulsing_dots_indicator.dart';
import '../widgets/video_menu_bottom_sheet.dart';
import 'player_screen.dart';

class CustomCategoryItem {
  final String name;
  final String type; // movie | tv
  final String query;

  const CustomCategoryItem({
    required this.name,
    required this.type,
    required this.query,
  });

  factory CustomCategoryItem.fromJson(Map<String, dynamic> json) {
    final q = (json['query'] ?? '').toString();
    final n = (json['name'] ?? q).toString();
    final t = (json['type'] ?? 'movie').toString();
    return CustomCategoryItem(
      name: n.isNotEmpty ? n : q,
      type: t == 'tv' ? 'tv' : 'movie',
      query: q,
    );
  }
}

class CustomCategoryScreen extends StatefulWidget {
  final List<CustomCategoryItem> categories;

  const CustomCategoryScreen({
    super.key,
    required this.categories,
  });

  @override
  State<CustomCategoryScreen> createState() => _CustomCategoryScreenState();
}

class _CustomCategoryScreenState extends State<CustomCategoryScreen> {
  int _selectedIdx = 0;
  final List<DoubanMovie> _items = [];
  int _page = 0;
  bool _isLoading = false;
  bool _isLoadingMore = false;
  bool _hasMore = true;
  String? _errorMessage;
  final ScrollController _scrollController = ScrollController();

  @override
  void initState() {
    super.initState();
    _scrollController.addListener(_onScroll);
    if (widget.categories.isNotEmpty) {
      _loadData(reset: true);
    }
  }

  @override
  void dispose() {
    _scrollController.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (_scrollController.position.pixels >=
            _scrollController.position.maxScrollExtent - 200 &&
        !_isLoading &&
        !_isLoadingMore &&
        _hasMore) {
      _loadMore();
    }
  }

  Future<void> _loadData({bool reset = false}) async {
    if (widget.categories.isEmpty) return;
    if (reset) {
      setState(() {
        _page = 0;
        _hasMore = true;
        _isLoading = true;
        _errorMessage = null;
      });
    }
    final cat = widget.categories[_selectedIdx.clamp(0, widget.categories.length - 1)];
    final res = await DoubanService.getDoubanList(
      context,
      type: cat.type,
      tag: cat.query,
      pageSize: 25,
      pageStart: 0,
    );
    if (!mounted) return;
    setState(() {
      _isLoading = false;
      if (res.success && res.data != null) {
        _items
          ..clear()
          ..addAll(res.data!);
        _hasMore = res.data!.length >= 25;
      } else {
        _errorMessage = res.message ?? '加载失败';
      }
    });
  }

  Future<void> _loadMore() async {
    if (_isLoadingMore || !_hasMore || widget.categories.isEmpty) return;
    setState(() => _isLoadingMore = true);
    final nextPage = _page + 1;
    final cat = widget.categories[_selectedIdx.clamp(0, widget.categories.length - 1)];
    final res = await DoubanService.getDoubanList(
      context,
      type: cat.type,
      tag: cat.query,
      pageSize: 25,
      pageStart: nextPage * 25,
    );
    if (!mounted) return;
    setState(() {
      _isLoadingMore = false;
      if (res.success && res.data != null) {
        _page = nextPage;
        _items.addAll(res.data!);
        _hasMore = res.data!.length >= 25;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final themeService = Provider.of<ThemeService>(context);
    if (widget.categories.isEmpty) {
      return const Center(child: Text('暂无自定义分类'));
    }

    final tabLabels = <String>[];
    for (int i = 0; i < widget.categories.length; i++) {
      final base = widget.categories[i].name;
      tabLabels.add(tabLabels.contains(base) ? '$base (${i + 1})' : base);
    }
    final safeIdx = _selectedIdx.clamp(0, widget.categories.length - 1);
    final selectedLabel = tabLabels[safeIdx];

    return StyledRefreshIndicator(
      onRefresh: () => _loadData(reset: true),
      refreshText: '刷新中...',
      primaryColor: const Color(0xFF27AE60),
      child: CustomScrollView(
        controller: _scrollController,
        slivers: [
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '自定义分类',
                    style: FontUtils.poppins(
                      fontSize: 22,
                      fontWeight: FontWeight.w700,
                      color: themeService.isDarkMode
                          ? Colors.white
                          : const Color(0xFF2C3E50),
                    ),
                  ),
                  const SizedBox(height: 10),
                  CapsuleTabSwitcher(
                    tabs: tabLabels,
                    selectedTab: selectedLabel,
                    onTabChanged: (val) {
                      final idx = tabLabels.indexOf(val);
                      if (idx < 0 || idx == _selectedIdx) return;
                      setState(() => _selectedIdx = idx);
                      _loadData(reset: true);
                    },
                  ),
                ],
              ),
            ),
          ),
          if (_isLoading)
            const SliverFillRemaining(
              child: Center(child: PulsingDotsIndicator()),
            )
          else if (_errorMessage != null)
            SliverFillRemaining(
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(_errorMessage!),
                    const SizedBox(height: 10),
                    ElevatedButton(
                      onPressed: () => _loadData(reset: true),
                      child: const Text('重试'),
                    ),
                  ],
                ),
              ),
            )
          else
            SliverToBoxAdapter(
              child: DoubanMoviesGrid(
                movies: _items,
                isLoading: false,
                errorMessage: null,
                contentType: widget.categories[safeIdx].type,
                onVideoTap: (videoInfo) {
                  Navigator.push(
                    context,
                    MaterialPageRoute(
                      builder: (_) => PlayerScreen(
                        title: videoInfo.title,
                        year: videoInfo.year,
                      ),
                    ),
                  );
                },
                onGlobalMenuAction: (VideoInfo videoInfo, VideoMenuAction action) {
                  if (action == VideoMenuAction.play) {
                    Navigator.push(
                      context,
                      MaterialPageRoute(
                        builder: (_) => PlayerScreen(
                          title: videoInfo.title,
                          year: videoInfo.year,
                        ),
                      ),
                    );
                  }
                },
              ),
            ),
          if (_isLoadingMore)
            const SliverToBoxAdapter(
              child: Padding(
                padding: EdgeInsets.all(16),
                child: Center(child: PulsingDotsIndicator()),
              ),
            ),
        ],
      ),
    );
  }
}
