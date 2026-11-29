import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

enum CleanupTrigger {
  onAppStart,
  onExitPlayback,
  periodic,
  onLowStorage,
}

String cleanupTriggerLabel(CleanupTrigger t) {
  switch (t) {
    case CleanupTrigger.onAppStart:
      return '启动 App 时清理';
    case CleanupTrigger.onExitPlayback:
      return '退出播放时清理';
    case CleanupTrigger.periodic:
      return '定时后台清理';
    case CleanupTrigger.onLowStorage:
      return '存储空间不足时清理';
  }
}

class CacheSettings {
  static const int minRetentionHours = 1;
  static const int maxRetentionHours = 720;
  static const int minCleanupIntervalHours = 1;
  static const int maxCleanupIntervalHours = 168;
  static const int minTotalCacheMb = 256;
  static const int maxTotalCacheMbLimit = 20480;
  static const int minSingleEpisodeMb = 100;
  static const int maxSingleEpisodeMbLimit = 4096;
  static const int minFreeDiskMbFloor = 100;
  static const int maxFreeDiskMbCeiling = 5120;

  final bool streamCacheEnabled;
  final int retentionHours;
  final int cleanupIntervalHours;
  final Set<CleanupTrigger> cleanupTriggers;
  final int maxTotalCacheMb;
  final int maxSingleEpisodeMb;
  final int minFreeDiskMb;
  final bool wifiOnlyAutoCache;
  final bool promptOnCellular;
  final bool continueCacheOnExit;

  const CacheSettings({
    this.streamCacheEnabled = true,
    this.retentionHours = 72,
    this.cleanupIntervalHours = 12,
    this.cleanupTriggers = const {
      CleanupTrigger.onAppStart,
      CleanupTrigger.periodic,
      CleanupTrigger.onLowStorage,
    },
    this.maxTotalCacheMb = 2048,
    this.maxSingleEpisodeMb = 512,
    this.minFreeDiskMb = 500,
    this.wifiOnlyAutoCache = true,
    this.promptOnCellular = true,
    this.continueCacheOnExit = false,
  });

  CacheSettings copyWith({
    bool? streamCacheEnabled,
    int? retentionHours,
    int? cleanupIntervalHours,
    Set<CleanupTrigger>? cleanupTriggers,
    int? maxTotalCacheMb,
    int? maxSingleEpisodeMb,
    int? minFreeDiskMb,
    bool? wifiOnlyAutoCache,
    bool? promptOnCellular,
    bool? continueCacheOnExit,
  }) {
    return CacheSettings(
      streamCacheEnabled: streamCacheEnabled ?? this.streamCacheEnabled,
      retentionHours: (retentionHours ?? this.retentionHours)
          .clamp(minRetentionHours, maxRetentionHours),
      cleanupIntervalHours: (cleanupIntervalHours ?? this.cleanupIntervalHours)
          .clamp(minCleanupIntervalHours, maxCleanupIntervalHours),
      cleanupTriggers: cleanupTriggers ?? this.cleanupTriggers,
      maxTotalCacheMb: (maxTotalCacheMb ?? this.maxTotalCacheMb)
          .clamp(minTotalCacheMb, maxTotalCacheMbLimit),
      maxSingleEpisodeMb: (maxSingleEpisodeMb ?? this.maxSingleEpisodeMb)
          .clamp(minSingleEpisodeMb, maxSingleEpisodeMbLimit),
      minFreeDiskMb: (minFreeDiskMb ?? this.minFreeDiskMb)
          .clamp(minFreeDiskMbFloor, maxFreeDiskMbCeiling),
      wifiOnlyAutoCache: wifiOnlyAutoCache ?? this.wifiOnlyAutoCache,
      promptOnCellular: promptOnCellular ?? this.promptOnCellular,
      continueCacheOnExit: continueCacheOnExit ?? this.continueCacheOnExit,
    );
  }

  Map<String, dynamic> toJson() => {
        'streamCacheEnabled': streamCacheEnabled,
        'retentionHours': retentionHours,
        'cleanupIntervalHours': cleanupIntervalHours,
        'cleanupTriggers': cleanupTriggers.map((e) => e.name).toList(),
        'maxTotalCacheMb': maxTotalCacheMb,
        'maxSingleEpisodeMb': maxSingleEpisodeMb,
        'minFreeDiskMb': minFreeDiskMb,
        'wifiOnlyAutoCache': wifiOnlyAutoCache,
        'promptOnCellular': promptOnCellular,
        'continueCacheOnExit': continueCacheOnExit,
      };

  factory CacheSettings.fromJson(Map<String, dynamic> json) {
    final rawTriggers = json['cleanupTriggers'];
    final triggers = <CleanupTrigger>{};
    if (rawTriggers is List) {
      for (final item in rawTriggers) {
        final name = item.toString();
        for (final t in CleanupTrigger.values) {
          if (t.name == name) triggers.add(t);
        }
      }
    }
    return const CacheSettings().copyWith(
      streamCacheEnabled: json['streamCacheEnabled'] is bool
          ? json['streamCacheEnabled'] as bool
          : true,
      retentionHours: (json['retentionHours'] as num?)?.toInt() ?? 72,
      cleanupIntervalHours:
          (json['cleanupIntervalHours'] as num?)?.toInt() ?? 12,
      cleanupTriggers: triggers.isEmpty && rawTriggers == null
          ? const {
              CleanupTrigger.onAppStart,
              CleanupTrigger.periodic,
              CleanupTrigger.onLowStorage,
            }
          : triggers,
      maxTotalCacheMb: (json['maxTotalCacheMb'] as num?)?.toInt() ?? 2048,
      maxSingleEpisodeMb:
          (json['maxSingleEpisodeMb'] as num?)?.toInt() ?? 512,
      minFreeDiskMb: (json['minFreeDiskMb'] as num?)?.toInt() ?? 500,
      wifiOnlyAutoCache: json['wifiOnlyAutoCache'] is bool
          ? json['wifiOnlyAutoCache'] as bool
          : true,
      promptOnCellular: json['promptOnCellular'] is bool
          ? json['promptOnCellular'] as bool
          : true,
      continueCacheOnExit: json['continueCacheOnExit'] is bool
          ? json['continueCacheOnExit'] as bool
          : false,
    );
  }
}

class CacheSettingsService extends ChangeNotifier {
  CacheSettingsService._();
  static final CacheSettingsService instance = CacheSettingsService._();

  static const String _settingsKey = 'lunatv_cache_settings_v2';
  static const String _verticalGuideKey = 'lunatv_gesture_guide_vertical_v1';
  static const String _landscapeGuideKey = 'lunatv_gesture_guide_landscape_v1';

  CacheSettings _settings = const CacheSettings();
  bool _initialized = false;

  CacheSettings get settings => _settings;

  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_settingsKey);
      if (raw != null && raw.isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map) {
          _settings =
              CacheSettings.fromJson(Map<String, dynamic>.from(decoded));
        }
      }
    } catch (_) {}
    notifyListeners();
  }

  Future<void> updateSettings(CacheSettings next) async {
    _settings = next;
    notifyListeners();
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_settingsKey, jsonEncode(next.toJson()));
    } catch (_) {}
  }

  Future<bool> hasShownVerticalGestureGuide() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_verticalGuideKey) ?? false;
  }

  Future<void> markVerticalGestureGuideShown() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_verticalGuideKey, true);
  }

  Future<bool> hasShownLandscapeGestureGuide() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_landscapeGuideKey) ?? false;
  }

  Future<void> markLandscapeGestureGuideShown() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_landscapeGuideKey, true);
  }

  Future<void> resetGestureGuides() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_verticalGuideKey);
    await prefs.remove(_landscapeGuideKey);
  }
}
