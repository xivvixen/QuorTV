import 'dart:async';

import 'package:flutter/material.dart';

import '../services/danmaku_service.dart';
import 'video_player_widget.dart';

/// 弹幕浮层：读取播放器进度，支持区域比例/透明度/速度/字号/密度/防重叠与设置弹窗触发。
class DanmakuOverlay extends StatefulWidget {
  final VideoPlayerWidgetController? controller;
  final List<DanmakuComment> comments;
  final bool enabled;
  final DanmakuSettingsData settings;
  final VoidCallback? onToggle;
  final VoidCallback? onOpenSettings;

  const DanmakuOverlay({
    super.key,
    required this.controller,
    required this.comments,
    required this.enabled,
    this.settings = const DanmakuSettingsData(),
    this.onToggle,
    this.onOpenSettings,
  });

  @override
  State<DanmakuOverlay> createState() => _DanmakuOverlayState();
}

class _DanmakuOverlayState extends State<DanmakuOverlay> {
  static const int _baseDurationMs = 9000;
  static const int _baseLaneHoldMs = 2400;

  Timer? _ticker;
  final List<_Flying> _flying = [];
  List<int> _laneFreeAt = [];
  int _cursor = 0;
  int _lastPosMs = 0;
  int _seq = 0;

  List<DanmakuComment> _sorted = const [];

  int get _durationMs =>
      (_baseDurationMs / widget.settings.speed.clamp(0.4, 2.5)).round();
  double get _laneHeight => 26.0 * widget.settings.fontSize.clamp(0.6, 1.6) + 6;
  int get _laneHoldMs =>
      (_baseLaneHoldMs / widget.settings.speed.clamp(0.4, 2.5))
          .round()
          .clamp(900, 5000);

  @override
  void initState() {
    super.initState();
    _reset();
    _ticker = Timer.periodic(const Duration(milliseconds: 90), (_) => _tick());
  }

  @override
  void didUpdateWidget(covariant DanmakuOverlay oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.comments, widget.comments) ||
        oldWidget.settings.area != widget.settings.area ||
        oldWidget.settings.fontSize != widget.settings.fontSize) {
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
    _laneFreeAt = [];
    _cursor = 0;
    _lastPosMs = 0;
    _seq = 0;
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

    if (posMs < _lastPosMs - 800) {
      setState(_reset);
      return;
    }

    var changed = false;
    if (posMs >= _lastPosMs) {
      while (_cursor < _sorted.length && _sorted[_cursor].timeMs <= posMs) {
        final item = _sorted[_cursor++];
        if (_spawn(item, posMs)) changed = true;
      }
    }
    _lastPosMs = posMs;

    final before = _flying.length;
    final dur = _durationMs;
    _flying.removeWhere((f) => posMs - f.startMs > dur);
    if (_flying.length != before) changed = true;

    if (changed && mounted) setState(() {});
  }

  bool _spawn(DanmakuComment item, int posMs) {
    _seq++;
    final density = widget.settings.density.clamp(0.1, 1.0);
    if (density < 1.0 && ((_seq % 100) / 100.0) >= density) {
      return false;
    }
    final laneCount = _laneFreeAt.isEmpty ? 8 : _laneFreeAt.length;
    if (_laneFreeAt.length != laneCount) {
      _laneFreeAt = List<int>.filled(laneCount, 0);
    }
    var lane = 0;
    var best = 1 << 30;
    for (var i = 0; i < laneCount; i++) {
      if (_laneFreeAt[i] < best) {
        best = _laneFreeAt[i];
        lane = i;
      }
    }
    if (widget.settings.preventOverlap && best > posMs) return false;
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
                    final height = constraints.maxHeight;
                    final lanes = ((height * widget.settings.area.clamp(0.25, 1.0)) /
                            _laneHeight)
                        .floor()
                        .clamp(2, 18);
                    if (_laneFreeAt.length != lanes) {
                      final next = List<int>.filled(lanes, 0);
                      for (var i = 0; i < lanes && i < _laneFreeAt.length; i++) {
                        next[i] = _laneFreeAt[i];
                      }
                      _laneFreeAt = next;
                    }
                    final posMs =
                        widget.controller?.currentPosition?.inMilliseconds ?? 0;
                    return Stack(
                      children: [
                        for (final f in _flying)
                          _buildItem(f, width, height, posMs),
                      ],
                    );
                  },
                ),
              ),
            ),
          Positioned(
            top: 8,
            right: 8,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Material(
                  color: Colors.transparent,
                  child: InkWell(
                    borderRadius: BorderRadius.circular(16),
                    onTap: widget.onToggle,
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 10, vertical: 4),
                      decoration: BoxDecoration(
                        color: Colors.black.withValues(alpha: 0.45),
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(color: Colors.white24),
                      ),
                      child: Text(
                        widget.enabled
                            ? '弹幕 开${widget.comments.isNotEmpty ? ' ${widget.comments.length}' : ''}'
                            : '弹幕 关',
                        style: TextStyle(
                          fontSize: 11,
                          color:
                              widget.enabled ? Colors.white : Colors.white60,
                        ),
                      ),
                    ),
                  ),
                ),
                if (widget.onOpenSettings != null) ...[
                  const SizedBox(width: 6),
                  Material(
                    color: Colors.transparent,
                    child: InkWell(
                      borderRadius: BorderRadius.circular(16),
                      onTap: widget.onOpenSettings,
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 8, vertical: 4),
                        decoration: BoxDecoration(
                          color: Colors.black.withValues(alpha: 0.45),
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(color: Colors.white24),
                        ),
                        child: const Icon(
                          Icons.settings,
                          size: 14,
                          color: Colors.white,
                        ),
                      ),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildItem(_Flying f, double width, double height, int posMs) {
    final dur = _durationMs;
    final elapsed = (posMs - f.startMs).clamp(0, dur);
    final progress = elapsed / dur;
    final left = width - progress * (width + 240);
    final fontSize = 16.0 * widget.settings.fontSize.clamp(0.6, 1.6);
    final opacity = widget.settings.opacity.clamp(0.2, 1.0);

    final base = Opacity(
      opacity: opacity,
      child: Text(
        f.item.content,
        maxLines: 1,
        overflow: TextOverflow.visible,
        softWrap: false,
        style: TextStyle(
          fontSize: fontSize,
          fontWeight: FontWeight.w600,
          color: _color(f.item.color),
          shadows: const [
            Shadow(color: Colors.black87, blurRadius: 4),
            Shadow(color: Colors.black54, offset: Offset(0, 1)),
          ],
        ),
      ),
    );

    if (f.item.mode == 5 || f.item.mode == 4) {
      return Positioned(
        top: f.item.mode == 5 ? 36 : height * 0.72,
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
