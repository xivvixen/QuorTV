package com.quortv.tv.screen.tab

import android.util.Log
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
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
import com.quortv.tv.model.DoubanMovie
import com.quortv.tv.model.VideoInfo
import com.quortv.tv.model.toVideoInfo
import com.quortv.tv.service.ApiService
import com.quortv.tv.ui.FilterOption
import com.quortv.tv.ui.FilterSelector
import com.quortv.tv.ui.VideoCardSource
import com.quortv.tv.ui.grid.GridFilterRow
import com.quortv.tv.ui.grid.MediaGridScaffold
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val TAG = "CustomTab"
private const val PAGE_SIZE = 25

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun CustomTab(
    categories: List<ApiService.CustomCategory>,
    focusRequester: FocusRequester = remember { FocusRequester() },
    scrollState: ScrollState = rememberScrollState(),
    onVideoSelected: (VideoInfo) -> Unit = {},
) {
    val coroutineScope = rememberCoroutineScope()
    var selectedIdx by remember(categories) { mutableIntStateOf(0) }
    var items by remember { mutableStateOf<List<DoubanMovie>>(emptyList()) }
    var page by remember { mutableIntStateOf(0) }
    var hasMore by remember { mutableStateOf(true) }
    var isLoading by remember { mutableStateOf(true) }
    var isLoadingMore by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }

    val contentFocusRequester = remember { FocusRequester() }
    val screenWidthDp = LocalConfiguration.current.screenWidthDp.toFloat()
    val gridLayout = remember(screenWidthDp) { calculateGridLayout(screenWidthDp) }

    fun loadInitial() {
        val cat = categories.getOrNull(selectedIdx)
        if (cat == null) {
            items = emptyList()
            isLoading = false
            errorMessage = "暂无自定义分类"
            return
        }
        coroutineScope.launch {
            isLoading = true
            errorMessage = null
            page = 0
            hasMore = true
            val res = withContext(Dispatchers.IO) {
                runCatching { ApiService.getDoubanList(cat.type, cat.query, PAGE_SIZE, 0) }
            }
            res.fold(
                onSuccess = { list ->
                    items = list
                    hasMore = list.size >= PAGE_SIZE
                    isLoading = false
                },
                onFailure = { e ->
                    Log.e(TAG, "加载自定义分类失败: ${e.message}")
                    errorMessage = e.message ?: "加载失败"
                    isLoading = false
                },
            )
        }
    }

    fun loadMore() {
        val cat = categories.getOrNull(selectedIdx) ?: return
        if (isLoading || isLoadingMore || !hasMore) return
        isLoadingMore = true
        val nextPage = page + 1
        coroutineScope.launch {
            val res = withContext(Dispatchers.IO) {
                runCatching {
                    ApiService.getDoubanList(cat.type, cat.query, PAGE_SIZE, nextPage * PAGE_SIZE)
                }
            }
            res.onSuccess { list ->
                page = nextPage
                items = items + list
                hasMore = list.size >= PAGE_SIZE
            }
            isLoadingMore = false
        }
    }

    LaunchedEffect(categories, selectedIdx) {
        loadInitial()
    }

    val options = remember(categories) {
        categories.mapIndexed { idx, c -> FilterOption(idx.toString(), c.name) }
    }

    MediaGridScaffold(
        items = items,
        isLoading = isLoading,
        errorMessage = errorMessage,
        scrollState = scrollState,
        horizontalPadding = gridLayout.horizontalPadding,
        cardGap = gridLayout.cardGap,
        contentFocusRequester = contentFocusRequester,
        resetKey = selectedIdx to categories.size,
        itemToVideoInfo = { it.toVideoInfo() },
        itemToSource = { VideoCardSource.DOUBAN },
        onItemClick = { onVideoSelected(it.toVideoInfo()) },
        onRetry = { loadInitial() },
        onLoadMore = { loadMore() },
        onContentNavigateUp = { runCatching { focusRequester.requestFocus() } },
        filterSection = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 11.dp, bottom = 18.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                GridFilterRow(
                    label = "分类",
                    content = {
                        FilterSelector(
                            options = options,
                            selectedKey = selectedIdx.toString(),
                            onSelect = { key ->
                                val idx = key.toIntOrNull() ?: 0
                                if (idx != selectedIdx) selectedIdx = idx
                            },
                            focusRequester = focusRequester,
                            modifier = Modifier.onPreviewKeyEvent { ev ->
                                if (ev.type == KeyEventType.KeyDown && ev.key == Key.DirectionDown) {
                                    runCatching { contentFocusRequester.requestFocus() }
                                    true
                                } else false
                            },
                        )
                    },
                )
            }
        },
    )
}
