import 'dart:async';
import 'package:flutter/material.dart';
import '../services/api_service.dart';
import '../services/cache_telemetry.dart';
import '../services/device_env_service.dart';
import '../services/user_data_service.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:provider/provider.dart';
import '../services/theme_service.dart';
import '../utils/device_utils.dart';
import '../utils/dpad_utils.dart';
import '../utils/font_utils.dart';
import 'user_menu.dart';
import 'tv_focusable.dart';
import 'dart:io' show Platform;
import 'windows_title_bar.dart';

class MainLayout extends StatefulWidget {
  final Widget content;
  final int currentBottomNavIndex;
  final Function(int) onBottomNavChanged;
  final String selectedTopTab;
  final Function(String) onTopTabChanged;
  final bool isSearchMode;
  final Function(bool)? onSearchModeChanged;
  final VoidCallback? onHomeTap;
  final TextEditingController? searchController;
  final FocusNode? searchFocusNode;
  final String? searchQuery;
  final Function(String)? onSearchQueryChanged;
  final Function(String)? onSearchSubmitted;
  final VoidCallback? onClearSearch;

  const MainLayout({
    super.key,
    required this.content,
    required this.currentBottomNavIndex,
    required this.onBottomNavChanged,
    required this.selectedTopTab,
    required this.onTopTabChanged,
    this.isSearchMode = false,
    this.onSearchModeChanged,
    this.onHomeTap,
    this.searchController,
    this.searchFocusNode,
    this.searchQuery,
    this.onSearchQueryChanged,
    this.onSearchSubmitted,
    this.onClearSearch,
  });

  @override
  State<MainLayout> createState() => _MainLayoutState();
}

class _MainLayoutState extends State<MainLayout> {
  Timer? _offlineProbe;
  final FocusScopeNode _bottomNavFocusScope = FocusScopeNode();

  @override
  void initState() {
    super.initState();
    _startOfflineRecoveryProbe();
  }

  @override
  void dispose() {
    _offlineProbe?.cancel();
    _bottomNavFocusScope.dispose();
    super.dispose();
  }

  /// 离线模式恢复探测：联网后自动重新登录并解除离线横幅
  void _startOfflineRecoveryProbe() {
    _offlineProbe?.cancel();
    _offlineProbe = Timer.periodic(const Duration(seconds: 20), (_) async {
      if (!UserDataService.enterOfflineMode) return;
      final net = await DeviceEnvService.instance.getNetworkKind();
      if (net == NetworkKind.none) return;
      final res = await ApiService.autoLogin();
      if (res.success) {
        UserDataService.setOfflineMode(false);
        CacheTelemetry.instance.record('OFFLINE_MODE_RECOVERED', payload: {
          'via': 'autoLogin',
          'network': net.name,
        });
        if (mounted) {
          setState(() {});
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
                content: Text('网络已恢复，在线功能已重新可用'),
                backgroundColor: Color(0xFF27AE60)),
          );
        }
      }
    });
  }

  Widget _buildOfflineBanner() {
    return Positioned(
      left: 0,
      right: 0,
      bottom: 0,
      child: Material(
        color: Colors.transparent,
        child: ValueListenableBuilder<bool>(
          valueListenable: UserDataService.offlineModeNotifier,
          builder: (context, offline, _) {
            if (!offline) return const SizedBox.shrink();
            return Container(
              margin: const EdgeInsets.fromLTRB(16, 0, 16, 96),
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              decoration: BoxDecoration(
                color: const Color(0xFFFFB020).withValues(alpha: 0.95),
                borderRadius: BorderRadius.circular(12),
              ),
              child: const Row(
                children: [
                  Icon(Icons.wifi_off_rounded, size: 18, color: Colors.black87),
                  SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      '当前处于离线模式：已下载与缓存内容可正常观看，在线搜索/播放需联网',
                      style: TextStyle(
                          fontSize: 12.5,
                          color: Colors.black87,
                          fontWeight: FontWeight.w600),
                    ),
                  ),
                ],
              ),
            );
          },
        ),
      ),
    );
  }

  bool _isSearchButtonPressed = false;
  bool _showUserMenu = false;

  // 用于跟踪底部导航栏按钮的 hover 状态
  int? _hoveredNavIndex;

  // 用于跟踪搜索按钮的 hover 状态
  bool _isSearchButtonHovered = false;
  
  // 用于跟踪主题切换按钮的 hover 状态
  bool _isThemeButtonHovered = false;
  
  // 用于跟踪用户按钮的 hover 状态
  bool _isUserButtonHovered = false;
  
  // 用于跟踪返回按钮的 hover 状态
  bool _isBackButtonHovered = false;
  
  // 用于跟踪搜索框内清除按钮的 hover 状态
  bool _isClearButtonHovered = false;
  
  // 用于跟踪搜索框内搜索按钮的 hover 状态
  bool _isSearchSubmitButtonHovered = false;

  @override
  Widget build(BuildContext context) {
    return Consumer<ThemeService>(
      builder: (context, themeService, child) {
        return Theme(
          data: themeService.isDarkMode
              ? themeService.darkTheme
              : themeService.lightTheme,
          child: Scaffold(
            resizeToAvoidBottomInset: !widget.isSearchMode,
            body: Stack(
              children: [
                // 离线模式横幅（需求六：无网有登录史进入离线模式）
                _buildOfflineBanner(),
                // 主要内容区域
                Column(
                  children: [
                    // 主内容区域（包含header和content）
                    Expanded(
                      child: Container(
                        decoration: BoxDecoration(
                          color: themeService.isDarkMode
                              ? const Color(0xFF000000) // 深色模式纯黑色
                              : null,
                          gradient: themeService.isDarkMode
                              ? null
                              : const LinearGradient(
                                  begin: Alignment.topCenter,
                                  end: Alignment.bottomCenter,
                                  colors: [
                                    Color(0xFFe6f3fb), // 浅色模式渐变
                                    Color(0xFFeaf3f7),
                                    Color(0xFFf7f7f3),
                                    Color(0xFFe9ecef),
                                    Color(0xFFdbe3ea),
                                    Color(0xFFd3dde6),
                                  ],
                                  stops: [0.0, 0.18, 0.38, 0.60, 0.80, 1.0],
                                ),
                        ),
                        child: Column(
                          children: [
                            // Windows 自定义标题栏
                            if (Platform.isWindows)
                              WindowsTitleBar(
                                customBackgroundColor: widget.isSearchMode
                                    ? (themeService.isDarkMode
                                        ? const Color(0xFF121212)
                                        : const Color(0xFFf5f5f5))
                                    : null,
                              ),
                            // 固定 Header
                            _buildHeader(context, themeService),
                            // 主要内容区域
                            Expanded(
                              child: Focus(
                                canRequestFocus: false,
                                onKeyEvent: (_, event) {
                                  if (event is KeyDownEvent &&
                                      event.logicalKey == LogicalKeyboardKey.arrowDown) {
                                    _bottomNavFocusScope.requestFocus();
                                    return KeyEventResult.handled;
                                  }
                                  return KeyEventResult.ignored;
                                },
                                child: widget.content,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    // 底部导航栏
                    _buildBottomNavBar(themeService),
                  ],
                ),
                // 用户菜单覆盖层 - 现在会覆盖整个屏幕包括navbar
                if (_showUserMenu)
                  UserMenu(
                    isDarkMode: themeService.isDarkMode,
                    onClose: () {
                      setState(() {
                        _showUserMenu = false;
                      });
                    },
                  ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _buildHeader(BuildContext context, ThemeService themeService) {
    final isTablet = DeviceUtils.isTablet(context);

    // macOS 下需要额外的顶部 padding 来避免与透明标题栏重叠
    // Windows 下不需要额外 padding，因为自定义标题栏已经占据了空间
    final topPadding = DeviceUtils.isMacOS()
        ? MediaQuery.of(context).padding.top + 32
        : Platform.isWindows
            ? 8.0
            : MediaQuery.of(context).padding.top + 8;

    return Container(
      padding: EdgeInsets.only(
        top: topPadding,
        left: 16,
        right: 16,
        bottom: 8,
      ),
      decoration: BoxDecoration(
        color: widget.isSearchMode
            ? themeService.isDarkMode
                ? const Color(0xFF121212)
                : const Color(0xFFf5f5f5)
            : themeService.isDarkMode
                ? const Color(0xFF1e1e1e).withOpacity(0.9)
                : Colors.white.withOpacity(0.8),
        border: widget.isSearchMode
            ? null
            : Border(
                bottom: BorderSide(
                  color: themeService.isDarkMode
                      ? const Color(0xFF333333).withOpacity(0.3)
                      : Colors.white.withOpacity(0.2),
                  width: 1,
                ),
              ),
      ),
      child: widget.isSearchMode
          ? _buildSearchHeader(context, themeService, isTablet)
          : _buildNormalHeader(context, themeService),
    );
  }

  Widget _buildNormalHeader(BuildContext context, ThemeService themeService) {
    return SizedBox(
      height: 40, // 固定高度，与搜索框高度一致
      child: Stack(
        children: [
          // 左侧搜索图标
          Positioned(
            left: 0,
            top: 2,
            child: TvFocusable(
              borderRadius: BorderRadius.circular(20),
              focusScale: 1.08,
              onPressed: () {
                if (_isSearchButtonPressed) return;
                setState(() {
                  _isSearchButtonPressed = true;
                });
                final callback = widget.onSearchModeChanged;
                if (callback != null) {
                  callback(!widget.isSearchMode);
                }
                Future.delayed(const Duration(milliseconds: 300), () {
                  if (mounted) {
                    setState(() {
                      _isSearchButtonPressed = false;
                    });
                  }
                });
              },
              builder: (context, isFocused) => Container(
                width: 36,
                height: 36,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: (isFocused ||
                          (DeviceUtils.isPC() && _isSearchButtonHovered))
                      ? (themeService.isDarkMode
                          ? const Color(0xFF333333)
                          : const Color(0xFFe0e0e0))
                      : Colors.transparent,
                ),
                child: Center(
                  child: Icon(
                    LucideIcons.search,
                    color: isFocused
                        ? const Color(0xFF27AE60)
                        : (themeService.isDarkMode
                            ? const Color(0xFFffffff)
                            : const Color(0xFF2c3e50)),
                    size: 24,
                    weight: 1.0,
                  ),
                ),
              ),
            ),
          ),
          // 完全居中的 Logo
          Center(
            child: GestureDetector(
              onTap: widget.onHomeTap,
              behavior: HitTestBehavior.opaque,
              child: Text(
                'Selene',
                style: FontUtils.sourceCodePro(
                  fontSize: 24,
                  fontWeight: FontWeight.w400,
                  color: themeService.isDarkMode
                      ? Colors.white
                      : const Color(0xFF2c3e50),
                  letterSpacing: 1.5,
                ),
              ),
            ),
          ),
          // 右侧按钮组
          Positioned(
            right: 0,
            top: 4,
            child: _buildRightButtons(themeService),
          ),
        ],
      ),
    );
  }

  Widget _buildSearchHeader(
      BuildContext context, ThemeService themeService, bool isTablet) {
    final searchBoxWidget = Container(
      decoration: BoxDecoration(
        color: themeService.isDarkMode ? const Color(0xFF1e1e1e) : Colors.white,
        borderRadius: BorderRadius.circular(12),
        boxShadow: [
          BoxShadow(
            color: themeService.isDarkMode
                ? Colors.black.withOpacity(0.3)
                : Colors.black.withOpacity(0.05),
            blurRadius: 10,
            offset: const Offset(0, 2),
          ),
        ],
      ),
      child: TextField(
        controller: widget.searchController,
        focusNode: widget.searchFocusNode,
        autofocus: false,
        textInputAction: TextInputAction.search,
        keyboardType: TextInputType.text,
        textAlignVertical: TextAlignVertical.center,
        decoration: InputDecoration(
          hintText: '搜索电影、剧集、动漫...',
          hintStyle: FontUtils.poppins(
            color: themeService.isDarkMode
                ? const Color(0xFF666666)
                : const Color(0xFF95a5a6),
            fontSize: 14,
          ),
          suffixIcon: isTablet
              ? Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    // 平板模式：清除按钮
                    if (widget.searchQuery?.isNotEmpty ?? false)
                      MouseRegion(
                        cursor: DeviceUtils.isPC()
                            ? SystemMouseCursors.click
                            : MouseCursor.defer,
                        onEnter: DeviceUtils.isPC()
                            ? (_) {
                                setState(() {
                                  _isClearButtonHovered = true;
                                });
                              }
                            : null,
                        onExit: DeviceUtils.isPC()
                            ? (_) {
                                setState(() {
                                  _isClearButtonHovered = false;
                                });
                              }
                            : null,
                        child: GestureDetector(
                          onTap: widget.onClearSearch,
                          behavior: HitTestBehavior.opaque,
                          child: Container(
                            margin: const EdgeInsets.symmetric(horizontal: 4),
                            padding: const EdgeInsets.all(6),
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              color: DeviceUtils.isPC() && _isClearButtonHovered
                                  ? (themeService.isDarkMode
                                      ? const Color(0xFF333333)
                                      : const Color(0xFFe0e0e0))
                                  : Colors.transparent,
                            ),
                            child: Icon(
                              LucideIcons.x,
                              color: themeService.isDarkMode
                                  ? const Color(0xFFb0b0b0)
                                  : const Color(0xFF7f8c8d),
                              size: 18,
                            ),
                          ),
                        ),
                      ),
                    // 平板模式：搜索按钮
                    MouseRegion(
                      cursor: (widget.searchQuery?.trim().isNotEmpty ?? false) &&
                              DeviceUtils.isPC()
                          ? SystemMouseCursors.click
                          : MouseCursor.defer,
                      onEnter: DeviceUtils.isPC() &&
                              (widget.searchQuery?.trim().isNotEmpty ?? false)
                          ? (_) {
                              setState(() {
                                _isSearchSubmitButtonHovered = true;
                              });
                            }
                          : null,
                      onExit: DeviceUtils.isPC() &&
                              (widget.searchQuery?.trim().isNotEmpty ?? false)
                          ? (_) {
                              setState(() {
                                _isSearchSubmitButtonHovered = false;
                              });
                            }
                          : null,
                      child: GestureDetector(
                        onTap: (widget.searchQuery?.trim().isNotEmpty ?? false)
                            ? () => widget.onSearchSubmitted
                                ?.call(widget.searchQuery!)
                            : null,
                        behavior: HitTestBehavior.opaque,
                        child: Container(
                          margin: const EdgeInsets.only(left: 2, right: 8),
                          padding: const EdgeInsets.all(6),
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: DeviceUtils.isPC() &&
                                    _isSearchSubmitButtonHovered &&
                                    (widget.searchQuery?.trim().isNotEmpty ??
                                        false)
                                ? (themeService.isDarkMode
                                    ? const Color(0xFF333333)
                                    : const Color(0xFFe0e0e0))
                                : Colors.transparent,
                          ),
                          child: Icon(
                            LucideIcons.search,
                            color:
                                (widget.searchQuery?.trim().isNotEmpty ?? false)
                                    ? const Color(0xFF27ae60)
                                    : themeService.isDarkMode
                                        ? const Color(0xFFb0b0b0)
                                        : const Color(0xFF7f8c8d),
                            size: 18,
                          ),
                        ),
                      ),
                    ),
                  ],
                )
              : Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    // 非平板模式：清除按钮
                    if (widget.searchQuery?.isNotEmpty ?? false)
                      MouseRegion(
                        cursor: DeviceUtils.isPC()
                            ? SystemMouseCursors.click
                            : MouseCursor.defer,
                        onEnter: DeviceUtils.isPC()
                            ? (_) {
                                setState(() {
                                  _isClearButtonHovered = true;
                                });
                              }
                            : null,
                        onExit: DeviceUtils.isPC()
                            ? (_) {
                                setState(() {
                                  _isClearButtonHovered = false;
                                });
                              }
                            : null,
                        child: GestureDetector(
                          onTap: widget.onClearSearch,
                          behavior: HitTestBehavior.opaque,
                          child: Container(
                            padding: const EdgeInsets.all(8),
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              color: DeviceUtils.isPC() && _isClearButtonHovered
                                  ? (themeService.isDarkMode
                                      ? const Color(0xFF333333)
                                      : const Color(0xFFe0e0e0))
                                  : Colors.transparent,
                            ),
                            child: Icon(
                              LucideIcons.x,
                              color: themeService.isDarkMode
                                  ? const Color(0xFFb0b0b0)
                                  : const Color(0xFF7f8c8d),
                              size: 16,
                            ),
                          ),
                        ),
                      ),
                    // 非平板模式：搜索按钮
                    MouseRegion(
                      cursor: (widget.searchQuery?.trim().isNotEmpty ?? false) &&
                              DeviceUtils.isPC()
                          ? SystemMouseCursors.click
                          : MouseCursor.defer,
                      onEnter: DeviceUtils.isPC() &&
                              (widget.searchQuery?.trim().isNotEmpty ?? false)
                          ? (_) {
                              setState(() {
                                _isSearchSubmitButtonHovered = true;
                              });
                            }
                          : null,
                      onExit: DeviceUtils.isPC() &&
                              (widget.searchQuery?.trim().isNotEmpty ?? false)
                          ? (_) {
                              setState(() {
                                _isSearchSubmitButtonHovered = false;
                              });
                            }
                          : null,
                      child: GestureDetector(
                        onTap: (widget.searchQuery?.trim().isNotEmpty ?? false)
                            ? () => widget.onSearchSubmitted
                                ?.call(widget.searchQuery!)
                            : null,
                        behavior: HitTestBehavior.opaque,
                        child: Container(
                          padding: const EdgeInsets.only(
                              left: 4, right: 12, top: 8, bottom: 8),
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: DeviceUtils.isPC() &&
                                    _isSearchSubmitButtonHovered &&
                                    (widget.searchQuery?.trim().isNotEmpty ??
                                        false)
                                ? (themeService.isDarkMode
                                    ? const Color(0xFF333333)
                                    : const Color(0xFFe0e0e0))
                                : Colors.transparent,
                          ),
                          child: Icon(
                            LucideIcons.search,
                            color:
                                (widget.searchQuery?.trim().isNotEmpty ?? false)
                                    ? const Color(0xFF27ae60)
                                    : themeService.isDarkMode
                                        ? const Color(0xFFb0b0b0)
                                        : const Color(0xFF7f8c8d),
                            size: 16,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
          border: InputBorder.none,
          focusedBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: const BorderSide(
              color: Color(0xFF27AE60),
              width: 2.5,
            ),
          ),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 16,
            vertical: 6,
          ),
          isDense: true,
        ),
        style: FontUtils.poppins(
          fontSize: 14,
          color: themeService.isDarkMode
              ? const Color(0xFFffffff)
              : const Color(0xFF2c3e50),
          height: 1.2,
        ),
        onSubmitted: widget.onSearchSubmitted,
        onChanged: widget.onSearchQueryChanged,
      ),
    );

    // 平板模式下居中
    if (isTablet) {
      return SizedBox(
        height: 40, // 固定高度
        child: Stack(
          alignment: Alignment.center,
          children: [
            // 左侧返回按钮
            Positioned(
              left: 0,
              child: TvFocusable(
                borderRadius: BorderRadius.circular(20),
                focusScale: 1.08,
                onPressed: () {
                  final callback = widget.onSearchModeChanged;
                  if (callback != null) {
                    callback(false);
                  }
                },
                builder: (context, isFocused) => Container(
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: (isFocused ||
                            (DeviceUtils.isPC() && _isBackButtonHovered))
                        ? (themeService.isDarkMode
                            ? const Color(0xFF333333)
                            : const Color(0xFFe0e0e0))
                        : Colors.transparent,
                  ),
                  child: Center(
                    child: Icon(
                      LucideIcons.arrowLeft,
                      color: isFocused
                          ? const Color(0xFF27AE60)
                          : (themeService.isDarkMode
                              ? const Color(0xFFffffff)
                              : const Color(0xFF2c3e50)),
                      size: 24,
                      weight: 1.0,
                    ),
                  ),
                ),
              ),
            ),
            // 搜索框在整个屏幕水平居中
            Center(
              child: SizedBox(
                width: MediaQuery.of(context).size.width * 0.5,
                child: searchBoxWidget,
              ),
            ),
            // 右侧按钮 - 垂直居中
            Positioned(
              right: 0,
              child: _buildRightButtons(themeService),
            ),
          ],
        ),
      );
    }

    // 非平板模式下，搜索框居左，右侧留出按钮空间
    return SizedBox(
      height: 40, // 固定高度
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Expanded(child: searchBoxWidget),
          const SizedBox(width: 16),
          _buildRightButtons(themeService),
        ],
      ),
    );
  }

  Widget _buildRightButtons(ThemeService themeService) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        // 深浅模式切换按钮
        TvFocusable(
          borderRadius: BorderRadius.circular(20),
          focusScale: 1.08,
          onPressed: () {
            themeService.toggleTheme(context);
          },
          builder: (context, isFocused) => Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: (isFocused || (DeviceUtils.isPC() && _isThemeButtonHovered))
                  ? (themeService.isDarkMode
                      ? const Color(0xFF333333)
                      : const Color(0xFFe0e0e0))
                  : Colors.transparent,
            ),
            child: Center(
              child: AnimatedSwitcher(
                duration: const Duration(milliseconds: 300),
                transitionBuilder:
                    (Widget child, Animation<double> animation) {
                  return ScaleTransition(
                    scale: animation,
                    child: child,
                  );
                },
                child: Icon(
                  themeService.isDarkMode
                      ? LucideIcons.sun
                      : LucideIcons.moon,
                  key: ValueKey(themeService.isDarkMode),
                  color: isFocused
                      ? const Color(0xFF27AE60)
                      : (themeService.isDarkMode
                          ? const Color(0xFFffffff)
                          : const Color(0xFF2c3e50)),
                  size: 24,
                  weight: 1.0,
                ),
              ),
            ),
          ),
        ),
        const SizedBox(width: 12),
        // 用户按钮
        TvFocusable(
          borderRadius: BorderRadius.circular(20),
          focusScale: 1.08,
          onPressed: () {
            setState(() {
              _showUserMenu = true;
            });
          },
          builder: (context, isFocused) => Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: (isFocused || (DeviceUtils.isPC() && _isUserButtonHovered))
                  ? (themeService.isDarkMode
                      ? const Color(0xFF333333)
                      : const Color(0xFFe0e0e0))
                  : Colors.transparent,
            ),
            child: Center(
              child: Icon(
                LucideIcons.user,
                color: isFocused
                    ? const Color(0xFF27AE60)
                    : (themeService.isDarkMode
                        ? const Color(0xFFffffff)
                        : const Color(0xFF2c3e50)),
                size: 24,
                weight: 1.0,
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildBottomNavBar(ThemeService themeService) {
    final List<Map<String, dynamic>> navItems = [
      {'icon': LucideIcons.house, 'label': '首页'},
      {'icon': LucideIcons.video, 'label': '电影'},
      {'icon': LucideIcons.tv, 'label': '剧集'},
      {'icon': LucideIcons.cat, 'label': '动漫'},
      {'icon': LucideIcons.clover, 'label': '综艺'},
      {'icon': LucideIcons.compass, 'label': '片库'},
    ];

    final isTablet = DeviceUtils.isTablet(context);

    return FocusScope(
      node: _bottomNavFocusScope,
      child: Container(
      decoration: BoxDecoration(
        color: themeService.isDarkMode
            ? const Color(0xFF1e1e1e).withOpacity(0.9)
            : Colors.white.withOpacity(0.9),
        border: Border(
          top: BorderSide(
            color: themeService.isDarkMode
                ? const Color(0xFF333333).withOpacity(0.3)
                : Colors.white.withOpacity(0.2),
            width: 1,
          ),
        ),
      ),
      padding: EdgeInsets.only(
        left: 0,
        right: 0,
        top: 8,
        bottom: MediaQuery.of(context).padding.bottom + 8, // 手动处理底部安全区域
      ),
      child: Row(
        mainAxisAlignment:
            isTablet ? MainAxisAlignment.center : MainAxisAlignment.spaceEvenly,
        children: [
          // 平板模式下添加左侧空白
          if (isTablet) const Spacer(flex: 3),

          // 导航按钮
          ...navItems.asMap().entries.expand((entry) {
            int index = entry.key;
            Map<String, dynamic> item = entry.value;
            bool isSelected =
                !widget.isSearchMode && widget.currentBottomNavIndex == index;
            bool isHovered = DeviceUtils.isPC() && _hoveredNavIndex == index;

            return [
              Focus(
                canRequestFocus: false,
                onKeyEvent: (_, event) {
                  if (event is KeyDownEvent) {
                    if (index == 0 && DpadUtils.isLeftKey(event.logicalKey)) {
                      return KeyEventResult.handled;
                    }
                    if (index == navItems.length - 1 &&
                        DpadUtils.isRightKey(event.logicalKey)) {
                      return KeyEventResult.handled;
                    }
                  }
                  return KeyEventResult.ignored;
                },
                child: TvFocusable(
                  borderRadius: BorderRadius.circular(14),
                  focusScale: 1.06,
                  focusedBackgroundColor: const Color(0xFF27AE60).withValues(
                    alpha: themeService.isDarkMode ? 0.22 : 0.14,
                  ),
                  onPressed: () {
                    widget.onBottomNavChanged(index);
                  },
                  builder: (context, isFocused) {
                    final Color fgColor = (isSelected || isFocused)
                        ? const Color(0xFF27ae60)
                        : isHovered
                            ? const Color(0xFF52c77a)
                            : themeService.isDarkMode
                                ? const Color(0xFFb0b0b0)
                                : const Color(0xFF7f8c8d);
                    return Container(
                      padding: EdgeInsets.symmetric(
                        horizontal: isTablet ? 16 : 12,
                        vertical: 8,
                      ),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            item['icon'],
                            color: fgColor,
                            size: 24,
                          ),
                          const SizedBox(height: 4),
                          Text(
                            item['label'],
                            style: FontUtils.poppins(
                              fontSize: 12,
                              fontWeight: (isSelected || isFocused)
                                  ? FontWeight.w600
                                  : FontWeight.w400,
                              color: fgColor,
                            ),
                          ),
                        ],
                      ),
                    );
                  },
                ),
              ),
              // 平板模式下在按钮之间添加间距
              if (isTablet && index < navItems.length - 1)
                const SizedBox(width: 36),
            ];
          }),

          // 平板模式下添加右侧空白
          if (isTablet) const Spacer(flex: 3),
        ],
      ),
      ),
    );
  }
}
