package com.quortv.tv.service

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put
import java.io.BufferedReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * TVBox 片库服务：多仓 / 单仓 / 订阅线路浏览。
 *
 * 数据链路：客户端 → 本站后端 /api/tvbox 系列接口 → 源引擎（3002）。
 * 所有方法都是阻塞方法，必须在后台线程调用；失败抛 [ApiException]。
 */
object TvboxLibraryService {
    private const val TAG = "TvboxLibraryService"
    private const val TIMEOUT = 30000

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
    }

    // ==================== 本地缓存 / 线路健康 ====================

    private const val PREFS_NAME = "selene_tv_shelf"
    private const val KEY_SHELF = "shelf_v1"
    private const val KEY_HEALTH = "site_health_v1"

    /** 片库首屏缓存有效期：过期后仍先展示旧数据，同时后台刷新 */
    const val SHELF_TTL_MS = 6 * 60 * 60 * 1000L

    private var prefs: SharedPreferences? = null

    /** 由 Application 调用一次 */
    fun init(context: Context) {
        prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    @Serializable
    data class ShelfSnapshot(
        val savedAt: Long = 0L,
        val repos: List<Repo> = emptyList(),
        val sites: List<Site> = emptyList(),
    )

    /** 缓存的仓库/线路清单；没有则返回 null（调用方决定是否等网络） */
    fun loadShelfCache(): ShelfSnapshot? {
        val raw = prefs?.getString(KEY_SHELF, null) ?: return null
        return runCatching { json.decodeFromString<ShelfSnapshot>(raw) }.getOrNull()
    }

    fun saveShelfCache(repos: List<Repo>, sites: List<Site>) {
        runCatching {
            prefs?.edit()
                ?.putString(KEY_SHELF, json.encodeToString(ShelfSnapshot(System.currentTimeMillis(), repos, sites)))
                ?.apply()
        }
    }

    fun clearShelfCache() {
        prefs?.edit()?.remove(KEY_SHELF)?.apply()
    }

    /** 单条线路的播放健康记录（详情取址耗时 + 成功/失败次数） */
    @Serializable
    data class SiteHealth(
        val ok: Int = 0,
        val fail: Int = 0,
        val sumMs: Long = 0,
        /** 用户真正点播过的次数：越常用越优先，但权重低于成功率/速度 */
        val plays: Int = 0,
        /** 最近一次成功使用的时间戳（毫秒），用于「越新越优先」的轻度加权 */
        val lastAt: Long = 0,
    ) {
        val attempts: Int get() = ok + fail
        val avgMs: Long get() = if (ok == 0) 0 else sumMs / ok
        val successRate: Double get() = if (attempts == 0) 0.5 else ok.toDouble() / attempts
        val speed: Double get() = if (avgMs <= 0) 0.5 else 1.0 - (avgMs / 8000.0).coerceIn(0.0, 1.0)
        /** 使用偏好：0..1，常用线路更高，但封顶 */
        val preference: Double get() = (plays / 10.0).coerceIn(0.0, 1.0)
        /** 最近活跃度：7 天线性衰减 */
        val recency: Double
            get() {
                if (lastAt <= 0) return 0.0
                val age = (System.currentTimeMillis() - lastAt).coerceAtLeast(0)
                return (1.0 - age / (7L * 24 * 3600 * 1000)).coerceIn(0.0, 1.0)
            }
        /**
         * 线路健康分 0..1（对标 OpenClash Smart 的思路）：
         * 成功率 45% + 取址速度 25% + 使用偏好 20% + 最近活跃 10%。
         * 没有任何记录时给 0.5，避免新线路被永久压在底部。
         */
        val score: Double
            get() {
                if (attempts == 0 && plays == 0) return 0.5
                return successRate * 0.45 + speed * 0.25 + preference * 0.20 + recency * 0.10
            }
    }

    /** 用户点播成功一次，用于使用偏好加权 */
    fun recordPlay(siteKey: String) {
        if (siteKey.isBlank()) return
        val map = healthMap()
        val old = map[siteKey] ?: SiteHealth()
        map[siteKey] = old.copy(plays = old.plays + 1, lastAt = System.currentTimeMillis())
        runCatching { prefs?.edit()?.putString(KEY_HEALTH, json.encodeToString(map))?.apply() }
    }

    /**
     * 把本次播放上报给服务端：线路键、取址耗时、一次偏好计数。
     * 服务端按成功率/速度/偏好/新鲜度加权，下次自动选线与搜索结果排序会更偏向这条线路。
     * 失败一律静默，绝不能影响播放。
     */
    fun reportPlay(siteKey: String, elapsedMs: Long) {
        if (siteKey.isBlank()) return
        runCatching {
            kotlin.concurrent.thread(isDaemon = true) {
                runCatching {
                    request(
                        "/api/tvbox/lines/record",
                        method = "POST",
                        body = buildJsonObject {
                            put("site", siteKey)
                            put("ok", true)
                            put("ms", elapsedMs)
                            put("plays", 1)
                        }.toString(),
                        timeoutMs = 8000,
                    )
                }
            }
        }
    }

    private fun healthMap(): MutableMap<String, SiteHealth> {
        val raw = prefs?.getString(KEY_HEALTH, null) ?: return mutableMapOf()
        return runCatching {
            json.decodeFromString<Map<String, SiteHealth>>(raw).toMutableMap()
        }.getOrDefault(mutableMapOf())
    }

    fun healthOf(siteKey: String): SiteHealth = healthMap()[siteKey] ?: SiteHealth()

    fun recordSiteResult(siteKey: String, success: Boolean, elapsedMs: Long) {
        if (siteKey.isBlank()) return
        val map = healthMap()
        val old = map[siteKey] ?: SiteHealth()
        map[siteKey] = if (success) {
            old.copy(
                ok = old.ok + 1,
                sumMs = old.sumMs + elapsedMs.coerceAtLeast(0),
                lastAt = System.currentTimeMillis(),
            )
        } else {
            old.copy(fail = old.fail + 1)
        }
        runCatching { prefs?.edit()?.putString(KEY_HEALTH, json.encodeToString(map))?.apply() }
    }

    /** 按线路健康分给候选排序（高分在前），同分保持原顺序 */
    fun <T> rankByHealth(items: List<T>, siteKeyOf: (T) -> String): List<T> =
        items.sortedByDescending { healthOf(siteKeyOf(it)).score }

    // ==================== 数据模型 ====================

    @Serializable
    data class Repo(
        val id: String,
        val name: String,
        val kind: String,
        val siteCount: Int,
        val enabled: Boolean,
        val children: List<Repo> = emptyList(),
    ) {
        val isMulti: Boolean get() = kind == "multi" || kind == "warehouse"
    }

    @Serializable
    data class Site(
        val key: String,
        val name: String,
        val type: String,
        val repoId: String,
        val enabled: Boolean,
        val searchable: Boolean,
        val probeOk: Boolean? = null,
    ) {
        val engineBadge: String
            get() = when (type) {
                "spider_jar" -> "JAR"
                "spider_js" -> "JS"
                "spider_py" -> "PY"
                "tvbox_t4" -> "T4"
                "quark" -> "网盘"
                "m3u8" -> "M3U8"
                "cms_xml" -> "XML"
                "cms_html" -> "HTML"
                else -> "CMS"
            }
    }

    data class Category(val typeId: String, val typeName: String)

    data class FilterValue(val n: String, val v: String)

    data class FilterDef(
        val key: String,
        val name: String,
        val values: List<FilterValue>,
    )

    data class ServerLineRank(
        val site: String,
        val name: String = "",
        val ok: Int,
        val fail: Int,
        val avgMs: Int,
        val score: Double,
        val cooling: Boolean,
    )

    data class Vod(
        val id: String,
        val name: String,
        val pic: String,
        val remarks: String,
        val year: String,
        val typeName: String,
        /** 该条结果所属线路的 key（聚合搜索时可能不同于当前线路） */
        val site: String = "",
        /** 该条结果所属线路名称 */
        val siteName: String = "",
    )

    data class HomeResult(
        val categories: List<Category>,
        val list: List<Vod>,
        val filters: Map<String, List<FilterDef>> = emptyMap(),
    )

    data class CategoryResult(val page: Int, val pagecount: Int, val list: List<Vod>)

    data class Episode(val name: String, val url: String)

    data class Detail(val vod: Vod, val episodes: List<Episode>, val playFrom: List<String>)

    // ==================== HTTP ====================

    private fun baseUrl(): String {
        val raw = AppDataService.getServerUrlSync()
        if (raw.isNullOrBlank()) throw ApiException("服务器地址未配置，请先登录")
        return if (raw.endsWith("/")) raw.dropLast(1) else raw
    }

    private fun cookieHeader(): String {
        val c = AppDataService.getCookiesSync()
        if (c.isNullOrBlank()) throw ApiException("未登录，请先登录")
        return c
    }

    private fun request(
        path: String,
        query: Map<String, String> = emptyMap(),
        method: String = "GET",
        body: String? = null,
        timeoutMs: Int = TIMEOUT,
    ): JsonElement? {
        var url = baseUrl() + (if (path.startsWith("/")) path else "/$path")
        if (query.isNotEmpty()) {
            val qs = query.entries.joinToString("&") { (k, v) ->
                URLEncoder.encode(k, "UTF-8") + "=" + URLEncoder.encode(v, "UTF-8")
            }
            url = "$url?$qs"
        }

        val conn = URL(url).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = timeoutMs
        conn.readTimeout = timeoutMs
        conn.setRequestProperty("Accept", "application/json")
        conn.setRequestProperty("Cookie", cookieHeader())
        if (body != null) {
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        }

        val status = conn.responseCode
        if (status == 401) {
            conn.disconnect()
            throw ApiException("登录状态失效，请重新登录", status)
        }
        if (status < 200 || status >= 300) {
            conn.disconnect()
            throw ApiException(
                when (status) {
                    403 -> "当前账号无权访问该线路"
                    404 -> "资源不存在"
                    else -> "请求失败 ($status)"
                },
                status
            )
        }

        val text = try {
            conn.inputStream.bufferedReader().use(BufferedReader::readText)
        } finally {
            conn.disconnect()
        }
        if (text.isBlank()) return null
        val root = json.parseToJsonElement(text)
        if (root !is JsonObject) return root
        // 源引擎统一信封：{ ok, data, error }
        val ok = root["ok"]?.jsonPrimitive?.booleanOrNull
        if (ok == false) {
            val msg = root["error"]?.let { e ->
                if (e is JsonObject) e["message"]?.jsonPrimitive?.contentOrNull else null
            } ?: root["msg"]?.jsonPrimitive?.contentOrNull ?: "请求失败"
            throw ApiException(msg)
        }
        return root["data"] ?: root
    }

    private fun obj(e: JsonElement?): JsonObject? = e as? JsonObject
    private fun arr(e: JsonElement?): JsonArray? = e as? JsonArray

    private fun str(o: JsonObject, key: String): String {
        val v = o[key] ?: return ""
        if (v is JsonNull) return ""
        return v.jsonPrimitive.contentOrNull ?: ""
    }

    private fun int(o: JsonObject, key: String, def: Int): Int {
        val v = o[key] ?: return def
        if (v is JsonNull) return def
        return v.jsonPrimitive.intOrNull
            ?: v.jsonPrimitive.contentOrNull?.toIntOrNull()
            ?: def
    }

    private fun bool(o: JsonObject, key: String): Boolean {
        val v = o[key] ?: return false
        if (v is JsonNull) return false
        return v.jsonPrimitive.booleanOrNull
            ?: (v.jsonPrimitive.contentOrNull == "1")
    }

    private fun parseRepo(o: JsonObject): Repo {
        val children = arr(o["children"])?.mapNotNull { c -> obj(c)?.let(::parseRepo) } ?: emptyList()
        return Repo(
            id = str(o, "id"),
            name = str(o, "name").ifBlank { str(o, "id").ifBlank { "未命名仓库" } },
            kind = str(o, "kind").ifBlank { "single" },
            siteCount = int(o, "site_count", int(o, "enabled_count", 0)),
            enabled = if (o.containsKey("enabled")) bool(o, "enabled") else true,
            children = children,
        )
    }

    private fun parseSite(o: JsonObject): Site {
        val probe = obj(o["probe"])
        val probeOk = probe?.let { if (it.containsKey("ok")) bool(it, "ok") else null }
        return Site(
            key = str(o, "key"),
            name = str(o, "name").ifBlank { str(o, "key").ifBlank { "未命名线路" } },
            type = str(o, "type").ifBlank { "cms" },
            repoId = str(o, "repo_id"),
            enabled = if (o.containsKey("enabled")) bool(o, "enabled") else true,
            searchable = if (o.containsKey("searchable")) bool(o, "searchable") else false,
            probeOk = probeOk,
        )
    }

    private fun parseCategory(o: JsonObject) = Category(
        typeId = str(o, "type_id"),
        typeName = str(o, "type_name"),
    )

    private fun parseVod(o: JsonObject) = Vod(
        id = str(o, "vod_id"),
        name = str(o, "vod_name"),
        pic = str(o, "vod_pic"),
        remarks = str(o, "vod_remarks"),
        year = str(o, "vod_year"),
        typeName = str(o, "type_name"),
        site = str(o, "site"),
        siteName = str(o, "site_name"),
    )

    // ==================== 公共 API ====================

    /** 仓库列表（多仓含 children） */
    fun getRepos(): List<Repo> {
        val data = arr(request("/api/tvbox/repos"))
        return data?.mapNotNull { obj(it)?.let(::parseRepo) } ?: emptyList()
    }

    /** 线路（站点）列表 */
    fun getSites(repoId: String? = null, enabledOnly: Boolean = true): List<Site> {
        val q = mutableMapOf<String, String>()
        if (!repoId.isNullOrBlank()) q["repo_id"] = repoId
        if (enabledOnly) q["enabled"] = "1"
        val data = arr(request("/api/tvbox/sites", q))
        return data?.mapNotNull { obj(it)?.let(::parseSite) } ?: emptyList()
    }

    /** 展开多仓的子仓 */
    fun expandRepo(repoId: String) {
        request(
            path = "/api/tvbox/repos/" + URLEncoder.encode(repoId, "UTF-8") + "/expand",
            method = "POST",
            body = "{}",
        )
    }

    private fun parseFilters(el: JsonElement?): Map<String, List<FilterDef>> {
        val root = obj(el) ?: return emptyMap()
        val out = linkedMapOf<String, List<FilterDef>>()
        root.forEach { (tid, fArr) ->
            val defs = arr(fArr)?.mapNotNull { item ->
                val fObj = obj(item) ?: return@mapNotNull null
                val key = str(fObj, "key")
                val name = str(fObj, "name").ifBlank { key }
                val values = arr(fObj["value"])?.mapNotNull { vEl ->
                    val vObj = obj(vEl) ?: return@mapNotNull null
                    val n = str(vObj, "n")
                    val v = str(vObj, "v")
                    if (n.isBlank() && v.isBlank()) null else FilterValue(n.ifBlank { v }, v)
                } ?: emptyList()
                if (key.isBlank() || values.isEmpty()) null else FilterDef(key, name, values)
            } ?: emptyList()
            if (defs.isNotEmpty()) out[tid] = defs
        }
        return out
    }

    /** 站点首页（分类 + 推荐列表 + 动态筛选） */
    fun getHome(siteKey: String, nocache: Boolean = false): HomeResult {
        val q = mutableMapOf("site" to siteKey)
        if (nocache) q["nocache"] = "1"
        val o = obj(request("/api/tvbox/home", q))
            ?: return HomeResult(emptyList(), emptyList(), emptyMap())
        val cats = arr(o["class"])?.mapNotNull { obj(it)?.let(::parseCategory) } ?: emptyList()
        val list = arr(o["list"])?.mapNotNull { obj(it)?.let(::parseVod) } ?: emptyList()
        val filters = parseFilters(o["filters"])
        return HomeResult(cats, list, filters)
    }

    /** 站点分类分页（支持 extend 动态筛选与强制刷新） */
    fun getCategory(
        siteKey: String,
        tid: String,
        page: Int = 1,
        extend: Map<String, String> = emptyMap(),
        nocache: Boolean = false,
    ): CategoryResult {
        val q = mutableMapOf("site" to siteKey, "tid" to tid, "page" to page.toString())
        if (extend.isNotEmpty()) {
            val nonEmpty = extend.filterValues { it.isNotEmpty() }
            if (nonEmpty.isNotEmpty()) {
                q["extend"] = buildJsonObject {
                    nonEmpty.forEach { (k, v) -> put(k, v) }
                }.toString()
            }
        }
        if (nocache) q["nocache"] = "1"
        val o = obj(request("/api/tvbox/category", q)) ?: return CategoryResult(page, 1, emptyList())
        val list = arr(o["list"])?.mapNotNull { obj(it)?.let(::parseVod) } ?: emptyList()
        return CategoryResult(
            page = int(o, "page", page),
            pagecount = int(o, "pagecount", 1),
            list = list,
        )
    }

    fun hasQuarkPan(): Boolean {
        return runCatching {
            val list = arr(request("/api/tvbox/pan/providers", timeoutMs = 8000)) ?: return false
            list.any { el ->
                val o = obj(el) ?: return@any false
                val id = str(o, "id").ifBlank { str(o, "key") }
                id == "quark" && (bool(o, "logged_in") || bool(o, "loggedIn") || bool(o, "ready"))
            }
        }.getOrDefault(false)
    }

    fun getServerLineRank(): List<ServerLineRank> {
        return runCatching {
            val o = obj(request("/api/tvbox/lines/rank", timeoutMs = 10000)) ?: return emptyList()
            val lines = arr(o["lines"]) ?: return emptyList()
            lines.mapNotNull { el ->
                val item = obj(el) ?: return@mapNotNull null
                val site = str(item, "site")
                if (site.isBlank()) return@mapNotNull null
                val scoreVal = item["score"]?.jsonPrimitive?.doubleOrNull ?: 0.5
                ServerLineRank(
                    site = site,
                    name = str(item, "name"),
                    ok = int(item, "ok", 0),
                    fail = int(item, "fail", 0),
                    avgMs = int(item, "avg_ms", 0),
                    score = scoreVal,
                    cooling = bool(item, "cooling"),
                )
            }
        }.getOrDefault(emptyList())
    }

    fun resetLineCooldown(siteKey: String) {
        if (siteKey.isBlank()) return
        request(
            path = "/api/tvbox/lines/cooldown/reset",
            query = mapOf("site" to siteKey),
            method = "POST",
            body = "{}",
            timeoutMs = 8000,
        )
    }

    /** 站内搜索 */
    fun search(siteKey: String, wd: String): List<Vod> {
        val o = obj(request("/api/tvbox/search", mapOf("sites" to siteKey, "wd" to wd.trim())))
            ?: return emptyList()
        return arr(o["list"])?.mapNotNull { obj(it)?.let(::parseVod) } ?: emptyList()
    }

    /** 跨线路聚合搜索（不传 sites，引擎会并发搜全部启用线路，耗时较长） */
    fun searchAll(wd: String): List<Vod> {
        // 聚合搜索要并发打上百条线路，读超时给足 90s
        val o = obj(request("/api/tvbox/search", mapOf("wd" to wd.trim()), timeoutMs = 90000))
            ?: return emptyList()
        return arr(o["list"])?.mapNotNull { obj(it)?.let(::parseVod) } ?: emptyList()
    }

    /** 影片详情（含直连播放地址 episodes） */
    fun getDetail(siteKey: String, vodId: String): Detail {
        val o = obj(request("/api/tvbox/detail", mapOf("site" to siteKey, "id" to vodId)))
            ?: throw ApiException("详情为空")
        val vodObj = obj(o["vod"]) ?: o
        val vod = parseVod(vodObj)
        val episodes = arr(o["episodes"])?.mapNotNull { e ->
            obj(e)?.let { Episode(str(it, "name"), str(it, "url")) }
        }?.filter { it.url.isNotBlank() } ?: emptyList()
        val playFrom = arr(o["play_from"])?.mapNotNull { it.jsonPrimitive.contentOrNull } ?: emptyList()
        return Detail(vod, episodes, playFrom)
    }

    /** 是否为搜索接口返回的 TVBox 懒加载占位源（episodes == ["tvbox:lazy"]） */
    fun isLazyTvbox(source: com.quortv.tv.model.SearchResult): Boolean =
        source.source.startsWith("tvbox:") &&
            source.episodes.firstOrNull() == "tvbox:lazy"

    /**
     * 展开 TVBox 懒加载源，拉取真实选集列表。
     * - 直连 http(s) 地址直接保留
     * - /api/tvbox/... 相对路径补全服务器前缀
     * - 爬虫剧集 token 编码为 `tvbox:play|<site>|<vodId>|<flag>|<epIdx>`，由测速/播放器按需调 /api/tvbox/play 解析
     * 无有效剧集返回 null。
     */
    fun expandLazySource(source: com.quortv.tv.model.SearchResult): com.quortv.tv.model.SearchResult? {
        if (!isLazyTvbox(source)) return source
        val cleanKey = source.source.removePrefix("tvbox:")
        if (cleanKey.isBlank() || source.id.isBlank()) return null
        val detail = runCatching { getDetail(cleanKey, source.id) }.getOrNull() ?: return null
        if (detail.episodes.isEmpty()) return null
        val firstFlag = detail.playFrom.firstOrNull().orEmpty()
        val urls = mutableListOf<String>()
        val titles = mutableListOf<String>()
        detail.episodes.forEachIndexed { idx, ep ->
            val raw = ep.url.trim()
            if (raw.isEmpty()) return@forEachIndexed
            val resolved = when {
                raw.startsWith("http://") || raw.startsWith("https://") -> raw
                raw.startsWith("//") -> "https:$raw"
                raw.startsWith("/api/tvbox/") -> runCatching { baseUrl() + raw }.getOrDefault(raw)
                else -> "tvbox:play|$cleanKey|${source.id}|$firstFlag|$idx"
            }
            urls.add(resolved)
            titles.add(ep.name.ifBlank { "第${idx + 1}集" })
        }
        if (urls.isEmpty()) return null
        return source.copy(
            episodes = urls,
            episodesTitles = titles,
            poster = source.poster.ifBlank { resolvePicUrl(detail.vod.pic) },
        )
    }

    /** 解析 `tvbox:play|<site>|<vodId>|<flag>|<epIdx>` 占位串为真实可播地址。 */
    fun resolvePlayToken(rawUrl: String): String? {
        if (!rawUrl.startsWith("tvbox:play|")) {
            return if (rawUrl.startsWith("/api/tvbox/")) {
                runCatching { baseUrl() + rawUrl }.getOrNull()
            } else {
                rawUrl
            }
        }
        val parts = rawUrl.split("|")
        if (parts.size < 5) return null
        val siteKey = parts[1]
        val vodId = parts[2]
        val flag = parts[3]
        val epIdx = parts[4]
        val q = linkedMapOf("site" to siteKey, "id" to vodId, "ep" to epIdx)
        if (flag.isNotBlank()) q["flag"] = flag
        val o = runCatching { obj(request("/api/tvbox/play", q, timeoutMs = 15000)) }.getOrNull() ?: return null
        val candidate = str(o, "proxy_url").ifBlank { str(o, "url") }.trim()
        if (candidate.isEmpty()) return null
        return when {
            candidate.startsWith("http://") || candidate.startsWith("https://") -> candidate
            candidate.startsWith("//") -> "https:$candidate"
            candidate.startsWith("/api/") -> runCatching { baseUrl() + candidate }.getOrNull()
            else -> null
        }
    }

    /**
     * 封面地址：站内相对路径补全服务器前缀，外链原样返回（与手机端一致，
     * 需要规避防盗链时由调用方改走 /api/tvbox/img 代理）。
     */
    fun resolvePicUrl(rawPic: String): String {
        val raw = stripImageModifiers(rawPic).trim()
        if (raw.isEmpty()) return ""
        if (raw.startsWith("/api/tvbox/")) {
            return try {
                baseUrl() + raw
            } catch (_: Exception) {
                raw
            }
        }
        return if (raw.startsWith("//")) "https:$raw" else raw
    }

    /**
     * 去掉采集源常见的图片「附加头」后缀，例如：
     * https://img3.doubanio.com/x.jpg@Referer=https://movie.douban.com/@User-Agent=xxx
     * 这些修饰符在 TVBox 客户端里用于请求图片时注入请求头，直接交给图片库会 404。
     * 这里只保留真实地址，请求头由 Coil 的拦截器统一处理。
     */
    private fun stripImageModifiers(raw: String): String {
        var cut = raw.length
        val markers = listOf("@Referer=", "@referer=", "@User-Agent=", "@user-agent=", "@UA=", "@ua=", "@Origin=", "@origin=", "@Cookie=", "@cookie=", "@Header=", "@header=")
        markers.forEach { m ->
            val i = raw.indexOf(m)
            if (i >= 0 && i < cut) cut = i
        }
        return if (cut < raw.length) raw.substring(0, cut) else raw
    }
}
