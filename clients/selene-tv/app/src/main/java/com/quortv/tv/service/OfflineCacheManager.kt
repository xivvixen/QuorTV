package com.quortv.tv.service

import android.content.Context
import android.os.StatFs
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import okhttp3.Request
import com.quortv.tv.data.cache.CacheEntry
import com.quortv.tv.model.SearchResult
import java.io.File
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap

/**
 * 离线缓存/下载管理器（Kotlin 版，对齐手机端 selene 的 VideoCacheManager 核心语义）。
 *
 * 支持：
 *  - 队列下载（并发数可配），断点续传（按已完成分片数续跑）；
 *  - HLS：主播放列表自动选最高码率，AES-128 分片解密（IV 缺省时按媒体序号推导）；
 *  - 直链 mp4/ts：整文件流式下载，边下边记进度；
 *  - 暂停 / 继续 / 删除 / 清空，按天数与总量上限自动清理。
 *
 * 存储：索引在 SharedPreferences（OfflineCacheStore），文件在 filesDir/offline/id>/。
 */
object OfflineCacheManager {
    private const val TAG = "OfflineCache"
    private const val UA = "AptvPlayer/1.4.10"
    private const val PROGRESS_INTERVAL_MS = 400L

    private lateinit var appContext: Context
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _entries = MutableStateFlow<List<CacheEntry>>(emptyList())
    val entries: StateFlow<List<CacheEntry>> = _entries.asStateFlow()

    private val _speeds = MutableStateFlow<Map<String, Long>>(emptyMap())
    val speeds: StateFlow<Map<String, Long>> = _speeds.asStateFlow()

    private val jobs = ConcurrentHashMap<String, Job>()
    private val pausedIds = Collections.synchronizedSet(HashSet<String>())

    @Volatile private var started = false

    fun init(context: Context) {
        appContext = context.applicationContext
        OfflineCacheStore.init(appContext)
        OfflineCacheSettings.init(appContext)
        if (started) return
        started = true
        val loaded = OfflineCacheStore.load().map {
            if (it.status == CacheEntry.STATUS_CACHING) it.copy(status = CacheEntry.STATUS_QUEUED) else it
        }
        _entries.value = loaded
        persist()
        if (OfflineCacheSettings.cleanOnStart()) scope.launch { cleanupByPolicy() }
        scope.launch { schedulerLoop() }
    }

    // ==================== 查询 ====================

    fun snapshot(): List<CacheEntry> = _entries.value

    fun find(source: String, vodId: String, episodeIndex: Int): CacheEntry? =
        _entries.value.firstOrNull {
            it.source == source && it.vodId == vodId && it.episodeIndex == episodeIndex
        }

    fun localPathOf(source: String, vodId: String, episodeIndex: Int): String? =
        find(source, vodId, episodeIndex)
            ?.takeIf { it.status == CacheEntry.STATUS_COMPLETED && it.localPath.isNotEmpty() }
            ?.localPath

    fun totalBytesOnDisk(): Long = _entries.value.sumOf { diskSizeOf(it.id) }

    fun deviceFreeMb(): Long = runCatching {
        val stat = StatFs(appContext.filesDir.absolutePath)
        stat.availableBytes / (1024L * 1024L)
    }.getOrDefault(0L)

    /**
     * 智能预缓存下一集：播放第 i 集时后台把第 i+1 集下到本地（对齐手机端 selene 的
     * NextEpisodePreloader）。命中已有条目（排队/进行中/已完成）就不重复入队。
     */
    fun preloadNextEpisode(source: SearchResult, index: Int): Boolean {
        if (!started) return false
        if (!OfflineCacheSettings.preloadNextEnabled()) return false
        if (index < 0 || index >= source.episodes.size) return false
        if (find(source.source, source.id, index) != null) return false
        return enqueue(source, setOf(index), auto = true) > 0
    }

    // ==================== 入队 ====================

    /**
     * 批量入队某源的全部选中集（按集数升序执行）。
     * 返回实际新增条数（已存在或越界的跳过）。
     */
    fun enqueue(
        source: SearchResult,
        indexes: Set<Int>,
        titleOverride: String? = null,
        auto: Boolean = false,
    ): Int {
        if (!started) return 0
        val now = System.currentTimeMillis()
        val title = titleOverride?.takeIf { it.isNotBlank() } ?: source.title
        val existing = _entries.value
        val added = mutableListOf<CacheEntry>()
        for (idx in indexes.sorted()) {
            if (idx < 0 || idx >= source.episodes.size) continue
            val dup = existing.any {
                it.source == source.source && it.vodId == source.id && it.episodeIndex == idx
            } || added.any { it.episodeIndex == idx }
            if (dup) continue
            val epTitle = source.episodesTitles.getOrNull(idx)?.takeIf { it.isNotBlank() }
                ?: ("第" + (idx + 1) + "集")
            added += CacheEntry(
                id = "c_" + now + "_" + idx + "_" + (0..999999).random(),
                title = title,
                episodeTitle = epTitle,
                episodeIndex = idx,
                source = source.source,
                vodId = source.id,
                sourceName = source.sourceName,
                poster = source.poster,
                url = source.episodes[idx],
                auto = auto,
                createdAt = now,
                updatedAt = now,
            )
        }
        if (added.isEmpty()) return 0
        _entries.value = existing + added
        persist()
        schedulerLoopOnce()
        return added.size
    }

    // ==================== 控制 ====================

    fun pause(id: String) {
        pausedIds.add(id)
        jobs.remove(id)?.cancel()
        update(id) { it.copy(status = CacheEntry.STATUS_PAUSED, updatedAt = System.currentTimeMillis()) }
        setSpeed(id, 0L)
    }

    fun resume(id: String) {
        pausedIds.remove(id)
        update(id) {
            if (it.status == CacheEntry.STATUS_COMPLETED) it
            else it.copy(status = CacheEntry.STATUS_QUEUED, error = "", updatedAt = System.currentTimeMillis())
        }
        schedulerLoopOnce()
    }

    fun pauseAll() {
        _entries.value.filter { it.isActive }.forEach { pause(it.id) }
    }

    fun resumeAll() {
        _entries.value
            .filter { it.status == CacheEntry.STATUS_PAUSED || it.status == CacheEntry.STATUS_FAILED }
            .forEach { resume(it.id) }
    }

    fun delete(id: String) {
        pausedIds.remove(id)
        jobs.remove(id)?.cancel()
        _entries.value = _entries.value.filterNot { it.id == id }
        persist()
        runCatching { dirOf(id).deleteRecursively() }
        setSpeed(id, 0L)
    }

    fun retry(id: String) = resume(id)

    fun clearAll() {
        jobs.values.forEach { it.cancel() }
        jobs.clear()
        pausedIds.clear()
        _entries.value = emptyList()
        persist()
        runCatching { rootDir().deleteRecursively() }
        _speeds.value = emptyMap()
    }

    // ==================== 清理 ====================

    /** 按「保留天数」+「总量上限」清理已完成条目，先删最旧的。 */
    fun cleanupByPolicy() {
        val days = OfflineCacheSettings.autoCleanDays()
        val cutoff = System.currentTimeMillis() - days * 24L * 3600L * 1000L
        _entries.value.filter { it.isFinished && it.updatedAt in 1 until cutoff }.forEach { delete(it.id) }

        val limitBytes = OfflineCacheSettings.maxTotalMb().toLong() * 1024L * 1024L
        var total = _entries.value.sumOf { diskSizeOf(it.id) }
        if (total <= limitBytes) return
        val victims = _entries.value.filter { it.isFinished }.sortedBy { it.updatedAt }
        for (v in victims) {
            if (total <= limitBytes) break
            total -= diskSizeOf(v.id)
            delete(v.id)
        }
    }

    // ==================== 调度 ====================

    private suspend fun schedulerLoop() {
        while (true) {
            runCatching { schedulerLoopOnce() }
            delay(500)
        }
    }

    private fun schedulerLoopOnce() {
        val limit = OfflineCacheSettings.concurrency()
        while (jobs.size < limit) {
            val next = _entries.value.firstOrNull {
                it.status == CacheEntry.STATUS_QUEUED && !jobs.containsKey(it.id) && !pausedIds.contains(it.id)
            } ?: return
            startJob(next.id)
        }
    }

    private fun startJob(id: String) {
        val job = scope.launch {
            try {
                downloadEntry(id)
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                Log.w(TAG, "下载失败 " + id + ": " + t.message, t)
                val wasAuto = snapshot().firstOrNull { it.id == id }?.auto == true
                if (wasAuto) {
                    // 自动预缓存失败不留在列表里，避免用户看到一堆红色失败项
                    runCatching { delete(id) }
                } else {
                    update(id) {
                        it.copy(
                            status = CacheEntry.STATUS_FAILED,
                            error = t.message?.take(200) ?: "未知错误",
                            updatedAt = System.currentTimeMillis(),
                        )
                    }
                }
            } finally {
                jobs.remove(id)
                setSpeed(id, 0L)
                schedulerLoopOnce()
            }
        }
        jobs[id] = job
    }

    // ==================== 下载 ====================

    private fun downloadEntry(id: String) {
        val entry = _entries.value.firstOrNull { it.id == id } ?: return
        update(id) { it.copy(status = CacheEntry.STATUS_CACHING, error = "", updatedAt = System.currentTimeMillis()) }
        val dir = dirOf(id).apply { mkdirs() }
        val out = File(dir, "video.ts")

        val playlistText = runCatching { fetchText(entry.url) }.getOrNull()
        if (playlistText != null && playlistText.trimStart().startsWith("#EXTM3U")) {
            downloadHls(id, playlistText, entry.url, out)
        } else {
            downloadDirect(id, entry.url, out)
        }

        update(id) {
            it.copy(
                status = CacheEntry.STATUS_COMPLETED,
                localPath = out.absolutePath,
                error = "",
                updatedAt = System.currentTimeMillis(),
            )
        }
        setSpeed(id, 0L)
    }

    private fun downloadDirect(id: String, url: String, out: File) {
        val req = Request.Builder().url(url).header("User-Agent", UA).build()
        MediaHttp.httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) error("HTTP " + resp.code)
            val body = resp.body ?: error("响应为空")
            val total = body.contentLength()
            update(id) { it.copy(totalBytes = if (total > 0) total else it.totalBytes, totalSegments = 0) }
            out.outputStream().use { os ->
                body.byteStream().use { ins ->
                    val buf = ByteArray(64 * 1024)
                    var written = 0L
                    var lastTick = System.currentTimeMillis()
                    var lastBytes = 0L
                    while (true) {
                        val n = ins.read(buf)
                        if (n <= 0) break
                        os.write(buf, 0, n)
                        written += n
                        val now = System.currentTimeMillis()
                        if (now - lastTick >= PROGRESS_INTERVAL_MS) {
                            setSpeed(id, (written - lastBytes) * 1000L / maxOf(1L, now - lastTick))
                            lastTick = now
                            lastBytes = written
                            update(id) { it.copy(downloadedBytes = written, updatedAt = now) }
                        }
                    }
                    update(id) { it.copy(downloadedBytes = written, updatedAt = System.currentTimeMillis()) }
                }
            }
        }
    }

    private fun downloadHls(id: String, text: String, baseUrl: String, out: File) {
        var playlist = text
        var playlistUrl = baseUrl
        if (text.contains("#EXT-X-STREAM-INF")) {
            val variant = pickBestVariant(text, baseUrl) ?: error("主播放列表无可用码率")
            playlistUrl = variant
            playlist = fetchText(variant)
        }

        val segments = parseSegments(playlist, playlistUrl)
        if (segments.isEmpty()) error("播放列表无分片")
        val initUri = parseMapUri(playlist, playlistUrl)
        val keyTag = HlsDecryptor.parseKeyTag(playlist, playlistUrl)
        val keyBytes = if (keyTag?.method == HlsDecryptor.Method.AES_128 && keyTag.keyUri != null)
            fetchBytes(keyTag.keyUri) else null
        if (keyTag?.method == HlsDecryptor.Method.UNSUPPORTED) error("不支持的分片加密方式")

        val done = _entries.value.firstOrNull { it.id == id }?.doneSegments ?: 0
        val startIndex = done.coerceIn(0, segments.size)
        var written = if (startIndex > 0) out.length() else 0L
        if (startIndex == 0) {
            out.outputStream().use { it.write(ByteArray(0)) }
            if (initUri != null) {
                val init = fetchBytes(initUri)
                out.appendBytes(init)
                written += init.size
            }
        }
        update(id) {
            it.copy(totalSegments = segments.size, doneSegments = startIndex, downloadedBytes = written)
        }

        var lastTick = System.currentTimeMillis()
        var lastBytes = written
        for (i in startIndex until segments.size) {
            val data = fetchSegment(segments[i], keyBytes, keyTag, i)
            out.appendBytes(data)
            written += data.size
            val now = System.currentTimeMillis()
            if (now - lastTick >= PROGRESS_INTERVAL_MS || i == segments.size - 1) {
                setSpeed(id, (written - lastBytes) * 1000L / maxOf(1L, now - lastTick))
                lastTick = now
                lastBytes = written
                update(id) {
                    it.copy(
                        doneSegments = i + 1,
                        downloadedBytes = written,
                        totalSegments = segments.size,
                        updatedAt = now,
                    )
                }
            }
        }
    }

    private fun fetchSegment(segUrl: String, key: ByteArray?, tag: HlsDecryptor.KeyTag?, index: Int): ByteArray {
        var lastError: Throwable? = null
        repeat(3) { attempt ->
            try {
                val raw = fetchBytes(segUrl)
                if (key == null || tag == null || tag.method != HlsDecryptor.Method.AES_128) return raw
                val iv = HlsDecryptor.resolveIv(tag.ivHex, tag.mediaSequence + index)
                return HlsDecryptor.decryptCbc(raw, key, iv)
            } catch (t: Throwable) {
                lastError = t
                Thread.sleep(300L * (attempt + 1))
            }
        }
        throw lastError ?: IllegalStateException("分片下载失败")
    }

    private fun pickBestVariant(master: String, baseUrl: String): String? {
        var best: Pair<Int, String>? = null
        var pendingBandwidth = -1
        for (raw in master.lineSequence()) {
            val line = raw.trim()
            when {
                line.startsWith("#EXT-X-STREAM-INF:") -> {
                    pendingBandwidth = Regex("BANDWIDTH=(\\d+)").find(line)
                        ?.groupValues?.getOrNull(1)?.toIntOrNull() ?: -1
                }
                line.isNotEmpty() && !line.startsWith("#") && pendingBandwidth >= 0 -> {
                    val abs = resolveUrl(baseUrl, line)
                    val cur = best
                    if (cur == null || pendingBandwidth > cur.first) best = pendingBandwidth to abs
                    pendingBandwidth = -1
                }
            }
        }
        return best?.second
    }

    private fun parseSegments(playlist: String, baseUrl: String): List<String> {
        val segs = mutableListOf<String>()
        for (raw in playlist.lineSequence()) {
            val line = raw.trim()
            if (line.isEmpty() || line.startsWith("#")) continue
            segs += resolveUrl(baseUrl, line)
        }
        return segs
    }

    private fun parseMapUri(playlist: String, baseUrl: String): String? {
        for (raw in playlist.lineSequence()) {
            val line = raw.trim()
            if (line.startsWith("#EXT-X-MAP:")) {
                val uri = Regex("URI=\"([^\"]+)\"").find(line)?.groupValues?.getOrNull(1) ?: return null
                return resolveUrl(baseUrl, uri)
            }
        }
        return null
    }

    private fun fetchText(url: String): String {
        val req = Request.Builder().url(url).header("User-Agent", UA).build()
        MediaHttp.httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) error("HTTP " + resp.code)
            return resp.body?.string() ?: error("响应为空")
        }
    }

    private fun fetchBytes(url: String): ByteArray {
        val req = Request.Builder().url(url).header("User-Agent", UA).build()
        MediaHttp.httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) error("HTTP " + resp.code)
            return resp.body?.bytes() ?: error("响应为空")
        }
    }

    private fun resolveUrl(base: String, ref: String): String = runCatching {
        java.net.URI(base).resolve(ref).toString()
    }.getOrDefault(ref)

    // ==================== 内部工具 ====================

    private fun update(id: String, block: (CacheEntry) -> CacheEntry) {
        val list = _entries.value
        val idx = list.indexOfFirst { it.id == id }
        if (idx < 0) return
        val updated = list.toMutableList()
        updated[idx] = block(updated[idx])
        _entries.value = updated
        persist()
    }

    private fun setSpeed(id: String, bytesPerSec: Long) {
        _speeds.value = _speeds.value.toMutableMap().apply { put(id, bytesPerSec) }
    }

    private fun persist() {
        OfflineCacheStore.save(_entries.value)
    }

    private fun rootDir(): File = File(appContext.filesDir, "offline")

    private fun dirOf(id: String): File = File(rootDir(), id)

    private fun diskSizeOf(id: String): Long =
        dirOf(id).walkTopDown().filter { it.isFile }.sumOf { it.length() }

    private fun File.appendBytes(bytes: ByteArray) {
        java.io.FileOutputStream(this, true).use { it.write(bytes) }
    }
}
