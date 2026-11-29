// 通用图片地址处理工具
import '../services/user_data_service.dart';

String _stripTvboxImageSuffix(String url) {
  final trimmed = url.trim();
  final idx = trimmed.indexOf(RegExp(r'@(?:Referer|Referrer|User-Agent|Cookie|Origin|Accept)=|@@', caseSensitive: false));
  return idx >= 0 ? trimmed.substring(0, idx) : trimmed;
}

String _cleanBaseUrl(String? raw) {
  if (raw == null || raw.isEmpty) return '';
  return raw.endsWith('/') ? raw.substring(0, raw.length - 1) : raw;
}

/// 同步构建可直接加载的图片地址（依赖已在内存中的 serverUrl；若需从磁盘读取请用 getImageUrl）
String resolveImageUrlSync(
  String originalUrl,
  String? source, {
  String? title,
}) {
  final cleanBase = _cleanBaseUrl(UserDataService.getServerUrlSync());
  final safeTitle = (title ?? '').trim();
  final raw = originalUrl.trim();

  if (raw.isEmpty) {
    if (cleanBase.isNotEmpty && safeTitle.isNotEmpty) {
      return '$cleanBase/api/tvbox/img?title=${Uri.encodeComponent(safeTitle)}';
    }
    return '';
  }

  if (raw.startsWith('/api/tvbox/') || raw.startsWith('/api/image-proxy')) {
    var path = raw;
    if (safeTitle.isNotEmpty &&
        path.startsWith('/api/tvbox/img?') &&
        !path.contains('&title=') &&
        !path.contains('?title=')) {
      path = '$path&title=${Uri.encodeComponent(safeTitle)}';
    }
    return cleanBase.isNotEmpty ? '$cleanBase$path' : path;
  }

  final norm = raw.startsWith('//') ? 'https:$raw' : raw;
  if (cleanBase.isNotEmpty &&
      norm.startsWith('http') &&
      !UserDataService.getIsLocalModeSync()) {
    // 若 URL 本身已带服务器 /api/tvbox/img，补全 title 即可
    if (norm.contains('/api/tvbox/img')) {
      if (safeTitle.isNotEmpty && !norm.contains('&title=') && !norm.contains('?title=')) {
        return '$norm&title=${Uri.encodeComponent(safeTitle)}';
      }
      return norm;
    }
    // 其他外部图片（包含 @Referer=、豆瓣、CMS CDN 等）统一走服务端图片代理 + 标题兜底
    final tp = safeTitle.isNotEmpty ? '&title=${Uri.encodeComponent(safeTitle)}' : '';
    return '$cleanBase/api/tvbox/img?url=${Uri.encodeComponent(norm)}$tp';
  }

  return _stripTvboxImageSuffix(norm);
}

/// 异步处理图片 URL（确保先从 SharedPreferences 同步 serverUrl / cookies 到内存）
Future<String> getImageUrl(
  String originalUrl,
  String? source, {
  String? title,
}) async {
  await UserDataService.getServerUrl();
  await UserDataService.getCookies();
  await UserDataService.getIsLocalMode();

  final resolved = resolveImageUrlSync(originalUrl, source, title: title);
  if (!UserDataService.getIsLocalModeSync() &&
      (UserDataService.getServerUrlSync() ?? '').isNotEmpty) {
    return resolved;
  }

  if (source == 'douban' && resolved.isNotEmpty) {
    final imageSourceKey = await UserDataService.getDoubanImageSourceKey();
    switch (imageSourceKey) {
      case 'official_cdn':
        return resolved.replaceAll(
          RegExp(r'img\d+\.doubanio\.com'),
          'img3.doubanio.com',
        );
      case 'cdn_tencent':
        return resolved.replaceAll(
          RegExp(r'img\d+\.doubanio\.com'),
          'img.doubanio.cmliussss.net',
        );
      case 'cdn_aliyun':
        return resolved.replaceAll(
          RegExp(r'img\d+\.doubanio\.com'),
          'img.doubanio.cmliussss.com',
        );
      case 'direct':
      default:
        return resolved;
    }
  }
  return resolved;
}

/// 返回加载网络图片所需的 HTTP 头（携带服务端认证 Cookie 或豆瓣防盗链头）
Map<String, String>? getImageRequestHeaders(String imageUrl, String? source) {
  if (imageUrl.contains('/api/tvbox/') || imageUrl.contains('/api/image-proxy')) {
    final cookies = UserDataService.getCookiesSync();
    if (cookies != null && cookies.isNotEmpty) {
      return <String, String>{'Cookie': cookies};
    }
  }
  final bool isDoubanSource = (source == 'douban') ||
      RegExp(r'https?://([^/]+\.)?douban(io|)\.com', caseSensitive: false)
          .hasMatch(imageUrl);

  if (isDoubanSource) {
    return <String, String>{
      'Referer': 'https://movie.douban.com/',
      'User-Agent':
          'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
      'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    };
  }
  return null;
}
