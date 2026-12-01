import 'dart:async';

import 'package:flutter/material.dart';

import '../services/danmaku_service.dart';
import 'video_player_widget.dart';

/// 弹幕浮层：读取播放器进度，把弹幕从右往左推过去。
///
/// - 完全由视频时间轴驱动：暂停自动停住、拖动/回退自动清屏
/// - 8 条轨道轮流使用，避免重叠
/// - 右上角带一个开关，状态由外部保存
class DanmakuOverlay extends StatefulWidget {
  final VideoPlayerWidgetController? controller;
  final List<DanmakuComment> comments;
  final bool enabled;
  final VoidCallback? onToggle;

  const DanmakuOverlay({
    super.key,
    required this.controller,
    required this.comments,
    required this.enabled,
    this.onToggle,
  });

  @override
  State<DanmakuOverlay> createState() => _DanmakuOverlayState();
}

class _DanmakuOverlayState extends State<DanmakuOverlay> {
  static const int _lanes = 8;
  static const double _laneHeight = 30;
  static const int _laneHoldMs = 2600;
  static const int _durationMs = 9000;

  Timer? _ticker;
  final List<_Flying> _flying = [];
  final List<int> _laneFreeAt = List<int>.filled(_lanes, 0);
  int _cursor = 0;
  int _lastPosMs = 0;

  List<DanmakuComment> _sorted = const [];

  @override
  void initState() {
    super.initState();
    _reset();
    _ticker = Timer.periodic(const Duration(milliseconds: 90), (_) => _tick());
  }

  @override
  void didUpdateWidget(covariant DanmakuOverlay oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.comments, widget.comments)) {
      _reset();
    }
  }

  @override
  void dispose() {
    _ticker?.cancel();
    super.dispose();
  }

  void _reset() {
    _sorted = widget.comments.toList()..sort((a, b) => a.timeMs - b.timeMs);
    _flying.clear();
    for (var i = 0; i < _lanes; i++) {
      _laneFreeAt[i] = 0;
    }
    _cursor = 0;
    _lastPosMs = 0;
  }

  void _tick() {
    if (!mounted) return;
    final controller = widget.controller;
    if (!widget.enabled || controller == null) {
      if (_flying.isNotEmpty && mounted) {
        setState(() => _flying.clear());
      }
      return;
    }
    final pos = controller.currentPosition;
    if (pos == null) return;
    final posMs = pos.inMilliseconds;

    // 拖动/回退：清空重来
    if (posMs < _lastPosMs - 800) {
      setState(_reset);
      return;
    }

    final playing = controller.isPlaying;
    var changed = false;

    // 到点生成
    if (posMs >= _lastPosMs) {
      while (_cursor < _sorted.length && _sorted[_cursor].timeMs <= posMs) {
        final item = _sorted[_cursor++];
        if (_spawn(item, posMs)) changed = true;
      }
    }
    _lastPosMs = posMs;

    // 过期回收（用视频时间做时钟，暂停时自然不动）
    final before = _flying.length;
    _flying.removeWhere((f) => posMs - f.startMs > _durationMs);
    if (_flying.length != before) changed = true;

    if (changed && mounted) setState(() {});
    if (!playing) {
      // 暂停不需要额外处理：位置不变即不再生成
    }
  }

  bool _spawn(DanmakuComment item, int posMs) {
    var lane = 0;
    var best = 1 << 30;
    for (var i = 0; i < _lanes; i++) {
      if (_laneFreeAt[i] < best) {
        best = _laneFreeAt[i];
        lane = i;
      }
    }
    if (best > posMs) return false;
    _laneFreeAt[lane] = posMs + _laneHoldMs;
    _flying.add(_Flying(item: item, lane: lane, startMs: posMs));
    return true;
  }

  Color _color(int rgb) {
    if (rgb == 0xFFFFFF || rgb == 0) return Colors.white;
    return Color(0xFF000000 | (rgb & 0xFFFFFF));
  }

  @override
  Widget build(BuildContext context) {
    return IgnorePointer(
      ignoring: false,
      child: Stack(
        children: [
          if (widget.enabled)
            Positioned.fill(
              child: IgnorePointer(
                child: LayoutBuilder(
                  builder: (context, constraints) {
                    final width = constraints.maxWidth;
                    final posMs =
                        widget.controller?.currentPosition?.inMilliseconds ?? 0;
                    return Stack(
                      children: [
                        for (final f in _flying)
                          _buildItem(f, width, posMs),
                      ],
                    );
                  },
                ),
              ),
            ),
          Positioned(
            top: 8,
            right: 8,
            child: Material(
              color: Colors.transparent,
              child: InkWell(
                borderRadius: BorderRadius.circular(16),
                onTap: widget.onToggle,
                child: Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(
                    color: Colors.black.withValues(alpha: 0.45),
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(color: Colors.white24),
                  ),
                  child: Text(
                    widget.enabled ? '弹幕 开' : '弹幕 关',
                    style: TextStyle(
                      fontSize: 11,
                      color: widget.enabled ? Colors.white : Colors.white60,
                    ),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildItem(_Flying f, double width, int posMs) {
    final elapsed = (posMs - f.startMs).clamp(0, _durationMs);
    final progress = elapsed / _durationMs;
    // 从右侧屏幕外进入，到左侧屏幕外结束；多留 240 给长文本
    final left = width - progress * (width + 240);

    final base = Text(
      f.item.content,
      maxLines: 1,
      overflow: TextOverflow.visible,
      softWrap: false,
      style: TextStyle(
        fontSize: 16,
        fontWeight: FontWeight.w600,
        color: _color(f.item.color),
        shadows: const [
          Shadow(color: Colors.black87, blurRadius: 4),
          Shadow(color: Colors.black54, offset: Offset(0, 1)),
        ],
      ),
    );

    if (f.item.mode == 5) {
      // 顶部固定弹幕
      return Positioned(
        top: 40,
        left: 0,
        right: 0,
        child: IgnorePointer(
          child: Center(child: base),
        ),
      );
    }

    return Positioned(
      left: left,
      top: 8 + f.lane * _laneHeight,
      child: IgnorePointer(child: base),
    );
  }
}

class _Flying {
  final DanmakuComment item;
  final int lane;
  final int startMs;

  _Flying({required this.item, required this.lane, required this.startMs});
}
