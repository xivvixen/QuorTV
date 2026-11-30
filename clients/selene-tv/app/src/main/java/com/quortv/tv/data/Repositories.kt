package com.quortv.tv.data

import com.quortv.tv.data.local.LocalSourcesRepository
import com.quortv.tv.data.local.LocalUserDataRepository
import com.quortv.tv.data.server.ServerSourcesRepository
import com.quortv.tv.data.server.ServerUserDataRepository
import com.quortv.tv.service.AppDataService

/**
 * 仓库工厂：每次调用按当前模式（AppDataService.isLocalModeSync）路由到对应实现。
 *
 * 不缓存实例 —— 模式切换后下次调用即得新实现，无须刷新调用方。
 */
object Repositories {
    fun userData(): UserDataRepository =
        if (AppDataService.isLocalModeSync()) LocalUserDataRepository else ServerUserDataRepository

    fun sources(): SourcesRepository =
        if (AppDataService.isLocalModeSync()) LocalSourcesRepository else ServerSourcesRepository
}
