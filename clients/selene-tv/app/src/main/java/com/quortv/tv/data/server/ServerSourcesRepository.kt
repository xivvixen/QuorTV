package com.quortv.tv.data.server

import com.quortv.tv.data.SourcesRepository
import com.quortv.tv.model.LiveSource
import com.quortv.tv.model.SearchResource
import com.quortv.tv.service.ApiService

/**
 * 服务端模式的源仓库实现：直接委托 ApiService（保持 1:1 行为）。
 */
object ServerSourcesRepository : SourcesRepository {
    override fun getSearchResources(): List<SearchResource> = ApiService.getSearchResources()
    override fun getLiveSources(): List<LiveSource> = ApiService.getLiveSources()
}
