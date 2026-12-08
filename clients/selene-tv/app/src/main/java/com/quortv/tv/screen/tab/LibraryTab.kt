package com.quortv.tv.screen.tab

import android.util.Log
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.Surface
import com.quortv.tv.data.Repositories
import com.quortv.tv.service.AppDataService
import com.quortv.tv.ui.AnimatedSelectDialog
import com.quortv.tv.ui.DialogButton
import kotlinx.coroutines.delay
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.focus.focusRequester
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
private const val LUNA_REPO_ID = "__luna__"
private const val QUARK_SITE_KEY = "builtin_quark"
private const val RECOMMEND_KEY = "__recommend__"
private const val REFRESH_KEY = "__refresh__"
private const val RANK_KEY = "__rank__"
private const val SEARCH_SITE_KEY = "__search_site__"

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
    var homeFilters by remember { mutableStateOf<Map<String, List<TvboxLibraryService.FilterDef>>>(emptyMap()) }
    var filterValues by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var searchSiteQuery by remember { mutableStateOf<String?>(null) }
    var showSiteSearchDialog by remember { mutableStateOf(false) }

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
    var serverRank by remember { mutableStateOf<List<TvboxLibraryService.ServerLineRank>>(emptyList()) }
    var rankLoading by remember { mutableStateOf(false) }
    val isAdminRole = remember {
        val role = AppDataService.parseRoleFromCookies(AppDataService.getCookiesSync())
        role == "owner" || role == "admin"
    }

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

    /**
     * 切换线路/仓库时先进入「加载中」态，避免海报墙停在旧数据看起来像卡死。
     *
     * 注意：分类 chip 只在**换线路**时清空。切分类时清空会导致「点一个分类后整排分类消失」
     * （分类列表只能由 /home 返回，/category 不返回 class，所以清掉就再也回不来了）。
     */
    fun beginLoading(clearItems: Boolean, clearCategories: Boolean = false) {
        isLoading = true
        errorMessage = null
        if (clearItems) {
            items = emptyList()
        }
        if (clearCategories) {
            categories = emptyList()
        }
    }

    fun selectCategory(tid: String, nocache: Boolean = false, nextFilters: Map<String, String>? = null) {
        val site = selectedSite ?: return
        val changed = selectedTid != tid
        selectedTid = tid
        searchSiteQuery = null
        val activeExtend = nextFilters ?: if (changed) emptyMap() else filterValues
        if (nextFilters != null) {
            filterValues = nextFilters
        } else if (changed) {
            filterValues = emptyMap()
        }
        page = 1
        beginLoading(clearItems = changed)
        coroutineScope.launch {
            try {
                if (tid == RECOMMEND_KEY) {
                    val home = withContext(Dispatchers.IO) {
                        timed(site.key) { TvboxLibraryService.getHome(site.key, nocache = nocache) }
                    }
                    if (selectedSite?.key != site.key || selectedTid != tid) return@launch
                    categories = home.categories
                    homeFilters = home.filters
                    items = home.list
                    page = 1
                    pageCount = 1
                    isLoading = false
                    if (home.list.isEmpty() && home.categories.isNotEmpty()) {
                        selectCategory(home.categories.first().typeId, nocache = nocache)
                    }
                } else {
                    val res = withContext(Dispatchers.IO) {
                        timed(site.key) {
                            TvboxLibraryService.getCategory(
                                site.key,
                                tid,
                                1,
                                extend = activeExtend,
                                nocache = nocache,
                            )
                        }
                    }
                    if (selectedSite?.key != site.key || selectedTid != tid) return@launch
                    items = res.list
                    page = res.page
                    pageCount = res.pagecount
                    isLoading = false
                    // 分类 chip 只能从 /home 拿到；若此前没拿到（例如进程重建后直接恢复到某分类），
                    // 这里补一次 home，避免分类栏空着。
                    if (categories.isEmpty()) {
                        try {
                            val home = withContext(Dispatchers.IO) {
                                timed(site.key) { TvboxLibraryService.getHome(site.key) }
                            }
                            if (selectedSite?.key == site.key) {
                                categories = home.categories
                                homeFilters = home.filters
                            }
                        } catch (e: Exception) {
                            Log.w(TAG, "补拉分类失败: ${e.message}")
                        }
                    }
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

    fun selectSite(site: TvboxLibraryService.Site?, preferTid: String = RECOMMEND_KEY, nocache: Boolean = false) {
        selectedSite = site
        selectedTid = preferTid
        filterValues = emptyMap()
        searchSiteQuery = null
        page = 1
        pageCount = 1
        if (site == null) {
            beginLoading(clearItems = true, clearCategories = true)
            isLoading = false
            errorMessage = "该仓库暂无线路，请先在网页端展开仓库或导入片源"
            return
        }
        beginLoading(clearItems = true, clearCategories = true)
        Log.d(TAG, "selectSite key=${site.key} repo=${site.repoId} tid=$preferTid")
        coroutineScope.launch {
            try {
                val home = withContext(Dispatchers.IO) {
                    timed(site.key) { TvboxLibraryService.getHome(site.key, nocache = nocache) }
                }
                if (selectedSite?.key != site.key) return@launch
                categories = home.categories
                homeFilters = home.filters
                items = home.list
                isLoading = false
                val canRestore = preferTid != RECOMMEND_KEY && home.categories.any { it.typeId == preferTid }
                if (canRestore) {
                    selectCategory(preferTid, nocache = nocache)
                } else if (home.list.isEmpty() && home.categories.isNotEmpty()) {
                    // 首页没有推荐位时自动落到第一个分类
                    selectCategory(home.categories.first().typeId, nocache = nocache)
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

    fun searchCurrentSite(query: String) {
        val site = selectedSite ?: return
        val q = query.trim()
        if (q.isEmpty()) return
        searchSiteQuery = q
        isLoading = true
        errorMessage = null
        coroutineScope.launch {
            try {
                val found = withContext(Dispatchers.IO) {
                    timed(site.key) { TvboxLibraryService.search(site.key, q) }
                }
                if (selectedSite?.key != site.key) return@launch
                items = found
                page = 1
                pageCount = 1
                isLoading = false
                if (found.isEmpty()) {
                    errorMessage = "当前线路未搜到「$q」"
                }
            } catch (e: Exception) {
                if (selectedSite?.key == site.key) {
                    isLoading = false
                    errorMessage = e.message ?: "站内搜索失败"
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
                    val rawRepos = TvboxLibraryService.getRepos()
                    val rawSites = TvboxLibraryService.getSites(enabledOnly = true)
                    val lunaRes = runCatching { Repositories.sources().getSearchResources() }
                        .getOrDefault(emptyList())
                    val hasQuark = !AppDataService.isLocalModeSync() && TvboxLibraryService.hasQuarkPan()

                    val lunaSites = lunaRes
                        .filter {
                            it.api.isNotBlank() &&
                                !it.key.startsWith("tvbox:") &&
                                !it.key.startsWith(LUNA_REPO_ID)
                        }
                        .map { r ->
                            TvboxLibraryService.Site(
                                key = r.key,
                                name = r.name,
                                type = "cms",
                                repoId = LUNA_REPO_ID,
                                enabled = true,
                                searchable = true,
                            )
                        }

                    val mergedRepos = buildList {
                        if (lunaSites.isNotEmpty()) {
                            add(
                                TvboxLibraryService.Repo(
                                    id = LUNA_REPO_ID,
                                    name = "订阅线路",
                                    kind = "single",
                                    siteCount = lunaSites.size,
                                    enabled = true,
                                )
                            )
                        }
                        addAll(rawRepos)
                    }

                    val mergedSites = buildList {
                        if (hasQuark && rawSites.none { it.key == QUARK_SITE_KEY }) {
                            add(
                                TvboxLibraryService.Site(
                                    key = QUARK_SITE_KEY,
                                    name = "我的夸克网盘",
                                    type = "quark",
                                    repoId = rawRepos.firstOrNull()?.id ?: ALL_KEY,
                                    enabled = true,
                                    searchable = false,
                                )
                            )
                        }
                        addAll(lunaSites)
                        addAll(rawSites)
                    }
                    mergedRepos to mergedSites
                }
                repos = result.first
                allSites = result.second
                TvboxLibraryService.saveShelfCache(repos, allSites)
                val stillThere = selectedSite != null && filteredSites().any { it.key == selectedSite?.key }
                if (!stillThere) {
                    selectSite(filteredSites().firstOrNull(), nocache = forceRefresh)
                } else if (forceRefresh) {
                    selectSite(selectedSite, preferTid = selectedTid, nocache = true)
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
        if (searchSiteQuery != null || tid == RECOMMEND_KEY || isLoadingMore || page >= pageCount) return
        isLoadingMore = true
        coroutineScope.launch {
            try {
                val res = withContext(Dispatchers.IO) {
                    TvboxLibraryService.getCategory(site.key, tid, page + 1, extend = filterValues)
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

                val isLuna = allSites.any { it.key == playSiteKey && it.repoId == LUNA_REPO_ID }
                val src = SearchResult(
                    id = detail.vod.id.ifBlank { vodId },
                    title = detail.vod.name.ifBlank { title },
                    poster = TvboxLibraryService.resolvePicUrl(
                        detail.vod.pic.ifBlank { pic }
                    ),
                    episodes = detail.episodes.map { it.url },
                    episodesTitles = detail.episodes.map { it.name },
                    source = if (isLuna) playSiteKey else "tvbox:" + playSiteKey,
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

    val repoOptions = remember(repos, isRefreshing, selectedSite) {
        buildList {
            add(FilterOption(REFRESH_KEY, if (isRefreshing) "刷新中…" else "⟳ 刷新"))
            add(FilterOption(RANK_KEY, "📊 线路排行"))
            if (selectedSite != null) {
                add(FilterOption(SEARCH_SITE_KEY, "🔍 搜当前线路"))
            }
            add(FilterOption(ALL_KEY, "全部仓库"))
            repos.forEach { add(FilterOption(it.id, it.name)) }
        }
    }

    val subRepoOptions = remember(repos, rootRepoId) {
        val root = repos.firstOrNull { it.id == rootRepoId }
        val enabledChildren = root?.children?.filter { it.enabled && it.kind != "live" } ?: emptyList()
        if (root == null || !root.isMulti || enabledChildren.isEmpty()) {
            emptyList()
        } else {
            buildList {
                add(FilterOption(ALL_KEY, "全部子仓"))
                enabledChildren.forEach { add(FilterOption(it.id, it.name)) }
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
                                    if (!AppDataService.isLocalModeSync() && AppDataService.isLoggedInSync()) {
                                        rankLoading = true
                                        coroutineScope.launch {
                                            serverRank = withContext(Dispatchers.IO) {
                                                TvboxLibraryService.getServerLineRank()
                                            }
                                            rankLoading = false
                                        }
                                    }
                                } else if (key == SEARCH_SITE_KEY) {
                                    showSiteSearchDialog = true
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

                val activeFilters = if (selectedTid == RECOMMEND_KEY) emptyList() else homeFilters[selectedTid].orEmpty()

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

                activeFilters.forEach { fDef ->
                    val fOpts = remember(fDef) {
                        val list = fDef.values.map { FilterOption(it.v, it.n) }
                        if (list.any { it.key.isEmpty() }) list else listOf(FilterOption("", "全部")) + list
                    }
                    GridFilterRow(
                        label = fDef.name,
                        content = {
                            FilterSelector(
                                options = fOpts,
                                selectedKey = filterValues[fDef.key] ?: "",
                                onSelect = { picked ->
                                    val next = if (picked.isEmpty()) {
                                        filterValues - fDef.key
                                    } else {
                                        filterValues + (fDef.key to picked)
                                    }
                                    selectCategory(selectedTid, nextFilters = next)
                                },
                                modifier = Modifier.onPreviewKeyEvent { keyEvent ->
                                    if (keyEvent.type == KeyEventType.KeyDown &&
                                        keyEvent.key == Key.DirectionUp
                                    ) {
                                        categoryFocusRequester.requestFocus()
                                        true
                                    } else false
                                },
                            )
                        },
                    )
                }

                if (searchSiteQuery != null) {
                    androidx.compose.foundation.layout.Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        androidx.tv.material3.Text(
                            text = "站内搜索：「$searchSiteQuery」· ${items.size} 条结果",
                            color = Color(0xFF4CAF50),
                            fontSize = 12.sp,
                        )
                    }
                }
            }
        },
    )

    // 站内搜索弹框
    AnimatedSelectDialog(
        visible = showSiteSearchDialog,
        onDismiss = { showSiteSearchDialog = false },
        onClosed = { runCatching { focusRequester.requestFocus() } },
    ) { onClose ->
        var kw by remember { mutableStateOf(searchSiteQuery.orEmpty()) }
        val confirmFocus = remember { FocusRequester() }
        var fieldFocused by remember { mutableStateOf(false) }

        LaunchedEffect(Unit) {
            delay(100)
            runCatching { confirmFocus.requestFocus() }
        }
        DisposableEffect(Unit) {
            com.quortv.tv.RemoteTextSink.sink = { incoming -> kw += incoming }
            onDispose { com.quortv.tv.RemoteTextSink.sink = null }
        }

        Column(
            modifier = Modifier
                .width(460.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(Color(0xFF1A1A1A))
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            androidx.tv.material3.Text(
                text = "搜当前线路（${selectedSite?.name.orEmpty()}）",
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
                color = Color.White,
            )
            Spacer(Modifier.height(16.dp))
            BasicTextField(
                value = kw,
                onValueChange = { kw = it },
                modifier = Modifier
                    .fillMaxWidth()
                    .onFocusChanged { fieldFocused = it.isFocused }
                    .clip(RoundedCornerShape(12.dp))
                    .background(Color(0xFF2A2A2A))
                    .border(1.dp, if (fieldFocused) Color.White else Color(0xFF444444), RoundedCornerShape(12.dp))
                    .padding(horizontal = 16.dp, vertical = 14.dp),
                textStyle = TextStyle(color = Color.White, fontSize = 14.sp),
                cursorBrush = SolidColor(Color.White),
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { runCatching { confirmFocus.requestFocus() } }),
                decorationBox = { inner ->
                    Box {
                        if (kw.isEmpty()) {
                            androidx.tv.material3.Text("输入片名关键词", color = Color(0xFF888888), fontSize = 14.sp)
                        }
                        inner()
                    }
                },
            )
            Spacer(Modifier.height(20.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                DialogButton(text = "取消", onClick = onClose, modifier = Modifier.weight(1f))
                DialogButton(
                    text = "搜索",
                    isPrimary = true,
                    onClick = {
                        searchCurrentSite(kw)
                        onClose()
                    },
                    modifier = Modifier.weight(1f).focusRequester(confirmFocus),
                )
            }
        }
    }

    // 线路排行：服务端模式优先拉取服务端汇总统计（含熔断态 + 管理员点击重置）；离线/本地模式回退本机统计
    if (showRank) {
        val useServer = !AppDataService.isLocalModeSync() && serverRank.isNotEmpty()
        val rankedLocal = filteredSites()
            .map { it to TvboxLibraryService.healthOf(it.key) }
            .sortedByDescending { it.second.score }
            .take(12)
        val siteNameByKey = remember(allSites) { allSites.associate { it.key to it.name } }
        Dialog(onDismissRequest = { showRank = false }) {
            Column(
                modifier = Modifier
                    .width(660.dp)
                    .clip(RoundedCornerShape(18.dp))
                    .background(Color(0xFF161616))
                    .padding(24.dp),
            ) {
                androidx.tv.material3.Text(
                    text = if (useServer) "线路排行（服务端统计）" else "线路排行（本机统计）",
                    color = Color.White,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.Bold,
                )
                androidx.tv.material3.Text(
                    text = if (useServer && isAdminRole) {
                        "成功率 45% · 取址速度 25% · 使用偏好 20% · 新鲜度 10%（点击条目可重置熔断）"
                    } else {
                        "成功率 45% · 取址速度 25% · 使用偏好 20% · 新鲜度 10%"
                    },
                    color = Color(0xFF9E9E9E),
                    fontSize = 12.sp,
                )
                Spacer(Modifier.height(14.dp))
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 380.dp)
                        .verticalScroll(rememberScrollState()),
                ) {
                    if (rankLoading) {
                        androidx.tv.material3.Text(text = "加载排行中…", color = Color(0xFF9E9E9E), fontSize = 14.sp)
                    } else if (useServer) {
                        serverRank.take(15).forEachIndexed { i, entry ->
                            val attempts = entry.ok + entry.fail
                            val ratePct = if (attempts > 0) (entry.ok * 100 / attempts) else 0
                            val displayName = entry.name.ifBlank { siteNameByKey[entry.site] ?: entry.site }
                            val label = "${i + 1}. $displayName"
                            val statsText = "成功 $ratePct% · ${if (entry.avgMs > 0) "${entry.avgMs}ms" else "-"} · ${String.format("%.2f", entry.score)}"
                            var rowFocused by remember { mutableStateOf(false) }
                            Surface(
                                onClick = {
                                    if (isAdminRole) {
                                        coroutineScope.launch {
                                            val ok = withContext(Dispatchers.IO) {
                                                runCatching { TvboxLibraryService.resetLineCooldown(entry.site); true }
                                                    .getOrDefault(false)
                                            }
                                            if (ok) {
                                                MoonToast.show("已重置「$displayName」熔断/统计")
                                                serverRank = withContext(Dispatchers.IO) {
                                                    TvboxLibraryService.getServerLineRank()
                                                }
                                            } else {
                                                MoonToast.show("重置失败")
                                            }
                                        }
                                    }
                                },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .onFocusChanged { rowFocused = it.isFocused },
                                shape = ClickableSurfaceDefaults.shape(shape = RoundedCornerShape(8.dp)),
                                scale = ClickableSurfaceDefaults.scale(focusedScale = 1.01f),
                                colors = ClickableSurfaceDefaults.colors(
                                    containerColor = Color.Transparent,
                                    focusedContainerColor = Color.White.copy(alpha = 0.14f),
                                ),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    androidx.tv.material3.Text(
                                        text = label,
                                        color = if (rowFocused) Color.White else Color.White.copy(alpha = 0.92f),
                                        fontSize = 14.sp,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (entry.cooling) {
                                        androidx.tv.material3.Text(
                                            text = "熔断",
                                            color = Color.White,
                                            fontSize = 10.sp,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(4.dp))
                                                .background(Color(0xFFE74C3C))
                                                .padding(horizontal = 6.dp, vertical = 2.dp),
                                        )
                                    }
                                    androidx.tv.material3.Text(
                                        text = statsText,
                                        color = Color(0xFF9E9E9E),
                                        fontSize = 12.sp,
                                    )
                                }
                            }
                        }
                    } else if (rankedLocal.isEmpty()) {
                        androidx.tv.material3.Text(text = "暂无线路记录", color = Color(0xFF9E9E9E), fontSize = 14.sp)
                    } else {
                        rankedLocal.forEachIndexed { i, (site, h) ->
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                androidx.tv.material3.Text(
                                    text = "${i + 1}. ${site.name}",
                                    color = Color.White,
                                    fontSize = 14.sp,
                                    modifier = Modifier.weight(1f),
                                )
                                androidx.tv.material3.Text(
                                    text = "成功 ${(h.successRate * 100).toInt()}% · " +
                                        "${if (h.avgMs > 0) "${h.avgMs}ms" else "-"} · " +
                                        String.format("%.2f", h.score),
                                    color = Color(0xFF9E9E9E),
                                    fontSize = 12.sp,
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.height(16.dp))
                androidx.tv.material3.Text(
                    text = "按返回键关闭",
                    color = Color(0xFF6E6E6E),
                    fontSize = 12.sp,
                )
            }
        }
    }
}