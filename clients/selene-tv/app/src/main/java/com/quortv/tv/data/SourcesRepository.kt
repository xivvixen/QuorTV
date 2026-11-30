package com.quortv.tv.data

import com.quortv.tv.model.LiveSource
import com.quortv.tv.model.SearchResource

/**
 * 源仓库：搜索源 / 直播源。
 */
interface SourcesRepository {
    fun getSearchResources(): List<SearchResource>
    fun getLiveSources(): List<LiveSource>
}
