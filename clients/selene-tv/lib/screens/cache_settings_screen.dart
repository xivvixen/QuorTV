import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../services/cache_settings_service.dart';
import '../services/cache_telemetry.dart';
import '../services/device_env_service.dart';
import '../services/video_cache_manager.dart';

String _formatBytes(int bytes) {
  if (bytes < 0) return '未知';
  if (bytes >= 1024 * 1024 * 1024) {
    return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(2)} GB';
  }
  if (bytes >= 1024 * 1024) {
    return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
  }
  if (bytes >= 1024) {
    return '${(bytes / 1024).toStringAsFixed(0)} KB';
  }
  return '$bytes B';
}

Future<void> showCacheTelemetryDialog(BuildContext context) async {
  await showDialog<void>(
    context: context,
    builder: (ctx) => AnimatedBuilder(
      animation: CacheTelemetry.instance,
      builder: (ctx, _) {
        final logs = CacheTelemetry.instance.entries;
        return AlertDialog(
          title: Row(
            children: [
              const Expanded(
                child: Text(
                  '缓存与离线诊断日志',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
                ),
              ),
              Text(
                '${logs.length} 条',
                style: TextStyle(fontSize: 12, color: Colors.grey[600]),
              ),
            ],
          ),
          content: SizedBox(
            width: double.maxFinite,
            height: 380,
            child: logs.isEmpty
                ? const Center(child: Text('暂无日志记录'))
                : ListView.separated(
                    itemCount: logs.length,
                    separatorBuilder: (_, __) => const Divider(height: 8),
                    itemBuilder: (_, idx) {
                      final log = logs[idx];
                      final isErr = log.level == 'ERROR';
                      return SelectableText(
                        log.formatLine(),
                        style: TextStyle(
                          fontSize: 11,
                          fontFamily: 'monospace',
                          color: isErr ? Colors.redAccent : null,
                        ),
                      );
                    },
                  ),
          ),
          actions: [
            TextButton(
              onPressed: logs.isEmpty
                  ? null
                  : () async {
                      final text = logs.map((e) => e.formatLine()).join('\n');
                      await Clipboard.setData(ClipboardData(text: text));
                      if (ctx.mounted) {
                        ScaffoldMessenger.of(ctx).showSnackBar(
                          const SnackBar(content: Text('已复制全部诊断日志')),
                        );
                      }
                    },
              child: const Text('复制全部'),
            ),
            TextButton(
              onPressed: logs.isEmpty ? null : () => CacheTelemetry.instance.clear(),
              child: const Text('清空'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('关闭'),
            ),
          ],
        );
      },
    ),
  );
}

class CacheSettingsScreen extends StatefulWidget {
  const CacheSettingsScreen({super.key});

  @override
  State<CacheSettingsScreen> createState() => _CacheSettingsScreenState();
}

class _CacheSettingsScreenState extends State<CacheSettingsScreen> {
  int _freeDiskBytes = -1;
  NetworkKind _networkKind = NetworkKind.unknown;

  @override
  void initState() {
    super.initState();
    _refreshDeviceStatus();
  }

  Future<void> _refreshDeviceStatus() async {
    final free = await DeviceEnvService.instance.getAvailableStorageBytes();
    final net = await DeviceEnvService.instance.getNetworkKind();
    if (!mounted) return;
    setState(() {
      _freeDiskBytes = free;
      _networkKind = net;
    });
  }

  String _networkLabel(NetworkKind k) {
    switch (k) {
      case NetworkKind.wifi:
        return 'Wi-Fi';
      case NetworkKind.ethernet:
        return '有线网络';
      case NetworkKind.cellular:
        return '移动网络 (蜂窝)';
      case NetworkKind.none:
        return '离线/无网络';
      case NetworkKind.unknown:
        return '未知';
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return Scaffold(
      appBar: AppBar(
        title: const Text('缓存与下载设置'),
        actions: [
          IconButton(
            tooltip: '诊断日志',
            icon: const Icon(Icons.receipt_long_outlined),
            onPressed: () => showCacheTelemetryDialog(context),
          ),
        ],
      ),
      body: AnimatedBuilder(
        animation: Listenable.merge([
          CacheSettingsService.instance,
          VideoCacheManager.instance,
        ]),
        builder: (context, _) {
          final settings = CacheSettingsService.instance.settings;
          final mgr = VideoCacheManager.instance;
          final manualBytes = mgr.manualTotalBytes;
          final autoBytes = mgr.autoCacheTotalBytes;

          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              // 存储配额概览
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: isDark ? const Color(0xFF1E1E1E) : const Color(0xFFF6F8FA),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: isDark ? const Color(0xFF333333) : const Color(0xFFE0E6EC),
                  ),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        const Text(
                          '存储与网络状态',
                          style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold),
                        ),
                        const Spacer(),
                        Text(
                          _networkLabel(_networkKind),
                          style: const TextStyle(
                            fontSize: 12,
                            color: Color(0xFF27AE60),
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    _statRow('手动离线下载（永不自动清理）',
                        '${mgr.manualEntries.length} 项 · ${_formatBytes(manualBytes)}'),
                    const SizedBox(height: 4),
                    _statRow(
                      '边看边缓存临时空间',
                      '${mgr.autoStreamEntries.length} 项 · ${_formatBytes(autoBytes)} / ${settings.maxTotalCacheMb} MB',
                    ),
                    const SizedBox(height: 4),
                    _statRow('设备剩余可用空间', _formatBytes(_freeDiskBytes)),
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: () async {
                              final res = await mgr.runAutoCleanup(
                                trigger: CleanupTrigger.onLowStorage,
                                forceAllAuto: true,
                              );
                              await _refreshDeviceStatus();
                              if (!context.mounted) return;
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(
                                  content: Text(
                                    '已清理 ${res.deletedCount} 个自动缓存 (${_formatBytes(res.freedBytes)})，手动下载未受影响',
                                  ),
                                ),
                              );
                            },
                            icon: const Icon(Icons.cleaning_services_outlined, size: 16),
                            label: const Text('清理自动缓存（不影响手动下载）'),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 16),

              // 边看边缓存策略
              _sectionTitle('边看边缓存与网络策略'),
              SwitchListTile(
                title: const Text('开启边看边缓存'),
                subtitle: const Text('观看时优先缓存当前位置前后分片，拖动至已缓存区不重复下载'),
                value: settings.streamCacheEnabled,
                onChanged: (v) {
                  CacheSettingsService.instance
                      .updateSettings(settings.copyWith(streamCacheEnabled: v));
                },
              ),
              SwitchListTile(
                title: const Text('仅 Wi-Fi / 有线网络自动缓存'),
                subtitle: const Text('移动网络下暂停后台边看边缓存，避免消耗流量'),
                value: settings.wifiOnlyAutoCache,
                onChanged: (v) {
                  CacheSettingsService.instance
                      .updateSettings(settings.copyWith(wifiOnlyAutoCache: v));
                },
              ),
              SwitchListTile(
                title: const Text('移动网络暂停时弹出提示'),
                subtitle: const Text('切换到移动网络时提示并允许点击「本次继续缓存」'),
                value: settings.promptOnCellular,
                onChanged: (v) {
                  CacheSettingsService.instance
                      .updateSettings(settings.copyWith(promptOnCellular: v));
                },
              ),
              SwitchListTile(
                title: const Text('退出播放后继续缓存本集'),
                subtitle: const Text('关闭后退出即暂停并保留断点，下次进入继续缓存'),
                value: settings.continueCacheOnExit,
                onChanged: (v) {
                  CacheSettingsService.instance
                      .updateSettings(settings.copyWith(continueCacheOnExit: v));
                },
              ),

              const Divider(height: 24),
              _sectionTitle('自动清理保留与定时周期'),
              _sliderTile(
                title: '自动缓存保留时长',
                valueText: settings.retentionHours >= 24
                    ? '${(settings.retentionHours / 24).toStringAsFixed(settings.retentionHours % 24 == 0 ? 0 : 1)} 天 (${settings.retentionHours}h)'
                    : '${settings.retentionHours} 小时',
                value: settings.retentionHours.toDouble(),
                min: CacheSettings.minRetentionHours.toDouble(),
                max: CacheSettings.maxRetentionHours.toDouble(),
                divisions: 30,
                onChanged: (v) {
                  CacheSettingsService.instance.updateSettings(
                      settings.copyWith(retentionHours: v.round()));
                },
              ),
              _sliderTile(
                title: '定时检查清理间隔',
                valueText: '${settings.cleanupIntervalHours} 小时',
                value: settings.cleanupIntervalHours.toDouble(),
                min: CacheSettings.minCleanupIntervalHours.toDouble(),
                max: CacheSettings.maxCleanupIntervalHours.toDouble(),
                divisions: 24,
                onChanged: (v) {
                  CacheSettingsService.instance.updateSettings(
                      settings.copyWith(cleanupIntervalHours: v.round()));
                },
              ),

              const SizedBox(height: 6),
              const Text(
                '自动清理触发时机',
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 4),
              ...CleanupTrigger.values.map(
                (t) => CheckboxListTile(
                  dense: true,
                  title: Text(cleanupTriggerLabel(t)),
                  value: settings.cleanupTriggers.contains(t),
                  onChanged: (checked) {
                    final next = Set<CleanupTrigger>.from(settings.cleanupTriggers);
                    if (checked == true) {
                      next.add(t);
                    } else {
                      next.remove(t);
                    }
                    CacheSettingsService.instance
                        .updateSettings(settings.copyWith(cleanupTriggers: next));
                  },
                ),
              ),

              const Divider(height: 24),
              _sectionTitle('存储空间配额上限'),
              _sliderTile(
                title: '自动缓存总上限',
                valueText: '${settings.maxTotalCacheMb} MB',
                value: settings.maxTotalCacheMb.toDouble(),
                min: CacheSettings.minTotalCacheMb.toDouble(),
                max: CacheSettings.maxTotalCacheMbLimit.toDouble(),
                divisions: 40,
                onChanged: (v) {
                  CacheSettingsService.instance.updateSettings(
                      settings.copyWith(maxTotalCacheMb: v.round()));
                },
              ),
              _sliderTile(
                title: '单集自动缓存上限',
                valueText: '${settings.maxSingleEpisodeMb} MB',
                value: settings.maxSingleEpisodeMb.toDouble(),
                min: CacheSettings.minSingleEpisodeMb.toDouble(),
                max: CacheSettings.maxSingleEpisodeMbLimit.toDouble(),
                divisions: 32,
                onChanged: (v) {
                  CacheSettingsService.instance.updateSettings(
                      settings.copyWith(maxSingleEpisodeMb: v.round()));
                },
              ),
              _sliderTile(
                title: '低空间告警与清理阈值',
                valueText: '${settings.minFreeDiskMb} MB',
                value: settings.minFreeDiskMb.toDouble(),
                min: CacheSettings.minFreeDiskMbFloor.toDouble(),
                max: CacheSettings.maxFreeDiskMbCeiling.toDouble(),
                divisions: 25,
                onChanged: (v) {
                  CacheSettingsService.instance.updateSettings(
                      settings.copyWith(minFreeDiskMb: v.round()));
                },
              ),

              const Divider(height: 24),
              _sectionTitle('手势引导与诊断'),
              ListTile(
                leading: const Icon(Icons.touch_app_outlined),
                title: const Text('重置首次播放手势引导'),
                subtitle: const Text('重新显示竖屏上下滑切集与横屏亮度/音量提示'),
                onTap: () async {
                  await CacheSettingsService.instance.resetGestureGuides();
                  if (!context.mounted) return;
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('已重置，下次播放时将再次展示手势引导')),
                  );
                },
              ),
              ListTile(
                leading: const Icon(Icons.bug_report_outlined),
                title: const Text('查看缓存命中与离线播放诊断日志'),
                subtitle: Text('当前记录 ${CacheTelemetry.instance.entries.length} 条关键事件'),
                onTap: () => showCacheTelemetryDialog(context),
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _statRow(String label, String value) {
    return Row(
      children: [
        Expanded(
          child: Text(label, style: const TextStyle(fontSize: 12.5)),
        ),
        Text(
          value,
          style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600),
        ),
      ],
    );
  }

  Widget _sectionTitle(String title) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Text(
        title,
        style: const TextStyle(
          fontSize: 14,
          fontWeight: FontWeight.bold,
          color: Color(0xFF27AE60),
        ),
      ),
    );
  }

  Widget _sliderTile({
    required String title,
    required String valueText,
    required double value,
    required double min,
    required double max,
    required int divisions,
    required ValueChanged<double> onChanged,
  }) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 6, 16, 0),
          child: Row(
            children: [
              Expanded(child: Text(title, style: const TextStyle(fontSize: 14))),
              Text(
                valueText,
                style: const TextStyle(
                  fontSize: 13,
                  color: Color(0xFF27AE60),
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
          ),
        ),
        Slider(
          value: value.clamp(min, max),
          min: min,
          max: max,
          divisions: divisions,
          activeColor: const Color(0xFF27AE60),
          onChanged: onChanged,
        ),
      ],
    );
  }
}
