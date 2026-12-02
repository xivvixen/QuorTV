package com.quortv.tv.service

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import com.quortv.tv.model.SkipSegment
import com.quortv.tv.model.SkipType
import com.quortv.tv.model.TmdbMediaRef
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * 片头片尾时间戳：TIDB（主）+ IntroDB（补）双源。
 *
 * best-effort：任何失败/无数据返回空列表，绝不抛异常——播放不可被它中断。
 * 网络用裸 HttpURLConnection（对齐 [TmdbService]）。两站正规 HTTPS，无需 trust-all。
 */
object IntroSkipService {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    private const val TIDB_BASE = "https://api.theintrodb.org/v3/media"
    private const val INTRODB_BASE = "https://api.introdb.app/segments"
    private const val TIMEOUT_MS = 12000
    private const val TTL_HIT = 30L * 24 * 60 * 60 * 1000   // 有段 30 天
    private const val TTL_MISS = 3L * 24 * 60 * 60 * 1000    // 空 3 天（数据后续可能被补）

    internal data class IntroDbCandidate(
        val type: SkipType,
        val startMs: Long,
        val endMs: Long,
        val confidence: Double,
        val submissionCount: Int,
    )

    /** TIDB /v3/media：intro/recap→同名，credits/preview→OUTRO。start null→0，end null→Long.MAX。 */
    internal fun parseTidb(body: String): List<SkipSegment> {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return emptyList()
        if (root["error"] != null) return emptyList()
        val out = mutableListOf<SkipSegment>()
        fun add(key: String, type: SkipType) {
            (root[key] as? JsonArray)?.forEach { el ->
                val o = el as? JsonObject ?: return@forEach
                val start = (o["start_ms"] as? JsonPrimitive)?.longOrNull ?: 0L
                val end = (o["end_ms"] as? JsonPrimitive)?.longOrNull ?: Long.MAX_VALUE
                out += SkipSegment(type, start, end)
            }
        }
        add("intro", SkipType.INTRO)
        add("recap", SkipType.RECAP)
        add("credits", SkipType.OUTRO)
        add("preview", SkipType.OUTRO)
        return out
    }

    /** IntroDB /segments：intro/recap/outro 各单对象（null 跳过），带 confidence/submission_count。 */
    internal fun parseIntroDb(body: String): List<IntroDbCandidate> {
        val root = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return emptyList()
        val out = mutableListOf<IntroDbCandidate>()
        fun add(key: String, type: SkipType) {
            val o = root[key] as? JsonObject ?: return
            val start = (o["start_ms"] as? JsonPrimitive)?.longOrNull ?: return
            val end = (o["end_ms"] as? JsonPrimitive)?.longOrNull ?: Long.MAX_VALUE
            val conf = (o["confidence"] as? JsonPrimitive)?.doubleOrNull ?: 0.0
            val subs = (o["submission_count"] as? JsonPrimitive)?.intOrNull ?: 0
            out += IntroDbCandidate(type, start, end, conf, subs)
        }
        add("intro", SkipType.INTRO)
        add("recap", SkipType.RECAP)
        add("outro", SkipType.OUTRO)
        return out
    }

    /** TIDB 优先；IntroDB 仅补 TIDB 没有的类型，且 confidence≥0.5 或 submission_count≥2。 */
    internal fun mergeSegments(tidb: List<SkipSegment>, candidates: List<IntroDbCandidate>): List<SkipSegment> {
        val present = tidb.map { it.type }.toSet()
        val extra = candidates
            .filter { it.type !in present }
            .filter { it.confidence >= 0.5 || it.submissionCount >= 2 }
            .map { SkipSegment(it.type, it.startMs, it.endMs) }
        return tidb + extra
    }

    /** 命中 positionMs 的首个段；哨兵 endMs 夹到 durationMs；end 排他。 */
    internal fun pickActiveSegment(segments: List<SkipSegment>, positionMs: Long, durationMs: Long): SkipSegment? =
        segments.firstOrNull { seg ->
            val end = if (seg.endMs == Long.MAX_VALUE) durationMs else minOf(seg.endMs, durationMs)
            positionMs in seg.startMs until end
        }

    /**
     * 拉取某集的合并跳过段。best-effort：失败一律空列表。结果进 [DoubanCacheService]。
     * @param episode1Based 1 基集号（电影忽略）
     */
    suspend fun fetchSegments(
        ref: TmdbMediaRef,
        episode1Based: Int,
        cache: DoubanCacheService,
    ): List<SkipSegment> = withContext(Dispatchers.IO) {
        val cacheKey = "intro_seg_${ref.tmdbId}_${ref.season}_$episode1Based"
        runCatching { cache.get(cacheKey) { json.decodeFromString<List<SkipSegment>>(it) } }.getOrNull()
            ?.let { return@withContext it }

        val isTv = ref.mediaType == "tv"
        val tidb = runCatching {
            val url = if (isTv) "$TIDB_BASE?tmdb_id=${ref.tmdbId}&season=${ref.season}&episode=$episode1Based"
            else "$TIDB_BASE?tmdb_id=${ref.tmdbId}"
            parseTidb(httpGet(url))
        }.getOrDefault(emptyList())

        val merged = if (isTv && ref.imdbId != null) {
            val cands = runCatching {
                parseIntroDb(httpGet("$INTRODB_BASE?imdb_id=${ref.imdbId}&season=${ref.season}&episode=$episode1Based"))
            }.getOrDefault(emptyList())
            mergeSegments(tidb, cands)
        } else {
            tidb
        }

        runCatching { cache.set(cacheKey, json.encodeToString(merged), if (merged.isEmpty()) TTL_MISS else TTL_HIT) }
        merged
    }

    /**
     * 服务端模式通过 /api/tvbox/intro/segments 拉取跳过段（支持 doubanId / imdbId + title 解析季数）。
     */
    suspend fun fetchServerSegments(
        title: String,
        episode1Based: Int,
        doubanId: String? = null,
        imdbId: String? = null,
        season: Int? = null,
        cache: DoubanCacheService,
    ): List<SkipSegment> = withContext(Dispatchers.IO) {
        val base = AppDataService.getServerUrlSync()?.trimEnd('/') ?: return@withContext emptyList()
        val cookies = AppDataService.getCookiesSync() ?: return@withContext emptyList()
        val cleanDouban = doubanId?.trim().orEmpty().takeIf { it.all(Char::isDigit) && it.isNotEmpty() }
        val cleanImdb = imdbId?.trim().orEmpty().takeIf { it.startsWith("tt") }
        if (cleanDouban == null && cleanImdb == null) return@withContext emptyList()

        val cacheKey = "srv_intro_${cleanImdb ?: cleanDouban}_${season ?: 0}_${episode1Based}_${title.hashCode()}"
        runCatching { cache.get(cacheKey) { json.decodeFromString<List<SkipSegment>>(it) } }.getOrNull()
            ?.let { return@withContext it }

        val qs = buildList {
            cleanImdb?.let { add("imdb=" + URLEncoder.encode(it, "UTF-8")) }
            cleanDouban?.let { add("doubanId=" + URLEncoder.encode(it, "UTF-8")) }
            if (title.isNotBlank()) add("title=" + URLEncoder.encode(title.trim(), "UTF-8"))
            if (season != null && season >= 1) add("season=$season")
            add("episode=$episode1Based")
        }.joinToString("&")

        val body = runCatching {
            val conn = URL("$base/api/tvbox/intro/segments?$qs").openConnection() as HttpURLConnection
            try {
                conn.requestMethod = "GET"
                conn.connectTimeout = TIMEOUT_MS
                conn.readTimeout = TIMEOUT_MS
                conn.setRequestProperty("Accept", "application/json")
                conn.setRequestProperty("Cookie", cookies)
                if (conn.responseCode == HttpURLConnection.HTTP_OK) {
                    conn.inputStream.bufferedReader().use { it.readText() }
                } else ""
            } finally {
                conn.disconnect()
            }
        }.getOrDefault("")

        if (body.isBlank()) return@withContext emptyList()
        val parsed = runCatching {
            val root = json.parseToJsonElement(body).jsonObject
            val data = (root["data"] as? JsonObject) ?: root
            val arr = data["segments"]?.jsonArray ?: return@runCatching emptyList()
            arr.mapNotNull { el ->
                val o = el as? JsonObject ?: return@mapNotNull null
                val type = when (o["type"]?.jsonPrimitive?.contentOrNull?.lowercase()) {
                    "recap" -> SkipType.RECAP
                    "outro" -> SkipType.OUTRO
                    "intro" -> SkipType.INTRO
                    else -> return@mapNotNull null
                }
                val startMs = o["startMs"]?.jsonPrimitive?.longOrNull ?: return@mapNotNull null
                val endMs = o["endMs"]?.jsonPrimitive?.longOrNull ?: Long.MAX_VALUE
                SkipSegment(type, startMs.coerceAtLeast(0L), endMs)
            }
        }.getOrDefault(emptyList())

        runCatching { cache.set(cacheKey, json.encodeToString(parsed), if (parsed.isEmpty()) TTL_MISS else TTL_HIT) }
        parsed
    }

    private fun httpGet(url: String): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        return try {
            conn.requestMethod = "GET"
            conn.connectTimeout = TIMEOUT_MS
            conn.readTimeout = TIMEOUT_MS
            conn.setRequestProperty("Accept", "application/json")
            if (conn.responseCode == HttpURLConnection.HTTP_OK) {
                conn.inputStream.bufferedReader().use { it.readText() }
            } else ""
        } finally {
            conn.disconnect()
        }
    }
}
