import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

class UserDataService {
  /// 离线模式（无网但存在登录历史时进入）：在线功能层据此提示不可用
  static bool enterOfflineMode = false;

  static final offlineModeNotifier = ValueNotifier<bool>(false);

  static void setOfflineMode(bool v) {
    enterOfflineMode = v;
    offlineModeNotifier.value = v;
  }
  static const String _accountsKey = 'saved_accounts_v1';
  static const String _rememberPasswordKey = 'remember_password';
  static const String _serverUrlKey = 'server_url';
  static const String _usernameKey = 'username';
  static const String _passwordKey = 'password';
  static const String _cookiesKey = 'cookies';
  static const String _doubanDataSourceKey = 'douban_data_source';
  static const String _doubanImageSourceKey = 'douban_image_source';
  static const String _m3u8ProxyUrlKey = 'm3u8_proxy_url';
  static const String _preferSpeedTestKey = 'prefer_speed_test';
  static const String _autoSwitchTimeoutEnabledKey = 'auto_switch_timeout_enabled';
  static const String _autoSwitchTimeoutSecKey = 'auto_switch_timeout_sec';
  static const String _preloadNextEnabledKey = 'preload_next_enabled';
  static const String _localSearchKey = 'local_search';
  static const String _isLocalModeKey = 'is_local_mode';
  static const String _aspectRatioKey = 'player_aspect_ratio_v1';
  static const String _decodeModeKey = 'player_decode_mode_v1';
  static const String _skipModeKey = 'player_skip_mode_v1';
  static const String _danmakuSettingsKey = 'danmaku_settings_v1';
  
  // 内存缓存
  static bool? _isLocalModeCache;
  static String? _serverUrlCache;
  static String? _cookiesCache;

  // 保存用户登录信息
  static Future<void> saveUserData({
    required String serverUrl,
    required String username,
    required String password,
    required String cookies,
  }) async {
    final prefs = await SharedPreferences.getInstance();
    // 统一补协议：历史数据或用户手输可能只有 IP:端口，缺 scheme 会让 Uri.parse 失败
    String normalized = serverUrl.trim();
    final lower = normalized.toLowerCase();
    if (normalized.isNotEmpty &&
        !lower.startsWith('http://') &&
        !lower.startsWith('https://')) {
      normalized = 'http://' + normalized;
    }
    await prefs.setString(_serverUrlKey, normalized);
    await prefs.setString(_usernameKey, username);
    await prefs.setString(_passwordKey, password);
    await prefs.setString(_cookiesKey, cookies);
    _serverUrlCache = normalized;
    _cookiesCache = cookies;
  }

  // 获取服务器地址
  static Future<String?> getServerUrl() async {
    final prefs = await SharedPreferences.getInstance();
    final val = prefs.getString(_serverUrlKey);
    _serverUrlCache = val;
    return val;
  }

  // 同步获取缓存的服务器地址
  static String? getServerUrlSync() => _serverUrlCache;

  // 获取用户名
  static Future<String?> getUsername() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_usernameKey);
  }

  // 获取密码
  static Future<String?> getPassword() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_passwordKey);
  }

  // 获取cookies
  static Future<String?> getCookies() async {
    final prefs = await SharedPreferences.getInstance();
    final val = prefs.getString(_cookiesKey);
    _cookiesCache = val;
    return val;
  }

  // 同步获取缓存的 cookies
  static String? getCookiesSync() => _cookiesCache;

  // 检查是否已登录
  static Future<bool> isLoggedIn() async {
    final cookies = await getCookies();
    return cookies != null && cookies.isNotEmpty;
  }

  // 清除用户数据
  static Future<void> clearUserData() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_serverUrlKey);
    await prefs.remove(_usernameKey);
    await prefs.remove(_passwordKey);
    await prefs.remove(_cookiesKey);
    _serverUrlCache = null;
    _cookiesCache = null;
  }

  // 只清除密码和cookies，保留服务器地址和用户名
  static Future<void> clearPasswordAndCookies() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_passwordKey);
    await prefs.remove(_cookiesKey);
    _cookiesCache = null;
  }

  // ===== 登录记忆与多账号（切换账号 / 离线启动） =====

  /// 是否记忆密码（默认开启，保证自动登录与离线续用）
  static Future<bool> getRememberPassword() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_rememberPasswordKey) ?? true;
  }

  static Future<void> setRememberPassword(bool v) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_rememberPasswordKey, v);
  }

  /// 已记住的账号列表：[{serverUrl, username, password?, rememberPassword, lastLoginMs}]
  static Future<List<Map<String, dynamic>>> listAccounts() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_accountsKey);
    if (raw == null || raw.isEmpty) return [];
    try {
      final dec = jsonDecode(raw);
      if (dec is List) {
        return dec
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList();
      }
    } catch (_) {}
    return [];
  }

  static Future<void> _writeAccounts(List<Map<String, dynamic>> list) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_accountsKey, jsonEncode(list));
  }

  /// 登录成功后登记/更新账号（自动置顶、同 server+username 去重、最多 10 个）
  static String _acctKey(String serverUrl, String username) =>
      serverUrl.trim().toLowerCase().replaceAll(RegExp(r'/+\$'), '') +
      '::' + username;

  /// 登录成功后登记/更新账号（自动置顶、同 server+username 去重、最多 10 个）
  static Future<void> upsertAccount({
    required String serverUrl,
    required String username,
    String? password,
    required bool rememberPassword,
  }) async {
    final list = await listAccounts();
    final key = _acctKey(serverUrl, username);
    list.removeWhere((a) =>
        _acctKey((a['serverUrl'] ?? '').toString(), (a['username'] ?? '').toString()) == key);
    list.insert(0, {
      'serverUrl': serverUrl,
      'username': username,
      'password': (rememberPassword && password != null && password.isNotEmpty) ? password : null,
      'rememberPassword': rememberPassword,
      'lastLoginMs': DateTime.now().millisecondsSinceEpoch,
    });
    if (list.length > 10) list.removeRange(10, list.length);
    await _writeAccounts(list);
  }

  static Future<void> removeAccount(String serverUrl, String username) async {
    final list = await listAccounts();
    final key = _acctKey(serverUrl, username);
    list.removeWhere((a) =>
        _acctKey((a['serverUrl'] ?? '').toString(), (a['username'] ?? '').toString()) == key);
    await _writeAccounts(list);
  }

  // 获取所有用户数据
  static Future<Map<String, String?>> getAllUserData() async {
    final prefs = await SharedPreferences.getInstance();
    return {
      'serverUrl': prefs.getString(_serverUrlKey),
      'username': prefs.getString(_usernameKey),
      'password': prefs.getString(_passwordKey),
      'cookies': prefs.getString(_cookiesKey),
    };
  }

  // 检查是否具有自动登录所需的所有字段
  static Future<bool> hasAutoLoginData() async {
    final serverUrl = await getServerUrl();
    final username = await getUsername();
    final password = await getPassword();
    
    return serverUrl != null && 
           serverUrl.isNotEmpty && 
           username != null && 
           username.isNotEmpty && 
           password != null && 
           password.isNotEmpty;
  }

  // 保存豆瓣数据源设置（存储key值）
  static Future<void> saveDoubanDataSource(String dataSourceDisplayName) async {
    final prefs = await SharedPreferences.getInstance();
    final key = _getDoubanDataSourceKeyFromDisplayName(dataSourceDisplayName);
    await prefs.setString(_doubanDataSourceKey, key);
  }

  // 获取豆瓣数据源设置（返回key值）
  static Future<String> getDoubanDataSourceKey() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_doubanDataSourceKey) ?? 'direct';
  }

  // 获取豆瓣数据源显示名称
  static Future<String> getDoubanDataSourceDisplayName() async {
    final key = await getDoubanDataSourceKey();
    return _getDoubanDataSourceDisplayNameFromKey(key);
  }

  // 保存豆瓣图片源设置（存储key值）
  static Future<void> saveDoubanImageSource(String imageSourceDisplayName) async {
    final prefs = await SharedPreferences.getInstance();
    final key = _getDoubanImageSourceKeyFromDisplayName(imageSourceDisplayName);
    await prefs.setString(_doubanImageSourceKey, key);
  }

  // 获取豆瓣图片源设置（返回key值）
  static Future<String> getDoubanImageSourceKey() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_doubanImageSourceKey) ?? 'direct';
  }

  // 获取豆瓣图片源显示名称
  static Future<String> getDoubanImageSourceDisplayName() async {
    final key = await getDoubanImageSourceKey();
    return _getDoubanImageSourceDisplayNameFromKey(key);
  }

  // 根据显示名称获取豆瓣数据源的key值（私有方法）
  static String _getDoubanDataSourceKeyFromDisplayName(String dataSource) {
    switch (dataSource) {
      case '直连':
        return 'direct';
      case 'Cors Proxy By Zwei':
        return 'cors_proxy';
      case '豆瓣 CDN By CMLiussss（腾讯云）':
        return 'cdn_tencent';
      case '豆瓣 CDN By CMLiussss（阿里云）':
        return 'cdn_aliyun';
      default:
        return 'direct';
    }
  }

  // 根据显示名称获取豆瓣图片源的key值（私有方法）
  static String _getDoubanImageSourceKeyFromDisplayName(String imageSource) {
    switch (imageSource) {
      case '直连':
        return 'direct';
      case '豆瓣官方精品 CDN':
        return 'official_cdn';
      case '豆瓣 CDN By CMLiussss（腾讯云）':
        return 'cdn_tencent';
      case '豆瓣 CDN By CMLiussss（阿里云）':
        return 'cdn_aliyun';
      default:
        return 'direct';
    }
  }

  // 根据key值获取豆瓣数据源显示名称（私有方法）
  static String _getDoubanDataSourceDisplayNameFromKey(String key) {
    switch (key) {
      case 'direct':
        return '直连';
      case 'cors_proxy':
        return 'Cors Proxy By Zwei';
      case 'cdn_tencent':
        return '豆瓣 CDN By CMLiussss（腾讯云）';
      case 'cdn_aliyun':
        return '豆瓣 CDN By CMLiussss（阿里云）';
      default:
        return '直连';
    }
  }

  // 根据key值获取豆瓣图片源显示名称（私有方法）
  static String _getDoubanImageSourceDisplayNameFromKey(String key) {
    switch (key) {
      case 'direct':
        return '直连';
      case 'official_cdn':
        return '豆瓣官方精品 CDN';
      case 'cdn_tencent':
        return '豆瓣 CDN By CMLiussss（腾讯云）';
      case 'cdn_aliyun':
        return '豆瓣 CDN By CMLiussss（阿里云）';
      default:
        return '直连';
    }
  }

  // 保存 M3U8 代理 URL
  static Future<void> saveM3u8ProxyUrl(String url) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_m3u8ProxyUrlKey, url);
  }

  // 获取 M3U8 代理 URL
  static Future<String> getM3u8ProxyUrl() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getString(_m3u8ProxyUrlKey) ?? '';
  }

  // 保存优选测速设置
  static Future<void> savePreferSpeedTest(bool enabled) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_preferSpeedTestKey, enabled);
  }

  // 获取优选测速设置（默认为 true）
  static Future<bool> getPreferSpeedTest() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_preferSpeedTestKey) ?? true;
  }

  // 保存超时自动切源开关
  static Future<void> saveAutoSwitchTimeoutEnabled(bool enabled) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_autoSwitchTimeoutEnabledKey, enabled);
  }

  // 获取超时自动切源开关（默认为 true）
  static Future<bool> getAutoSwitchTimeoutEnabled() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_autoSwitchTimeoutEnabledKey) ?? true;
  }

  // 保存超时自动切源秒数
  static Future<void> saveAutoSwitchTimeoutSeconds(int seconds) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setInt(_autoSwitchTimeoutSecKey, seconds);
  }

  // 获取超时自动切源秒数（默认 10 秒）
  static Future<int> getAutoSwitchTimeoutSeconds() async {
    final prefs = await SharedPreferences.getInstance();
    final v = prefs.getInt(_autoSwitchTimeoutSecKey) ?? 10;
    return [5, 8, 10, 15, 20, 30, 45, 60].contains(v) ? v : 10;
  }

  /// 画面比例模式：'contain' | 'cover' | 'fill'
  static Future<String> getAspectRatioMode() async {
    final prefs = await SharedPreferences.getInstance();
    final v = prefs.getString(_aspectRatioKey) ?? 'contain';
    return (v == 'cover' || v == 'fill' || v == 'contain') ? v : 'contain';
  }

  static Future<void> saveAspectRatioMode(String mode) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_aspectRatioKey, mode);
  }

  /// 解码模式：'hardware' | 'software'
  static Future<String> getDecodeMode() async {
    final prefs = await SharedPreferences.getInstance();
    final v = prefs.getString(_decodeModeKey) ?? 'hardware';
    return v == 'software' ? 'software' : 'hardware';
  }

  static Future<void> saveDecodeMode(String mode) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_decodeModeKey, mode == 'software' ? 'software' : 'hardware');
  }

  /// 跳过片头片尾方式：'auto' | 'manual'
  static Future<String> getSkipMode() async {
    final prefs = await SharedPreferences.getInstance();
    final v = prefs.getString(_skipModeKey) ?? 'auto';
    return v == 'manual' ? 'manual' : 'auto';
  }

  static Future<void> saveSkipMode(String mode) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_skipModeKey, mode == 'manual' ? 'manual' : 'auto');
  }

  /// 弹幕设置持久化
  static Future<Map<String, dynamic>> getDanmakuSettings() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_danmakuSettingsKey);
    if (raw != null && raw.isNotEmpty) {
      try {
        final decoded = jsonDecode(raw);
        if (decoded is Map) {
          return Map<String, dynamic>.from(decoded);
        }
      } catch (_) {}
    }
    return <String, dynamic>{};
  }

  static Future<void> saveDanmakuSettings(Map<String, dynamic> settings) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_danmakuSettingsKey, jsonEncode(settings));
  }

  // 保存下一集自动预缓存开关
  static Future<void> savePreloadNextEnabled(bool enabled) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_preloadNextEnabledKey, enabled);
  }

  // 获取下一集自动预缓存开关（默认开启）
  static Future<bool> getPreloadNextEnabled() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_preloadNextEnabledKey) ?? true;
  }

  // 保存本地搜索设置
  static Future<void> saveLocalSearch(bool enabled) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_localSearchKey, enabled);
  }

  // 获取本地搜索设置（默认为 false）
  static Future<bool> getLocalSearch() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(_localSearchKey) ?? false;
  }

  // 保存本地模式设置
  static Future<void> saveIsLocalMode(bool isLocalMode) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_isLocalModeKey, isLocalMode);
    _isLocalModeCache = isLocalMode; // 同步更新内存缓存
  }

  // 获取本地模式设置（默认为 false）
  static Future<bool> getIsLocalMode() async {
    final prefs = await SharedPreferences.getInstance();
    final value = prefs.getBool(_isLocalModeKey) ?? false;
    _isLocalModeCache = value; // 缓存到内存
    return value;
  }
  
  // 同步获取本地模式设置（从内存缓存读取）
  static bool getIsLocalModeSync() {
    return _isLocalModeCache ?? false;
  }
}
