package com.quortv.tv.service

import android.util.Log
import com.quortv.tv.model.LiveChannel
import com.quortv.tv.model.LiveChannelGroup
import com.quortv.tv.model.LiveSource
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * 直播服务
 * 管理直播源、频道的获取和缓存
 */
object LiveService {
    private const val TAG = "LiveService"
    private const val TIMEOUT = 30000
    private const val CACHE_DURATION_MS = 2 * 60 * 60 * 1000L // 2小时
    private const val MAX_M3U_BYTES = 10 * 1024 * 1024 // 10MB 上限，防止超大响应 OOM
    private const val MAX_REDIRECTS = 5

    // 预编译正则
    private val TVG_URL_REGEX = Regex("""(?:x-tvg-url|url-tvg)="([^"]*)"""")
    private val TVG_ID_REGEX = Regex("""tvg-id="([^"]*)"""")
    private val TVG_NAME_REGEX = Regex("""tvg-name="([^"]*)"""")
    private val TVG_LOGO_REGEX = Regex("""tvg-logo="([^"]*)"""")
    private val GROUP_TITLE_REGEX = Regex("""group-title="([^"]*)"""")

    // 缓存（线程安全：可能被多个协程并发读写不同源）
    @Volatile private var sourcesCache: CacheItem<List<LiveSource>>? = null
    private val channelsCache = ConcurrentHashMap<String, CacheItem<List<LiveChannel>>>()
    private val epgProgramsCache = ConcurrentHashMap<String, CacheItem<List<EpgProgram>>>()
    private val xmltvCache = ConcurrentHashMap<String, CacheItem<Map<String, List<EpgProgram>>>>()
    private val epgJson = Json { ignoreUnknownKeys = true; isLenient = true }

    data class EpgProgram(
        val title: String,
        val start: String,
        val end: String,
        val startMs: Long = 0L,
        val endMs: Long = 0L,
    )

    data class EpgInfo(
        val current: EpgProgram?,
        val next: EpgProgram?,
    )

    private data class CacheItem<T>(
        val data: T,
        val timestamp: Long = System.currentTimeMillis()
    ) {
        fun isExpired(): Boolean =
            System.currentTimeMillis() - timestamp > CACHE_DURATION_MS
    }

    /**
     * 获取直播源列表
     * @param forceRefresh 是否强制刷新缓存
     */
    fun getLiveSources(forceRefresh: Boolean = false): List<LiveSource> {
        if (!forceRefresh) {
            sourcesCache?.let { cache ->
                if (!cache.isExpired()) return cache.data
            }
        }

        return try {
            val sources = com.quortv.tv.data.Repositories.sources().getLiveSources()
            sourcesCache = CacheItem(sources)
            sources
        } catch (e: Exception) {
            Log.e(TAG, "获取直播源失败: ${e.message}")
            sourcesCache?.data ?: throw e
        }
    }

    /**
     * 获取直播频道列表
     * 从直播源 URL 获取 M3U 内容并解析
     */
    fun getLiveChannels(source: LiveSource, forceRefresh: Boolean = false): List<LiveChannel> {
        if (!forceRefresh) {
            channelsCache[source.key]?.let { cache ->
                if (!cache.isExpired()) return cache.data
            }
        }

        return try {
            val m3uContent = fetchM3uContent(source)
            val channels = parseM3U(source.key, m3uContent)
            channelsCache[source.key] = CacheItem(channels)
            channels
        } catch (e: Exception) {
            Log.e(TAG, "获取直播频道失败: ${e.message}")
            channelsCache[source.key]?.data ?: throw e
        }
    }

    /**
     * 将频道列表按分组归类
     */
    fun groupChannels(channels: List<LiveChannel>): List<LiveChannelGroup> {
        val grouped = linkedMapOf<String, MutableList<LiveChannel>>()
        for (channel in channels) {
            val groupName = channel.group.ifEmpty { "未分组" }
            grouped.getOrPut(groupName) { mutableListOf() }.add(channel)
        }
        return grouped.map { (name, chs) -> LiveChannelGroup(name, chs) }
    }

    /**
     * 获取 HTTP 请求 M3U 内容
     */
    private fun fetchM3uContent(source: LiveSource): String {
        var url = source.url
        var redirects = 0
        while (true) {
            val connection = URL(url).openConnection() as HttpURLConnection
            connection.requestMethod = "GET"
            connection.connectTimeout = TIMEOUT
            connection.readTimeout = TIMEOUT
            connection.setRequestProperty(
                "User-Agent",
                source.ua.ifEmpty { "AptvPlayer/1.4.10" }
            )

            try {
                val statusCode = connection.responseCode
                // 手动处理跨协议重定向：HttpURLConnection 默认不跟随 http<->https 跳转，
                // 而很多 M3U 源会从 http 301 到 https，否则直接失败
                if (statusCode == 301 || statusCode == 302 || statusCode == 303 ||
                    statusCode == 307 || statusCode == 308
                ) {
                    val location = connection.getHeaderField("Location")
                    if (location != null && redirects < MAX_REDIRECTS) {
                        url = URL(URL(url), location).toString()
                        redirects++
                        continue
                    }
                }
                if (statusCode != 200) {
                    throw Exception("请求失败: $statusCode")
                }

                val bytes = connection.inputStream.readBytesCapped(MAX_M3U_BYTES)
                return decodeResponse(bytes)
            } finally {
                connection.disconnect()
            }
        }
    }

    /**
     * 读取输入流，超过上限即抛错，避免超大/恶意响应导致 OOM
     */
    private fun InputStream.readBytesCapped(max: Int): ByteArray {
        val buffer = ByteArrayOutputStream()
        val chunk = ByteArray(8192)
        var total = 0
        while (true) {
            val n = read(chunk)
            if (n < 0) break
            total += n
            if (total > max) {
                throw Exception("M3U 内容过大（超过 ${max / (1024 * 1024)}MB）")
            }
            buffer.write(chunk, 0, n)
        }
        return buffer.toByteArray()
    }

    /**
     * 解码响应字节（支持 UTF-8 和 Latin-1）
     */
    private fun decodeResponse(bytes: ByteArray): String {
        return try {
            val text = String(bytes, Charsets.UTF_8)
            if (!text.contains('\uFFFD')) text
            else String(bytes, Charsets.ISO_8859_1)
        } catch (_: Exception) {
            String(bytes, Charsets.ISO_8859_1)
        }
    }

    /**
     * 解析 M3U 内容为频道列表
     */
    private fun parseM3U(sourceKey: String, content: String): List<LiveChannel> {
        val channels = mutableListOf<LiveChannel>()
        val lines = content.split('\n').map { it.trim() }.filter { it.isNotEmpty() }
        var channelIndex = 0

        var i = 0
        while (i < lines.size) {
            val line = lines[i]

            if (line.startsWith("#EXTM3U")) {
                i++
                continue
            }

            if (line.startsWith("#EXTINF:")) {
                val tvgId = TVG_ID_REGEX.find(line)?.groupValues?.get(1) ?: ""
                val tvgName = TVG_NAME_REGEX.find(line)?.groupValues?.get(1) ?: ""
                val logo = TVG_LOGO_REGEX.find(line)?.groupValues?.get(1) ?: ""
                val group = GROUP_TITLE_REGEX.find(line)?.groupValues?.get(1) ?: "未分组"

                val commaIndex = line.lastIndexOf(',')
                val title = if (commaIndex != -1 && commaIndex < line.length - 1) {
                    line.substring(commaIndex + 1).trim()
                } else ""

                val name = title.ifEmpty { tvgName }

                if (i + 1 < lines.size && !lines[i + 1].startsWith("#")) {
                    val url = lines[i + 1]
                    if (name.isNotEmpty() && url.isNotEmpty()) {
                        try {
                            URL(url) // 验证 URL 格式
                            channels.add(
                                LiveChannel(
                                    id = "$sourceKey-$channelIndex",
                                    tvgId = tvgId,
                                    name = name,
                                    logo = logo,
                                    group = group,
                                    url = url
                                )
                            )
                            channelIndex++
                        } catch (_: Exception) {
                            // 无效 URL，跳过
                        }
                    }
                    i += 2
                    continue
                }
            }
            i++
        }

        return channels
    }

    /**
     * 清除所有缓存
     */
    fun clearAllCache() {
        sourcesCache = null
        channelsCache.clear()
        epgProgramsCache.clear()
        xmltvCache.clear()
    }

    /**
     * 清除频道缓存
     */
    fun clearChannelsCache() {
        channelsCache.clear()
    }

    // ==================== EPG 节目单 ====================

    fun getEpg(source: LiveSource, channel: LiveChannel): EpgInfo? {
        val tvgKey = channel.tvgId.trim().ifEmpty { channel.name.trim() }
        if (tvgKey.isEmpty()) return null
        val cacheKey = "${source.key}::$tvgKey"
        epgProgramsCache[cacheKey]?.takeIf { !it.isExpired() }?.let { cached ->
            return pickCurrentAndNext(cached.data)
        }

        var programs: List<EpgProgram> = emptyList()
        if (!AppDataService.isLocalModeSync() && channel.tvgId.isNotBlank()) {
            programs = runCatching { fetchServerEpg(source.key, channel.tvgId) }.getOrDefault(emptyList())
        }
        if (programs.isEmpty() && source.epg.isNotBlank()) {
            val map = fetchXmltvMap(source.epg, source.ua)
            programs = map[channel.tvgId]
                ?: map.entries.firstOrNull { it.key.equals(tvgKey, ignoreCase = true) }?.value
                ?: emptyList()
        }
        if (programs.isNotEmpty()) {
            epgProgramsCache[cacheKey] = CacheItem(programs)
            return pickCurrentAndNext(programs)
        }
        return null
    }

    private fun pickCurrentAndNext(programs: List<EpgProgram>): EpgInfo? {
        if (programs.isEmpty()) return null
        val now = System.currentTimeMillis()
        val withTimes = programs.filter { it.startMs > 0L && it.endMs > it.startMs }
            .sortedBy { it.startMs }
        if (withTimes.isEmpty()) {
            return EpgInfo(current = programs.firstOrNull(), next = programs.getOrNull(1))
        }
        val cur = withTimes.firstOrNull { now in it.startMs until it.endMs }
        val nxt = withTimes.firstOrNull { it.startMs >= (cur?.endMs ?: now) }
        if (cur == null && nxt == null) return null
        return EpgInfo(cur, nxt)
    }

    private fun fetchServerEpg(sourceKey: String, tvgId: String): List<EpgProgram> {
        val base = AppDataService.getServerUrlSync()?.trimEnd('/') ?: return emptyList()
        val cookies = AppDataService.getCookiesSync() ?: return emptyList()
        val qSource = URLEncoder.encode(sourceKey, "UTF-8")
        val qTvg = URLEncoder.encode(tvgId, "UTF-8")
        val conn = URL("$base/api/live/epg?source=$qSource&tvgId=$qTvg").openConnection() as HttpURLConnection
        return try {
            conn.requestMethod = "GET"
            conn.connectTimeout = 8000
            conn.readTimeout = 8000
            conn.setRequestProperty("Accept", "application/json")
            conn.setRequestProperty("Cookie", cookies)
            if (conn.responseCode !in 200..299) return emptyList()
            val text = conn.inputStream.bufferedReader().use { it.readText() }
            val root = epgJson.parseToJsonElement(text).jsonObject
            val data = root["data"] as? JsonObject ?: return emptyList()
            val arr = data["programs"] as? JsonArray ?: return emptyList()
            arr.mapNotNull { el ->
                val o = el as? JsonObject ?: return@mapNotNull null
                val title = o["title"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                if (title.isEmpty()) return@mapNotNull null
                val start = o["start"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                val end = o["end"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                val sMs = parseEpgTimestamp(start)
                val eMs = parseEpgTimestamp(end, sMs)
                EpgProgram(title, formatHhMm(start, sMs), formatHhMm(end, eMs), sMs, eMs)
            }
        } catch (_: Exception) {
            emptyList()
        } finally {
            conn.disconnect()
        }
    }

    private fun fetchXmltvMap(epgUrl: String, ua: String): Map<String, List<EpgProgram>> {
        xmltvCache[epgUrl]?.takeIf { !it.isExpired() }?.let { return it.data }
        val result = linkedMapOf<String, MutableList<EpgProgram>>()
        runCatching {
            val conn = URL(epgUrl).openConnection() as HttpURLConnection
            try {
                conn.requestMethod = "GET"
                conn.connectTimeout = 8000
                conn.readTimeout = 10000
                conn.setRequestProperty("User-Agent", ua.ifEmpty { "AptvPlayer/1.4.10" })
                if (conn.responseCode != 200) return emptyMap()
                val bytes = conn.inputStream.readBytesCapped(MAX_M3U_BYTES)
                val text = decodeResponse(bytes)
                val progRegex = Regex(
                    """<programme\b([^>]*)>([\s\S]*?)</programme>""",
                    RegexOption.IGNORE_CASE,
                )
                val attrStart = Regex("""start="([^"]*)"""")
                val attrStop = Regex("""stop="([^"]*)"""")
                val attrChannel = Regex("""channel="([^"]*)"""")
                val titleRegex = Regex("""<title[^>]*>([\s\S]*?)</title>""", RegexOption.IGNORE_CASE)
                progRegex.findAll(text).forEach { m ->
                    val attrs = m.groupValues[1]
                    val inner = m.groupValues[2]
                    val ch = attrChannel.find(attrs)?.groupValues?.get(1)?.trim().orEmpty()
                    val st = attrStart.find(attrs)?.groupValues?.get(1)?.trim().orEmpty()
                    val sp = attrStop.find(attrs)?.groupValues?.get(1)?.trim().orEmpty()
                    val titleRaw = titleRegex.find(inner)?.groupValues?.get(1)?.trim().orEmpty()
                    val title = titleRaw.replace(Regex("<[^>]+>"), "").trim()
                    if (ch.isNotEmpty() && title.isNotEmpty()) {
                        val sMs = parseEpgTimestamp(st)
                        val eMs = parseEpgTimestamp(sp, sMs)
                        result.getOrPut(ch) { mutableListOf() }
                            .add(EpgProgram(title, formatHhMm(st, sMs), formatHhMm(sp, eMs), sMs, eMs))
                    }
                }
            } finally {
                conn.disconnect()
            }
        }
        if (result.isNotEmpty()) {
            xmltvCache[epgUrl] = CacheItem(result)
        }
        return result
    }

    private fun parseEpgTimestamp(raw: String, refMs: Long = 0L): Long {
        val s = raw.trim()
        if (s.isEmpty()) return 0L
        // HH:mm format (some EPG endpoints return "HH:mm")
        if (Regex("""^\d{1,2}:\d{2}$""").matches(s)) {
            val parts = s.split(":")
            val cal = java.util.Calendar.getInstance()
            if (refMs > 0L) cal.timeInMillis = refMs
            cal.set(java.util.Calendar.HOUR_OF_DAY, parts[0].toIntOrNull() ?: 0)
            cal.set(java.util.Calendar.MINUTE, parts[1].toIntOrNull() ?: 0)
            cal.set(java.util.Calendar.SECOND, 0)
            cal.set(java.util.Calendar.MILLISECOND, 0)
            return cal.timeInMillis
        }
        // XMLTV "yyyyMMddHHmmss Z" or "yyyyMMddHHmmss"
        runCatching {
            if (s.length >= 19 && (s.contains('+') || s.contains('-'))) {
                val fmt = SimpleDateFormat("yyyyMMddHHmmss Z", Locale.US)
                return fmt.parse(s.take(20))?.time ?: 0L
            }
            val digits = s.filter { it.isDigit() }
            if (digits.length >= 14) {
                val fmt = SimpleDateFormat("yyyyMMddHHmmss", Locale.US)
                return fmt.parse(digits.take(14))?.time ?: 0L
            }
        }
        // ISO 8601
        runCatching {
            val clean = s.replace("Z", "+0000")
            val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssZ", Locale.US)
            return fmt.parse(clean)?.time ?: 0L
        }
        return 0L
    }

    private fun formatHhMm(raw: String, ms: Long): String {
        if (Regex("""^\d{1,2}:\d{2}$""").matches(raw.trim())) return raw.trim()
        if (ms > 0L) {
            val fmt = SimpleDateFormat("HH:mm", Locale.getDefault())
            return fmt.format(java.util.Date(ms))
        }
        return raw.take(5)
    }
}
