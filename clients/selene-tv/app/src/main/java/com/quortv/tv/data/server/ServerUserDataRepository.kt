package com.quortv.tv.data.server

import com.quortv.tv.data.UserDataRepository
import com.quortv.tv.model.FavoriteItem
import com.quortv.tv.model.PlayRecord
import com.quortv.tv.model.SkipConfig
import com.quortv.tv.service.ApiService

/**
 * 服务端模式的用户数据实现：直接委托 ApiService（保持 1:1 行为）。
 */
object ServerUserDataRepository : UserDataRepository {
    override fun getFavorites(): List<FavoriteItem> = ApiService.getFavorites()
    override fun addFavorite(source: String, id: String, favoriteData: Map<String, Any?>) =
        ApiService.addFavorite(source, id, favoriteData)
    override fun unfavorite(source: String, id: String) = ApiService.unfavorite(source, id)

    override fun getPlayRecords(): Map<String, PlayRecord> = ApiService.getPlayRecords()
    override fun savePlayRecord(record: PlayRecord) = ApiService.savePlayRecord(record)
    override fun deletePlayRecord(source: String, id: String) = ApiService.deletePlayRecord(source, id)

    override fun deletePlayRecords(items: List<Pair<String, String>>): List<Pair<String, String>> {
        val failed = mutableListOf<Pair<String, String>>()
        for ((source, id) in items) {
            try {
                ApiService.deletePlayRecord(source, id)
            } catch (_: Exception) {
                failed += source to id
            }
        }
        return failed
    }

    override fun clearPlayRecords() = ApiService.clearPlayRecords()

    override fun getSearchHistory(): List<String> = ApiService.getSearchHistory()
    override fun addSearchHistory(query: String) = ApiService.addSearchHistory(query)
    override fun deleteSearchHistory(query: String) = ApiService.deleteSearchHistory(query)
    override fun clearSearchHistory() = ApiService.clearSearchHistory()

    override fun getSkipConfig(source: String, id: String): SkipConfig? =
        ApiService.getSkipConfig(source, id)

    override fun saveSkipConfig(source: String, id: String, config: SkipConfig) =
        ApiService.saveSkipConfig(source, id, config)

    override fun deleteSkipConfig(source: String, id: String) =
        ApiService.deleteSkipConfig(source, id)
}
