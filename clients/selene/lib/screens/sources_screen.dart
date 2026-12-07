import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:cached_network_image/cached_network_image.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:provider/provider.dart';
import '../services/theme_service.dart';
import '../services/api_service.dart';
import '../services/tvbox_service.dart';
import '../services/user_data_service.dart';
import '../utils/font_utils.dart';
import 'player_screen.dart';

/// Android TV 端 TVBox 多仓 / 单仓 / 单线路片库浏览页面（支持遥控器焦点导航）
class SourcesScreen extends StatefulWidget {
  const SourcesScreen({super.key});

  @override
  State<SourcesScreen> createState() => _SourcesScreenState();
}

class _SourcesScreenState extends State<SourcesScreen> {
  static const Color _accent = Color(0xFF27AE60);

  List<TvboxRepo> _repos = [];
  List<TvboxSite> _allSites = [];
  String _selectedRootRepoId = 'all';
  String _selectedSubRepoId = 'all';
  TvboxSite? _selectedSite;

  List<TvboxCategory> _categories = [];
  String _selectedTid = '';
  int _page = 1;
  int _pageCount = 1;
  List<TvboxVodItem> _items = [];
  Map<String, dynamic> _filtersMap = {};
  Map<String, String> _selectedFilters = {};
  bool _hasQuark = false;
  bool _isAdminUser = false;

  bool _loadingRepos = true;
  bool _loadingGrid = false;
  bool _loadingMore = false;
  bool _expandingRepo = false;
  String? _errorMsg;
  String _searchText = '';
  final TextEditingController _searchCtrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    _detectRole();
    _loadReposAndSites();
  }

  Future<void> _detectRole() async {
    try {
      final cookies = await UserDataService.getCookies();
      if (cookies == null || cookies.isEmpty) return;
      for (final pair in cookies.split(';')) {
        final t = pair.trim();
        final eq = t.indexOf('=');
        if (eq > 0 && t.substring(0, eq) == 'auth') {
          var dec = Uri.decodeComponent(t.substring(eq + 1));
          if (dec.contains('%')) dec = Uri.decodeComponent(dec);
          final m = jsonDecode(dec);
          if (m is Map) {
            final role = (m['role'] ?? '').toString();
            if (mounted) {
              setState(() => _isAdminUser = role == 'owner' || role == 'admin');
            }
          }
          break;
        }
      }
    } catch (_) {}
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadReposAndSites({
    String? keepSiteKey,
    bool forceRefresh = false,
  }) async {
    bool usedSnap = false;
    if (!forceRefresh) {
      final snap = await TvboxService.loadShelfSnapshot();
      if (snap != null && mounted) {
        final snapRepos = snap['repos'] as List<TvboxRepo>;
        final snapSites = snap['sites'] as List<TvboxSite>;
        final snapQuark = snap['hasQuark'] == true;
        if (snapRepos.isNotEmpty || snapSites.isNotEmpty) {
          usedSnap = true;
          setState(() {
            _repos = snapRepos;
            _allSites = snapSites;
            _hasQuark = snapQuark;
            _loadingRepos = false;
          });
          final firstFiltered = _filteredSites();
          if (firstFiltered.isNotEmpty && _selectedSite == null) {
            unawaited(_selectSite(firstFiltered.first));
          }
        }
      }
    }
    if (!usedSnap) {
      setState(() {
        _loadingRepos = true;
        _errorMsg = null;
      });
    }
    try {
      final results = await Future.wait([
        TvboxService.getRepos(context: context),
        TvboxService.getSites(enabledOnly: true, context: context),
        ApiService.getSearchResources(),
        TvboxService.hasQuarkLoggedIn(),
      ]);
      if (!mounted) return;
      final lunaResources = results[2] as List<dynamic>;
      final hasQuark = results[3] == true;
      // 仅保留 LunaTV 订阅线路（api_site），排除带 tvbox: 前缀的 TVBox 线路，
      // 否则会把 TVBox 线路误当作订阅线路，导致 /tvbox/home 返回 404「请求的资源不存在」
      final lunaSites = lunaResources
          .where((r) =>
              (r.api as String).isNotEmpty &&
              !(r.key as String).startsWith('tvbox:') &&
              !(r.key as String).startsWith('__luna__'))
          .map((r) => TvboxSite(
                key: r.key,
                name: r.name,
                type: 'cms',
                repoId: '__luna__',
                enabled: true,
                searchable: true,
              ))
          .toList();
      final repos = <TvboxRepo>[
        if (lunaSites.isNotEmpty)
          TvboxRepo(
            id: '__luna__',
            name: '订阅线路',
            kind: 'single',
            sourceUrl: '',
            parentId: '',
            siteCount: lunaSites.length,
            enabled: true,
          ),
        ...(results[0] as List<TvboxRepo>),
      ];
      final sites = <TvboxSite>[
        ...lunaSites,
        ...(results[1] as List<TvboxSite>),
      ];

      setState(() {
        _repos = repos;
        _allSites = sites;
        _hasQuark = hasQuark;
        _loadingRepos = false;
      });

      unawaited(TvboxService.saveShelfSnapshot(
        rawRepos: repos
            .map((r) => {
                  'id': r.id,
                  'name': r.name,
                  'kind': r.kind,
                  'source_url': r.sourceUrl,
                  'parent_id': r.parentId,
                  'site_count': r.siteCount,
                  'enabled': r.enabled,
                })
            .toList(),
        rawSites: sites
            .map((s) => {
                  'key': s.key,
                  'name': s.name,
                  'type': s.type,
                  'repo_id': s.repoId,
                  'enabled': s.enabled,
                  'searchable': s.searchable,
                })
            .toList(),
        hasQuark: hasQuark,
      ));

      final filtered = _filteredSites();
      TvboxSite? nextSite;
      if (keepSiteKey != null) {
        nextSite = filtered.where((s) => s.key == keepSiteKey).firstOrNull;
      }
      nextSite ??= (_selectedSite != null)
          ? filtered.where((s) => s.key == _selectedSite!.key).firstOrNull
          : null;
      nextSite ??= filtered.isNotEmpty ? filtered.first : null;

      if (nextSite != null) {
        await _selectSite(nextSite);
      } else {
        setState(() {
          _selectedSite = null;
          _categories = [];
          _items = [];
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingRepos = false;
        _errorMsg = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  TvboxRepo? get _currentRootRepo {
    if (_selectedRootRepoId == 'all') return null;
    return _repos.where((r) => r.id == _selectedRootRepoId).firstOrNull;
  }

  List<TvboxSite> _filteredSites() {
    if (_selectedRootRepoId == 'all') return _allSites;
    final root = _currentRootRepo;
    if (root == null) return _allSites;
    if (!root.isMulti && root.children.isEmpty) {
      return _allSites.where((s) => s.repoId == root.id).toList();
    }
    if (_selectedSubRepoId != 'all') {
      return _allSites.where((s) => s.repoId == _selectedSubRepoId).toList();
    }
    final validRepoIds = <String>{
      root.id,
      ...root.children.map((c) => c.id),
    };
    return _allSites.where((s) => validRepoIds.contains(s.repoId)).toList();
  }

  Future<void> _selectRootRepo(String repoId) async {
    setState(() {
      _selectedRootRepoId = repoId;
      _selectedSubRepoId = 'all';
    });
    final filtered = _filteredSites();
    if (filtered.isNotEmpty) {
      await _selectSite(filtered.first);
    } else {
      setState(() {
        _selectedSite = null;
        _categories = [];
        _items = [];
      });
    }
  }

  Future<void> _selectSubRepo(TvboxRepo? child) async {
    if (child == null) {
      setState(() => _selectedSubRepoId = 'all');
      final filtered = _filteredSites();
      if (filtered.isNotEmpty) await _selectSite(filtered.first);
      return;
    }

    setState(() {
      _selectedSubRepoId = child.id;
      _expandingRepo = true;
      _errorMsg = null;
    });
    try {
      final hasSites = _allSites.any((s) => s.repoId == child.id);
      if (!hasSites) {
        await TvboxService.expandRepo(child.id, context: context);
        final sites =
            await TvboxService.getSites(enabledOnly: true, context: context);
        if (!mounted) return;
        setState(() => _allSites = sites);
      }
      final filtered = _filteredSites();
      if (filtered.isNotEmpty) {
        await _selectSite(filtered.first);
      } else {
        setState(() {
          _selectedSite = null;
          _categories = [];
          _items = [];
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _errorMsg = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _expandingRepo = false);
    }
  }

  Future<void> _selectSite(TvboxSite site, {bool nocache = false}) async {
    setState(() {
      _selectedSite = site;
      _selectedTid = '';
      _page = 1;
      _pageCount = 1;
      _searchText = '';
      _selectedFilters = {};
      _searchCtrl.clear();
      _loadingGrid = true;
      _errorMsg = null;
    });
    try {
      final home = await TvboxService.getSiteHome(
        site.key,
        nocache: nocache,
        context: context,
      );
      if (!mounted || _selectedSite?.key != site.key) return;
      setState(() {
        _categories = home.classes;
        _filtersMap = home.filters;
        _items = home.list;
        _loadingGrid = false;
      });
      if (_items.isEmpty && _categories.isNotEmpty) {
        await _selectCategory(_categories.first.typeId, nocache: nocache);
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingGrid = false;
        _errorMsg = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  Future<void> _selectCategory(
    String tid, {
    Map<String, String>? extend,
    bool nocache = false,
  }) async {
    final site = _selectedSite;
    if (site == null) return;
    final nextFilters = extend ?? <String, String>{};
    setState(() {
      _selectedTid = tid;
      _selectedFilters = nextFilters;
      _searchText = '';
      _loadingGrid = true;
      _errorMsg = null;
      _page = 1;
    });

    if (tid.isEmpty) {
      await _selectSite(site, nocache: nocache);
      return;
    }

    try {
      final res = await TvboxService.getSiteCategory(
        site.key,
        tid,
        page: 1,
        extend: nextFilters,
        nocache: nocache,
        context: context,
      );
      if (!mounted || _selectedSite?.key != site.key) return;
      setState(() {
        _page = res.page;
        _pageCount = res.pagecount;
        _items = res.list;
        _loadingGrid = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingGrid = false;
        _errorMsg = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  Future<void> _loadMore() async {
    final site = _selectedSite;
    if (site == null ||
        _selectedTid.isEmpty ||
        _loadingMore ||
        _page >= _pageCount) {
      return;
    }
    setState(() => _loadingMore = true);
    try {
      final res = await TvboxService.getSiteCategory(
        site.key,
        _selectedTid,
        page: _page + 1,
        extend: _selectedFilters,
        context: context,
      );
      if (!mounted) return;
      setState(() {
        _page = res.page;
        _pageCount = res.pagecount;
        _items.addAll(res.list);
      });
    } catch (_) {
    } finally {
      if (mounted) setState(() => _loadingMore = false);
    }
  }

  Future<void> _searchInSite(String kw) async {
    final site = _selectedSite;
    final trimmed = kw.trim();
    if (site == null || trimmed.isEmpty) {
      if (site != null) await _selectCategory(_selectedTid);
      return;
    }
    setState(() {
      _searchText = trimmed;
      _loadingGrid = true;
      _errorMsg = null;
    });
    try {
      final list = await TvboxService.searchSite(
        site.key,
        trimmed,
        context: context,
      );
      if (!mounted) return;
      setState(() {
        _items = list;
        _loadingGrid = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _loadingGrid = false;
        _errorMsg = e.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  /// 线路排行：服务端统计综合分（成功率 45% / 取址速度 25% / 偏好 20% / 新鲜度 10%）
  Future<void> _showLineRank(bool isDark) async {
    var rows = await TvboxService.getLineRank();
    if (!mounted) return;
    final nameOf = <String, String>{};
    for (final s in _allSites) {
      nameOf[s.key] = s.name;
    }
    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDlgState) => AlertDialog(
          backgroundColor: isDark ? const Color(0xFF1E1E1E) : Colors.white,
          title: Text(
            '线路排行（服务端统计）',
            style: FontUtils.poppins(fontWeight: FontWeight.w600, fontSize: 18),
          ),
          content: SizedBox(
            width: 480,
            child: rows.isEmpty
                ? const Text('暂无统计，先去播几部片就会开始累计。')
                : ListView.builder(
                    shrinkWrap: true,
                    itemCount: rows.length > 20 ? 20 : rows.length,
                    itemBuilder: (c, i) {
                      final r = rows[i];
                      final key = (r['site'] ?? '').toString();
                      final serverName = (r['name'] ?? '').toString().trim();
                      final name = serverName.isNotEmpty
                          ? serverName
                          : (nameOf[key] ?? key);
                      final rate = ((r['success_rate'] as num?)?.toDouble() ?? 0) * 100;
                      final ms = (r['avg_ms'] as num?)?.toInt() ?? 0;
                      final score = (r['score'] as num?)?.toDouble() ?? 0;
                      final plays = (r['plays'] as num?)?.toInt() ?? 0;
                      final cooling = r['cooling'] == true;
                      return Padding(
                        padding: const EdgeInsets.symmetric(vertical: 5),
                        child: Row(
                          children: [
                            SizedBox(
                              width: 26,
                              child: Text(
                                '${i + 1}',
                                style: FontUtils.poppins(
                                  fontWeight: FontWeight.w700,
                                  color: _accent,
                                ),
                              ),
                            ),
                            Expanded(
                              child: Text(
                                name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(fontSize: 13),
                              ),
                            ),
                            Text(
                              '${rate.toStringAsFixed(0)}% · ${ms}ms · 播$plays · ${score.toStringAsFixed(2)}',
                              style: TextStyle(
                                fontSize: 11,
                                color: isDark ? Colors.grey[400] : Colors.grey[600],
                              ),
                            ),
                            if (cooling) ...[
                              const SizedBox(width: 6),
                              if (_isAdminUser)
                                TextButton(
                                  style: TextButton.styleFrom(
                                    padding: const EdgeInsets.symmetric(
                                        horizontal: 6, vertical: 2),
                                    minimumSize: Size.zero,
                                    tapTargetSize:
                                        MaterialTapTargetSize.shrinkWrap,
                                  ),
                                  onPressed: () async {
                                    final ok =
                                        await TvboxService.resetLineCooldown(key);
                                    if (ok) {
                                      rows = await TvboxService.getLineRank();
                                      if (ctx.mounted) setDlgState(() {});
                                    }
                                  },
                                  child: const Text('熔断·解除',
                                      style: TextStyle(
                                          fontSize: 11,
                                          color: Colors.redAccent)),
                                )
                              else
                                const Text('熔断',
                                    style: TextStyle(
                                        fontSize: 11,
                                        color: Colors.redAccent)),
                            ],
                          ],
                        ),
                      );
                    },
                  ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(ctx).pop(),
              child: const Text('关闭'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _showImportDialog(bool isDark) async {
    final urlCtrl = TextEditingController();
    final nameCtrl = TextEditingController();
    bool submitting = false;
    String? dialogErr;

    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          backgroundColor: isDark ? const Color(0xFF1E1E1E) : Colors.white,
          title: Text(
            '导入 TVBox 多仓 / 单仓',
            style: FontUtils.poppins(fontWeight: FontWeight.w600, fontSize: 18),
          ),
          content: SizedBox(
            width: 440,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: urlCtrl,
                  decoration: const InputDecoration(
                    labelText: '仓库配置 URL',
                    hintText: '支持多仓 urls / storeHouse / 单仓 JSON',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: nameCtrl,
                  decoration: const InputDecoration(
                    labelText: '自定义名称（可选）',
                    border: OutlineInputBorder(),
                  ),
                ),
                if (dialogErr != null) ...[
                  const SizedBox(height: 10),
                  Text(dialogErr!,
                      style: const TextStyle(color: Colors.red, fontSize: 13)),
                ],
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: submitting ? null : () => Navigator.pop(ctx),
              child: const Text('取消'),
            ),
            ElevatedButton(
              style: ElevatedButton.styleFrom(
                backgroundColor: _accent,
                foregroundColor: Colors.white,
              ),
              onPressed: submitting
                  ? null
                  : () async {
                      final u = urlCtrl.text.trim();
                      if (u.isEmpty) {
                        setDialogState(() => dialogErr = '请输入仓库地址');
                        return;
                      }
                      setDialogState(() {
                        submitting = true;
                        dialogErr = null;
                      });
                      try {
                        await TvboxService.importRepo(
                          url: u,
                          name: nameCtrl.text.trim(),
                          expandFirst: true,
                          context: context,
                        );
                        if (ctx.mounted) Navigator.pop(ctx);
                        await _loadReposAndSites();
                      } catch (e) {
                        setDialogState(() {
                          submitting = false;
                          dialogErr =
                              e.toString().replaceFirst('Exception: ', '');
                        });
                      }
                    },
              child: submitting
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(
                        strokeWidth: 2,
                        color: Colors.white,
                      ),
                    )
                  : const Text('导入'),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildFocusableChip({
    required String label,
    required bool selected,
    required bool isDark,
    required VoidCallback onTap,
    String? badge,
  }) {
    return Padding(
      padding: const EdgeInsets.only(right: 8),
      child: Material(
        color: selected
            ? _accent
            : (isDark ? const Color(0xFF222222) : const Color(0xFFEDF2F7)),
        borderRadius: BorderRadius.circular(18),
        child: InkWell(
          borderRadius: BorderRadius.circular(18),
          focusColor: _accent.withOpacity(0.35),
          onTap: onTap,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(18),
              border: Border.all(
                color: selected
                    ? _accent
                    : (isDark
                        ? const Color(0xFF333333)
                        : const Color(0xFFD5DCE4)),
              ),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  label,
                  style: FontUtils.poppins(
                    fontSize: 13,
                    fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                    color: selected
                        ? Colors.white
                        : (isDark ? Colors.grey[200] : const Color(0xFF2C3E50)),
                  ),
                ),
                if (badge != null && badge.isNotEmpty) ...[
                  const SizedBox(width: 6),
                  Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                    decoration: BoxDecoration(
                      color: selected
                          ? Colors.white.withOpacity(0.22)
                          : _accent.withOpacity(0.15),
                      borderRadius: BorderRadius.circular(6),
                    ),
                    child: Text(
                      badge,
                      style: FontUtils.poppins(
                        fontSize: 10,
                        fontWeight: FontWeight.w600,
                        color: selected ? Colors.white : _accent,
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Provider.of<ThemeService>(context).isDarkMode;
    final filteredSites = _filteredSites();
    final rootRepo = _currentRootRepo;
    final children = (rootRepo?.children ?? const <TvboxRepo>[])
        .where((c) => c.enabled && c.kind != 'live')
        .toList();

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 6),
          child: Row(
            children: [
              const Icon(LucideIcons.compass, color: _accent, size: 22),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  '片库 · 多仓线路',
                  style: FontUtils.poppins(
                    fontSize: 18,
                    fontWeight: FontWeight.w700,
                    color: isDark ? Colors.white : const Color(0xFF2C3E50),
                  ),
                ),
              ),
              IconButton(
                onPressed: () => _showLineRank(isDark),
                icon: Icon(
                  Icons.speed,
                  size: 20,
                  color: isDark ? Colors.grey[300] : Colors.grey[700],
                ),
                tooltip: '线路排行',
              ),
              IconButton(
                onPressed: _loadingRepos
                    ? null
                    : () async {
                        await TvboxService.clearShelfSnapshot();
                        await _loadReposAndSites(
                          keepSiteKey: _selectedSite?.key,
                          forceRefresh: true,
                        );
                        if (_selectedSite != null) {
                          if (_selectedTid.isNotEmpty) {
                            await _selectCategory(
                              _selectedTid,
                              extend: _selectedFilters,
                              nocache: true,
                            );
                          } else {
                            await _selectSite(_selectedSite!, nocache: true);
                          }
                        }
                      },
                icon: Icon(
                  LucideIcons.refreshCw,
                  size: 20,
                  color: isDark ? Colors.grey[300] : Colors.grey[700],
                ),
                tooltip: '强制刷新（绕过缓存）',
              ),
              ElevatedButton.icon(
                onPressed: () => _showImportDialog(isDark),
                icon: const Icon(LucideIcons.plus, size: 16),
                label: const Text('导入仓库'),
                style: ElevatedButton.styleFrom(
                  backgroundColor: _accent,
                  foregroundColor: Colors.white,
                  elevation: 0,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(18),
                  ),
                ),
              ),
            ],
          ),
        ),
        if (_loadingRepos)
          const Expanded(
            child: Center(child: CircularProgressIndicator(color: _accent)),
          )
        else if (_repos.isEmpty && _allSites.isEmpty)
          Expanded(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      LucideIcons.packageOpen,
                      size: 56,
                      color: isDark ? Colors.grey[600] : Colors.grey[400],
                    ),
                    const SizedBox(height: 14),
                    Text(
                      '纯空壳模式 · 尚未导入影视仓库',
                      style: FontUtils.poppins(
                        fontSize: 16,
                        fontWeight: FontWeight.w600,
                        color: isDark ? Colors.white : const Color(0xFF2C3E50),
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      '支持导入 TVBox 在线多仓/单仓 URL，或在 Web 管理后台导入本地 .zip/.7z 整合包。',
                      textAlign: TextAlign.center,
                      style: FontUtils.poppins(
                        fontSize: 13,
                        color: isDark ? Colors.grey[400] : Colors.grey[600],
                      ),
                    ),
                    const SizedBox(height: 18),
                    ElevatedButton.icon(
                      onPressed: () => _showImportDialog(isDark),
                      icon: const Icon(LucideIcons.plus, size: 18),
                      label: const Text('导入在线多仓 / 单仓 URL'),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: _accent,
                        foregroundColor: Colors.white,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          )
        else ...[
          if (_repos.isNotEmpty)
            SizedBox(
              height: 40,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 16),
                children: [
                  _buildFocusableChip(
                    label: '全部线路 (${_allSites.length})',
                    selected: _selectedRootRepoId == 'all',
                    isDark: isDark,
                    onTap: () => _selectRootRepo('all'),
                  ),
                  ..._repos.map(
                    (r) => _buildFocusableChip(
                      label: r.name,
                      badge: r.isMulti ? '多仓' : '${r.siteCount}',
                      selected: _selectedRootRepoId == r.id,
                      isDark: isDark,
                      onTap: () => _selectRootRepo(r.id),
                    ),
                  ),
                  if (_hasQuark)
                    _buildFocusableChip(
                      label: '我的夸克网盘',
                      badge: '网盘',
                      selected: _selectedSite?.key == 'builtin_quark',
                      isDark: isDark,
                      onTap: () => _selectSite(TvboxSite(
                        key: 'builtin_quark',
                        name: '我的夸克网盘',
                        type: 'quark',
                        repoId: 'quark',
                        enabled: true,
                        searchable: true,
                      )),
                    ),
                ],
              ),
            ),
          if (children.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: SizedBox(
                height: 36,
                child: ListView(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  children: [
                    _buildFocusableChip(
                      label: '全部子仓',
                      selected: _selectedSubRepoId == 'all',
                      isDark: isDark,
                      onTap: () => _selectSubRepo(null),
                    ),
                    ...children.map(
                      (c) => _buildFocusableChip(
                        label: c.name,
                        badge: c.siteCount > 0 ? '${c.siteCount}' : '加载',
                        selected: _selectedSubRepoId == c.id,
                        isDark: isDark,
                        onTap: () => _selectSubRepo(c),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          if (_expandingRepo)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 6),
              child: LinearProgressIndicator(color: _accent, minHeight: 2),
            ),
          if (filteredSites.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: SizedBox(
                height: 38,
                child: ListView(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  children: filteredSites
                      .map(
                        (s) => _buildFocusableChip(
                          label: s.name,
                          badge: s.engineBadge,
                          selected: _selectedSite?.key == s.key,
                          isDark: isDark,
                          onTap: () => _selectSite(s),
                        ),
                      )
                      .toList(),
                ),
              ),
            ),
          if (_selectedSite != null) ...[
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 6, 16, 4),
              child: Row(
                children: [
                  Expanded(
                    child: _categories.isEmpty
                        ? const SizedBox.shrink()
                        : SizedBox(
                            height: 34,
                            child: ListView(
                              scrollDirection: Axis.horizontal,
                              children: [
                                _buildFocusableChip(
                                  label: '首页推荐',
                                  selected:
                                      _selectedTid.isEmpty && _searchText.isEmpty,
                                  isDark: isDark,
                                  onTap: () => _selectCategory(''),
                                ),
                                ..._categories.map(
                                  (c) => _buildFocusableChip(
                                    label: c.typeName,
                                    selected: _selectedTid == c.typeId &&
                                        _searchText.isEmpty,
                                    isDark: isDark,
                                    onTap: () => _selectCategory(c.typeId),
                                  ),
                                ),
                              ],
                            ),
                          ),
                  ),
                  const SizedBox(width: 8),
                  SizedBox(
                    width: 170,
                    height: 34,
                    child: TextField(
                      controller: _searchCtrl,
                      onSubmitted: _searchInSite,
                      style: FontUtils.poppins(
                        fontSize: 13,
                        color: isDark ? Colors.white : Colors.black87,
                      ),
                      decoration: InputDecoration(
                        hintText: '搜当前线路',
                        isDense: true,
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 8,
                        ),
                        filled: true,
                        fillColor: isDark
                            ? const Color(0xFF1F1F1F)
                            : const Color(0xFFF3F5F7),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(17),
                          borderSide: BorderSide.none,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
            if (_selectedTid.isNotEmpty &&
                _filtersMap[_selectedTid] is List &&
                (_filtersMap[_selectedTid] as List).isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 2, 16, 4),
                child: SizedBox(
                  height: 34,
                  child: ListView(
                    scrollDirection: Axis.horizontal,
                    children: (_filtersMap[_selectedTid] as List)
                        .whereType<Map>()
                        .map((f) {
                      final fKey = (f['key'] ?? '').toString();
                      final fName = (f['name'] ?? fKey).toString();
                      final opts = (f['value'] as List? ?? const [])
                          .whereType<Map>()
                          .toList();
                      final curVal = _selectedFilters[fKey] ?? '';
                      final curOpt = opts.where((o) => (o['v'] ?? '').toString() == curVal).firstOrNull;
                      final label = curOpt != null
                          ? '$fName: ${curOpt['n']}'
                          : fName;
                      return Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: PopupMenuButton<String>(
                          onSelected: (val) {
                            final next = Map<String, String>.from(_selectedFilters);
                            if (val.isEmpty) {
                              next.remove(fKey);
                            } else {
                              next[fKey] = val;
                            }
                            _selectCategory(_selectedTid, extend: next);
                          },
                          itemBuilder: (_) => [
                            PopupMenuItem<String>(
                                value: '', child: Text('$fName · 全部')),
                            ...opts.map((o) => PopupMenuItem<String>(
                                  value: (o['v'] ?? '').toString(),
                                  child: Text((o['n'] ?? '').toString()),
                                )),
                          ],
                          child: Chip(
                            label: Text(label, style: const TextStyle(fontSize: 12)),
                            visualDensity: VisualDensity.compact,
                          ),
                        ),
                      );
                    }).toList(),
                  ),
                ),
              ),
          ],
          Expanded(
            child: _loadingGrid
                ? const Center(child: CircularProgressIndicator(color: _accent))
                : _errorMsg != null
                    ? Center(
                        child: Text(
                          _errorMsg!,
                          style: const TextStyle(color: Colors.redAccent),
                        ),
                      )
                    : _items.isEmpty
                        ? Center(
                            child: Text(
                              '当前线路暂无片源',
                              style: FontUtils.poppins(
                                color: isDark
                                    ? Colors.grey[400]
                                    : Colors.grey[600],
                              ),
                            ),
                          )
                        : _buildPosterGrid(isDark),
          ),
        ],
      ],
    );
  }

  Widget _buildPosterGrid(bool isDark) {
    final screenW = MediaQuery.of(context).size.width;
    final cols = screenW >= 1100 ? 6 : (screenW >= 720 ? 5 : 3);
    final showLoadMore =
        _selectedTid.isNotEmpty && _searchText.isEmpty && _page < _pageCount;

    return RefreshIndicator(
      color: _accent,
      onRefresh: () async {
        if (_selectedTid.isNotEmpty) {
          await _selectCategory(_selectedTid);
        } else if (_selectedSite != null) {
          await _selectSite(_selectedSite!);
        }
      },
      child: CustomScrollView(
        slivers: [
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
            sliver: SliverGrid(
              gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                crossAxisCount: cols,
                mainAxisSpacing: 12,
                crossAxisSpacing: 10,
                childAspectRatio: 0.62,
              ),
              delegate: SliverChildBuilderDelegate(
                (context, index) => _TvboxPosterTile(
                  item: _items[index],
                  isDark: isDark,
                  onTap: () {
                    final site = _selectedSite;
                    if (site == null) return;
                    final vod = _items[index];
                    Navigator.push(
                      context,
                      MaterialPageRoute(
                        builder: (_) => PlayerScreen(
                          source: site.repoId == '__luna__' ? site.key : 'tvbox:${site.key}',
                          id: vod.vodId,
                          title: vod.vodName,
                          year: vod.vodYear,
                        ),
                      ),
                    );
                  },
                ),
                childCount: _items.length,
              ),
            ),
          ),
          if (showLoadMore)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.only(bottom: 20),
                child: Center(
                  child: ElevatedButton(
                    onPressed: _loadingMore ? null : _loadMore,
                    style: ElevatedButton.styleFrom(
                      backgroundColor: _accent,
                      foregroundColor: Colors.white,
                    ),
                    child: _loadingMore
                        ? const SizedBox(
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : Text('加载更多 ($_page / $_pageCount)'),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _TvboxPosterTile extends StatefulWidget {
  final TvboxVodItem item;
  final bool isDark;
  final VoidCallback onTap;

  const _TvboxPosterTile({
    required this.item,
    required this.isDark,
    required this.onTap,
  });

  @override
  State<_TvboxPosterTile> createState() => _TvboxPosterTileState();
}

class _TvboxPosterTileState extends State<_TvboxPosterTile> {
  String _resolvedUrl = '';
  bool _focused = false;

  @override
  void initState() {
    super.initState();
    _resolve();
  }

  @override
  void didUpdateWidget(covariant _TvboxPosterTile oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.item.vodPic != widget.item.vodPic ||
        oldWidget.item.vodName != widget.item.vodName) {
      _resolve();
    }
  }

  Future<void> _resolve() async {
    final url = await TvboxService.resolveImageUrl(
      widget.item.vodPic,
      title: widget.item.vodName,
    );
    if (mounted) setState(() => _resolvedUrl = url);
  }

  @override
  Widget build(BuildContext context) {
    final headers = TvboxService.authHeadersForUrl(_resolvedUrl);
    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: widget.onTap,
        onFocusChange: (f) => setState(() => _focused = f),
        borderRadius: BorderRadius.circular(10),
        child: Container(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(10),
            border: _focused
                ? Border.all(color: const Color(0xFF27AE60), width: 2.5)
                : null,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(8),
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      if (_resolvedUrl.isNotEmpty)
                        CachedNetworkImage(
                          imageUrl: _resolvedUrl,
                          httpHeaders: headers,
                          fit: BoxFit.cover,
                          errorWidget: (_, __, ___) => Container(
                            color: widget.isDark
                                ? const Color(0xFF222222)
                                : const Color(0xFFE5E9F0),
                            child: const Icon(LucideIcons.film, size: 28),
                          ),
                        )
                      else
                        Container(
                          color: widget.isDark
                              ? const Color(0xFF222222)
                              : const Color(0xFFE5E9F0),
                          child: const Icon(LucideIcons.film, size: 28),
                        ),
                      if (widget.item.vodRemarks.isNotEmpty)
                        Positioned(
                          right: 4,
                          bottom: 4,
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 5,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: Colors.black.withOpacity(0.72),
                              borderRadius: BorderRadius.circular(4),
                            ),
                            child: Text(
                              widget.item.vodRemarks,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 10,
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 5),
              Text(
                widget.item.vodName,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: FontUtils.poppins(
                  fontSize: 12,
                  fontWeight: FontWeight.w500,
                  color: widget.isDark ? Colors.white : const Color(0xFF2C3E50),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
