package com.quortv.tv.data.local

import com.quortv.tv.data.SourcesRepository
import com.quortv.tv.model.LiveSource
import com.quortv.tv.model.SearchResource

object LocalSourcesRepository : SourcesRepository {
    override fun getSearchResources(): List<SearchResource> = LocalStore.getSearchSources()
    override fun getLiveSources(): List<LiveSource> = LocalStore.getLiveSources()
}
