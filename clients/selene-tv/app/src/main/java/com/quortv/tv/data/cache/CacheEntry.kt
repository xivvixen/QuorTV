package com.quortv.tv.data.cache

import kotlinx.serialization.Serializable

/**
 * 离线缓存条目（一次 = 某一源下某一集）。
 *
 * 与手机端 selene 的 VideoCacheEntry 对齐的最小字段集：能驱动「排队 → 下载 → 完成 → 本地播放」，
 * 并支持断点续传（doneSegments / downloadedBytes）与失败信息回显。
 */
@Serializable
data class CacheEntry(
    val id: String,
    val title: String,
    val episodeTitle: String,
    val episodeIndex: Int,
    val source: String,
    val vodId: String,
    val sourceName: String,
    val poster: String = "",
    /** 原始剧集地址（m3u8 / mp4），下载前不做任何改写 */
    val url: String = "",
    /** queued / caching / paused / completed / failed */
    val status: String = STATUS_QUEUED,
    val totalSegments: Int = 0,
    val doneSegments: Int = 0,
    val downloadedBytes: Long = 0L,
    val totalBytes: Long = 0L,
    /** 完成后指向本地文件（video.ts / video.mp4） */
    val localPath: String = "",
    val error: String = "",
    /** true = 播放时自动预缓存的下一集（不是用户手动选择的离线下载） */
    val auto: Boolean = false,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
) {
    val progress: Float
        get() = when {
            status == STATUS_COMPLETED -> 1f
            totalSegments > 0 -> (doneSegments.toFloat() / totalSegments).coerceIn(0f, 1f)
            totalBytes > 0 -> (downloadedBytes.toFloat() / totalBytes).coerceIn(0f, 1f)
            else -> 0f
        }

    val isActive: Boolean get() = status == STATUS_QUEUED || status == STATUS_CACHING
    val isFinished: Boolean get() = status == STATUS_COMPLETED

    companion object {
        const val STATUS_QUEUED = "queued"
        const val STATUS_CACHING = "caching"
        const val STATUS_PAUSED = "paused"
        const val STATUS_COMPLETED = "completed"
        const val STATUS_FAILED = "failed"
    }
}
