package org.moontechlab.selenetv.service

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.moontechlab.selenetv.data.cache.CacheEntry

/**
 * 离线缓存索引持久化：SharedPreferences `selene_tv_cache`，单键 JSON 数组。
 *
 * 只存索引（元数据），视频文件放在 filesDir/offline/<id>/ 下，删除条目时一并清掉目录。
 */
object OfflineCacheStore {
    private const val TAG = "OfflineCacheStore"
    private const val PREFS = "selene_tv_cache"
    private const val KEY_ENTRIES = "entries_v1"

    private lateinit var prefs: SharedPreferences
    private val json = Json { ignoreUnknownKeys = true; isLenient = true; encodeDefaults = true }

    fun init(context: Context) {
        prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    }

    fun load(): List<CacheEntry> {
        val raw = prefs.getString(KEY_ENTRIES, null) ?: return emptyList()
        return runCatching { json.decodeFromString<List<CacheEntry>>(raw) }.getOrElse {
            Log.w(TAG, "索引解析失败: ${it.message}")
            emptyList()
        }
    }

    fun save(entries: List<CacheEntry>) {
        runCatching { prefs.edit().putString(KEY_ENTRIES, json.encodeToString(entries)).apply() }
            .onFailure { Log.w(TAG, "索引写入失败: ${it.message}") }
    }
}
