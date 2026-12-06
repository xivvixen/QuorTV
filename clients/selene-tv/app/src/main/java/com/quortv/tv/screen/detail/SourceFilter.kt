package com.quortv.tv.screen.detail

import com.quortv.tv.model.SearchResult
import com.quortv.tv.model.cnNumToInt
import com.quortv.tv.model.normalizeTitleForMatch
import com.quortv.tv.model.titlesMatch

/**
 * 详情页源筛选规则：
 * 1. 强匹配：result.doubanId == route.doubanId
 * 2. 弱匹配兜底：result 没带 doubanId 时，看归一化 title 与 year
 * 3. 明确不匹配：result 带 doubanId 但与 route 不等 → matchesContent 拒绝；
 *    但针对豆瓣分 Part 条目（如「第二季 Part 2」doubanId 与整季「第二季」不同），
 *    提供 [matchesFuzzyFallback] 作为 Tier 2 降级兜底，排序严格位于强匹配之后。
 */
object SourceFilter {
    private val TITLE_NOISE_BRACKETS_RE = Regex("\\[[^\\]]*]|【[^】]*】|\\([^)]*\\)|（[^）]*）")
    private val TITLE_NOISE_QUALITY_RE = Regex("\\b(?:4K|2K|1080P|720P|HD|BD|WEB-?DL|HEVC|X265|H264)\\b", RegexOption.IGNORE_CASE)
    private val TITLE_NOISE_SUFFIX_RE = Regex("(?:全\\d+集|全集|国语|粤语|日语|中字|双语|未删减|修复版|重制版|完结)$", RegexOption.IGNORE_CASE)
    private val PART_SUFFIX_NORM_RE = Regex("(?:part\\d+|cour\\d+|[上下前后]半?篇|第\\d+部分)+$", RegexOption.IGNORE_CASE)
    private val PART_SUFFIX_RAW_RE = Regex("[\\s·\\-_:：]*(?:(?:part|cour)[\\s._-]*[零〇一二两三四五六七八九十\\d]+|第\\s*[零〇一二两三四五六七八九十\\d]+\\s*部分|[上下前后]半?篇)\\s*$", RegexOption.IGNORE_CASE)
    private val SEASON_SUFFIX_RAW_RE = Regex("[\\s·\\-_:：]*(?:第\\s*[零〇一二两三四五六七八九十\\d]+\\s*[季部番期]|season\\s*\\d+|s\\d{1,2})\\s*$", RegexOption.IGNORE_CASE)
    private val SEASON_CN_INLINE_RE = Regex("\\s*第\\s*([零〇一二两三四五六七八九十]+)\\s*季")
    private val SEASON_NUM_RE = Regex("第(\\d+)季")

    fun stripTitleNoise(raw: String): String = raw
        .replace(TITLE_NOISE_BRACKETS_RE, " ")
        .replace(TITLE_NOISE_QUALITY_RE, " ")
        .replace(TITLE_NOISE_SUFFIX_RE, " ")
        .replace(Regex("\\s+"), " ")
        .trim()

    fun stripPartSuffix(norm: String): String =
        norm.replace(PART_SUFFIX_NORM_RE, "")

    fun extractSeasonNumber(norm: String): Int? =
        SEASON_NUM_RE.find(norm)?.groupValues?.getOrNull(1)?.toIntOrNull()

    /**
     * 构造有序降级搜索词（与 Web / Flutter 端完全对齐）：
     * 1) 原标题（如 "夜樱家的大作战 第二季 Part 2"）
     * 2) 去季数/Part 后的核心片名（如 "夜樱家的大作战"，一次命中所有「第二季/第2季/有无空格」采集站）
     * 3) 紧凑阿拉伯季数版本（如 "夜樱家的大作战第2季"）
     * 4) 去 Part 后缀版本（如 "夜樱家的大作战 第二季"）
     */
    fun buildSearchFallbackQueries(rawTitle: String): List<String> {
        val trimmed = rawTitle.trim()
        if (trimmed.isEmpty()) return emptyList()
        val out = mutableListOf<String>()
        fun add(q: String) {
            val clean = q.replace(Regex("\\s+"), " ").trim()
            if (clean.length >= 2 && clean !in out) out.add(clean)
        }
        add(trimmed)

        val noPart = trimmed.replace(PART_SUFFIX_RAW_RE, "").trim()
        val baseCore = stripTitleNoise(noPart).replace(SEASON_SUFFIX_RAW_RE, "").trim()
        if (baseCore.length >= 2) {
            add(baseCore)
        }

        val compactArabic = SEASON_CN_INLINE_RE.replace(noPart) { m ->
            val n = cnNumToInt(m.groupValues[1]) ?: return@replace m.value
            "第${n}季"
        }.replace(Regex("\\s+第(\\d+)季"), "第$1季")
        add(compactArabic)
        add(noPart)
        return out
    }

    fun matchesContent(
        result: SearchResult,
        doubanId: String,
        title: String,
        year: String,
    ): Boolean {
        val resultDoubanId = result.doubanId?.toString()
        return when {
            resultDoubanId == doubanId -> true
            resultDoubanId == null -> {
                val titleOk = titlesMatch(result.title, title) ||
                    titlesMatch(stripTitleNoise(result.title), stripTitleNoise(title))
                val yearOk = yearMatches(result.year, year)
                titleOk && yearOk
            }
            else -> false
        }
    }

    /**
     * 仅按标题/年份匹配（忽略 doubanId）。用于 bangumi / 继续播放 / 收藏夹入口。
     */
    fun matchesByTitleYear(
        result: SearchResult,
        title: String,
        year: String,
    ): Boolean {
        val titleOk = titlesMatch(result.title, title) ||
            titlesMatch(stripTitleNoise(result.title), stripTitleNoise(title))
        val yearOk = yearMatches(result.year, year)
        return titleOk && yearOk
    }

    /**
     * Tier 2 模糊兜底匹配：用于豆瓣分 Part 条目（如「夜樱家的大作战 第二季 Part 2」）
     * 匹配资源站合并整季的「夜樱家的大作战第2季」或带画质后缀的同季资源（即使 doubanId 不同）。
     * 严格拒绝跨季误配（第1季 vs 第2季）与无关作品（如「夜樱四重奏」）。
     */
    fun matchesFuzzyFallback(
        result: SearchResult,
        title: String,
        year: String,
    ): Boolean {
        val targetNorm = normalizeTitleForMatch(title)
        val candNorm = normalizeTitleForMatch(result.title)
        val candCleanNorm = normalizeTitleForMatch(stripTitleNoise(result.title)).ifEmpty { candNorm }
        if (targetNorm.length < 2 || candNorm.length < 2) return false

        // 年份校验允许 ±1 年误差（跨年番/分 Part 常见），任一方为空则放行
        if (!yearMatches(result.year, year, tolerance = 1)) return false

        // 1) 归一化完全一致（即使 doubanId 不一致，例如采集站把 Part 2 挂了整季 doubanId）
        if (candNorm == targetNorm || candCleanNorm == targetNorm) return true

        // 2) 去 Part 后缀后同季一致（如 "夜樱家的大作战第2季" 匹配 "夜樱家的大作战 第二季 Part 2"）
        val targetNoPart = stripPartSuffix(targetNorm)
        val candNoPart = stripPartSuffix(candCleanNorm)
        if (targetNoPart.length >= 2 && candNoPart == targetNoPart) return true

        // 3) 安全包含匹配：拒绝不同季数、拒绝第2+季错配无季号旧年份第一季
        val targetSeason = extractSeasonNumber(targetNorm)
        val candSeason = extractSeasonNumber(candNorm)
        if (targetSeason != null && candSeason != null && targetSeason != candSeason) {
            return false
        }
        if (candNoPart.length >= 2 && targetNoPart.length >= 2 &&
            (candNoPart.contains(targetNoPart) || targetNoPart.contains(candNoPart))
        ) {
            if (targetSeason != null && targetSeason > 1 && candSeason == null) {
                val ty = year.toIntOrNull() ?: 0
                val cy = result.year.toIntOrNull() ?: 0
                if (ty > 1900 && cy > 1900 && cy < ty) return false
            }
            return true
        }
        return false
    }

    private fun yearMatches(resultYear: String, targetYear: String, tolerance: Int = 0): Boolean {
        if (targetYear.isEmpty() || resultYear.isEmpty()) return true
        if (resultYear == targetYear) return true
        if (tolerance <= 0) return false
        val ry = resultYear.toIntOrNull() ?: return true
        val ty = targetYear.toIntOrNull() ?: return true
        if (ry <= 1900 || ty <= 1900) return true
        return kotlin.math.abs(ry - ty) <= tolerance
    }
}
