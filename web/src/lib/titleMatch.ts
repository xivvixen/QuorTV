import { SearchResult } from './types';

const CN_DIGIT: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function cnNumToInt(raw: string): number | null {
  if (/^\d+$/.test(raw)) return parseInt(raw, 10);
  if (raw === '十') return 10;
  if (raw.length === 1 && raw in CN_DIGIT) return CN_DIGIT[raw];
  const idx = raw.indexOf('十');
  if (idx >= 0) {
    const left = raw.slice(0, idx);
    const right = raw.slice(idx + 1);
    const tens = left ? (CN_DIGIT[left] ?? null) : 1;
    const ones = right ? (CN_DIGIT[right] ?? null) : 0;
    if (tens !== null && ones !== null) return tens * 10 + ones;
  }
  return null;
}

function normalizeSeasonAndPart(input: string): string {
  let s = input.normalize('NFKC').toLowerCase();
  // 第[中文/数字]季/部/番/期 -> 第N季
  s = s.replace(/第\s*([零〇一二两三四五六七八九十\d]+)\s*([季部番期])/g, (m, num, unit) => {
    const n = cnNumToInt(num);
    if (n === null) return m;
    return unit === '部' ? `第${n}部` : `第${n}季`;
  });
  // Season N / S02 / S2 -> 第N季
  s = s.replace(/(?:^|[\s:：\-_])(?:season\s*|s)(\d{1,2})(?=$|[\s:：\-_part])/gi, (_m, num) => {
    return `第${parseInt(num, 10)}季`;
  });
  // 第N部分 / Part.2 / Part 2 / Cour 2 -> partN
  s = s.replace(/第\s*([零〇一二两三四五六七八九十\d]+)\s*部分/g, (m, num) => {
    const n = cnNumToInt(num);
    return n === null ? m : `part${n}`;
  });
  s = s.replace(/\b(?:part|cour)[\s._-]*([零〇一二两三四五六七八九十\d]+)\b/gi, (m, num) => {
    const n = cnNumToInt(num);
    return n === null ? m : `part${n}`;
  });
  return s;
}

/**
 * 标题匹配归一化：统一全半角、大小写、中文/阿拉伯季数与 Part 标记，并移除空白与常见标点。
 */
export function normalizeTitleForMatch(raw: string): string {
  return normalizeSeasonAndPart(String(raw || ''))
    .replace(/[\s\u3000·\-_:：()（）【】[\]《》'"!！?？,，.。/]+/g, '');
}

/**
 * 去掉末尾的分篇/Part 后缀（如 part2 / 上篇 / 下篇 / 前篇 / 后篇），用于匹配合并整季的片源。
 */
export function stripPartSuffix(norm: string): string {
  return norm.replace(/(?:part\d+|cour\d+|[上下前后]半?篇|第\d+部分)+$/i, '');
}

/**
 * 提取标题中的季数（如 第2季 -> 2），无则返回 null。
 */
export function extractSeasonNumber(norm: string): number | null {
  const m = norm.match(/第(\d+)季/);
  return m ? parseInt(m[1], 10) : null;
}

/**
 * 清理标题末尾画质/语言/括注信息，保留核心片名。
 */
export function stripTitleNoise(raw: string): string {
  return String(raw || '')
    .replace(/\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）/g, ' ')
    .replace(/\b(?:4K|2K|1080P|720P|HD|BD|WEB-?DL|HEVC|X265|H264)\b/gi, ' ')
    .replace(/(?:全\d+集|全集|国语|粤语|日语|中字|双语|未删减|修复版|重制版|完结)$/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 构造有序降级搜索词：
 * 1) 原标题（如 "夜樱家的大作战 第二季 Part 2"）
 * 2) 去 Part 后缀 + 阿拉伯季数变体（如 "夜樱家的大作战 第2季" / "夜樱家的大作战 第二季"）
 * 3) 去季数后的核心片名（如 "夜樱家的大作战"）
 */
export function buildSearchFallbackQueries(rawTitle: string): string[] {
  const trimmed = String(rawTitle || '').trim();
  if (!trimmed) return [];
  const out: string[] = [];
  const add = (q: string) => {
    const clean = q.replace(/\s+/g, ' ').trim();
    if (clean.length >= 2 && !out.includes(clean)) {
      out.push(clean);
    }
  };
  add(trimmed);

  // 去掉 Part / Cour / 上下篇 后缀
  const noPart = trimmed
    .replace(/[\s·\-_:：]*(?:(?:part|cour)[\s._-]*[零〇一二两三四五六七八九十\d]+|第\s*[零〇一二两三四五六七八九十\d]+\s*部分|[上下前后]半?篇)\s*$/i, '')
    .trim();

  // 去掉季数与括号后的核心片名（如 "夜樱家的大作战"）——优先放第 2 位，一次命中「第二季/第2季/有无空格/有无Part」所有采集站
  const baseCore = stripTitleNoise(noPart)
    .replace(/[\s·\-_:：]*(?:第\s*[零〇一二两三四五六七八九十\d]+\s*[季部番期]|season\s*\d+|s\d{1,2})\s*$/i, '')
    .trim();
  if (baseCore.length >= 2) {
    add(baseCore);
  }

  // 紧凑阿拉伯数字季数版本（如 "夜樱家的大作战第2季"，去掉空格避免 SQL LIKE 漏搜）
  const compactArabicSeason = noPart
    .replace(/\s*第\s*([零〇一二两三四五六七八九十]+)\s*季/g, (m, num) => {
      const n = cnNumToInt(num);
      return n === null ? m : `第${n}季`;
    })
    .replace(/\s+第(\d+)季/g, '第$1季');
  add(compactArabicSeason);
  add(noPart);

  return out;
}

/**
 * 对搜索结果做分层匹配与排序：
 * Tier 1: 归一化完全一致（含 第二季 == 第2季，Part 2 == part2）
 * Tier 2: 去 Part 后缀后同季一致（如 "夜樱家的大作战第2季" 21集 命中 "夜樱家的大作战 第二季 Part 2"）
 * Tier 3: 安全包含匹配（同季数约束，避免把第1季或"夜樱四重奏"混进来）
 */
export function rankAndFilterSources(
  rawList: SearchResult[],
  targetTitle: string,
  targetYear?: string,
  searchType?: string
): SearchResult[] {
  const targetNorm = normalizeTitleForMatch(targetTitle);
  const targetNoPart = stripPartSuffix(targetNorm);
  const targetSeason = extractSeasonNumber(targetNorm);
  const targetYearNum = Number(targetYear) || 0;

  const passesMeta = (result: SearchResult) => {
    if (!result?.id || String(result.id).startsWith('msearch:')) return false;
    const isTvboxLazy =
      Boolean(result.source?.startsWith('tvbox:')) &&
      result.episodes?.[0] === 'tvbox:lazy';
    if (targetYearNum > 1900 && result.year) {
      const ry = Number(result.year) || 0;
      if (ry > 1900 && Math.abs(ry - targetYearNum) > 1) return false;
    }
    if (!isTvboxLazy && searchType) {
      if (searchType === 'tv' && result.episodes.length <= 1) return false;
      if (searchType === 'movie' && result.episodes.length !== 1) return false;
    }
    return true;
  };

  const tier1: SearchResult[] = [];
  const tier2: SearchResult[] = [];
  const tier3: SearchResult[] = [];

  for (const r of rawList) {
    if (!passesMeta(r)) continue;
    const rn = normalizeTitleForMatch(r.title);
    const rnClean = normalizeTitleForMatch(stripTitleNoise(r.title));
    if (!rn) continue;

    if (rn === targetNorm || rnClean === targetNorm) {
      tier1.push(r);
      continue;
    }
    const rNoPart = stripPartSuffix(rnClean || rn);
    if (targetNoPart.length >= 2 && rNoPart === targetNoPart) {
      tier2.push(r);
      continue;
    }
    const rSeason = extractSeasonNumber(rn);
    // 若双方都标注季数且不同，拒绝跨季误配
    if (targetSeason !== null && rSeason !== null && targetSeason !== rSeason) {
      continue;
    }
    // 目标明确指定第2+季，但候选未标季数且标题就是第一季原名（完全等于去季基名）时，仅在无更好结果时考虑
    if (
      rNoPart.length >= 2 &&
      targetNoPart.length >= 2 &&
      (rNoPart.includes(targetNoPart) || targetNoPart.includes(rNoPart))
    ) {
      // 防止短包含误匹配：长度比不能悬殊，且若目标有季数 > 1 则优先过滤掉明显是第一季（无季号且年份早于目标）的条目
      if (targetSeason !== null && targetSeason > 1 && rSeason === null) {
        const ry = Number(r.year) || 0;
        if (targetYearNum > 1900 && ry > 1900 && ry < targetYearNum) continue;
      }
      tier3.push(r);
    }
  }

  const combined =
    tier1.length + tier2.length > 0
      ? [...tier1, ...tier2, ...(tier1.length + tier2.length < 3 ? tier3 : [])]
      : tier3;

  const seenKey = new Set<string>();
  const seenNameTitle = new Set<string>();
  const deduped: SearchResult[] = [];
  for (const r of combined) {
    const k = `${r.source}|${r.id}`;
    const nt = `${r.source_name || r.source}|${normalizeTitleForMatch(r.title)}`;
    if (seenKey.has(k) || seenNameTitle.has(nt)) continue;
    seenKey.add(k);
    seenNameTitle.add(nt);
    deduped.push(r);
  }
  const isPanName = (s: SearchResult) =>
    /(quark|uc|ali|115|夸克|云盘|网盘|pan)/i.test(
      `${s.source_name || ''} ${s.source || ''}`
    );
  // 保持 tier 优先级的前提下，同 tier 内非网盘优先
  const tierRank = (r: SearchResult) => {
    const rn = normalizeTitleForMatch(r.title);
    const rnClean = normalizeTitleForMatch(stripTitleNoise(r.title));
    if (rn === targetNorm || rnClean === targetNorm) return 0;
    if (stripPartSuffix(rnClean || rn) === targetNoPart) return 1;
    return 2;
  };
  deduped.sort((a, b) => {
    const ta = tierRank(a);
    const tb = tierRank(b);
    if (ta !== tb) return ta - tb;
    return Number(isPanName(a)) - Number(isPanName(b));
  });
  return deduped;
}
