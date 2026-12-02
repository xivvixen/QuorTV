package com.quortv.tv.service

import android.content.Context
import android.content.SharedPreferences

/**
 * 离线下载设置：并发数、总量上限、自动清理天数、完成提示。
 *
 * 取值区间与手机端 selene 的 CacheSettings 保持一致，避免两端默认值差异过大。
 */
object OfflineCacheSettings {
    private const val PREFS = "selene_tv_cache_settings"

    private const val KEY_CONCURRENCY = "concurrency"
    private const val KEY_MAX_TOTAL_MB = "max_total_mb"
    private const val KEY_AUTO_CLEAN_DAYS = "auto_clean_days"
    private const val KEY_CLEAN_ON_START = "clean_on_start"
    private const val KEY_PRELOAD_NEXT = "preload_next_enabled"
    private const val KEY_VIEW_MODE = "view_mode"

    const val MIN_CONCURRENCY = 1
    const val MAX_CONCURRENCY = 4
    const val MIN_TOTAL_MB = 512
    const val MAX_TOTAL_MB = 20480
    const val MIN_CLEAN_DAYS = 1
    const val MAX_CLEAN_DAYS = 90

    private lateinit var prefs: SharedPreferences

    fun init(context: Context) {
        prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    }

    fun concurrency(): Int = prefs.getInt(KEY_CONCURRENCY, 2).coerceIn(MIN_CONCURRENCY, MAX_CONCURRENCY)
    fun setConcurrency(v: Int) = prefs.edit().putInt(KEY_CONCURRENCY, v.coerceIn(MIN_CONCURRENCY, MAX_CONCURRENCY)).apply()

    fun maxTotalMb(): Int = prefs.getInt(KEY_MAX_TOTAL_MB, 4096).coerceIn(MIN_TOTAL_MB, MAX_TOTAL_MB)
    fun setMaxTotalMb(v: Int) = prefs.edit().putInt(KEY_MAX_TOTAL_MB, v.coerceIn(MIN_TOTAL_MB, MAX_TOTAL_MB)).apply()

    fun autoCleanDays(): Int = prefs.getInt(KEY_AUTO_CLEAN_DAYS, 14).coerceIn(MIN_CLEAN_DAYS, MAX_CLEAN_DAYS)
    fun setAutoCleanDays(v: Int) = prefs.edit().putInt(KEY_AUTO_CLEAN_DAYS, v.coerceIn(MIN_CLEAN_DAYS, MAX_CLEAN_DAYS)).apply()

    fun cleanOnStart(): Boolean = prefs.getBoolean(KEY_CLEAN_ON_START, true)
    fun setCleanOnStart(v: Boolean) = prefs.edit().putBoolean(KEY_CLEAN_ON_START, v).apply()

    /** 播放时自动预缓存下一集（默认开启，与手机端 preload_next_enabled 一致） */
    fun preloadNextEnabled(): Boolean = prefs.getBoolean(KEY_PRELOAD_NEXT, true)
    fun setPreloadNextEnabled(v: Boolean) = prefs.edit().putBoolean(KEY_PRELOAD_NEXT, v).apply()

    /** 离线下载视图模式：poster（海报墙分组） / list（平铺列表） */
    fun viewMode(): String =
        prefs.getString(KEY_VIEW_MODE, "poster")?.takeIf { it == "list" || it == "poster" } ?: "poster"
    fun setViewMode(mode: String) =
        prefs.edit().putString(KEY_VIEW_MODE, if (mode == "list") "list" else "poster").apply()
}
