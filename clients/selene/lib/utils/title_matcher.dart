/// 跨端统一的标题归一化与降级搜索词构造工具。
/// 与 Web 端 `web/src/lib/titleMatch.ts`、TV 端 `SourceFilter.kt` 保持一致口径。
class TitleMatcher {
  static const Map<String, int> _cnDigits = {
    '零': 0,
    '〇': 0,
    '一': 1,
    '二': 2,
    '两': 2,
    '三': 3,
    '四': 4,
    '五': 5,
    '六': 6,
    '七': 7,
    '八': 8,
    '九': 9,
  };

  static int? _cnNumToInt(String raw) {
    final parsed = int.tryParse(raw);
    if (parsed != null) return parsed;
    if (raw == '十') return 10;
    if (raw.length == 1 && _cnDigits.containsKey(raw)) return _cnDigits[raw];
    final idx = raw.indexOf('十');
    if (idx >= 0) {
      final left = raw.substring(0, idx);
      final right = raw.substring(idx + 1);
      final tens = left.isEmpty ? 1 : _cnDigits[left];
      final ones = right.isEmpty ? 0 : _cnDigits[right];
      if (tens != null && ones != null) return tens * 10 + ones;
    }
    return null;
  }

  static String _toHalfWidth(String input) {
    final buf = StringBuffer();
    for (final code in input.codeUnits) {
      if (code == 0x3000) {
        buf.writeCharCode(0x20);
      } else if (code >= 0xFF01 && code <= 0xFF5E) {
        buf.writeCharCode(code - 0xFEE0);
      } else {
        buf.writeCharCode(code);
      }
    }
    return buf.toString();
  }

  static String _normalizeSeasonAndPart(String raw) {
    var s = _toHalfWidth(raw).toLowerCase();
    s = s.replaceAllMapped(
      RegExp(r'第\s*([零〇一二两三四五六七八九十\d]+)\s*([季部番期])'),
      (m) {
        final n = _cnNumToInt(m.group(1)!);
        if (n == null) return m.group(0)!;
        final unit = m.group(2)!;
        return unit == '部' ? '第$n部' : '第$n季';
      },
    );
    s = s.replaceAllMapped(
      RegExp(r'(?:^|[\s:：\-_])(?:season\s*|s)(\d{1,2})(?=$|[\s:：\-_]|part)',
          caseSensitive: false),
      (m) => '第${int.parse(m.group(1)!)}季',
    );
    s = s.replaceAllMapped(
      RegExp(r'第\s*([零〇一二两三四五六七八九十\d]+)\s*部分'),
      (m) {
        final n = _cnNumToInt(m.group(1)!);
        return n == null ? m.group(0)! : 'part$n';
      },
    );
    s = s.replaceAllMapped(
      RegExp(r'\b(?:part|cour)[\s._-]*([零〇一二两三四五六七八九十\d]+)\b',
          caseSensitive: false),
      (m) {
        final n = _cnNumToInt(m.group(1)!);
        return n == null ? m.group(0)! : 'part$n';
      },
    );
    return s;
  }

  static String stripTitleNoise(String raw) => raw
      .replaceAll(RegExp(r'\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）'), ' ')
      .replaceAll(
          RegExp(r'\b(4K|2K|1080P|720P|HD|BD|WEB-?DL|HEVC|X265|H264)\b',
              caseSensitive: false),
          ' ')
      .replaceAll(
          RegExp(r'(?:全\d+集|全集|国语|粤语|日语|中字|双语|未删减|修复版|重制版|完结)$',
              caseSensitive: false),
          ' ')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();

  static String normalizeTitle(String raw) => _normalizeSeasonAndPart(raw)
      .replaceAll(RegExp(r'''[\s\u3000·\-_:：()（）【】\[\]《》'"!！?？,，.。/]+'''), '');

  static String stripPartSuffix(String norm) => norm.replaceAll(
      RegExp(r'(?:part\d+|cour\d+|[上下前后]半?篇|第\d+部分)+$', caseSensitive: false),
      '');

  static int? extractSeasonNumber(String norm) {
    final m = RegExp(r'第(\d+)季').firstMatch(norm);
    return m == null ? null : int.tryParse(m.group(1)!);
  }

  /// 生成有序降级搜索词列表（原标题 -> 去 Part/阿拉伯季数 -> 去季核心片名）
  static List<String> buildFallbackQueries(String rawTitle) {
    final trimmed = rawTitle.trim();
    if (trimmed.isEmpty) return const [];
    final out = <String>[];
    void add(String q) {
      final clean = q.replaceAll(RegExp(r'\s+'), ' ').trim();
      if (clean.length >= 2 && !out.contains(clean)) {
        out.add(clean);
      }
    }

    add(trimmed);
    final noPart = trimmed
        .replaceAll(
          RegExp(
            r'[\s·\-_:：]*(?:(?:part|cour)[\s._-]*[零〇一二两三四五六七八九十\d]+|第\s*[零〇一二两三四五六七八九十\d]+\s*部分|[上下前后]半?篇)\s*$',
            caseSensitive: false,
          ),
          '',
        )
        .trim();

    // 去掉季数与括号后的核心片名优先放第 2 位，一次命中「第二季/第2季/有无空格/有无Part」所有采集站
    final baseCore = stripTitleNoise(noPart)
        .replaceAll(
          RegExp(
            r'[\s·\-_:：]*(?:第\s*[零〇一二两三四五六七八九十\d]+\s*[季部番期]|season\s*\d+|s\d{1,2})\s*$',
            caseSensitive: false,
          ),
          '',
        )
        .trim();
    if (baseCore.length >= 2) {
      add(baseCore);
    }

    final compactArabicSeason = noPart
        .replaceAllMapped(
          RegExp(r'\s*第\s*([零〇一二两三四五六七八九十]+)\s*季'),
          (m) {
            final n = _cnNumToInt(m.group(1)!);
            return n == null ? m.group(0)! : '第$n季';
          },
        )
        .replaceAllMapped(RegExp(r'\s+第(\d+)季'), (m) => '第${m.group(1)}季');
    add(compactArabicSeason);
    add(noPart);
    return out;
  }

  /// 返回匹配层级：0 = 精确归一化一致，1 = 去 Part 后同季一致，2 = 安全包含匹配，-1 = 不匹配
  static int matchTier({
    required String candidateTitle,
    required String targetTitle,
    String? candidateYear,
    String? targetYear,
  }) {
    final targetNorm = normalizeTitle(targetTitle);
    if (targetNorm.isEmpty) return -1;
    final rn = normalizeTitle(candidateTitle);
    final rnClean = normalizeTitle(stripTitleNoise(candidateTitle));
    if (rn.isEmpty) return -1;

    if (rn == targetNorm || rnClean == targetNorm) return 0;

    final targetNoPart = stripPartSuffix(targetNorm);
    final rNoPart = stripPartSuffix(rnClean.isNotEmpty ? rnClean : rn);
    if (targetNoPart.length >= 2 && rNoPart == targetNoPart) return 1;

    final targetSeason = extractSeasonNumber(targetNorm);
    final candSeason = extractSeasonNumber(rn);
    if (targetSeason != null && candSeason != null && targetSeason != candSeason) {
      return -1;
    }

    if (rNoPart.length >= 2 &&
        targetNoPart.length >= 2 &&
        (rNoPart.contains(targetNoPart) || targetNoPart.contains(rNoPart))) {
      final ty = int.tryParse(targetYear ?? '') ?? 0;
      final cy = int.tryParse(candidateYear ?? '') ?? 0;
      if (targetSeason != null &&
          targetSeason > 1 &&
          candSeason == null &&
          ty > 1900 &&
          cy > 1900 &&
          cy < ty) {
        return -1;
      }
      return 2;
    }
    return -1;
  }
}
