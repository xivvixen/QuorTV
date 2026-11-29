import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import '../services/theme_service.dart';
import '../utils/device_utils.dart';
import '../utils/font_utils.dart';
import 'tv_focusable.dart';

class TopTabSwitcher extends StatefulWidget {
  final String selectedTab;
  final Function(String) onTabChanged;

  const TopTabSwitcher({
    super.key,
    required this.selectedTab,
    required this.onTabChanged,
  });

  @override
  State<TopTabSwitcher> createState() => _TopTabSwitcherState();
}

class _TopTabSwitcherState extends State<TopTabSwitcher>
    with TickerProviderStateMixin {
  late AnimationController _animationController;
  late Animation<double> _animation;

  // 用于跟踪鼠标悬停状态
  bool _isHoveringHome = false;
  bool _isHoveringHistory = false;
  bool _isHoveringFavorites = false;
  bool _isHoveringDownloads = false;

  @override
  void initState() {
    super.initState();
    _animationController = AnimationController(
      duration: const Duration(milliseconds: 300),
      vsync: this,
    );

    _animation = Tween<double>(
      begin: 0.0,
      end: 1.0,
    ).animate(CurvedAnimation(
      parent: _animationController,
      curve: Curves.easeInOut,
    ));

    // 根据初始选中状态设置动画
    _animationController.value = _tabValue(widget.selectedTab);
  }

  @override
  void didUpdateWidget(TopTabSwitcher oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.selectedTab != widget.selectedTab) {
      _animateToTab(widget.selectedTab);
    }
  }

  void _animateToTab(String tab) {
    // 防止动画进行中的重复调用
    if (_animationController.isAnimating) {
      return;
    }

    _animationController.animateTo(_tabValue(tab));
  }

  static double _tabValue(String tab) {
    switch (tab) {
      case '首页':
        return 0.0;
      case '播放历史':
        return 1 / 3;
      case '收藏夹':
        return 2 / 3;
      default:
        return 1.0;
    }
  }

  @override
  void dispose() {
    _animationController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Consumer<ThemeService>(
      builder: (context, themeService, child) {
        return Center(
          child: Container(
            margin: const EdgeInsets.only(top: 20, bottom: 8),
            width: 320, // 容纳四个选项
            height: 32,
            decoration: BoxDecoration(
              color: themeService.isDarkMode
                  ? const Color(0xFF333333)
                  : const Color(0xFFe0e0e0),
              borderRadius: BorderRadius.circular(16),
            ),
            child: Stack(
              children: [
                // 动画背景胶囊
                AnimatedBuilder(
                  animation: _animation,
                  builder: (context, child) {
                    // 计算背景位置：0 = 首页(0), 0.5 = 播放历史(80), 1.0 = 收藏夹(160)
                    final double leftPosition = _animation.value * 240;
                    return Positioned(
                      left: leftPosition,
                      top: 0,
                      child: Container(
                        width: 80,
                        height: 32,
                        decoration: BoxDecoration(
                          color: themeService.isDarkMode
                              ? const Color(0xFF1e1e1e)
                              : Colors.white,
                          borderRadius: BorderRadius.circular(16),
                          boxShadow: [
                            BoxShadow(
                              color: themeService.isDarkMode
                                  ? Colors.black.withValues(alpha: 0.3)
                                  : Colors.black.withValues(alpha: 0.1),
                              blurRadius: 3,
                              offset: const Offset(0, 1),
                            ),
                          ],
                        ),
                      ),
                    );
                  },
                ),
                // 标签按钮
                Row(
                  children: [
                    // 首页按钮
                    Expanded(
                      child: _buildTabButton(
                          '首页', widget.selectedTab == '首页', 0, themeService),
                    ),
                    // 播放历史按钮
                    Expanded(
                      child: _buildTabButton('播放历史',
                          widget.selectedTab == '播放历史', 1, themeService),
                    ),
                    // 收藏夹按钮
                    Expanded(
                      child: _buildTabButton(
                          '收藏夹', widget.selectedTab == '收藏夹', 2, themeService),
                    ),
                    // 离线下载按钮
                    Expanded(
                      child: _buildTabButton(
                          '离线下载', widget.selectedTab == '离线下载', 3, themeService),
                    ),
                  ],
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  /// 构建标签按钮
  Widget _buildTabButton(
      String label, bool isSelected, int index, ThemeService themeService) {
    final bool isPC = DeviceUtils.isPC();
    final bool isHovering = label == '首页'
        ? _isHoveringHome
        : label == '播放历史'
            ? _isHoveringHistory
            : label == '收藏夹'
                ? _isHoveringFavorites
                : _isHoveringDownloads;

    return SizedBox(
      height: 32,
      child: TvFocusable(
        borderRadius: BorderRadius.circular(16),
        focusScale: 1.05,
        onPressed: () {
          // 防止动画进行中的重复点击
          if (!_animationController.isAnimating) {
            widget.onTabChanged(label);
          }
        },
        builder: (context, isFocused) => AnimatedBuilder(
          animation: _animation,
          builder: (context, child) {
            // 计算当前按钮的文字颜色
            final double tabPos = _tabValue(label);
            final double progress =
                (1.0 - ((_animation.value - tabPos) * 3).abs()).clamp(0.0, 1.0);
            final Color textColor = Color.lerp(
              themeService.isDarkMode
                  ? const Color(0xFFb0b0b0)
                  : const Color(0xFF7f8c8d),
              themeService.isDarkMode
                  ? const Color(0xFFffffff)
                  : const Color(0xFF2c3e50),
              progress,
            )!;
            final FontWeight fontWeight =
                progress > 0.5 ? FontWeight.w600 : FontWeight.w400;

            final Color shownColor = (isFocused || (isPC && isHovering))
                ? const Color(0xFF27AE60)
                : textColor;

            return Center(
              child: Text(
                label,
                style: FontUtils.poppins(
                  fontSize: 11,
                  fontWeight: fontWeight,
                  color: shownColor,
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}
