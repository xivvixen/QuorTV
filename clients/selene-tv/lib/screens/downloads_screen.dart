import 'dart:async';
import 'package:flutter/material.dart';
import '../models/video_cache_entry.dart';
import '../services/cache_settings_service.dart';
import '../services/device_env_service.dart';
import '../services/video_cache_manager.dart';
import 'cache_settings_screen.dart';
import 'player_screen.dart';
import '../widgets/tv_focusable.dart';
class DownloadsScreen extends StatefulWidget {
  final int initialTab;

  const DownloadsScreen({
    super.key,
    this.initialTab = 0,
  });

  @override
  State<DownloadsScreen> createState() => _DownloadsScreenState();
}

class _DownloadsScreenState extends State<DownloadsScreen>
    with SingleTickerProviderStateMixin {
  late final TabController _tabController;
  int _freeDiskBytes = -1;
  int _totalDiskBytes = -1;
  bool _selectMode = false;
  final Set<String> _selected = {};
  Timer? _tick;
  bool _wallMode = false;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(
      length: 2,
      vsync: this,
      initialIndex: widget.initialTab.clamp(0, 1),
    );
    _tabController.addListener(() {
      if (mounted) setState(() {});
    });
    VideoCacheManager.instance.init();
    VideoCacheManager.instance.addListener(_onChanged);
    _refreshFreeSpace();
    // 1s tick：刷新速度/剩余时间显示
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted && VideoCacheManager.instance.manualPendingCount > 0) {
        setState(() {});
      }
    });
  }

  @override
  void dispose() {
    _tick?.cancel();
    _tabController.dispose();
    VideoCacheManager.instance.removeListener(_onChanged);
    super.dispose();
  }

  void _onChanged() {
    if (mounted) setState(() {});
  }

  Future<void> _refreshFreeSpace() async {
    final free = await DeviceEnvService.instance.getAvailableStorageBytes();
    final total = await DeviceEnvService.instance.getTotalStorageBytes();
    if (mounted) {
      setState(() {
        _freeDiskBytes = free;
        _totalDiskBytes = total;
      });
    }
  }

  String _formatBytes(int bytes) {
    if (bytes < 0) return '未知';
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

  String _formatEta(int? sec) {
    if (sec == null || sec <= 0) return '--';
    if (sec < 60) return sec.toString() + ' 秒';
    final min = sec ~/ 60;
    if (min < 60) {
      final rem = sec % 60;
      return rem > 0 ? min.toString() + ' 分 ' + rem.toString() + ' 秒' : min.toString() + ' 分钟';
    }
    final h = min ~/ 60;
    return h.toString() + ' 小时 ' + (min % 60).toString() + ' 分';
  }

  Color _statusColor(CacheEntryStatus status) {
    switch (status) {
      case CacheEntryStatus.completed:
        return const Color(0xFF27AE60);
      case CacheEntryStatus.playable:
        return const Color(0xFF00A878);
      case CacheEntryStatus.caching:
      case CacheEntryStatus.queued:
        return Colors.blue;
      case CacheEntryStatus.paused:
        return Colors.amber[700]!;
      case CacheEntryStatus.failed:
        return Colors.redAccent;
      case CacheEntryStatus.cancelled:
        return Colors.orange;
    }
  }

  void _openEntryPlayer(VideoCacheEntry entry) {
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => PlayerScreen(
          title: entry.title,
          source: entry.source,
          id: entry.vodId,
          cacheEntryId: entry.id,
          localFilePath: entry.localEntryPath,
        ),
      ),
    );
  }

  Future<void> _confirmDeleteAll() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('删除全部手动下载？'),
        content: const Text('将删除全部手动下载的离线影片（不影响边看边缓存），不可恢复。'),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('取消')),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('删除',
                style: TextStyle(color: Colors.redAccent)),
          ),
        ],
      ),
    );
    if (ok == true) {
      final n = await VideoCacheManager.instance.deleteAllManualDownloads();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text('已删除 ' + n.toString() + ' 个下载任务')));
      }
    }
  }

  Future<void> _confirmDeleteSelected() async {
    if (_selected.isEmpty) return;
    final n = await VideoCacheManager.instance
        .deleteManualEntries(_selected.toList());
    setState(() {
      _selected.clear();
      if (_selected.isEmpty) _selectMode = false;
    });
    if (mounted) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text('已删除 ' + n.toString() + ' 项')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final mgr = VideoCacheManager.instance;
    final settings = CacheSettingsService.instance.settings;
    final manualList = mgr.manualEntries
      ..sort((a, b) {
        final byVod = a.vodId.compareTo(b.vodId);
        if (byVod != 0) return byVod;
        return a.episodeIndex.compareTo(b.episodeIndex);
      });
    final autoList = mgr.autoStreamEntries;
    final isDark = Theme.of(context).brightness == Brightness.dark;

    return Scaffold(
      appBar: AppBar(
        title: Text(_selectMode
            ? '已选 ${_selected.length} 项'
            : '离线下载与缓存管理'),
        actions: [
          if (_selectMode)
            TextButton(
              onPressed: () {
                final allSel = manualList.length == _selected.length &&
                    manualList.isNotEmpty;
                setState(() {
                  if (allSel) {
                    _selected.clear();
                  } else {
                    _selected
                      ..clear()
                      ..addAll(manualList.map((e) => e.id));
                  }
                });
              },
              child: Text(manualList.length == _selected.length &&
                      manualList.isNotEmpty
                  ? '取消全选'
                  : '全选'),
            ),
          if (_selectMode)
            TextButton(
              onPressed:
                  _selected.isEmpty ? null : () => _confirmDeleteSelected(),
              child: const Text('删除',
                  style: TextStyle(color: Colors.redAccent)),
            ),
          if (_selectMode)
            TextButton(
              onPressed: () => setState(() {
                _selectMode = false;
                _selected.clear();
              }),
              child: const Text('退出'),
            ),
          if (!_selectMode)
            IconButton(
              tooltip: '批量管理',
              icon: const Icon(Icons.checklist_rounded),
              onPressed: manualList.isEmpty
                  ? null
                  : () => setState(() => _selectMode = true),
            ),
          if (!_selectMode && _tabController.index == 0)
            IconButton(
              tooltip: _wallMode ? '切换到逐集列表' : '切换到海报墙',
              icon: Icon(_wallMode
                  ? Icons.view_list_rounded
                  : Icons.grid_view_rounded),
              onPressed: () => setState(() => _wallMode = !_wallMode),
            ),
          if (!_selectMode)
          IconButton(
            tooltip: '诊断日志',
            icon: const Icon(Icons.receipt_long_outlined),
            onPressed: () => showCacheTelemetryDialog(context),
          ),
          IconButton(
            tooltip: '缓存设置',
            icon: const Icon(Icons.settings_outlined),
            onPressed: () {
              Navigator.push(
                context,
                MaterialPageRoute(builder: (_) => const CacheSettingsScreen()),
              ).then((_) => _refreshFreeSpace());
            },
          ),
        ],
        bottom: TabBar(
          controller: _tabController,
          indicatorColor: const Color(0xFF27AE60),
          labelColor: const Color(0xFF27AE60),
          unselectedLabelColor: isDark ? Colors.grey[400] : Colors.grey[700],
          tabs: [
            Tab(text: '手动下载 (' + manualList.length.toString() + ')'),
            Tab(text: '边看边缓存 (' + autoList.length.toString() + ')'),
          ],
        ),
      ),
      body: Column(
        children: [
          _buildStorageAndOverall(mgr, settings, isDark, manualList.length),
          Expanded(
            child: TabBarView(
              controller: _tabController,
              children: [
                _buildEntryList(
                  entries: manualList,
                  emptyText:
                      '暂无手动下载\n在播放页点击「下载本集」或「缓存选集」保存离线视频（永不自动清理）',
                  isDark: isDark,
                  selectable: true,
                ),
                _buildEntryList(
                  entries: autoList,
                  emptyText:
                      '暂无边看边缓存\n播放视频时会自动缓存当前进度前后分片与下一集首段，支持拖拽零重复拉取与自动清理',
                  isDark: isDark,
                  selectable: false,
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildStorageAndOverall(dynamic mgr, CacheSettings settings,
      bool isDark, int manualCount) {
    final usedManual = mgr.manualTotalBytes as int;
    final usedAuto = mgr.autoCacheTotalBytes as int;
    final overall = mgr.manualOverallProgress as double;
    final speed = mgr.manualAggregateSpeedBytesPerSec as int;
    final eta = mgr.manualAggregateEtaSeconds as int?;
    final pending = mgr.manualPendingCount as int;
    final usedTotal = usedManual + usedAuto;
    final manualListEmpty = manualCount == 0;

    final double diskUsedFrac =
        (_totalDiskBytes > 0 && _freeDiskBytes >= 0)
            ? (1 - _freeDiskBytes / _totalDiskBytes).clamp(0.0, 1.0)
            : 0.0;

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 10),
      color: isDark ? const Color(0xFF19191B) : const Color(0xFFF3F6F9),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // 存储空间：剩余 / 总量
          Row(
            children: [
              Icon(Icons.sd_storage_outlined,
                  size: 15, color: isDark ? Colors.grey[400] : Colors.grey[700]),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  '存储空间：剩余 ' +
                      _formatBytes(_freeDiskBytes) +
                      ' / 共 ' +
                      _formatBytes(_totalDiskBytes) +
                      '（缓存占用 手动 ' +
                      _formatBytes(usedManual) +
                      ' + 自动 ' +
                      _formatBytes(usedAuto) +
                      '）',
                  maxLines: 2,
                  style: TextStyle(
                    fontSize: 11.5,
                    color: isDark ? Colors.grey[300] : Colors.grey[800],
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          ClipRRect(
            borderRadius: BorderRadius.circular(3),
            child: LinearProgressIndicator(
              value: diskUsedFrac,
              minHeight: 5,
              color: diskUsedFrac > 0.9 ? Colors.redAccent : const Color(0xFF27AE60),
              backgroundColor:
                  isDark ? const Color(0xFF333333) : const Color(0xFFE0E5EB),
            ),
          ),
          if (pending > 0 || usedTotal > 0) ...[
            const SizedBox(height: 10),
            Row(
              children: [
                const Text('总体下载进度',
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                const Spacer(),
                Text(
                  (overall * 100).toStringAsFixed(1) + '%',
                  style: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                      color: Color(0xFF27AE60)),
                ),
                const SizedBox(width: 10),
                Text(
                  speed > 0
                      ? _formatBytes(speed) + '/s · 剩余 ' + _formatEta(eta)
                      : (pending > 0 ? '等待中…' : '空闲'),
                  style: TextStyle(
                      fontSize: 11.5,
                      color: isDark ? Colors.grey[400] : Colors.grey[600]),
                ),
              ],
            ),
            const SizedBox(height: 5),
            ClipRRect(
              borderRadius: BorderRadius.circular(3),
              child: LinearProgressIndicator(
                value: overall,
                minHeight: 5,
                color: const Color(0xFF3b82f6),
                backgroundColor:
                    isDark ? const Color(0xFF333333) : const Color(0xFFE0E5EB),
              ),
            ),
          ],
          const SizedBox(height: 8),
          // 批量操作按钮
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              _batchButton(
                icon: Icons.play_circle_outline,
                label: '全部开始',
                onTap: () async {
                  await mgr.resumeAllManualDownloads();
                  await _refreshFreeSpace();
                },
              ),
              _batchButton(
                icon: Icons.pause_circle_outline,
                label: '全部暂停',
                onTap: () => mgr.pauseAllManualDownloads(),
              ),
              _batchButton(
                icon: Icons.select_all,
                label: '全选管理',
                onTap: manualListEmpty
                    ? null
                    : () => setState(() => _selectMode = true),
              ),
              _batchButton(
                icon: Icons.delete_sweep_outlined,
                label: '全部删除',
                danger: true,
                onTap: manualListEmpty ? null : () => _confirmDeleteAll(),
              ),
              _batchButton(
                icon: Icons.cleaning_services_outlined,
                label: '清理自动缓存',
                onTap: () async {
                  final res = await mgr.runAutoCleanup(
                    trigger: CleanupTrigger.onLowStorage,
                    forceAllAuto: true,
                  );
                  await _refreshFreeSpace();
                  if (!context.mounted) return;
                  ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(
                      content: Text('清理 ' +
                          res.deletedCount.toString() +
                          ' 个边看边缓存 (' +
                          _formatBytes(res.freedBytes) +
                          ')，手动下载保留完好'),
                    ),
                  );
                },
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _batchButton({
    required IconData icon,
    required String label,
    VoidCallback? onTap,
    bool danger = false,
  }) {
    final color = onTap == null
        ? Colors.grey
        : (danger ? Colors.redAccent : const Color(0xFF27AE60));
    return TvFocusable(
        borderRadius: BorderRadius.circular(12),
        focusScale: 1.01,
        onPressed: onTap,
        child: InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: color.withValues(alpha: 0.5)),
          color: color.withValues(alpha: onTap == null ? 0.0 : 0.08),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 15, color: color),
            const SizedBox(width: 4),
            Text(label,
                style: TextStyle(fontSize: 12, color: color, fontWeight: FontWeight.w600)),
          ],
        ),
      ),
    ),
      );
  }

  Widget _buildEntryList({
    required List<VideoCacheEntry> entries,
    required String emptyText,
    required bool isDark,
    required bool selectable,
  }) {
    final mgr = VideoCacheManager.instance;
    if (entries.isNotEmpty && selectable && _wallMode) {
      return _buildPosterWall(entries, isDark);
    }
    if (entries.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Text(
            emptyText,
            style: const TextStyle(color: Colors.grey, height: 1.5),
            textAlign: TextAlign.center,
          ),
        ),
      );
    }

    return ListView.separated(
      padding: const EdgeInsets.all(14),
      itemCount: entries.length,
      separatorBuilder: (_, __) => const SizedBox(height: 10),
      itemBuilder: (context, index) {
        final entry = entries[index];
        final isComplete = entry.status == CacheEntryStatus.completed;
        final isPlayable = entry.hasPlayableCache;
        final isActive = entry.status == CacheEntryStatus.caching ||
            entry.status == CacheEntryStatus.queued;
        final isProtected = entry.id == mgr.activePlaybackEntryId ||
            entry.id == mgr.protectedPreloadEntryId;
        final speed = entry.status == CacheEntryStatus.caching
            ? mgr.speedBytesPerSecond(entry.id)
            : 0.0;
        final eta = entry.status == CacheEntryStatus.caching
            ? mgr.etaSecondsFor(entry.id)
            : null;
        final checked = _selected.contains(entry.id);

        final statusLabel = entry.status == CacheEntryStatus.queued
            ? '等待中'
            : entry.status == CacheEntryStatus.caching
                ? '下载中'
                : entry.status == CacheEntryStatus.paused
                    ? '已暂停'
                    : entry.statusDisplayText;

        return TvFocusable(
        borderRadius: BorderRadius.circular(12),
        focusScale: 1.01,
        onPressed: selectable && _selectMode
              ? () => setState(() {
                    checked ? _selected.remove(entry.id) : _selected.add(entry.id);
                  })
              : null,
        child: InkWell(
          onTap: selectable && _selectMode
              ? () => setState(() {
                    checked ? _selected.remove(entry.id) : _selected.add(entry.id);
                  })
              : null,
          child: Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: isDark ? const Color(0xFF1E1E1E) : const Color(0xFFF6F7F9),
              borderRadius: BorderRadius.circular(12),
              border: Border.all(
                color: checked
                    ? const Color(0xFF27AE60)
                    : (isDark ? const Color(0xFF333333) : const Color(0xFFE0E5EB)),
                width: checked ? 1.6 : 1,
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    if (selectable && _selectMode) ...[
                      Icon(
                        checked
                            ? Icons.check_circle
                            : Icons.radio_button_unchecked,
                        size: 20,
                        color: checked ? const Color(0xFF27AE60) : Colors.grey,
                      ),
                      const SizedBox(width: 8),
                    ],
                    if (entry.poster.isNotEmpty)
                      ClipRRect(
                        borderRadius: BorderRadius.circular(6),
                        child: Image.network(
                          entry.poster,
                          width: 44,
                          height: 60,
                          fit: BoxFit.cover,
                          errorBuilder: (_, __, ___) => Container(
                            width: 44,
                            height: 60,
                            color: Colors.grey[800],
                            child: const Icon(Icons.movie_outlined,
                                color: Colors.white54),
                          ),
                        ),
                      ),
                    if (entry.poster.isNotEmpty) const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Expanded(
                                child: Text(
                                  entry.title + ' · ' + entry.episodeTitle,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(
                                    fontWeight: FontWeight.w600,
                                    fontSize: 14,
                                  ),
                                ),
                              ),
                              Container(
                                padding: const EdgeInsets.symmetric(
                                    horizontal: 7, vertical: 2),
                                decoration: BoxDecoration(
                                  color: _statusColor(entry.status)
                                      .withValues(alpha: 0.14),
                                  borderRadius: BorderRadius.circular(10),
                                ),
                                child: Text(
                                  statusLabel,
                                  style: TextStyle(
                                    fontSize: 10.5,
                                    color: _statusColor(entry.status),
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4),
                          Text(
                            (entry.category == CacheCategory.manualDownload
                                    ? '手动下载'
                                    : '边看边缓存') +
                                ' · ' +
                                entry.sourceName +
                                (isProtected ? ' · 保护中' : ''),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style:
                                const TextStyle(fontSize: 12, color: Colors.grey),
                          ),
                          const SizedBox(height: 4),
                          // 已下载 / 总大小 · 速度 · 剩余时间
                          Text(
                            _formatBytes(entry.downloadedBytes) +
                                ' / ' +
                                (entry.totalBytes > 0
                                    ? _formatBytes(entry.totalBytes)
                                    : (entry.totalSegments > 0
                                        ? '约 ' +
                                            _formatBytes(
                                                entry.totalSegments * 512 * 1024)
                                        : '未知')) +
                                (entry.totalSegments > 0
                                    ? ' · ' +
                                        entry.completedSegments.toString() +
                                        '/' +
                                        entry.totalSegments.toString() +
                                        ' 分片'
                                    : '') +
                                (entry.status == CacheEntryStatus.caching
                                    ? ' · ' +
                                        (speed > 0
                                            ? _formatBytes(speed.toInt()) + '/s'
                                            : '--') +
                                        ' · 剩 ' +
                                        _formatEta(eta)
                                    : ''),
                            style: const TextStyle(
                                fontSize: 11.5, color: Colors.grey),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                LinearProgressIndicator(
                  value: isComplete ? 1.0 : entry.progress.clamp(0.0, 1.0),
                  minHeight: 4,
                  borderRadius: BorderRadius.circular(2),
                  color: _statusColor(entry.status),
                  backgroundColor:
                      isDark ? const Color(0xFF333333) : const Color(0xFFE0E5EB),
                ),
                if (entry.errorMessage != null &&
                    entry.errorMessage!.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: Text(
                      entry.errorMessage!,
                      style: const TextStyle(
                        fontSize: 11.5,
                        color: Colors.redAccent,
                      ),
                    ),
                  ),
                if (!(_selectMode && selectable)) ...[
                  const SizedBox(height: 6),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      if (isPlayable)
                        TextButton.icon(
                          onPressed: () => _openEntryPlayer(entry),
                          icon: const Icon(Icons.play_arrow_rounded, size: 18),
                          label: Text(isComplete ? '离线播放' : '本地回看'),
                        ),
                      if (isActive)
                        TextButton(
                          onPressed: () => mgr.cancelEntry(entry.id),
                          child: const Text('暂停'),
                        ),
                      if (entry.status == CacheEntryStatus.paused ||
                          entry.status == CacheEntryStatus.failed ||
                          entry.status == CacheEntryStatus.cancelled ||
                          entry.status == CacheEntryStatus.playable)
                        TextButton(
                          onPressed: () => mgr.resumeOrRetryEntry(entry.id),
                          child: const Text('继续下载'),
                        ),
                      TextButton(
                        onPressed: () => mgr.deleteEntry(entry.id),
                        child: const Text(
                          '删除',
                          style: TextStyle(color: Colors.redAccent),
                        ),
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        ),
      );
      },
    );
  }

  // ===== 海报墙：按剧聚合，避免多集平铺翻很久 =====
  String _showKeyOf(VideoCacheEntry e) {
    if (e.vodId.isNotEmpty) return 'v:' + e.vodId;
    final t = e.cleanTitle.isNotEmpty ? e.cleanTitle : e.title;
    return 't:' + t;
  }

  String _showNameOf(VideoCacheEntry e) =>
      e.cleanTitle.isNotEmpty ? e.cleanTitle : e.title;

  Widget _buildPosterWall(List<VideoCacheEntry> entries, bool isDark) {
    final groups = <String, List<VideoCacheEntry>>{};
    for (final e in entries) {
      groups.putIfAbsent(_showKeyOf(e), () => <VideoCacheEntry>[]).add(e);
    }
    final shows = groups.entries.toList()
      ..sort((a, b) => _showNameOf(a.value.first)
          .compareTo(_showNameOf(b.value.first)));

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(18, 10, 18, 0),
          child: Row(
            children: [
              Text(
                '共 ' +
                    shows.length.toString() +
                    ' 部 · ' +
                    entries.length.toString() +
                    ' 集',
                style: TextStyle(
                  fontSize: 12,
                  color: isDark ? Colors.grey[400] : Colors.grey[600],
                ),
              ),
              const Spacer(),
              Text(
                '点海报看剧集',
                style: TextStyle(
                  fontSize: 12,
                  color: isDark ? Colors.grey[500] : Colors.grey[500],
                ),
              ),
            ],
          ),
        ),
        Expanded(
          child: GridView.builder(
            padding: const EdgeInsets.fromLTRB(18, 12, 18, 28),
            gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
              maxCrossAxisExtent: 156,
              mainAxisSpacing: 18,
              crossAxisSpacing: 16,
              childAspectRatio: 0.54,
            ),
            itemCount: shows.length,
            itemBuilder: (context, index) =>
                _posterCard(shows[index].key, shows[index].value, isDark),
          ),
        ),
      ],
    );
  }

  Widget _posterCard(String key, List<VideoCacheEntry> rawEps, bool isDark) {
    final eps = List<VideoCacheEntry>.from(rawEps)
      ..sort((a, b) => a.episodeIndex.compareTo(b.episodeIndex));
    final head = eps.first;
    final name = _showNameOf(head);
    final done =
        eps.where((e) => e.status == CacheEntryStatus.completed).length;
    final playable = eps.where((e) => e.hasPlayableCache).length;
    final total = eps.length;
    final loading = eps
        .where((e) =>
            e.status == CacheEntryStatus.caching ||
            e.status == CacheEntryStatus.queued)
        .length;
    final progress = total == 0
        ? 0.0
        : eps.fold<double>(
                0.0, (s, e) => s + e.progress.clamp(0.0, 1.0)) /
            total;

    return TvFocusable(
      borderRadius: BorderRadius.circular(12),
      focusScale: 1.02,
      onPressed: () => _openShowSheet(key),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: ClipRRect(
              borderRadius: BorderRadius.circular(10),
              child: Stack(
                fit: StackFit.expand,
                children: [
                  if (head.poster.isNotEmpty)
                    Image.network(
                      head.poster,
                      fit: BoxFit.cover,
                      errorBuilder: (_, __, ___) => Container(
                        color: isDark
                            ? const Color(0xFF232323)
                            : const Color(0xFFE5E9EE),
                        child: const Icon(Icons.movie_outlined,
                            color: Colors.white54, size: 34),
                      ),
                    )
                  else
                    Container(
                      color: isDark
                          ? const Color(0xFF232323)
                          : const Color(0xFFE5E9EE),
                      child: const Icon(Icons.movie_outlined,
                          color: Colors.white54, size: 34),
                    ),
                  Positioned(
                    left: 0,
                    right: 0,
                    bottom: 0,
                    child: Container(
                      padding: const EdgeInsets.fromLTRB(8, 16, 8, 7),
                      decoration: const BoxDecoration(
                        gradient: LinearGradient(
                          begin: Alignment.topCenter,
                          end: Alignment.bottomCenter,
                          colors: [Colors.transparent, Colors.black87],
                        ),
                      ),
                      child: Text(
                        playable.toString() + '/' + total.toString() + ' 集可看',
                        style: const TextStyle(
                            fontSize: 11,
                            color: Colors.white,
                            fontWeight: FontWeight.w600),
                      ),
                    ),
                  ),
                  if (loading > 0)
                    Positioned(
                      top: 7,
                      right: 7,
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 7, vertical: 2),
                        decoration: BoxDecoration(
                          color: Colors.blue.withValues(alpha: 0.9),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text(
                          '下载中 ' + loading.toString(),
                          style: const TextStyle(
                              fontSize: 10.5, color: Colors.white),
                        ),
                      ),
                    )
                  else if (total > 0 && done == total)
                    Positioned(
                      top: 7,
                      right: 7,
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 7, vertical: 2),
                        decoration: BoxDecoration(
                          color: const Color(0xFF27AE60).withValues(alpha: 0.92),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: const Text('已完结',
                            style:
                                TextStyle(fontSize: 10.5, color: Colors.white)),
                      ),
                    ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 7),
          Text(
            name,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
                fontSize: 13, fontWeight: FontWeight.w600, height: 1.25),
          ),
          const SizedBox(height: 5),
          ClipRRect(
            borderRadius: BorderRadius.circular(2),
            child: LinearProgressIndicator(
              value: progress,
              minHeight: 3,
              color: const Color(0xFF27AE60),
              backgroundColor:
                  isDark ? const Color(0xFF333333) : const Color(0xFFE0E5EB),
            ),
          ),
        ],
      ),
    );
  }

  void _openShowSheet(String key) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Theme.of(context).cardColor,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (sheetCtx) {
        return StatefulBuilder(
          builder: (ctx, setSheet) {
            final mgr = VideoCacheManager.instance;
            final list = mgr.manualEntries
                .where((e) => _showKeyOf(e) == key)
                .toList()
              ..sort((a, b) => a.episodeIndex.compareTo(b.episodeIndex));
            if (list.isEmpty) {
              return const SizedBox(
                  height: 150, child: Center(child: Text('该剧已无下载记录')));
            }
            final head = list.first;
            final name = _showNameOf(head);
            final isDark = Theme.of(ctx).brightness == Brightness.dark;
            final playable = list.where((e) => e.hasPlayableCache).length;
            return SafeArea(
              child: SizedBox(
                height: MediaQuery.of(ctx).size.height * 0.78,
                child: Column(
                  children: [
                    Padding(
                      padding: const EdgeInsets.fromLTRB(20, 16, 10, 12),
                      child: Row(
                        children: [
                          if (head.poster.isNotEmpty)
                            ClipRRect(
                              borderRadius: BorderRadius.circular(6),
                              child: Image.network(
                                head.poster,
                                width: 44,
                                height: 62,
                                fit: BoxFit.cover,
                                errorBuilder: (_, __, ___) =>
                                    const SizedBox(width: 44, height: 62),
                              ),
                            ),
                          if (head.poster.isNotEmpty) const SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(name,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                        fontSize: 17,
                                        fontWeight: FontWeight.w700)),
                                const SizedBox(height: 4),
                                Text(
                                  '共 ' +
                                      list.length.toString() +
                                      ' 集 · 已可看 ' +
                                      playable.toString() +
                                      ' 集',
                                  style: const TextStyle(
                                      fontSize: 12, color: Colors.grey),
                                ),
                              ],
                            ),
                          ),
                          TvFocusable(
                            borderRadius: BorderRadius.circular(24),
                            focusScale: 1.08,
                            onPressed: () async {
                              final ids = list.map((e) => e.id).toList();
                              for (final id in ids) {
                                await mgr.deleteEntry(id);
                              }
                              if (ctx.mounted) Navigator.pop(ctx);
                            },
                            child: const Padding(
                              padding: EdgeInsets.all(10),
                              child: Icon(Icons.delete_sweep_outlined,
                                  color: Colors.redAccent),
                            ),
                          ),
                          TvFocusable(
                            borderRadius: BorderRadius.circular(24),
                            focusScale: 1.08,
                            onPressed: () => Navigator.pop(ctx),
                            child: const Padding(
                              padding: EdgeInsets.all(10),
                              child: Icon(Icons.close),
                            ),
                          ),
                        ],
                      ),
                    ),
                    Divider(
                        height: 1,
                        color: isDark
                            ? const Color(0xFF2A2A2A)
                            : const Color(0xFFE8EBEF)),
                    Expanded(
                      child: ListView.separated(
                        padding: const EdgeInsets.symmetric(vertical: 8),
                        itemCount: list.length,
                        separatorBuilder: (_, __) => Divider(
                            height: 1,
                            indent: 20,
                            endIndent: 20,
                            color: isDark
                                ? const Color(0xFF242424)
                                : const Color(0xFFF0F2F5)),
                        itemBuilder: (_, i) {
                          final e = list[i];
                          final label = e.episodeTitle.isNotEmpty
                              ? e.episodeTitle
                              : '第 ' + (i + 1).toString() + ' 集';
                          return TvFocusable(
                            borderRadius: BorderRadius.circular(10),
                            focusScale: 1.01,
                            onPressed: e.hasPlayableCache
                                ? () {
                                    Navigator.pop(ctx);
                                    _openEntryPlayer(e);
                                  }
                                : null,
                            child: ListTile(
                              dense: true,
                              title: Text(label,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis),
                              subtitle: Text(
                                e.statusDisplayText +
                                    ' · ' +
                                    _formatBytes(e.downloadedBytes) +
                                    (e.totalBytes > 0
                                        ? ' / ' + _formatBytes(e.totalBytes)
                                        : ''),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(fontSize: 12),
                              ),
                              trailing: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  if (e.hasPlayableCache)
                                    IconButton(
                                      tooltip: '播放',
                                      icon: const Icon(
                                          Icons.play_arrow_rounded),
                                      onPressed: () {
                                        Navigator.pop(ctx);
                                        _openEntryPlayer(e);
                                      },
                                    ),
                                  if (e.status == CacheEntryStatus.paused ||
                                      e.status == CacheEntryStatus.failed ||
                                      e.status ==
                                          CacheEntryStatus.cancelled ||
                                      e.status == CacheEntryStatus.playable)
                                    IconButton(
                                      tooltip: '继续下载',
                                      icon: const Icon(Icons.download_rounded),
                                      onPressed: () async {
                                        await mgr.resumeOrRetryEntry(e.id);
                                        setSheet(() {});
                                      },
                                    ),
                                  IconButton(
                                    tooltip: '删除',
                                    icon: const Icon(Icons.delete_outline,
                                        color: Colors.redAccent),
                                    onPressed: () async {
                                      await mgr.deleteEntry(e.id);
                                      setSheet(() {});
                                    },
                                  ),
                                ],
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

}


