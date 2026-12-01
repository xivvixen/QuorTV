package com.quortv.tv.service

import android.media.MediaCodecList
import android.media.MediaFormat

/**
 * 设备解码能力探测：老电视（如 2019 年的 TCL MT5879）虽然能"打开"4K 片源，
 * 但硬件解码器跑不满 / 频繁丢帧，表现就是画面一顿一顿。
 * 这里按系统 MediaCodec 声明判断到底能不能硬解 4K，用于自动换源时避开 4K 线路。
 */
object DeviceCapabilities {

    private var cached4k: Boolean? = null

    /** 是否有硬件解码器声明支持 3840x2160 的 H.264 或 HEVC。 */
    fun supports4k(): Boolean {
        cached4k?.let { return it }
        val ok = runCatching {
            val list = MediaCodecList(MediaCodecList.ALL_CODECS)
            list.codecInfos.any { info ->
                if (info.isEncoder) return@any false
                val types = info.supportedTypes
                if (!types.contains("video/avc") && !types.contains("video/hevc")) return@any false
                types.any { type ->
                    runCatching {
                        val caps = info.getCapabilitiesForType(type).videoCapabilities
                        caps != null && caps.isSizeSupported(3840, 2160)
                    }.getOrDefault(false)
                }
            }
        }.getOrDefault(false)
        cached4k = ok
        return ok
    }

    /** 线路名里是否标注了 4K / 2160p。 */
    fun is4kLabel(name: String?): Boolean {
        val n = name ?: return false
        return Regex("4K|2160|UHD", RegexOption.IGNORE_CASE).containsMatchIn(n)
    }
}
