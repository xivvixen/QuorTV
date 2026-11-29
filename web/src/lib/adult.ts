import { AdminConfig } from './admin.types';
import { yellowWords } from './yellow';

/**
 * 判断指定用户是否允许访问 18 禁资源。
 * 规则优先级：
 *  1. 全局 SiteConfig.DisableYellowFilter = true  -> 允许（管理员显式关闭过滤，保持旧行为）
 *  2. 用户级 allowAdult = true                    -> 允许
 *  3. 其余情况                                    -> 不允许（默认过滤成人内容）
 */
export function isAdultAllowed(config: AdminConfig, username?: string): boolean {
  if (config?.SiteConfig?.DisableYellowFilter) return true;
  if (!username) return false;
  const user = config?.UserConfig?.Users?.find((u) => u.username === username);
  return user?.allowAdult === true;
}

/** 成人站点/线路/片名里常见的额外关键词（yellowWords 之外的补充） */
const ADULT_SOURCE_WORDS = [
  '🔞',
  '麻豆',
  '黄色',
  '色逼',
  '番号',
  '杏吧',
  '黑料',
  '里番',
  '成人',
  '情色',
  '女优',
  '黄片',
  '色情',
  '做爱',
  '裸聊',
  'souav',
  'jkun',
  'avzy',
  'av资源',
  'av网',
  'porn',
  'xxx',
  'hentai',
  'missav',
  'javbus',
  'javdb',
  '一本道',
  '东京热',
  '加勒比',
  '无码',
  '有码',
  '三级片',
  '18禁',
];

/** 文本是否命中成人关键词 */
export function isAdultText(text: unknown): boolean {
  if (typeof text !== 'string' || !text) return false;
  const lower = text.toLowerCase();
  return yellowWords.some((w) => lower.includes(String(w).toLowerCase()));
}

/** 文本是否命中成人补充关键词 */
function hitsAdultWord(text: unknown): boolean {
  if (typeof text !== 'string' || !text) return false;
  const lower = text.toLowerCase();
  return ADULT_SOURCE_WORDS.some((w) => lower.includes(w));
}

/**
 * 通用成人内容判定：命中 yellowWords 或补充词表中的任意一个即视为成人内容。
 * 可传入任意多个字段（源名、片名、分类、简介、备注等）。
 */
export function isAdultRecord(...values: unknown[]): boolean {
  return values.some((v) => isAdultText(v) || hitsAdultWord(v));
}

/** 判断一个采集源/线路本身是否属于成人源（用于片库线路列表、搜索源剔除） */
export function isAdultSource(name?: unknown, ...extra: unknown[]): boolean {
  return isAdultRecord(name, ...extra);
}

/** 过滤分类列表（type_id/type_name） */
export function filterAdultClasses<T extends { type_id?: unknown; type_name?: unknown }>(
  classes: T[]
): T[] {
  if (!Array.isArray(classes)) return [];
  return classes.filter((c) => !isAdultRecord(c?.type_name, c?.type_id));
}

/**
 * 过滤影片/搜索结果列表。
 * 同时覆盖 TVBox 原生字段（vod_*）与 LunaTV 归一化字段（title/desc/source_name），
 * 这样 /api/search、/api/search/one、/api/search/ws 都能复用同一套判定。
 */
export function filterAdultVods<T extends Record<string, unknown>>(list: T[]): T[] {
  if (!Array.isArray(list)) return [];
  return list.filter(
    (v) =>
      !isAdultRecord(
        v?.vod_name,
        (v as any)?.title,
        (v as any)?.name,
        v?.type_name,
        v?.vod_class,
        v?.vod_remarks,
        (v as any)?.vod_tag,
        (v as any)?.desc,
        v?.vod_content,
        v?.vod_blurb,
        (v as any)?.source_name,
        (v as any)?.sourceName,
        (v as any)?.site_name,
        (v as any)?.siteName,
        v?.vod_area,
        v?.vod_lang
      )
  );
}

/** 过滤源列表：剔除成人源（name/key/api 任一命中即剔除） */
export function filterAdultSites<T extends { name?: unknown; key?: unknown; api?: unknown }>(
  sites: T[]
): T[] {
  if (!Array.isArray(sites)) return [];
  return sites.filter((s) => !isAdultSource(s?.name, s?.key, s?.api));
}
