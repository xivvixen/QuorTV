package org.moontechlab.selenetv.screen.tab

import android.util.Log
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.moontechlab.selenetv.model.SearchResult
import org.moontechlab.selenetv.model.VideoInfo
import org.moontechlab.selenetv.screen.detail.sourceKey
import org.moontechlab.selenetv.screen.player.PlayerLaunch
import org.moontechlab.selenetv.service.TvboxLibraryService
import org.moontechlab.selenetv.ui.FilterOption
import org.moontechlab.selenetv.ui.FilterSelector
import org.moontechlab.selenetv.ui.MoonToast
import org.moontechlab.selenetv.ui.VideoCardSource
import org.moontechlab.selenetv.ui.grid.GridFilterRow
import org.moontechlab.selenetv.ui.grid.MediaGridScaffold

private const val TAG = "LibraryTab"

private const val ALL_KEY = "__all__"
private const val RECOMMEND_KEY = "__recommend__"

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
    var rootRepoId by remember { mutableStateOf(ALL_KEY) }
    var subRepoId by remember { mutableStateOf(ALL_KEY) }
    var selectedSite by remember { mutableStateOf<TvboxLibraryService.Site?>(null) }
    var categories by remember { mutableStateOf<List<TvboxLibraryService.Category>>(emptyList()) }
    var selectedTid by remember { mutableStateOf(RECOMMEND_KEY) }
    var items by remember { mutableStateOf<List<TvboxLibraryService.Vod>>(emptyList()) }
    var page by remember { mutableIntStateOf(1) }
    var pageCount by remember { mutableIntStateOf(1) }
    var isLoading by remember { mutableStateOf(true) }
    var isLoadingMore by remember { mutableStateOf(false) }
    var isOpening by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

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

    fun selectCategory(tid: String) {
        val site = selectedSite ?: return
        selectedTid = tid
        isLoading = true
        errorMessage = null
        page = 1
        coroutineScope.launch {
            try {
                if (tid == RECOMMEND_KEY) {
                    val home = withContext(Dispatchers.IO) { TvboxLibraryService.getHome(site.key) }
                    if (selectedSite?.key != site.key) return@launch
                    categories = home.categories
                    items = home.list
                    page = 1
                    pageCount = 1
                } else {
                    val res = withContext(Dispatchers.IO) {
                        TvboxLibraryService.getCategory(site.key, tid, 1)
                    }
                    if (selectedSite?.key != site.key) return@launch
                    items = res.list
                    page = res.page
                    pageCount = res.pagecount
                }
                isLoading = false
            } catch (e: Exception) {
                Log.e(TAG, "加载分类失败: ${e.message}")
                if (selectedSite?.key == site.key) {
                    isLoading = false
                    errorMessage = e.message ?: "加载分类失败"
                }
            }
        }
    }

    fun selectSite(site: TvboxLibraryService.Site?) {
        selectedSite = site
        selectedTid = RECOMMEND_KEY
        page = 1
        pageCount = 1
        if (site == null) {
            categories = emptyList()
            items = emptyList()
            isLoading = false
            return
        }
        isLoading = true
        errorMessage = null
        coroutineScope.launch {
            try {
                val home = withContext(Dispatchers.IO) { TvboxLibraryService.getHome(site.key) }
                if (selectedSite?.key != site.key) return@launch
                categories = home.categories
                items = home.list
                isLoading = false
                // 首页没有推荐位时自动落到第一个分类
                if (home.list.isEmpty() && home.categories.isNotEmpty()) {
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

    fun loadReposAndSites() {
        isLoading = true
        errorMessage = null
        coroutineScope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    val repoList = TvboxLibraryService.getRepos()
                    val siteList = TvboxLibraryService.getSites(enabledOnly = true)
                    repoList to siteList
                }
                repos = result.first
                allSites = result.second
                val filtered = filteredSites()
                selectSite(filtered.firstOrNull())
                if (filtered.isEmpty()) {
                    isLoading = false
                    errorMessage = "暂无可用线路，请先在网页端导入片源"
                }
            } catch (e: Exception) {
                Log.e(TAG, "加载片库失败: ${e.message}")
                isLoading = false
                errorMessage = e.message ?: "加载片库失败"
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

    fun openVod(vod: TvboxLibraryService.Vod) {
        val site = selectedSite ?: return
        if (isOpening) return
        isOpening = true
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
                    val hit = hits.firstOrNull { it.id.isNotBlank() && it.name == vod.name }
                        ?: hits.firstOrNull { it.id.isNotBlank() }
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
                    val hit = hits.firstOrNull { it.id.isNotBlank() && it.name == title }
                        ?: hits.firstOrNull { it.id.isNotBlank() }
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

    val repoOptions = remember(repos) {
        buildList {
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
                                rootRepoId = key
                                subRepoId = ALL_KEY
                                val next = filteredSites()
                                selectSite(next.firstOrNull())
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
                                    selectSite(next.firstOrNull())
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
}
