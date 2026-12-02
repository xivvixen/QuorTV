import 'dart:io';

import 'package:flutter/material.dart';

/// 设备类型工具类
class DeviceUtils {
  // 平板的最小宽度阈值（dp）
  static const double tabletMinWidth = 600.0;

  /// 判断当前设备是否是平板
  ///
  /// 通过屏幕短边判断（shortestSide >= 600dp），避免手机横屏时误判为平板
  static bool isTablet(BuildContext context) {
    if (isPC()) {
      return true;
    }
    final double shortestSide = MediaQuery.of(context).size.shortestSide;
    return shortestSide >= tabletMinWidth;
  }

  /// 判断当前设备是否是平板竖屏
  ///
  /// 逻辑：isTablet 且非 PC，宽高比 <= 1.05（仅严格竖屏/近方屏视作竖屏平板）
  static bool isPortraitTablet(BuildContext context) {
    if (!isTablet(context)) {
      return false;
    }
    if (isPC()) {
      return false;
    }

    final Size size = MediaQuery.of(context).size;
    final double aspectRatio = size.width / size.height;
    return aspectRatio <= 1.05;
  }

  /// 判断当前平台是否是 Windows
  static bool isWindows() {
    return Platform.isWindows;
  }

  /// 判断当前平台是否是 macOS
  static bool isMacOS() {
    return Platform.isMacOS;
  }

  /// 判断当前平台是否是 Linux
  static bool isLinux() {
    return Platform.isLinux;
  }

  /// 判断当前平台是否是 PC（Windows、macOS 或 Linux）
  static bool isPC() {
    return isWindows() || isMacOS() || isLinux();
  }

  /// 根据屏幕宽度动态计算平板模式下的列数（6～8列）
  ///
  /// 宽度范围：
  /// - < 1000: 6列
  /// - 1000-1200: 7列
  /// - >= 1200: 8列
  static int getTabletColumnCount(BuildContext context) {
    if (!isTablet(context)) {
      return 3; // 手机模式固定3列
    }

    final double width = MediaQuery.of(context).size.width;

    if (width < 1000) {
      return 6;
    } else if (width < 1200) {
      return 7;
    } else {
      return 8;
    }
  }

  /// 根据屏幕宽度动态计算横向滚动列表的可见卡片数（5.75、6.75、7.75）
  ///
  /// 用于 continue_watching_section 和 recommendation_section
  /// 宽度范围：
  /// - < 1000: 5.75列
  /// - 1000-1200: 6.75列
  /// - >= 1200: 7.75列
  static double getHorizontalVisibleCards(BuildContext context, double mobileCardCount) {
    if (!isTablet(context)) {
      return mobileCardCount; // 手机模式使用传入的卡片数
    }

    final double width = MediaQuery.of(context).size.width;

    if (width < 1000) {
      return 5.75;
    } else if (width < 1200) {
      return 6.75;
    } else {
      return 7.75;
    }
  }

  /// 根据屏幕宽度动态计算直播频道列表的列数
  static int getLiveChannelColumnCount(BuildContext context) {
    if (!isTablet(context)) {
      return 2; // 手机模式固定2列
    }
    final double width = MediaQuery.of(context).size.width;

    if (width < 1000) {
      return 3;
    } else if (width < 1200) {
      return 4;
    } else {
      return 5;
    }
  }
}
