import 'package:flutter/material.dart';

import '../services/danmaku_service.dart';

class DanmakuSettingsSheet extends StatefulWidget {
  final DanmakuSettingsData initialSettings;
  final ValueChanged<DanmakuSettingsData> onSettingsChanged;
  final String currentProvider;
  final String currentMediaTitle;
  final int commentCount;
  final List<DanmakuCandidate> candidates;
  final String defaultKeyword;
  final Future<void> Function(DanmakuCandidate cand) onPickCandidate;
  final Future<List<DanmakuCandidate>> Function(String keyword) onSearchKeyword;

  const DanmakuSettingsSheet({
    super.key,
    required this.initialSettings,
    required this.onSettingsChanged,
    required this.currentProvider,
    required this.currentMediaTitle,
    required this.commentCount,
    required this.candidates,
    required this.defaultKeyword,
    required this.onPickCandidate,
    required this.onSearchKeyword,
  });

  static Future<void> show(
    BuildContext context, {
    required bool isPC,
    required DanmakuSettingsData initialSettings,
    required ValueChanged<DanmakuSettingsData> onSettingsChanged,
    required String currentProvider,
    required String currentMediaTitle,
    required int commentCount,
    required List<DanmakuCandidate> candidates,
    required String defaultKeyword,
    required Future<void> Function(DanmakuCandidate cand) onPickCandidate,
    required Future<List<DanmakuCandidate>> Function(String keyword)
        onSearchKeyword,
  }) {
    final child = DanmakuSettingsSheet(
      initialSettings: initialSettings,
      onSettingsChanged: onSettingsChanged,
      currentProvider: currentProvider,
      currentMediaTitle: currentMediaTitle,
      commentCount: commentCount,
      candidates: candidates,
      defaultKeyword: defaultKeyword,
      onPickCandidate: onPickCandidate,
      onSearchKeyword: onSearchKeyword,
    );
    if (isPC) {
      return showDialog(
        context: context,
        builder: (_) => Dialog(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680, maxHeight: 580),
            child: child,
          ),
        ),
      );
    }
    return showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (_) => DraggableScrollableSheet(
        initialChildSize: 0.78,
        minChildSize: 0.5,
        maxChildSize: 0.92,
        expand: false,
        builder: (_, __) => child,
      ),
    );
  }

  @override
  State<DanmakuSettingsSheet> createState() => _DanmakuSettingsSheetState();
}

class _DanmakuSettingsSheetState extends State<DanmakuSettingsSheet> {
  late DanmakuSettingsData _settings;
  late TextEditingController _kwCtrl;
  List<DanmakuCandidate>? _customCandidates;
  bool _searching = false;
  String _pickingKey = '';

  @override
  void initState() {
    super.initState();
    _settings = widget.initialSettings;
    _kwCtrl = TextEditingController(text: widget.defaultKeyword);
  }

  @override
  void dispose() {
    _kwCtrl.dispose();
    super.dispose();
  }

  void _update(DanmakuSettingsData next) {
    setState(() => _settings = next);
    widget.onSettingsChanged(next);
  }

  Future<void> _doSearch() async {
    final kw = _kwCtrl.text.trim();
    if (kw.isEmpty) return;
    setState(() => _searching = true);
    try {
      final list = await widget.onSearchKeyword(kw);
      if (mounted) setState(() => _customCandidates = list);
    } finally {
      if (mounted) setState(() => _searching = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final cands = _customCandidates ?? widget.candidates;
    return Material(
      color: Theme.of(context).dialogBackgroundColor,
      borderRadius: BorderRadius.circular(16),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: ListView(
          children: [
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('弹幕来源与显示设置',
                          style: TextStyle(
                              fontSize: 16, fontWeight: FontWeight.bold)),
                      const SizedBox(height: 2),
                      Text(
                        '当前命中：${widget.currentProvider.isEmpty ? '-' : widget.currentProvider} · ${widget.currentMediaTitle.isEmpty ? '未匹配' : widget.currentMediaTitle}（${widget.commentCount} 条）',
                        style: TextStyle(fontSize: 12, color: Colors.grey[500]),
                      ),
                    ],
                  ),
                ),
                IconButton(
                  icon: const Icon(Icons.close),
                  onPressed: () => Navigator.of(context).pop(),
                ),
              ],
            ),
            const SizedBox(height: 12),
            const Text('启用弹幕平台',
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
            const SizedBox(height: 6),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: DanmakuSettingsData.allSources.map((key) {
                final selected = _settings.enabledSources.contains(key);
                return FilterChip(
                  label: Text(DanmakuSettingsData.sourceDisplayMap[key] ?? key,
                      style: const TextStyle(fontSize: 12)),
                  selected: selected,
                  onSelected: (v) {
                    final next = List<String>.from(_settings.enabledSources);
                    if (v) {
                      if (!next.contains(key)) next.add(key);
                    } else {
                      if (next.length <= 1) return;
                      next.remove(key);
                    }
                    _update(_settings.copyWith(enabledSources: next));
                  },
                );
              }).toList(),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _kwCtrl,
                    decoration: const InputDecoration(
                      hintText: '输入片名手动重搜弹幕...',
                      isDense: true,
                      border: OutlineInputBorder(),
                    ),
                    onSubmitted: (_) => _doSearch(),
                  ),
                ),
                const SizedBox(width: 8),
                ElevatedButton(
                  onPressed: _searching ? null : _doSearch,
                  child: _searching
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2))
                      : const Text('搜索'),
                ),
              ],
            ),
            if (cands.isNotEmpty) ...[
              const SizedBox(height: 10),
              const Text('候选节目（点击切换）',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
              const SizedBox(height: 6),
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 160),
                child: ListView.builder(
                  shrinkWrap: true,
                  itemCount: cands.length,
                  itemBuilder: (_, i) {
                    final c = cands[i];
                    final k = '${c.provider}:${c.mediaId}';
                    final active = c.provider == widget.currentProvider &&
                        c.title == widget.currentMediaTitle;
                    return ListTile(
                      dense: true,
                      selected: active,
                      title: Text(c.title,
                          maxLines: 1, overflow: TextOverflow.ellipsis),
                      subtitle: Text(
                          '${c.display.isNotEmpty ? c.display : c.provider}${c.year != null ? ' · ${c.year}' : ''}'),
                      trailing: _pickingKey == k
                          ? const SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(strokeWidth: 2))
                          : (active
                              ? const Icon(Icons.check, color: Colors.green)
                              : null),
                      onTap: () async {
                        setState(() => _pickingKey = k);
                        try {
                          await widget.onPickCandidate(c);
                        } finally {
                          if (mounted) setState(() => _pickingKey = '');
                        }
                      },
                    );
                  },
                ),
              ),
            ],
            const Divider(height: 24),
            _buildChips<double>(
              '显示区域',
              [0.33, 0.5, 1.0],
              _settings.area,
              (v) => v == 0.33 ? '1/3 屏' : (v == 0.5 ? '半屏' : '全屏'),
              (v) => _update(_settings.copyWith(area: v)),
            ),
            _buildChips<double>(
              '不透明度',
              [0.4, 0.55, 0.7, 0.85, 1.0],
              _settings.opacity,
              (v) => '${(v * 100).round()}%',
              (v) => _update(_settings.copyWith(opacity: v)),
            ),
            _buildChips<double>(
              '滚动速度',
              [0.5, 0.75, 1.0, 1.5, 2.0],
              _settings.speed,
              (v) => '${v}x',
              (v) => _update(_settings.copyWith(speed: v)),
            ),
            _buildChips<double>(
              '字号大小',
              [0.7, 0.85, 1.0, 1.2, 1.4],
              _settings.fontSize,
              (v) => '${v}x',
              (v) => _update(_settings.copyWith(fontSize: v)),
            ),
            _buildChips<double>(
              '显示密度',
              [0.25, 0.5, 0.75, 1.0],
              _settings.density,
              (v) => '${(v * 100).round()}%',
              (v) => _update(_settings.copyWith(density: v)),
            ),
            SwitchListTile(
              dense: true,
              contentPadding: EdgeInsets.zero,
              title: const Text('防重叠轨道',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
              value: _settings.preventOverlap,
              onChanged: (v) =>
                  _update(_settings.copyWith(preventOverlap: v)),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildChips<T>(
    String label,
    List<T> options,
    T current,
    String Function(T) labelOf,
    ValueChanged<T> onSelect,
  ) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label,
              style:
                  const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
          const SizedBox(height: 6),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: options.map((opt) {
              final selected = opt == current ||
                  (opt is double &&
                      current is double &&
                      (opt - current).abs() < 0.03);
              return ChoiceChip(
                label: Text(labelOf(opt), style: const TextStyle(fontSize: 12)),
                selected: selected,
                onSelected: (_) => onSelect(opt),
              );
            }).toList(),
          ),
        ],
      ),
    );
  }
}
