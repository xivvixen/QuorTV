package com.quortv.tv.screen.tab

import android.util.Log
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.quortv.tv.model.SearchResult
import com.quortv.tv.model.VideoInfo
import com.quortv.tv.screen.detail.sourceKey
import com.quortv.tv.screen.player.PlayerLaunch
import com.quortv.tv.service.TvboxLibraryService
import com.quortv.tv.ui.FilterOption
import com.quortv.tv.ui.FilterSelector
import com.quortv.tv.ui.MoonToast
import com.quortv.tv.ui.VideoCardSource
import com.quortv.tv.ui.grid.GridFilterRow
import com.quortv.tv.ui.grid.MediaGridScaffold

private const val TAG = "LibraryTab"

private const val ALL_KEY = "__all__"
private const val RECOMMEND_KEY = "__recommend__"
private const val REFRESH_KEY = "__refresh__"
private const val RANK_KEY = "__rank__"

/**
 * 片库页的游走状态：切到别的 tab、进详情再返回时用来恢复「仓库 / 线路 / 分类」，
 * 避免每次都回到「全部仓库 + 第一条线路」。
 */
object LibraryUiState {
    var rootRepoId: String = ALL_KEY
    var subRepoId: String = ALL_KEY
    var siteKey: String? = null
    var tid: String = RECOMMEND_KEY

    fun reset() {
        rootRepoId = ALL_KEY
        subRepoId = ALL_KEY
        siteKey = null
        tid = RECOMMEND_KEY
    }
}

/**
 * 片库：TVBox 多仓 / 单仓 / 订阅线路浏览（对齐手机端「片库」页）。
 *
 * 数据链路：/api/tvbox/repos → /sites → /home → /category → /detail。
 * 选中影片后拉取详情里的直连播放地址，直接交给播放器播放。
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun LibraryTab(
    focusRequester: FocusRequester,
    scrollState: ScrollState,
    onPlay: (PlayerLaunch) -> Unit,
) {
    val coroutineScope = rememberCoroutineScope()

    var repos by remember { mutableStateOf<List<TvboxLibraryService.Repo>>(emptyList()) }
    var allSites by remember { mutableStateOf<List<TvboxLibraryService.Site>>(emptyList()) }
    var rootRepoId by remember { mutableStateOf(LibraryUiState.rootRepoId) }
    var subRepoId by remember { mutableStateOf(LibraryUiState.subRepoId) }
    var selectedSite by remember { mutableStateOf<TvboxLibraryService.Site?>(null) }
    var categories by remember { mutableStateOf<List<TvboxLibraryService.Category>>(emptyList()) }
    var selectedTid by remember { mutableStateOf(LibraryUiState.tid) }

    // 状态回写到 LibraryUiState，供下次进入恢复
    SideEffect {
        LibraryUiState.rootRepoId = rootRepoId
        LibraryUiState.subRepoId = subRepoId
        LibraryUiState.siteKey = selectedSite?.key
        LibraryUiState.tid = selectedTid
    }
    var items by remember { mutableStateOf<List<TvboxLibraryService.Vod>>(emptyList()) }
    var page by remember { mutableIntStateOf(1) }
    var pageCount by remember { mutableIntStateOf(1) }
    var isLoading by remember { mutableStateOf(true) }
    var isLoadingMore by remember { mutableStateOf(false) }
    var isOpening by remember { mutableStateOf(false) }
    var isRefreshing by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var showRank by remember { mutableStateOf(false) }

    val contentFocusRequester = remember { FocusRequester() }
    val subRepoFocusRequester = remember { FocusRequester() }
    val siteFocusRequester = remember { FocusRequester() }
    val categoryFocusRequester = remember { FocusRequester() }

    val screenWidthDp = LocalConfiguration.current.screenWidthDp.toFloat()
    val gridLayout = remember(screenWidthDp) { calculateGridLayout(screenWidthDp) }

    // ==================== 过滤 ====================

    fun currentRootRepo(): TvboxLibraryService.Repo? =
        repos.firstOrNull { it.id == rootRepoId }

    fun filteredSites(): List<TvboxLibraryService.Site> {
        val root = currentRootRepo() ?: return allSites
        if (!root.isMulti && root.children.isEmpty()) {
            return allSites.filter { it.repoId == root.id }
        }
        if (subRepoId != ALL_KEY) {
            return allSites.filter { it.repoId == subRepoId }
        }
        val valid = mutableSetOf(root.id)
        root.children.forEach { valid.add(it.id) }
        return allSites.filter { valid.contains(it.repoId) }
    }

    // ==================== 加载 ====================

    /** 记录线路健康：成功/失败与耗时，用于自动选线排序 */
    suspend fun <T> timed(siteKey: String, block: suspend () -> T): T {
        val started = System.currentTimeMillis()
        return try {
            val value = block()
            TvboxLibraryService.recordSiteResult(siteKey, true, System.currentTimeMillis() - started)
            value
        } catch (e: Exception) {
            TvboxLibraryService.recordSiteResult(siteKey, false, System.currentTimeMillis() - started)
            throw e
        }
    }

    /** 切换线路/仓库时先进入「加载中」态，避免海报墙停在旧数据看起来像卡死 */
    fun beginLoading(clearItems: Boolean) {
        isLoading = true
        errorMessage = null
        if (clearItems) {
            items = emptyList()
            categories = emptyList()
        }
    }

    fun selectCategory(tid: String) {
        val site = selectedSite ?: return
        val changed = selectedTid != tid
        selectedTid = tid
        page = 1
        beginLoading(clearItems = changed)
        coroutineScope.launch {
            try {
                if (tid == RECOMMEND_KEY) {
                    val home = withContext(Dispatchers.IO) {
                        timed(site.key) { TvboxLibraryService.getHome(site.key) }
                    }
                    if (selectedSite?.key != site.key || selectedTid != tid) return@launch
                    categories = home.categories
                    items = home.list
                    page = 1
                    pageCount = 1
                    isLoading = false
                    if (home.list.isEmpty() && home.categories.isNotEmpty()) {
                        selectCategory(home.categories.first().typeId)
                    }
                } else {
                    val res = withContext(Dispatchers.IO) {
                        timed(site.key) { TvboxLibraryService.getCategory(site.key, tid, 1) }
                    }
                    if (selectedSite?.key != site.key || selectedTid != tid) return@launch
                    items = res.list
                    page = res.page
                    pageCount = res.pagecount
                    isLoading = false
                }
            } catch (e: Exception) {
                Log.e(TAG, "加载分类失败: ${e.message}")
                if (selectedSite?.key == site.key) {
                    isLoading = false
                    errorMessage = e.message ?: "加载分类失败"
                }
            }
        }
    }

    fun selectSite(site: TvboxLibraryService.Site?, preferTid: String = RECOMMEND_KEY) {
        selectedSite = site
        selectedTid = preferTid
        page = 1
        pageCount = 1
        if (site == null) {
            beginLoading(clearItems = true)
            isLoading = false
            errorMessage = "该仓库暂无线路，请先在网页端展开仓库或导入片源"
            return
        }
        beginLoading(clearItems = true)
        Log.d(TAG, "selectSite key=${site.key} repo=${site.repoId} tid=$preferTid")
        coroutineScope.launch {
            try {
                val home = withContext(Dispatchers.IO) {
                    timed(site.key) { TvboxLibraryService.getHome(site.key) }
                }
                if (selectedSite?.key != site.key) return@launch
                categories = home.categories
                items = home.list
                isLoading = false
                val canRestore = preferTid != RECOMMEND_KEY && home.categories.any { it.typeId == preferTid }
                if (canRestore) {
                    selectCategory(preferTid)
                } else if (home.list.isEmpty() && home.categories.isNotEmpty()) {
                    // 首页没有推荐位时自动落到第一个分类
                    selectCategory(home.categories.first().typeId)
                }
            } catch (e: Exception) {
                Log.e(TAG, "加载线路首页失败: ${e.message}")
                if (selectedSite?.key == site.key) {
                    isLoading = false
                    items = emptyList()
                    errorMessage = e.message ?: "加载线路首页失败"
                }
            }
        }
    }

    fun loadReposAndSites(forceRefresh: Boolean = false) {
        errorMessage = null
        if (forceRefresh) {
            TvboxLibraryService.clearShelfCache()
            isRefreshing = true
        }
        // 1) 先上本地缓存（6 小时有效），进片库秒开，随后再静默刷新
        if (!forceRefresh && allSites.isEmpty()) {
            val cached = TvboxLibraryService.loadShelfCache()
            if (cached != null && cached.sites.isNotEmpty()) {
                repos = cached.repos
                allSites = cached.sites
                val restore = cached.sites.firstOrNull { it.key == LibraryUiState.siteKey }
                    ?: filteredSites().firstOrNull()
                selectSite(restore, preferTid = LibraryUiState.tid)
            }
        }
        if (allSites.isEmpty()) isLoading = true
        coroutineScope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    val repoList = TvboxLibraryService.getRepos()
                    val siteList = TvboxLibraryService.getSites(enabledOnly = true)
                    repoList to siteList
                }
                repos = result.first
                allSites = result.second
                TvboxLibraryService.saveShelfCache(repos, allSites)
                val stillThere = selectedSite != null && filteredSites().any { it.key == selectedSite?.key }
                if (!stillThere) {
                    selectSite(filteredSites().firstOrNull())
                }
                if (filteredSites().isEmpty()) {
                    isLoading = false
                    errorMessage = "暂无可用线路，请先在网页端导入片源"
                }
            } catch (e: Exception) {
                Log.e(TAG, "加载片库失败: ${e.message}")
                if (allSites.isEmpty()) {
                    isLoading = false
                    errorMessage = e.message ?: "加载片库失败"
                } else {
                    MoonToast.show("刷新片库失败：${e.message}")
                }
            } finally {
                isRefreshing = false
            }
        }
    }

    fun loadMore() {
        val site = selectedSite ?: return
        val tid = selectedTid
        if (tid == RECOMMEND_KEY || isLoadingMore || page >= pageCount) return
        isLoadingMore = true
        coroutineScope.launch {
            try {
                val res = withContext(Dispatchers.IO) {
                    TvboxLibraryService.getCategory(site.key, tid, page + 1)
                }
                if (selectedSite?.key != site.key || selectedTid != tid) return@launch
                items = items + res.list
                page = res.page
                pageCount = res.pagecount
            } catch (e: Exception) {
                Log.e(TAG, "加载更多失败: ${e.message}")
            } finally {
                isLoadingMore = false
            }
        }
    }

    /** 同名片源里挑「健康分最高 + 名字完全一致优先」的一条线路 */
    fun bestHit(hits: List<TvboxLibraryService.Vod>, title: String): TvboxLibraryService.Vod? {
        val usable = hits.filter { it.id.isNotBlank() }
        if (usable.isEmpty()) return null
        val exact = usable.filter { it.name == title }
        val pool = if (exact.isNotEmpty()) exact else usable
        return pool.maxByOrNull { TvboxLibraryService.healthOf(it.site).score }
    }

    fun openVod(vod: TvboxLibraryService.Vod) {
        val site = selectedSite ?: return
        if (isOpening) return
        isOpening = true
        val startedAt = System.currentTimeMillis()
        coroutineScope.launch {
            try {
                var playSiteKey = site.key
                var playSiteName = site.name
                var vodId = vod.id
                var title = vod.name
                var pic = vod.pic

                // 部分线路（豆瓣推荐这类 jar）首页只给片名、vod_id 为空，
                // 直接请求详情会拿到 DETAIL_EMPTY，这时用片名搜索补全。
                if (vodId.isBlank()) {
                    // 先按当前线路搜，搜不到有 ID 的结果再跨线路聚合搜索
                    val hits = withContext(Dispatchers.IO) {
                        TvboxLibraryService.search(site.key, vod.name)
                    } + withContext(Dispatchers.IO) {
                        runCatching { TvboxLibraryService.searchAll(vod.name) }.getOrDefault(emptyList())
                    }
                    val hit = bestHit(hits, vod.name)
                    if (hit == null) {
                        MoonToast.show("没有找到《${vod.name}》的可用片源")
                        return@launch
                    }
                    playSiteKey = hit.site.ifBlank { site.key }
                    playSiteName = hit.siteName.ifBlank { site.name }
                    vodId = hit.id
                    title = hit.name.ifBlank { vod.name }
                    pic = hit.pic.ifBlank { vod.pic }
                }

                var detail = runCatching {
                    withContext(Dispatchers.IO) { TvboxLibraryService.getDetail(playSiteKey, vodId) }
                }.getOrNull()

                // 详情拿不到播放地址时，再用片名跨线路搜索兜底
                if (detail == null || detail.episodes.isEmpty()) {
                    val hits = withContext(Dispatchers.IO) {
                        TvboxLibraryService.search(playSiteKey, title)
                    } + withContext(Dispatchers.IO) {
                        runCatching { TvboxLibraryService.searchAll(title) }.getOrDefault(emptyList())
                    }
                    val hit = bestHit(hits, title)
                    val altSite = hit?.site?.ifBlank { playSiteKey }
                    val altId = hit?.id
                    if (altId != null && altSite != null) {
                        val alt = runCatching {
                            withContext(Dispatchers.IO) { TvboxLibraryService.getDetail(altSite, altId) }
                        }.getOrNull()
                        if (alt != null && alt.episodes.isNotEmpty()) {
                            detail = alt
                            playSiteKey = altSite
                            playSiteName = hit.siteName.ifBlank { playSiteName }
                            title = alt.vod.name.ifBlank { title }
                            pic = alt.vod.pic.ifBlank { pic }
                        }
                    }
                }

                if (detail == null || detail.episodes.isEmpty()) {
                    MoonToast.show("该影片暂无可用播放地址")
                    return@launch
                }

                val src = SearchResult(
                    id = detail.vod.id.ifBlank { vodId },
                    title = detail.vod.name.ifBlank { title },
                    poster = TvboxLibraryService.resolvePicUrl(
                        detail.vod.pic.ifBlank { pic }
                    ),
                    episodes = detail.episodes.map { it.url },
                    episodesTitles = detail.episodes.map { it.name },
                    source = "tvbox:" + playSiteKey,
                    sourceName = playSiteName,
                )
                TvboxLibraryService.recordPlay(playSiteKey)
                TvboxLibraryService.reportPlay(playSiteKey, System.currentTimeMillis() - startedAt)
                onPlay(
                    PlayerLaunch(
                        title = src.title,
                        heroInfo = null,
                        sources = listOf(src),
                        selectedSourceKey = sourceKey(src),
                        episodeIndex = 0,
                    )
                )
            } catch (e: Exception) {
                Log.e(TAG, "打开影片失败: ${e.message}")
                MoonToast.show(e.message ?: "打开影片失败")
            } finally {
                isOpening = false
            }
        }
    }

    // ==================== 首屏 ====================

    LaunchedEffect(Unit) {
        loadReposAndSites()
    }

    // ==================== 选项 ====================

    val repoOptions = remember(repos, isRefreshing) {
        buildList {
            add(FilterOption(REFRESH_KEY, if (isRefreshing) "刷新中…" else "⟳ 刷新"))
            add(FilterOption(RANK_KEY, "📊 线路排行"))
            add(FilterOption(ALL_KEY, "全部仓库"))
            repos.forEach { add(FilterOption(it.id, it.name)) }
        }
    }

    val subRepoOptions = remember(repos, rootRepoId) {
        val root = repos.firstOrNull { it.id == rootRepoId }
        if (root == null || !root.isMulti || root.children.isEmpty()) {
            emptyList()
        } else {
            buildList {
                add(FilterOption(ALL_KEY, "全部子仓"))
                root.children.forEach { add(FilterOption(it.id, it.name)) }
            }
        }
    }

    val siteOptions = remember(allSites, rootRepoId, subRepoId) {
        val list = filteredSites()
        buildList {
            if (list.isEmpty()) {
                add(FilterOption(ALL_KEY, "暂无线路"))
            } else {
                list.forEach { add(FilterOption(it.key, it.name)) }
            }
        }
    }

    val categoryOptions = remember(categories) {
        buildList {
            add(FilterOption(RECOMMEND_KEY, "首页推荐"))
            categories.forEach { add(FilterOption(it.typeId, it.typeName)) }
        }
    }

    val hasSubRepoRow = subRepoOptions.isNotEmpty()

    // ==================== UI ====================

    MediaGridScaffold(
        items = items,
        isLoading = isLoading,
        errorMessage = errorMessage,
        scrollState = scrollState,
        horizontalPadding = gridLayout.horizontalPadding,
        cardGap = gridLayout.cardGap,
        contentFocusRequester = contentFocusRequester,
        resetKey = selectedSite?.key to selectedTid,
        itemToVideoInfo = { vod ->
            VideoInfo(
                id = vod.id,
                source = "tvbox:" + (selectedSite?.key ?: ""),
                title = vod.name,
                sourceName = selectedSite?.name ?: "",
                year = vod.year,
                cover = TvboxLibraryService.resolvePicUrl(vod.pic),
                index = 0,
                totalEpisodes = 1,
                playTime = 0,
                totalTime = 0,
                saveTime = 0,
                searchTitle = vod.name,
            )
        },
        itemToSource = { VideoCardSource.SOURCE },
        onItemClick = { vod -> openVod(vod) },
        onRetry = {
            if (selectedSite != null) selectSite(selectedSite) else loadReposAndSites()
        },
        onLoadMore = { loadMore() },
        onContentNavigateUp = {
            try { categoryFocusRequester.requestFocus() } catch (_: Exception) {}
        },
        filterSection = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 11.dp, bottom = 18.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                GridFilterRow(
                    label = "仓库",
                    content = {
                        FilterSelector(
                            options = repoOptions,
                            selectedKey = rootRepoId,
                            onSelect = { key ->
                                if (key == REFRESH_KEY) {
                                    loadReposAndSites(forceRefresh = true)
                                    MoonToast.show("正在刷新片库…")
                                } else if (key == RANK_KEY) {
                                    showRank = true
                                } else {
                                    rootRepoId = key
                                    subRepoId = ALL_KEY
                                    LibraryUiState.rootRepoId = key
                                    LibraryUiState.subRepoId = ALL_KEY
                                    Log.d(TAG, "repo -> $key, sites=${filteredSites().size}")
                                    val next = filteredSites()
                                        .maxByOrNull { TvboxLibraryService.healthOf(it.key).score }
                                    selectSite(next)
                                }
                            },
                            focusRequester = focusRequester,
                            modifier = Modifier.onPreviewKeyEvent { keyEvent ->
                                if (keyEvent.type == KeyEventType.KeyDown &&
                                    keyEvent.key == Key.DirectionDown
                                ) {
                                    (if (hasSubRepoRow) subRepoFocusRequester else siteFocusRequester)
                                        .requestFocus()
                                    true
                                } else false
                            },
                        )
                    },
                )

                if (hasSubRepoRow) {
                    GridFilterRow(
                        label = "子仓",
                        content = {
                            FilterSelector(
                                options = subRepoOptions,
                                selectedKey = subRepoId,
                                onSelect = { key ->
                                    subRepoId = key
                                    val next = filteredSites()
                                        .maxByOrNull { TvboxLibraryService.healthOf(it.key).score }
                                    selectSite(next)
                                },
                                focusRequester = subRepoFocusRequester,
                                modifier = Modifier.onPreviewKeyEvent { keyEvent ->
                                    if (keyEvent.type == KeyEventType.KeyDown) {
                                        when (keyEvent.key) {
                                            Key.DirectionUp -> {
                                                focusRequester.requestFocus()
                                                true
                                            }
                                            Key.DirectionDown -> {
                                                siteFocusRequester.requestFocus()
                                                true
                                            }
                                            else -> false
                                        }
                                    } else false
                                },
                            )
                        },
                    )
                }

                GridFilterRow(
                    label = "线路",
                    content = {
                        FilterSelector(
                            options = siteOptions,
                            selectedKey = selectedSite?.key ?: ALL_KEY,
                            onSelect = { key ->
                                val site = filteredSites().firstOrNull { it.key == key }
                                if (site != null) selectSite(site)
                            },
                            focusRequester = siteFocusRequester,
                            modifier = Modifier.onPreviewKeyEvent { keyEvent ->
                                if (keyEvent.type == KeyEventType.KeyDown) {
                                    when (keyEvent.key) {
                                        Key.DirectionUp -> {
                                            (if (hasSubRepoRow) subRepoFocusRequester else focusRequester)
                                                .requestFocus()
                                            true
                                        }
                                        Key.DirectionDown -> {
                                            categoryFocusRequester.requestFocus()
                                            true
                                        }
                                        else -> false
                                    }
                                } else false
                            },
                        )
                    },
                )

                GridFilterRow(
                    label = "分类",
                    content = {
                        FilterSelector(
                            options = categoryOptions,
                            selectedKey = selectedTid,
                            onSelect = { tid -> selectCategory(tid) },
                            focusRequester = categoryFocusRequester,
                            modifier = Modifier.onPreviewKeyEvent { keyEvent ->
                                if (keyEvent.type == KeyEventType.KeyDown) {
                                    when (keyEvent.key) {
                                        Key.DirectionUp -> {
                                            siteFocusRequester.requestFocus()
                                            true
                                        }
                                        Key.DirectionDown -> {
                                            contentFocusRequester.requestFocus()
                                            true
                                        }
                                        else -> false
                                    }
                                } else false
                            },
                        )
                    },
                )
            }
        },
    )

    // 线路排行：当前仓库内按健康分（成功率/取址速度/偏好/新鲜度）排序，纯本地统计
    if (showRank) {
        val ranked = filteredSites()
            .map { it to TvboxLibraryService.healthOf(it.key) }
            .sortedByDescending { it.second.score }
            .take(12)
        Dialog(onDismissRequest = { showRank = false }) {
            Column(
                modifier = Modifier
                    .width(620.dp)
                    .clip(RoundedCornerShape(18.dp))
                    .background(Color(0xFF161616))
                    .padding(24.dp),
            ) {
                androidx.tv.material3.Text(
                    text = "线路排行（本机统计）",
                    color = Color.White,
                    fontSize = 20.sp,
                    fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
                )
                androidx.tv.material3.Text(
                    text = "成功率 45% · 取址速度 25% · 使用偏好 20% · 新鲜度 10%",
                    color = Color(0xFF9E9E9E),
                    fontSize = 12.sp,
                )
                androidx.compose.foundation.layout.Spacer(Modifier.height(14.dp))
                if (ranked.isEmpty()) {
                    androidx.tv.material3.Text(text = "暂无线路记录", color = Color(0xFF9E9E9E), fontSize = 14.sp)
                }
                ranked.forEachIndexed { i, (site, h) ->
                    androidx.compose.foundation.layout.Row(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 5.dp),
                        verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                    ) {
                        androidx.tv.material3.Text(
                            text = (i + 1).toString() + ". " + site.name,
                            color = Color.White,
                            fontSize = 14.sp,
                            modifier = Modifier.weight(1f),
                        )
                        androidx.tv.material3.Text(
                            text = "成功 " + (h.successRate * 100).toInt() + "% · " +
                                (if (h.avgMs > 0) h.avgMs.toString() + "ms" else "-") + " · " +
                                String.format("%.2f", h.score),
                            color = Color(0xFF9E9E9E),
                            fontSize = 12.sp,
                        )
                    }
                }
                androidx.compose.foundation.layout.Spacer(Modifier.height(16.dp))
                androidx.tv.material3.Text(
                    text = "按返回键关闭",
                    color = Color(0xFF6E6E6E),
                    fontSize = 12.sp,
                )
            }
        }
    }
}