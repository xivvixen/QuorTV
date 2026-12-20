package com.quortv.tv.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * 搜索结果数据模型
 */
@Serializable
data class SearchResult(
    val id: String = "",
    val title: String = "",
    val poster: String = "",
    val episodes: List<String> = emptyList(),
    @SerialName("episodes_titles")
    val episodesTitles: List<String> = emptyList(),
    val source: String = "",
    @SerialName("source_name")
    val sourceName: String = "",
    @SerialName("class")
    val classType: String? = null,
    val year: String = "",
    val desc: String? = null,
    @SerialName("type_name")
    val typeName: String? = null,
    @SerialName("douban_id")
    val doubanId: Long? = null
)

/**
 * 聚合搜索结果
 * 将相同标题、年份、类型的结果聚合到一起
 */
data class AggregatedSearchResult(
    val key: String,
    val title: String,
    val year: String,
    val type: String,  // "movie" 或 "tv"
    val cover: String,
    val episodeCounts: MutableMap<String, Int> = mutableMapOf(),  // 源名称 -> 集数
    val doubanIds: MutableMap<Long, Int> = mutableMapOf(),        // 豆瓣ID -> 出现次数
    val sourceNames: MutableList<String> = mutableListOf(),       // 所有来源
    val originalResults: MutableList<SearchResult> = mutableListOf()  // 原始结果
) {
    /**
     * 获取众数集数（出现最多的集数）
     */
    fun getModeEpisodeCount(): Int {
        if (episodeCounts.isEmpty()) return 1
        return episodeCounts.values
            .groupingBy { it }
            .eachCount()
            .maxByOrNull { it.value }
            ?.key ?: 1
    }
    
    /**
     * 获取最可能的豆瓣 ID（出现次数最多的）
     */
    fun getBestDoubanId(): Long? {
        return doubanIds.maxByOrNull { it.value }?.key
    }
    
    /**
     * 转换为 VideoInfo 用于显示
     */
    fun toVideoInfo(): VideoInfo {
        return VideoInfo(
            id = key,
            source = originalResults.firstOrNull()?.source ?: "",
            title = title,
            sourceName = sourceNames.joinToString(", "),
            year = year,
            cover = cover,
            index = 0,
            totalEpisodes = getModeEpisodeCount(),
            playTime = 0,
            totalTime = 0,
            saveTime = System.currentTimeMillis(),
            searchTitle = title,
            doubanId = getBestDoubanId()?.toString()
        )
    }
}

private val CN_DIGITS = mapOf(
    '零' to 0, '〇' to 0, '一' to 1, '二' to 2, '两' to 2,
    '三' to 3, '四' to 4, '五' to 5, '六' to 6, '七' to 7, '八' to 8, '九' to 9,
)

internal fun cnNumToInt(raw: String): Int? {
    raw.toIntOrNull()?.let { return it }
    if (raw == "十") return 10
    if (raw.length == 1) return CN_DIGITS[raw[0]]
    val idx = raw.indexOf('十')
    if (idx >= 0) {
        val left = raw.substring(0, idx)
        val right = raw.substring(idx + 1)
        val tens = if (left.isEmpty()) 1 else CN_DIGITS[left.singleOrNull()] ?: return null
        val ones = if (right.isEmpty()) 0 else CN_DIGITS[right.singleOrNull()] ?: return null
        return tens * 10 + ones
    }
    return null
}

private fun toHalfWidth(input: String): String {
    val sb = StringBuilder(input.length)
    for (ch in input) {
        val code = ch.code
        when {
            code == 0x3000 -> sb.append(' ')
            code in 0xFF01..0xFF5E -> sb.append((code - 0xFEE0).toChar())
            else -> sb.append(ch)
        }
    }
    return sb.toString()
}

private val SEASON_CN_RE = Regex("第\\s*([零〇一二两三四五六七八九十\\d]+)\\s*([季部番期])")
private val SEASON_EN_RE = Regex("(?:^|[\\s:：\\-_])(?:season\\s*|s)(\\d{1,2})(?=$|[\\s:：\\-_]|part)", RegexOption.IGNORE_CASE)
private val PART_CN_RE = Regex("第\\s*([零〇一二两三四五六七八九十\\d]+)\\s*部分")
private val PART_EN_RE = Regex("\\b(?:part|cour)[\\s._-]*([零〇一二两三四五六七八九十\\d]+)\\b", RegexOption.IGNORE_CASE)
private val TITLE_PUNCT_RE = Regex("[\\s\\u3000·\\-_:：()（）【】\\[\\]《》'\"!！?？,，.。/]+")

/**
 * 标题匹配归一化：统一全半角、大小写、中文/阿拉伯季数（「第二季」↔「第2季」/Season 2）
 * 与 Part 标记（「Part 2」↔「part2」/「第2部分」），并删去空白与常见标点。
 * 使「钢铁侠」与「钢铁 侠」、「夜樱家的大作战 第二季 Part 2」与「夜樱家的大作战第2季 Part 2」视为同一标题。
 */
fun normalizeTitleForMatch(title: String): String {
    var s = toHalfWidth(title).lowercase()
    s = SEASON_CN_RE.replace(s) { m ->
        val n = cnNumToInt(m.groupValues[1]) ?: return@replace m.value
        val unit = m.groupValues[2]
        if (unit == "部") "第${n}部" else "第${n}季"
    }
    s = SEASON_EN_RE.replace(s) { m ->
        val n = m.groupValues[1].toIntOrNull() ?: return@replace m.value
        "第${n}季"
    }
    s = PART_CN_RE.replace(s) { m ->
        val n = cnNumToInt(m.groupValues[1]) ?: return@replace m.value
        "part$n"
    }
    s = PART_EN_RE.replace(s) { m ->
        val n = cnNumToInt(m.groupValues[1]) ?: return@replace m.value
        "part$n"
    }
    return TITLE_PUNCT_RE.replace(s, "")
}

/**
 * 两个标题归一化后是否相同。
 */
fun titlesMatch(a: String, b: String): Boolean =
    normalizeTitleForMatch(a) == normalizeTitleForMatch(b)

/**
 * 判断是否为搜索阶段返回的 TVBox 懒加载占位源（episodes == ["tvbox:lazy"]），
 * 这类源在搜索时还不知道真实集数，不能按 episodes.size == 1 强行判成 movie 拆到另一张卡片。
 */
fun SearchResult.isLazyTvboxPlaceholder(): Boolean =
    source.startsWith("tvbox:") && episodes.size == 1 && episodes.firstOrNull() == "tvbox:lazy"

/**
 * 生成聚合键
 */
fun SearchResult.generateAggregateKey(): String {
    val episodeCount = episodes.size.coerceAtLeast(1)
    val type = if (episodeCount > 1) "tv" else "movie"
    // 标题去空格后参与聚合键，使仅空格不同的标题聚合到同一组（展示仍用原始标题）
    return "${normalizeTitleForMatch(title)}_${year}_$type"
}

/**
 * 聚合搜索结果（两阶段：先聚非占位源，再将 tvbox:lazy 占位源并入同片名+年份的主分组，
 * 避免 TVBox 剧集因占位长度为 1 被误判为 movie 拆出，导致主卡片详情页看不到 TVBox 线路）。
 */
fun aggregateSearchResults(results: List<SearchResult>): List<AggregatedSearchResult> {
    val aggregatedMap = linkedMapOf<String, AggregatedSearchResult>()
    val byTitleYear = mutableMapOf<String, String>()
    val byTitle = mutableMapOf<String, String>()

    fun normYear(y: String): String {
        val t = y.trim()
        return if (t.isEmpty() || t.equals("unknown", ignoreCase = true)) "" else t
    }

    fun appendToGroup(key: String, result: SearchResult, isLazy: Boolean) {
        val episodeCount = result.episodes.size.coerceAtLeast(1)
        val type = if (episodeCount > 1) "tv" else "movie"
        val aggregated = aggregatedMap.getOrPut(key) {
            AggregatedSearchResult(
                key = key,
                title = result.title,
                year = result.year,
                type = type,
                cover = result.poster
            )
        }

        // 懒加载占位源的集数 1 只是占位符，不污染主分组的集数众数统计
        if (!isLazy) {
            aggregated.episodeCounts[result.sourceName] = episodeCount
        } else if (aggregated.episodeCounts.isEmpty()) {
            aggregated.episodeCounts[result.sourceName] = 1
        }

        result.doubanId?.let { id ->
            aggregated.doubanIds[id] = (aggregated.doubanIds[id] ?: 0) + 1
        }

        if (result.sourceName !in aggregated.sourceNames) {
            aggregated.sourceNames.add(result.sourceName)
        }

        aggregated.originalResults.add(result)

        if ((result.doubanId != null && aggregated.cover.isEmpty()) ||
            (aggregated.cover.isEmpty() && result.poster.isNotEmpty())
        ) {
            aggregatedMap[key] = aggregated.copy(cover = result.poster)
        }
    }

    val (lazyItems, normalItems) = results.partition { it.isLazyTvboxPlaceholder() }

    // Pass 1: 非占位源（CMS 与已展开的 TVBox 源）
    for (result in normalItems) {
        val key = result.generateAggregateKey()
        appendToGroup(key, result, isLazy = false)
        val normTitle = normalizeTitleForMatch(result.title)
        val ny = normYear(result.year)
        if (normTitle.isNotEmpty()) {
            if (ny.isNotEmpty()) {
                val tyKey = "${normTitle}_$ny"
                // 同片名+年份若既有 tv 又有 movie，优先把 tv 记为主分组
                val existing = byTitleYear[tyKey]
                if (existing == null || (result.episodes.size > 1 && existing.endsWith("_movie"))) {
                    byTitleYear[tyKey] = key
                }
            }
            val existingByTitle = byTitle[normTitle]
            if (existingByTitle == null || (result.episodes.size > 1 && existingByTitle.endsWith("_movie"))) {
                byTitle[normTitle] = key
            }
        }
    }

    // Pass 2: TVBox 懒加载占位源，优先并入同片名+年份（缺年份时并入同片名）主分组
    for (result in lazyItems) {
        val normTitle = normalizeTitleForMatch(result.title)
        val ny = normYear(result.year)
        val targetKey = when {
            normTitle.isNotEmpty() && ny.isNotEmpty() && byTitleYear.containsKey("${normTitle}_$ny") ->
                byTitleYear["${normTitle}_$ny"]!!
            normTitle.isNotEmpty() && ny.isEmpty() && byTitle.containsKey(normTitle) ->
                byTitle[normTitle]!!
            else ->
                "${normTitle}_${ny.ifEmpty { "unknown" }}_tvbox"
        }
        appendToGroup(targetKey, result, isLazy = true)
    }

    return aggregatedMap.values.toList()
}

/**
 * 将搜索结果转换为 VideoInfo
 */
fun SearchResult.toVideoInfo(): VideoInfo {
    return VideoInfo(
        id = id,
        source = source,
        title = title,
        sourceName = sourceName,
        year = year,
        cover = poster,
        index = 0,
        totalEpisodes = episodes.size.coerceAtLeast(1),
        playTime = 0,
        totalTime = 0,
        saveTime = System.currentTimeMillis(),
        searchTitle = title,
        doubanId = doubanId?.toString(),
        episodesTitles = episodesTitles
    )
}
