import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../utils/dpad_utils.dart';

/// Unified Android TV / D-Pad focusable wrapper.
///
/// Renders an unmistakable high-contrast emerald border, subtle glow, and
/// smooth scale animation when focused via remote D-Pad, while also
/// supporting hover and touch/mouse activation.
class TvFocusable extends StatefulWidget {
  final Widget? child;
  final Widget Function(BuildContext context, bool isFocused)? builder;
  final VoidCallback? onPressed;
  final VoidCallback? onLongPress;
  final VoidCallback? onMenuPressed;
  final ValueChanged<bool>? onFocusChange;
  final FocusNode? focusNode;
  final bool autofocus;
  final bool canRequestFocus;
  final BorderRadius borderRadius;
  final double focusScale;
  final double borderWidth;
  final Color focusBorderColor;
  final Color? focusedBackgroundColor;
  final EdgeInsetsGeometry? padding;
  final bool ensureVisibleOnFocus;
  final double ensureVisibleAlignment;

  const TvFocusable({
    super.key,
    this.child,
    this.builder,
    this.onPressed,
    this.onLongPress,
    this.onMenuPressed,
    this.onFocusChange,
    this.focusNode,
    this.autofocus = false,
    this.canRequestFocus = true,
    this.borderRadius = const BorderRadius.all(Radius.circular(12)),
    this.focusScale = 1.04,
    this.borderWidth = 3.0,
    this.focusBorderColor = const Color(0xFF27AE60),
    this.focusedBackgroundColor,
    this.padding,
    this.ensureVisibleOnFocus = true,
    this.ensureVisibleAlignment = 0.5,
  }) : assert(
          child != null || builder != null,
          'Either child or builder must be provided',
        );

  @override
  State<TvFocusable> createState() => _TvFocusableState();
}

class _TvFocusableState extends State<TvFocusable> {
  bool _isFocused = false;
  bool _isHovered = false;

  void _handleFocusChange(bool focused) {
    if (_isFocused != focused) {
      setState(() {
        _isFocused = focused;
      });
    }
    widget.onFocusChange?.call(focused);
    if (focused && widget.ensureVisibleOnFocus) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        Scrollable.ensureVisible(
          context,
          duration: const Duration(milliseconds: 180),
          curve: Curves.easeOutCubic,
          alignment: widget.ensureVisibleAlignment,
        );
      });
    }
  }

  KeyEventResult _handleKeyEvent(FocusNode node, KeyEvent event) {
    if (event is KeyDownEvent) {
      final key = event.logicalKey;
      if ((DpadUtils.isCenterKey(key) ||
              key == LogicalKeyboardKey.numpadEnter ||
              key == LogicalKeyboardKey.gameButtonA) &&
          widget.onPressed != null) {
        widget.onPressed!();
        return KeyEventResult.handled;
      }
      if ((DpadUtils.isMenuKey(event) ||
              key == LogicalKeyboardKey.contextMenu) &&
          widget.onMenuPressed != null) {
        widget.onMenuPressed!();
        return KeyEventResult.handled;
      }
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    final bool active = _isFocused;
    final bool hoveredOrFocused = _isFocused || _isHovered;

    Widget content =
        widget.builder != null ? widget.builder!(context, _isFocused) : widget.child!;

    if (widget.padding != null) {
      content = Padding(
        padding: widget.padding!,
        child: content,
      );
    }

    return Focus(
      focusNode: widget.focusNode,
      autofocus: widget.autofocus,
      canRequestFocus: widget.canRequestFocus,
      onFocusChange: _handleFocusChange,
      onKeyEvent: _handleKeyEvent,
      child: MouseRegion(
        cursor: widget.onPressed != null
            ? SystemMouseCursors.click
            : SystemMouseCursors.basic,
        onEnter: (_) => setState(() => _isHovered = true),
        onExit: (_) => setState(() => _isHovered = false),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: widget.onPressed,
          onLongPress: widget.onLongPress,
          child: AnimatedScale(
            scale: hoveredOrFocused ? widget.focusScale : 1.0,
            duration: const Duration(milliseconds: 140),
            curve: Curves.easeOutCubic,
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 140),
              curve: Curves.easeOutCubic,
              foregroundDecoration: BoxDecoration(
                borderRadius: widget.borderRadius,
                border: Border.all(
                  color: active
                      ? widget.focusBorderColor
                      : (_isHovered
                          ? widget.focusBorderColor.withValues(alpha: 0.45)
                          : Colors.transparent),
                  width: active ? widget.borderWidth : (_isHovered ? 1.5 : 0),
                ),
              ),
              decoration: BoxDecoration(
                borderRadius: widget.borderRadius,
                color: active ? widget.focusedBackgroundColor : null,
                boxShadow: active
                    ? [
                        BoxShadow(
                          color:
                              widget.focusBorderColor.withValues(alpha: 0.45),
                          blurRadius: 14,
                          spreadRadius: 1,
                        ),
                      ]
                    : null,
              ),
              child: content,
            ),
          ),
        ),
      ),
    );
  }
}
