package com.quortv.tv.screen

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.focusRestorer
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import kotlinx.coroutines.delay
import androidx.compose.ui.tooling.preview.Devices
import androidx.compose.ui.tooling.preview.Preview
import android.app.Activity
import androidx.activity.compose.BackHandler
import androidx.compose.ui.platform.LocalContext
import androidx.navigation.NavDestination.Companion.hasRoute
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import com.quortv.tv.data.cache.CacheEntry
import com.quortv.tv.model.AggregatedSearchResult
import com.quortv.tv.model.SearchResult
import com.quortv.tv.model.VideoInfo
import com.quortv.tv.screen.detail.sourceKey
import com.quortv.tv.screen.player.LivePlayerScreen
import com.quortv.tv.screen.player.PlayerLaunch
import com.quortv.tv.screen.player.PlayerScreen
import com.quortv.tv.screen.tab.*
import com.quortv.tv.ui.AnimatedTabContent
import com.quortv.tv.ui.TabSwitcher
import com.quortv.tv.ui.TextMeasureProvider

@Composable
fun HomeScreen(navController: androidx.navigation.NavController) {
    val context = LocalContext.current
    
    // 当前选中的标签页
    var selectedTabId by remember { mutableStateOf("home") }

    var homeRefreshKey by remember { mutableIntStateOf(0) }

    // 详情页作为覆盖层渲染（而非导航目的地），首页组合保持存活 → 数据与焦点不丢失。
    var detailEntry by remember { mutableStateOf<DetailEntry?>(null) }

    var liveLaunch by remember { mutableStateOf<com.quortv.tv.screen.player.LiveLaunch?>(null) }

    // 离线缓存条目直接播放（本地文件，走后端播放器）
    var offlinePlay by remember { mutableStateOf<CacheEntry?>(null) }

    // 片库选片后直接播放（TVBox 线路直连地址）
    var libraryLaunch by remember { mutableStateOf<PlayerLaunch?>(null) }

    // 详情关闭后把焦点确定性还原到来源卡片
    val detailReturn = remember { DetailReturnFocusState() }

    // 每次返回 HomeRoute 时自增，让 Tab 重拉数据（例如从 Login 返回）
    // drop(1) 跳过初始发射，避免启动时 homeRefreshKey 被 0→1 触发 HomeTab 二次加载
    LaunchedEffect(navController) {
        navController.currentBackStackEntryFlow
            .drop(1)
            .collect { entry ->
                if (entry.destination.hasRoute<HomeRoute>()) {
                    homeRefreshKey++
                }
            }
    }

    // 返回目标由被点击的 VideoCard 自行记录（setTarget），保证 key 唯一且与匹配一致
    val openDetail: (VideoInfo) -> Unit = remember {
        { video ->
            detailEntry = detailEntryFor(video)
        }
    }

    val openDetailFromSearch: (AggregatedSearchResult) -> Unit = remember {
        { agg ->
            detailEntry = DetailEntry.SearchAggregate(agg)
        }
    }

    val coroutineScope = rememberCoroutineScope()
    var customCategories by remember { mutableStateOf<List<com.quortv.tv.service.ApiService.CustomCategory>>(emptyList()) }

    LaunchedEffect(homeRefreshKey) {
        if (!com.quortv.tv.service.AppDataService.isLocalModeSync() &&
            com.quortv.tv.service.AppDataService.isLoggedInSync()
        ) {
            customCategories = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                runCatching { com.quortv.tv.service.ApiService.getServerConfig().customCategories }
                    .getOrDefault(emptyList())
            }
        } else {
            customCategories = emptyList()
        }
    }

    val openLiveFavorite: (VideoInfo) -> Unit = { video ->
        coroutineScope.launch {
            val launched = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                runCatching {
                    val sources = com.quortv.tv.service.LiveService.getLiveSources()
                    val wantKey = video.source.removePrefix("live_")
                    val src = sources.firstOrNull { it.key == wantKey } ?: sources.firstOrNull()
                        ?: return@runCatching null
                    val channels = com.quortv.tv.service.LiveService.getLiveChannels(src)
                    val wantId = video.id.removePrefix("live_")
                    val ch = channels.firstOrNull { it.id == wantId || it.name == video.title }
                        ?: return@runCatching null
                    val groups = com.quortv.tv.service.LiveService.groupChannels(channels)
                    com.quortv.tv.screen.player.LiveLaunch(ch, src, groups)
                }.getOrNull()
            }
            if (launched != null) {
                liveLaunch = launched
            } else {
                com.quortv.tv.ui.MoonToast.show("未找到对应直播频道「${video.title}」")
            }
        }
    }

    val onCardSelected: (VideoInfo) -> Unit = { video ->
        if (video.origin == "live" || video.source.startsWith("live_")) {
            openLiveFavorite(video)
        } else {
            openDetail(video)
        }
    }

    // 为每个 Tab 创建 FocusRequester (指向各 Tab 的分类筛选器)
    val searchFocusRequester = remember { FocusRequester() }
    val homeTabFocusRequester = remember { FocusRequester() }
    val movieCategoryFocusRequester = remember { FocusRequester() }
    val tvCategoryFocusRequester = remember { FocusRequester() }
    val animeCategoryFocusRequester = remember { FocusRequester() }
    val showCategoryFocusRequester = remember { FocusRequester() }
    val customCategoryFocusRequester = remember { FocusRequester() }
    val liveFocusRequester = remember { FocusRequester() }
    val libraryFocusRequester = remember { FocusRequester() }
    val downloadsFocusRequester = remember { FocusRequester() }
    val settingsFocusRequester = remember { FocusRequester() }
    
    // TabSwitcher 的 FocusRequester
    val tabSwitcherFocusRequester = remember { FocusRequester() }

    // 关闭详情覆盖层后用于把焦点还原到来源卡片：包裹全部 Tab 内容，
    // 其 focusRestorer 会恢复上次聚焦的后代（即用户点进详情前的那张卡片）。
    val contentRestoreFocusRequester = remember { FocusRequester() }
    
    // 共享的滚动状态，用于让 TabSwitcher 跟随滚动
    val scrollState = rememberScrollState()
    
    // 追踪焦点是否在 TabSwitcher 上
    var isTabSwitcherFocused by remember { mutableStateOf(true) }
    
    // 当焦点不在 TabSwitcher 时，拦截返回键，滚动到顶部并聚焦 TabSwitcher
    // （详情覆盖层打开时由 DetailScreen 自己的 BackHandler 处理，这里禁用）
    BackHandler(enabled = detailEntry == null && liveLaunch == null && !isTabSwitcherFocused) {
        coroutineScope.launch {
            scrollState.animateScrollTo(0)
        }
        tabSwitcherFocusRequester.requestFocus()
    }

    // 当焦点在 TabSwitcher 且不在首页时，拦截返回键，切换到首页
    BackHandler(enabled = detailEntry == null && liveLaunch == null && isTabSwitcherFocused && selectedTabId != "home") {
        selectedTabId = "home"
    }
    
    // 创建渐变背景
    val gradientBrush = Brush.verticalGradient(
        0.0f to Color(0xFF0a0a0a),
        0.4f to Color(0xFF1a1a1a),
        0.7f to Color(0xFF0f0f0f),
        1.0f to Color(0xFF050505)
    )

    // 关闭直播播放页后，把焦点还原到来源频道卡片（卡片挂了 detailReturn.requester）。
    // 现在焦点还原主要由 LiveContentSection 的 focusRestorer 在覆盖层关闭时直接落到目标卡完成；
    // 此处保留一次延时兜底请求，应对 focusRestorer 偶发未命中。
    val restoreActiveTabFocus: () -> Unit = {
        try {
            detailReturn.requester.requestFocus()
        } catch (_: Exception) {
            try { contentRestoreFocusRequester.requestFocus() } catch (_: Exception) {}
        }
    }

    val closeDetail: () -> Unit = {
        detailEntry = null
        homeRefreshKey++
    }

    // 覆盖层关闭后（仅在曾打开过详情时），待滑出动画推进再恢复首页焦点。
    // 避免在 App 启动时（detailRoute 初始即为 null）抢走 TabSwitcher 的初始焦点。
    var hadDetailOpen by remember { mutableStateOf(false) }
    var hadLiveOpen by remember { mutableStateOf(false) }

    // 详情页「去搜索」：关闭详情覆盖层、切到搜索 Tab，并把片名作为初始查询交给 SearchTab。
    var pendingSearchQuery by remember { mutableStateOf<String?>(null) }
    val goToSearch: (String) -> Unit = { query ->
        pendingSearchQuery = query
        hadDetailOpen = false // 跳过详情关闭后的来源卡片焦点还原，焦点交给搜索流程
        detailEntry = null
        selectedTabId = "search"
    }

    LaunchedEffect(detailEntry) {
        if (detailEntry != null) {
            hadDetailOpen = true
        } else if (hadDetailOpen) {
            hadDetailOpen = false
            // 还原窗口内暂停各行的「获得焦点即跳第一张」，避免把精确还原弹回第一张
            detailReturn.restoreInProgress = true
            detailReturn.targetFocused = false
            // 覆盖层滑出(280ms)结束、详情释放焦点的时刻有帧抖动，单次固定延时还原偶发失败
            // （详情仍占用焦点时 requestFocus 被拒，表现为焦点掉到筛选行）。在一段窗口内重试，
            // 直到来源卡片真正拿到焦点（markFocused 置位）为止。
            if (detailReturn.targetKey != null) {
                var attempts = 0
                while (!detailReturn.targetFocused && attempts < 24) {
                    delay(50)
                    if (detailReturn.targetFocused) break
                    try { detailReturn.requester.requestFocus() } catch (_: Exception) {}
                    attempts++
                }
            }
            // 始终未还原（无目标卡片，或其所在行已被回收）→ 回退到内容包裹层 focusRestorer
            if (!detailReturn.targetFocused) {
                delay(50)
                try { contentRestoreFocusRequester.requestFocus() } catch (_: Exception) {}
            }
            delay(250)
            detailReturn.restoreInProgress = false
        }
    }

    LaunchedEffect(liveLaunch) {
        if (liveLaunch != null) {
            hadLiveOpen = true
        } else if (hadLiveOpen) {
            hadLiveOpen = false
            delay(300)
            // 焦点还原主要由 LiveContentSection 的 focusRestorer 在覆盖层关闭时完成；
            // 这里做一次延时兜底，目标卡不在组合中时回退到内容包裹层、再退到筛选行。
            try {
                restoreActiveTabFocus()
            } catch (_: Exception) {
                try { liveFocusRequester.requestFocus() } catch (_: Exception) {}
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
    // 仅在首页内容内提供还原状态（不含详情覆盖层，避免播放源卡片误匹配）
    CompositionLocalProvider(LocalDetailReturnFocus provides detailReturn) {
    TextMeasureProvider {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(brush = gradientBrush)
        ) {
            // 根据 selectedTabId 显示对应的内容页面（带动画）
            // TabSwitcher 作为 header 不参与动画，但会跟随滚动
            AnimatedTabContent(
            selectedTabId = selectedTabId,
            scrollState = scrollState,
            modifier = Modifier.fillMaxSize(),
            header = {
                TabSwitcher(
                    selectedTabId = selectedTabId,
                    onTabSelected = { tabId -> selectedTabId = tabId },
                    showCustomTab = customCategories.isNotEmpty(),
                    onNavigateDown = { currentTab ->
                        when (currentTab) {
                            "search" -> searchFocusRequester.requestFocus()
                            "home" -> homeTabFocusRequester.requestFocus()
                            "movies" -> movieCategoryFocusRequester.requestFocus()
                            "series" -> tvCategoryFocusRequester.requestFocus()
                            "anime" -> animeCategoryFocusRequester.requestFocus()
                            "show" -> showCategoryFocusRequester.requestFocus()
                            "custom" -> customCategoryFocusRequester.requestFocus()
                            "live" -> liveFocusRequester.requestFocus()
                            "library" -> libraryFocusRequester.requestFocus()
                            "downloads" -> downloadsFocusRequester.requestFocus()
                            "settings" -> settingsFocusRequester.requestFocus()
                        }
                    },
                    onBackPressed = {
                        // 在首页 Tab 按返回键退出 app
                        (context as? Activity)?.finish()
                    },
                    focusRequester = tabSwitcherFocusRequester,
                    onFocusChanged = { hasFocus -> isTabSwitcherFocused = hasFocus }
                )
            }
        ) { currentTabId ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .focusRequester(contentRestoreFocusRequester)
                    .focusGroup()
                    .focusRestorer(),
            ) {
            when (currentTabId) {
                "search" -> SearchTab(
                    focusRequester = searchFocusRequester,
                    scrollState = scrollState,
                    onOpenDetail = openDetailFromSearch,
                    initialQuery = pendingSearchQuery,
                    onInitialQueryConsumed = { pendingSearchQuery = null },
                )
                "home" -> HomeTab(
                    focusRequester = homeTabFocusRequester,
                    scrollState = scrollState,
                    onVideoSelected = onCardSelected,
                    homeRefreshKey = homeRefreshKey,
                )
                "movies" -> MovieTab(
                    categoryFocusRequester = movieCategoryFocusRequester,
                    scrollState = scrollState,
                    onVideoSelected = openDetail,
                )
                "series" -> TvTab(
                    categoryFocusRequester = tvCategoryFocusRequester,
                    scrollState = scrollState,
                    onVideoSelected = openDetail,
                )
                "anime" -> AnimeTab(
                    categoryFocusRequester = animeCategoryFocusRequester,
                    scrollState = scrollState,
                    onVideoSelected = openDetail,
                )
                "show" -> ShowTab(
                    categoryFocusRequester = showCategoryFocusRequester,
                    scrollState = scrollState,
                    onVideoSelected = openDetail,
                )
                "custom" -> CustomTab(
                    categories = customCategories,
                    focusRequester = customCategoryFocusRequester,
                    scrollState = scrollState,
                    onVideoSelected = openDetail,
                )
                "live" -> LiveTab(
                    focusRequester = liveFocusRequester,
                    scrollState = scrollState,
                    onChannelClick = { liveLaunch = it },
                )
                "library" -> LibraryTab(
                    focusRequester = libraryFocusRequester,
                    scrollState = scrollState,
                    onPlay = { libraryLaunch = it },
                )
                "downloads" -> DownloadsTab(
                    focusRequester = downloadsFocusRequester,
                    scrollState = scrollState,
                    onPlay = { offlinePlay = it },
                )
                "settings" -> key(homeRefreshKey) {
                    SettingsTab(
                        focusRequester = settingsFocusRequester,
                        scrollState = scrollState,
                        onShowLoginScreen = {
                            navController.navigate(LoginRoute)
                        },
                        onAccountSwitched = {
                            homeRefreshKey++
                        },
                    )
                }
            }
            }
        }
        }
    }
    }

        // 详情覆盖层：从右侧滑入、滑出（#2）。首页内容保持在底层不被销毁（#3）。
        // 在动画退出期间保留最后一次的 route，避免内容提前消失。
        val retainedDetailEntry = remember { mutableStateOf<DetailEntry?>(null) }
        detailEntry?.let { retainedDetailEntry.value = it }
        AnimatedVisibility(
            visible = detailEntry != null,
            enter = slideInHorizontally(
                animationSpec = tween(durationMillis = 300, easing = FastOutSlowInEasing),
                initialOffsetX = { fullWidth -> fullWidth },
            ),
            exit = slideOutHorizontally(
                animationSpec = tween(durationMillis = 280, easing = FastOutSlowInEasing),
                targetOffsetX = { fullWidth -> fullWidth },
            ),
        ) {
            retainedDetailEntry.value?.let { entry ->
                DetailScreen(entry = entry, onBack = closeDetail, onGoToSearch = goToSearch)
            }
        }

        val retainedLiveLaunch = remember { mutableStateOf<com.quortv.tv.screen.player.LiveLaunch?>(null) }
        liveLaunch?.let { retainedLiveLaunch.value = it }
        AnimatedVisibility(
            visible = liveLaunch != null,
            enter = slideInHorizontally(
                animationSpec = tween(durationMillis = 300, easing = FastOutSlowInEasing),
                initialOffsetX = { fullWidth -> fullWidth },
            ),
            exit = slideOutHorizontally(
                animationSpec = tween(durationMillis = 280, easing = FastOutSlowInEasing),
                targetOffsetX = { fullWidth -> fullWidth },
            ),
        ) {
            retainedLiveLaunch.value?.let { launch ->
                LivePlayerScreen(launch = launch, onExit = { liveLaunch = null })
            }
        }

        // 片库播放：与离线缓存播放同样用 Dialog 建独立焦点域
        libraryLaunch?.let { launch ->
            androidx.compose.ui.window.Dialog(
                onDismissRequest = { libraryLaunch = null },
                properties = androidx.compose.ui.window.DialogProperties(
                    usePlatformDefaultWidth = false,
                    dismissOnBackPress = false,
                    dismissOnClickOutside = false,
                ),
            ) {
                PlayerScreen(launch = launch, onExit = { libraryLaunch = null })
            }
        }

        // 离线缓存播放：与详情页一致用 Dialog 建独立焦点域，播放器会自行处理返回键
        offlinePlay?.let { entry ->
            val localSrc = remember(entry.id) {
                SearchResult(
                    id = entry.vodId,
                    title = entry.title,
                    poster = entry.poster,
                    episodes = listOf(
                        if (entry.localPath.startsWith("file://")) entry.localPath else "file://" + entry.localPath,
                    ),
                    episodesTitles = listOf(entry.episodeTitle),
                    source = entry.source,
                    sourceName = entry.sourceName,
                )
            }
            androidx.compose.ui.window.Dialog(
                onDismissRequest = { offlinePlay = null },
                properties = androidx.compose.ui.window.DialogProperties(
                    usePlatformDefaultWidth = false,
                    dismissOnBackPress = false,
                    dismissOnClickOutside = false,
                ),
            ) {
                PlayerScreen(
                    launch = PlayerLaunch(
                        title = entry.title,
                        heroInfo = null,
                        sources = listOf(localSrc),
                        selectedSourceKey = sourceKey(localSrc),
                        episodeIndex = 0,
                    ),
                    onExit = { offlinePlay = null },
                )
            }
        }
    }
}

@Preview(device = Devices.TV_1080p)
@Composable
fun HomeScreenPreview() {
    HomeScreen(navController = androidx.navigation.compose.rememberNavController())
}
