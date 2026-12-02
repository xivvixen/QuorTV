package com.quortv.tv.screen.tab

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.quortv.tv.util.getImageUrlSync
import kotlinx.coroutines.delay
import com.quortv.tv.data.cache.CacheEntry
import com.quortv.tv.service.OfflineCacheManager
import com.quortv.tv.service.OfflineCacheSettings
import com.quortv.tv.ui.AnimatedSelectDialog
import com.quortv.tv.ui.DialogButton

private val RowBg = Color(0x14FFFFFF)
private val RowBgFocused = Color(0xFF1E1E1E)
private val AccentGreen = Color(0xFF4CAF50)
private val AccentOrange = Color(0xFFF39C12)
private val TextDim = Color(0xFF9E9E9E)

/**
 * 离线下载 Tab：列表 + 进度 + 暂停/继续/删除/播放，另带缓存策略设置。
 *
 * 数据源为 [OfflineCacheManager]（单例，Application 启动时 init），本页只做展示与转发，
 * 不持有下载状态，切 Tab 不中断任务。
 */
@Composable
fun DownloadsTab(
    focusRequester: FocusRequester = remember { FocusRequester() },
    scrollState: ScrollState = rememberScrollState(),
    onPlay: (CacheEntry) -> Unit = {},
) {
    val entries by OfflineCacheManager.entries.collectAsState()
    val speeds by OfflineCacheManager.speeds.collectAsState()

    var actionTarget by remember { mutableStateOf<CacheEntry?>(null) }
    var selectedGroupKey by remember { mutableStateOf<String?>(null) }
    var viewMode by remember { mutableStateOf(OfflineCacheSettings.viewMode()) }
    var showSettings by remember { mutableStateOf(false) }
    var showClearConfirm by remember { mutableStateOf(false) }
    var totalBytes by remember { mutableStateOf(0L) }
    var settingsTick by remember { mutableIntStateOf(0) }

    LaunchedEffect(entries.size, settingsTick) {
        totalBytes = OfflineCacheManager.totalBytesOnDisk()
    }

    val sorted = remember(entries) { entries.sortedByDescending { it.createdAt } }
    val groupedSeries = remember(sorted) {
        val map = linkedMapOf<String, MutableList<CacheEntry>>()
        sorted.forEach { entry ->
            val key = if (entry.vodId.isNotBlank()) "${entry.source}+${entry.vodId}" else entry.title
            map.getOrPut(key) { mutableListOf() }.add(entry)
        }
        map.entries.map { (k, list) ->
            k to list.sortedBy { it.episodeIndex }
        }
    }
    val doneCount = sorted.count { it.status == CacheEntry.STATUS_COMPLETED }
    val activeCount = sorted.count { it.isActive }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(scrollState)
            .padding(start = 48.dp, end = 48.dp, top = 96.dp, bottom = 32.dp),
    ) {
        Text(
            text = "离线下载",
            fontSize = 30.sp,
            fontWeight = FontWeight.Bold,
            color = Color.White,
        )
        Spacer(Modifier.height(6.dp))
        Text(
            text = "共 " + sorted.size + " 项 · 已完成 " + doneCount + " · 进行中 " + activeCount +
                " · 占用 " + formatSize(totalBytes) + " · 设备可用 " + OfflineCacheManager.deviceFreeMb() + " MB",
            fontSize = 14.sp,
            color = TextDim,
        )

        Spacer(Modifier.height(18.dp))

        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            ActionPill("全部继续", Modifier.focusRequester(focusRequester)) {
                OfflineCacheManager.resumeAll()
            }
            ActionPill("全部暂停", Modifier) { OfflineCacheManager.pauseAll() }
            ActionPill(if (viewMode == "poster") "列表视图" else "海报墙", Modifier) {
                val next = if (viewMode == "poster") "list" else "poster"
                viewMode = next
                OfflineCacheSettings.setViewMode(next)
            }
            ActionPill("缓存设置", Modifier) { showSettings = true }
            ActionPill("清空全部", Modifier) {
                if (sorted.isNotEmpty()) showClearConfirm = true
            }
        }

        Spacer(Modifier.height(22.dp))

        if (sorted.isEmpty()) {
            Text(
                text = "还没有离线内容。到详情页选择「离线缓存」并勾选集数即可加入下载。",
                fontSize = 15.sp,
                color = TextDim,
                modifier = Modifier.padding(vertical = 24.dp),
            )
        } else if (viewMode == "poster") {
            val posterRows = remember(groupedSeries) { groupedSeries.chunked(5) }
            Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
                posterRows.forEach { rowGroups ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        rowGroups.forEach { (groupKey, groupEntries) ->
                            val rep = groupEntries.first()
                            val completed = groupEntries.count { it.status == CacheEntry.STATUS_COMPLETED }
                            val groupBytes = groupEntries.sumOf { it.downloadedBytes }
                            DownloadSeriesPosterCard(
                                title = rep.title,
                                poster = rep.poster,
                                completedCount = completed,
                                totalCount = groupEntries.size,
                                sizeLabel = formatSize(groupBytes),
                                onClick = { selectedGroupKey = groupKey },
                                modifier = Modifier.weight(1f),
                            )
                        }
                        if (rowGroups.size < 5) {
                            repeat(5 - rowGroups.size) {
                                Spacer(Modifier.weight(1f))
                            }
                        }
                    }
                }
            }
        } else {
            sorted.forEach { entry ->
                key(entry.id) {
                    DownloadRow(
                        entry = entry,
                        speedBytes = speeds[entry.id] ?: 0L,
                        onClick = { actionTarget = entry },
                    )
                    Spacer(Modifier.height(10.dp))
                }
            }
        }

        Spacer(Modifier.height(40.dp))
    }

    // —— 剧集详情弹窗（海报墙点入） ——
    val activeGroupEntries = remember(selectedGroupKey, groupedSeries) {
        groupedSeries.firstOrNull { it.first == selectedGroupKey }?.second.orEmpty()
    }
    AnimatedSelectDialog(
        visible = selectedGroupKey != null && activeGroupEntries.isNotEmpty(),
        onDismiss = { selectedGroupKey = null },
    ) { close ->
        val firstEpFocus = remember(selectedGroupKey) { FocusRequester() }
        LaunchedEffect(selectedGroupKey) {
            delay(100)
            runCatching { firstEpFocus.requestFocus() }
        }
        val rep = activeGroupEntries.firstOrNull()
        Column(
            modifier = Modifier
                .width(560.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(Color(0xFF1A1A1A))
                .padding(22.dp),
        ) {
            Text(
                text = rep?.title.orEmpty(),
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold,
                color = Color.White,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(4.dp))
            Text(
                text = "已缓存 ${activeGroupEntries.count { it.status == CacheEntry.STATUS_COMPLETED }}/${activeGroupEntries.size} 集 · " +
                    formatSize(activeGroupEntries.sumOf { it.downloadedBytes }),
                fontSize = 12.sp,
                color = TextDim,
            )
            Spacer(Modifier.height(14.dp))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 360.dp)
                    .verticalScroll(rememberScrollState()),
            ) {
                activeGroupEntries.forEachIndexed { idx, ep ->
                    Box(modifier = if (idx == 0) Modifier.focusRequester(firstEpFocus) else Modifier) {
                        DownloadRow(
                            entry = ep,
                            speedBytes = speeds[ep.id] ?: 0L,
                            onClick = { actionTarget = ep },
                        )
                    }
                    Spacer(Modifier.height(8.dp))
                }
            }
            Spacer(Modifier.height(12.dp))
            DialogButton(text = "关闭", onClick = close, modifier = Modifier.fillMaxWidth())
        }
    }

    // —— 单项操作弹框 ——
    AnimatedSelectDialog(
        visible = actionTarget != null,
        onDismiss = { actionTarget = null },
    ) { close ->
        val target = actionTarget
        if (target != null) {
            val firstFocus = remember(target.id) { FocusRequester() }
            LaunchedEffect(target.id) {
                delay(120)
                runCatching { firstFocus.requestFocus() }
            }
            Column(
                modifier = Modifier
                    .width(380.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(Color(0xFF1A1A1A))
                    .padding(20.dp),
            ) {
                Text(
                    text = target.title,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(4.dp))
                Text(text = target.episodeTitle, fontSize = 13.sp, color = TextDim)
                Spacer(Modifier.height(14.dp))

                if (target.status == CacheEntry.STATUS_COMPLETED) {
                    DialogButton(
                        text = "播放",
                        isPrimary = true,
                        onClick = {
                            close()
                            onPlay(target)
                        },
                        modifier = Modifier.fillMaxWidth().focusRequester(firstFocus),
                    )
                    Spacer(Modifier.height(8.dp))
                }
                when (target.status) {
                    CacheEntry.STATUS_CACHING, CacheEntry.STATUS_QUEUED -> DialogButton(
                        text = "暂停",
                        onClick = { OfflineCacheManager.pause(target.id); close() },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    CacheEntry.STATUS_PAUSED, CacheEntry.STATUS_FAILED -> DialogButton(
                        text = if (target.status == CacheEntry.STATUS_FAILED) "重试" else "继续",
                        onClick = { OfflineCacheManager.resume(target.id); close() },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    else -> Unit
                }
                Spacer(Modifier.height(8.dp))
                DialogButton(
                    text = "删除",
                    isDestructive = true,
                    onClick = { OfflineCacheManager.delete(target.id); close() },
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(8.dp))
                DialogButton(
                    text = "取消",
                    onClick = close,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }

    // —— 清空确认 ——
    AnimatedSelectDialog(
        visible = showClearConfirm,
        onDismiss = { showClearConfirm = false },
    ) { close ->
        Column(
            modifier = Modifier
                .width(400.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(Color(0xFF1A1A1A))
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(text = "清空离线缓存", fontSize = 18.sp, fontWeight = FontWeight.Bold, color = Color.White)
            Spacer(Modifier.height(12.dp))
            Text(
                text = "将删除全部已缓存视频与下载记录，不可恢复。",
                fontSize = 14.sp,
                color = TextDim,
            )
            Spacer(Modifier.height(20.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                DialogButton(text = "取消", onClick = close, modifier = Modifier.weight(1f))
                DialogButton(
                    text = "清空",
                    isDestructive = true,
                    onClick = {
                        OfflineCacheManager.clearAll()
                        close()
                    },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }

    // —— 缓存设置 ——
    AnimatedSelectDialog(
        visible = showSettings,
        onDismiss = { showSettings = false },
    ) { close ->
        var concurrency by remember { mutableIntStateOf(OfflineCacheSettings.concurrency()) }
        var days by remember { mutableIntStateOf(OfflineCacheSettings.autoCleanDays()) }
        var maxMb by remember { mutableIntStateOf(OfflineCacheSettings.maxTotalMb()) }
        Column(
            modifier = Modifier
                .width(460.dp)
                .clip(RoundedCornerShape(16.dp))
                .background(Color(0xFF1A1A1A))
                .padding(22.dp),
        ) {
            Text(text = "缓存设置", fontSize = 18.sp, fontWeight = FontWeight.Bold, color = Color.White)
            Spacer(Modifier.height(14.dp))
            ChoiceRow(
                label = "同时下载",
                value = concurrency.toString() + " 个",
                options = listOf(1, 2, 3, 4).map { it.toString() + " 个" to it },
            ) {
                concurrency = it
                OfflineCacheSettings.setConcurrency(it)
                settingsTick++
            }
            ChoiceRow(
                label = "保留天数",
                value = days.toString() + " 天",
                options = listOf(7, 14, 30, 90).map { it.toString() + " 天" to it },
            ) {
                days = it
                OfflineCacheSettings.setAutoCleanDays(it)
                settingsTick++
            }
            ChoiceRow(
                label = "总量上限",
                value = (maxMb / 1024).toString() + " GB",
                options = listOf(2048, 4096, 8192, 16384).map { (it / 1024).toString() + " GB" to it },
            ) {
                maxMb = it
                OfflineCacheSettings.setMaxTotalMb(it)
                settingsTick++
            }
            var preloadNext by remember {
                mutableIntStateOf(if (OfflineCacheSettings.preloadNextEnabled()) 1 else 0)
            }
            ChoiceRow(
                label = "播放时预缓存下一集",
                value = if (preloadNext == 1) "开启" else "关闭",
                options = listOf("开启" to 1, "关闭" to 0),
            ) {
                preloadNext = it
                OfflineCacheSettings.setPreloadNextEnabled(it == 1)
                settingsTick++
            }
            Spacer(Modifier.height(12.dp))
            DialogButton(text = "关闭", onClick = close, modifier = Modifier.fillMaxWidth())
        }
    }
}

// ==================== 子组件 ====================

@Composable
private fun DownloadSeriesPosterCard(
    title: String,
    poster: String,
    completedCount: Int,
    totalCount: Int,
    sizeLabel: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var focused by remember { mutableStateOf(false) }
    Surface(
        onClick = onClick,
        modifier = modifier.onFocusChanged { focused = it.isFocused },
        shape = ClickableSurfaceDefaults.shape(shape = RoundedCornerShape(12.dp)),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1.04f),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = if (focused) Color.White else RowBg,
            focusedContainerColor = Color.White,
        ),
    ) {
        Column(modifier = Modifier.fillMaxWidth().padding(8.dp)) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(2f / 3f)
                    .clip(RoundedCornerShape(8.dp))
                    .background(Color(0xFF222222)),
            ) {
                if (poster.isNotBlank()) {
                    AsyncImage(
                        model = ImageRequest.Builder(context)
                            .data(getImageUrlSync(poster))
                            .crossfade(true)
                            .build(),
                        contentDescription = title,
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop,
                    )
                }
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(6.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color(0xCC000000))
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                ) {
                    Text(
                        text = "$completedCount/$totalCount 集",
                        color = if (completedCount == totalCount) AccentGreen else Color.White,
                        fontSize = 10.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
            Spacer(Modifier.height(8.dp))
            Text(
                text = title,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (focused) Color(0xFF0A0A0A) else Color.White,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = sizeLabel,
                fontSize = 11.sp,
                color = if (focused) Color(0xFF444444) else TextDim,
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun ActionPill(text: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    Surface(
        onClick = onClick,
        modifier = modifier.onFocusChanged { focused = it.isFocused },
        shape = ClickableSurfaceDefaults.shape(shape = RoundedCornerShape(10.dp)),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1.04f),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = if (focused) Color.White else RowBg,
            focusedContainerColor = Color.White,
        ),
    ) {
        Box(
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 10.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = text,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                color = if (focused) Color(0xFF0A0A0A) else Color.White,
            )
        }
    }
}

@Composable
private fun DownloadRow(
    entry: CacheEntry,
    speedBytes: Long,
    onClick: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    Surface(
        onClick = onClick,
        modifier = Modifier
            .fillMaxWidth()
            .onFocusChanged { focused = it.isFocused },
        shape = ClickableSurfaceDefaults.shape(shape = RoundedCornerShape(12.dp)),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1.01f),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = if (focused) RowBgFocused else RowBg,
            focusedContainerColor = RowBgFocused,
        ),
    ) {
        Column(modifier = Modifier.padding(horizontal = 18.dp, vertical = 14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = entry.title,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Color.White,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                Spacer(Modifier.width(10.dp))
                Text(
                    text = (if (entry.auto) "预缓存 · " else "") + entry.episodeTitle,
                    fontSize = 13.sp,
                    color = TextDim,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(10.dp))
                Text(
                    text = statusText(entry, speedBytes),
                    fontSize = 13.sp,
                    color = statusColor(entry),
                )
            }
            Spacer(Modifier.height(10.dp))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(4.dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(Color(0x33FFFFFF)),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(progressOf(entry).coerceIn(0f, 1f))
                        .fillMaxHeight()
                        .background(statusColor(entry)),
                )
            }
            Spacer(Modifier.height(8.dp))
            Text(
                text = sizeText(entry) + " · " + entry.sourceName,
                fontSize = 12.sp,
                color = TextDim,
            )
        }
    }
}

@Composable
private fun ChoiceRow(
    label: String,
    value: String,
    options: List<Pair<String, Int>>,
    onPick: (Int) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val current = options.firstOrNull { it.first == value }?.second
    Column {
        ActionPill(
            text = label + "：" + value,
            modifier = Modifier.fillMaxWidth(),
            onClick = { open = true },
        )
        Spacer(Modifier.height(6.dp))
        if (open) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                options.forEach { (text, v) ->
                    DialogButton(
                        text = text,
                        isPrimary = v == current,
                        onClick = {
                            onPick(v)
                            open = false
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            Spacer(Modifier.height(8.dp))
        }
    }
}

// ==================== 纯函数 ====================

private fun progressOf(entry: CacheEntry): Float {
    if (entry.totalBytes > 0L) return entry.downloadedBytes.toFloat() / entry.totalBytes
    if (entry.totalSegments > 0) return entry.doneSegments.toFloat() / entry.totalSegments
    return if (entry.status == CacheEntry.STATUS_COMPLETED) 1f else 0f
}

private fun statusText(entry: CacheEntry, speed: Long): String = when (entry.status) {
    CacheEntry.STATUS_COMPLETED -> "已完成"
    CacheEntry.STATUS_CACHING -> "下载中 " + speedLabel(speed)
    CacheEntry.STATUS_QUEUED -> "排队中"
    CacheEntry.STATUS_PAUSED -> "已暂停"
    CacheEntry.STATUS_FAILED -> "失败：" + entry.error.take(24)
    else -> entry.status
}

private fun statusColor(entry: CacheEntry): Color = when (entry.status) {
    CacheEntry.STATUS_COMPLETED -> AccentGreen
    CacheEntry.STATUS_FAILED -> Color(0xFFE74C3C)
    CacheEntry.STATUS_PAUSED -> AccentOrange
    else -> Color(0xFF00AAEE)
}

private fun speedLabel(bytesPerSec: Long): String =
    if (bytesPerSec <= 0L) "-" else formatSize(bytesPerSec) + "/s"

private fun sizeText(entry: CacheEntry): String {
    val got = formatSize(entry.downloadedBytes)
    val total = if (entry.totalBytes > 0L) formatSize(entry.totalBytes) else ""
    return if (total.isEmpty()) got else got + " / " + total
}

private fun formatSize(bytes: Long): String {
    if (bytes <= 0L) return "0 B"
    val kb = bytes / 1024.0
    if (kb < 1024) return String.format("%.0f KB", kb)
    val mb = kb / 1024.0
    if (mb < 1024) return String.format("%.1f MB", mb)
    return String.format("%.2f GB", mb / 1024.0)
}
