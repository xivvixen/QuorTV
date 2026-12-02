package com.quortv.tv.screen.player

import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Icon
import androidx.tv.material3.Text
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.quortv.tv.data.Repositories
import com.quortv.tv.model.LiveChannel
import com.quortv.tv.service.LiveService
import com.quortv.tv.service.MediaHttp
import com.quortv.tv.ui.MoonToast

private const val LIVE_AUTO_HIDE_MS = 5_000L
// 二次返回退出的确认窗口：首按弹 toast，窗口内再按才退出
private const val LIVE_BACK_EXIT_WINDOW_MS = 2_000L
// 实测可用源（如 CCTV-1 慢源）首帧可能要 ~12s，阈值留足余量避免对慢源误报无响应
private const val LIVE_STALL_TIMEOUT_MS = 18_000L
private val LiveGreen = Color(0xFF4CAF50)

@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
@Composable
fun LivePlayerScreen(launch: LiveLaunch, onExit: () -> Unit, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val controller: VideoPlayer = remember { PlayerFactory.create(context, launch.source.ua) }

    val focusManager = androidx.compose.ui.platform.LocalFocusManager.current
    val coroutineScope = androidx.compose.runtime.rememberCoroutineScope()
    var currentChannel by remember { mutableStateOf(launch.channel) }
    var controlsVisible by remember { mutableStateOf(true) }
    var panelOpen by remember { mutableStateOf(false) }
    var stalled by remember { mutableStateOf(false) }
    var interactionTick by remember { mutableIntStateOf(0) }
    var epgInfo by remember { mutableStateOf<LiveService.EpgInfo?>(null) }
    var isFavorited by remember { mutableStateOf(false) }
    var retryCount by remember { mutableIntStateOf(0) }
    var failoverCount by remember { mutableIntStateOf(0) }
    val triedUrls = remember { mutableSetOf(launch.channel.url) }
    // 频道网格（LazyHorizontalGrid）困焦：网格内向上 requestFocus 回标签栏恒失败，需清焦解困后
    // 从网格外回交焦点。详见 PlayerScreen 的同名处理（与点播选集/换源同一根因）。
    var routeContentUpToTab by remember { mutableStateOf(false) }

    val osdFocus = remember { FocusRequester() }
    val favFocus = remember { FocusRequester() }
    val panelTabFocus = remember { FocusRequester() }
    val isPlaying = controller.isPlaying

    val favSourceKey = "live_${launch.source.key}"
    val favIdKey = "live_${currentChannel.id}"

    fun wake() {
        controlsVisible = true
        interactionTick++
    }

    fun togglePlay() {
        if (!controller.isPlaying) {
            controller.seekToLiveEdge()
        }
        controller.togglePlay()
        wake()
    }

    fun openPanel() {
        controlsVisible = true
        panelOpen = true
    }

    fun pickChannel(channel: LiveChannel) {
        currentChannel = channel
        stalled = false
        retryCount = 0
        failoverCount = 0
        triedUrls.clear()
        triedUrls.add(channel.url)
        controller.load(channel.url, 0)
        panelOpen = false
        wake()
    }

    fun normLiveName(name: String): String =
        name.lowercase().replace(Regex("""[\s\-_()（）\[\]【】]"""), "").trim()

    fun tryRetryOrFailover(reason: String) {
        if (retryCount < 1) {
            retryCount++
            stalled = false
            controller.load(currentChannel.url, 0)
            MoonToast.show("$reason，正在重连当前频道…")
            return
        }
        if (failoverCount < 2) {
            val wantName = normLiveName(currentChannel.name)
            val alt = launch.groups.asSequence()
                .flatMap { it.channels.asSequence() }
                .firstOrNull { ch ->
                    ch.url !in triedUrls &&
                        normLiveName(ch.name) == wantName
                }
            if (alt != null) {
                failoverCount++
                retryCount = 0
                triedUrls.add(alt.url)
                currentChannel = alt
                stalled = false
                controller.load(alt.url, 0)
                MoonToast.show("信号异常，已切换备用线路")
                return
            }
        }
        if (reason.contains("无响应")) stalled = true
        controlsVisible = true
        panelOpen = true
    }

    fun toggleFavorite() {
        val ch = currentChannel
        val wasFav = isFavorited
        isFavorited = !wasFav
        coroutineScope.launch(Dispatchers.IO) {
            runCatching {
                if (wasFav) {
                    Repositories.userData().unfavorite(favSourceKey, favIdKey)
                } else {
                    Repositories.userData().addFavorite(
                        favSourceKey,
                        favIdKey,
                        mapOf(
                            "title" to ch.name,
                            "source_name" to launch.source.name,
                            "year" to "",
                            "cover" to ch.logo,
                            "total_episodes" to 1,
                            "save_time" to System.currentTimeMillis(),
                            "origin" to "live",
                        ),
                    )
                }
            }
        }
        MoonToast.show(if (wasFav) "已取消收藏「${ch.name}」" else "已收藏「${ch.name}」")
        wake()
    }

    LaunchedEffect(currentChannel.id, launch.source.key) {
        isFavorited = withContext(Dispatchers.IO) {
            runCatching {
                Repositories.userData().getFavorites().any {
                    it.source == favSourceKey && (it.id == favIdKey || it.title == currentChannel.name)
                }
            }.getOrDefault(false)
        }
        epgInfo = withContext(Dispatchers.IO) {
            runCatching { LiveService.getEpg(launch.source, currentChannel) }.getOrNull()
        }
    }

    LaunchedEffect(Unit) {
        controller.load(currentChannel.url, 0)
    }

    LaunchedEffect(Unit) {
        while (true) {
            controller.syncProgress()
            delay(500)
        }
    }

    LaunchedEffect(controller.error) {
        if (controller.error != null) {
            tryRetryOrFailover("播放异常")
        }
    }

    LaunchedEffect(controller.isBuffering, controller.isPlaying, currentChannel, retryCount) {
        stalled = false
        if (controller.isBuffering && !controller.isPlaying) {
            delay(LIVE_STALL_TIMEOUT_MS)
            if (controller.isBuffering && !controller.isPlaying && controller.error == null) {
                tryRetryOrFailover("频道无响应")
            }
        }
    }

    DisposableEffect(Unit) {
        onDispose { controller.release() }
    }

    // 播放/缓冲期间保持屏幕常亮，防止机器进入休眠/屏保；离开直播页后恢复系统息屏超时
    val keepScreenOnView = LocalView.current
    val keepScreenOn = controller.isPlaying || controller.isBuffering
    DisposableEffect(keepScreenOn) {
        keepScreenOnView.keepScreenOn = keepScreenOn
        onDispose { keepScreenOnView.keepScreenOn = false }
    }

    LaunchedEffect(controlsVisible, isPlaying, panelOpen, interactionTick) {
        if (controlsVisible && isPlaying && !panelOpen) {
            delay(LIVE_AUTO_HIDE_MS)
            controlsVisible = false
        }
    }

    LaunchedEffect(Unit) {
        repeat(8) {
            delay(70)
            try { osdFocus.requestFocus() } catch (_: Exception) {}
        }
    }

    // 面板每次收起（BACK / 选台 / 上滑等任意路径）后，确定性把焦点交回 OSD。
    // 单次同步 requestFocus 会被「面板焦点项被移除→焦点孤立→下层 LiveTab 的 focusRestorer 抢焦」
    // 盖过，故连续重试数帧，确保焦点留在覆盖层而非穿透到下层直播 Tab。
    LaunchedEffect(panelOpen) {
        if (panelOpen) return@LaunchedEffect
        repeat(6) {
            try { osdFocus.requestFocus() } catch (_: Exception) {}
            delay(40)
        }
    }

    // 频道网格按「上」回标签栏：清焦已让焦点离开 Lazy 容器，期间抑制 OSD「收面板」；
    // 从容器外把焦点重试交回标签栏，落定后解除抑制。
    LaunchedEffect(routeContentUpToTab) {
        if (!routeContentUpToTab) return@LaunchedEffect
        var landed = false
        repeat(5) {
            delay(16)
            if (!landed && runCatching { panelTabFocus.requestFocus() }.getOrDefault(false)) landed = true
        }
        routeContentUpToTab = false
    }

    // BACK 优先级（互斥）：① 面板开 → 收面板；② 控制条可见 → 仅隐藏控制条；
    // ③ 控制条已隐藏 → 二次确认退出（首按弹 toast，窗口内再按才退出）。
    var backExitArmed by remember { mutableStateOf(false) }
    LaunchedEffect(backExitArmed) {
        if (backExitArmed) {
            delay(LIVE_BACK_EXIT_WINDOW_MS)
            backExitArmed = false
        }
    }
    BackHandler(enabled = panelOpen) { panelOpen = false }
    BackHandler(enabled = !panelOpen && controlsVisible) { controlsVisible = false }
    BackHandler(enabled = !panelOpen && !controlsVisible) {
        if (backExitArmed) onExit() else backExitArmed = true
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(Color.Black)
            .focusGroup()
            // 焦点陷阱：禁止任何方向把焦点带出播放页覆盖层、穿透到下层直播 Tab
            .focusProperties { exit = { FocusRequester.Cancel } },
    ) {
        controller.VideoSurface(Modifier.fillMaxSize())

        val dim by animateFloatAsState(if (panelOpen) 0.5f else 0f, tween(280), label = "live_dim")
        if (dim > 0f) {
            Box(modifier = Modifier.fillMaxSize().background(Color.Black.copy(alpha = dim)))
        }

        if (controller.isBuffering) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    // 比详情页全屏加载更轻的径向压暗：播放画面在后，短暂缓冲不喧宾夺主
                    .background(
                        Brush.radialGradient(
                            colors = listOf(
                                Color.Black.copy(alpha = 0.25f),
                                Color.Black.copy(alpha = 0.50f),
                            ),
                        ),
                    ),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    com.quortv.tv.ui.MoonSpinner(size = 104.dp)
                    Text(
                        text = "正在缓冲",
                        color = Color.White.copy(alpha = 0.45f),
                        fontSize = 12.sp,
                        letterSpacing = 6.sp,
                    )
                }
            }
        }

        if (controller.error != null) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = 40.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(Color(0xCC000000))
                    .padding(horizontal = 20.dp, vertical = 12.dp),
            ) {
                Text(
                    text = "频道播放失败，请选择其他频道",
                    color = Color.White,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.W600,
                )
            }
        }

        if (stalled && controller.error == null) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = 40.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(Color(0xCC000000))
                    .padding(horizontal = 20.dp, vertical = 12.dp),
            ) {
                Text(
                    text = "频道无响应，请尝试其他频道",
                    color = Color.White,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.W600,
                )
            }
        }

        val ctrlAlpha by animateFloatAsState(
            targetValue = if (controlsVisible) 1f else 0f,
            animationSpec = tween(if (controlsVisible) 220 else 280),
            label = "live_ctrl_alpha",
        )
        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .fillMaxWidth()
                .animateContentSize(animationSpec = tween(280)),
        ) {
            val epgSummary = remember(epgInfo) {
                val cur = epgInfo?.current?.let { "正在播出：${it.title}" }
                val nxt = epgInfo?.next?.let { "即将播出：${it.title}" }
                listOfNotNull(cur, nxt).joinToString("  ·  ").ifEmpty { null }
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .graphicsLayer { alpha = ctrlAlpha }
                    .background(
                        Brush.verticalGradient(
                            0f to Color.Transparent,
                            0.5f to Color(0x99000000),
                            1f to Color(0xCC000000),
                        ),
                    )
                    .padding(start = 56.dp, end = 56.dp, top = 80.dp, bottom = if (panelOpen) 2.dp else 18.dp),
            ) {
                Column {
                    LiveOsd(
                        channelName = currentChannel.name,
                        epgSummary = epgSummary,
                        isFavorited = isFavorited,
                        controlsVisible = controlsVisible,
                        focusRequester = osdFocus,
                        favFocus = favFocus,
                        // 频道网格「上」回标签栏的中转期间，OSD 可能短暂获焦——此时不收面板。
                        onFocused = { if (!routeContentUpToTab) panelOpen = false },
                        onWake = { wake() },
                        onToggle = { togglePlay() },
                        onToggleFavorite = { toggleFavorite() },
                        onOpenPanel = { openPanel() },
                    )
                    if (!panelOpen) {
                        Spacer(modifier = Modifier.height(6.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = Icons.Default.KeyboardArrowDown,
                                contentDescription = null,
                                tint = Color.White.copy(alpha = 0.35f),
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(modifier = Modifier.width(4.dp))
                            Text(text = "频道列表", color = Color.White.copy(alpha = 0.35f), fontSize = 11.sp)
                        }
                    }
                }
            }

            if (panelOpen) {
                LiveChannelPanel(
                    groups = launch.groups,
                    currentChannelId = currentChannel.id,
                    userAgent = MediaHttp.resolveLiveUa(launch.source.ua),
                    onPickChannel = ::pickChannel,
                    osdFocus = osdFocus,
                    activeTabFocus = panelTabFocus,
                    epgSummary = epgSummary,
                    onContentExitUp = {
                        // 顺序要紧：先置抑制标志再清焦（clearFocus 同步把焦点丢给 OSD 并触发 onFocused）
                        routeContentUpToTab = true
                        focusManager.clearFocus(force = true)
                    },
                )
            }
        }

        // 二次返回退出提示（自绘，不用系统 Toast）
        BackExitHint(
            visible = backExitArmed,
            modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 130.dp),
        )
    }
}

@Composable
private fun LiveOsd(
    channelName: String,
    epgSummary: String?,
    isFavorited: Boolean,
    controlsVisible: Boolean,
    focusRequester: FocusRequester,
    favFocus: FocusRequester,
    onFocused: () -> Unit,
    onWake: () -> Unit,
    onToggle: () -> Unit,
    onToggleFavorite: () -> Unit,
    onOpenPanel: () -> Unit,
) {
    var favFocused by remember { mutableStateOf(false) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(64.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .focusRequester(focusRequester)
                .onFocusChanged { if (it.isFocused) onFocused() }
                .focusProperties {
                    up = FocusRequester.Cancel
                    right = favFocus
                }
                .onKeyEvent { e ->
                    if (e.type != KeyEventType.KeyDown) return@onKeyEvent false
                    // 返回键一律交给 BackHandler 处理：不在此唤醒控制条，否则会与「隐藏/退出」逻辑打架
                    if (e.key == Key.Back) return@onKeyEvent false
                    if (!controlsVisible) {
                        if (e.key == Key.DirectionCenter || e.key == Key.Enter || e.key == Key.NumPadEnter) {
                            onToggle()
                        } else {
                            onWake()
                        }
                        return@onKeyEvent true
                    }
                    when (e.key) {
                        Key.DirectionCenter, Key.Enter, Key.NumPadEnter -> {
                            onToggle()
                            true
                        }
                        Key.DirectionDown -> {
                            onOpenPanel()
                            true
                        }
                        else -> {
                            onWake()
                            false
                        }
                    }
                }
                .focusable(),
        ) {
            Text(
                text = channelName,
                color = Color.White,
                fontSize = 30.sp,
                fontWeight = FontWeight.W700,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (!epgSummary.isNullOrBlank()) {
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = epgSummary,
                    color = Color.White.copy(alpha = 0.65f),
                    fontSize = 13.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Spacer(modifier = Modifier.width(16.dp))
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .focusRequester(favFocus)
                    .onFocusChanged {
                        favFocused = it.isFocused
                        if (it.isFocused) onWake()
                    }
                    .focusProperties { left = focusRequester }
                    .onKeyEvent { e ->
                        if (e.type == KeyEventType.KeyDown) {
                            when (e.key) {
                                Key.DirectionCenter, Key.Enter, Key.NumPadEnter -> {
                                    onToggleFavorite()
                                    true
                                }
                                Key.DirectionDown -> {
                                    onOpenPanel()
                                    true
                                }
                                else -> false
                            }
                        } else false
                    }
                    .focusable()
                    .clip(RoundedCornerShape(999.dp))
                    .background(if (favFocused) Color.White else Color.White.copy(alpha = 0.12f))
                    .padding(horizontal = 12.dp, vertical = 7.dp),
            ) {
                Icon(
                    imageVector = if (isFavorited) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                    contentDescription = "收藏",
                    tint = if (isFavorited) Color(0xFFE74C3C) else if (favFocused) Color(0xFF0A0A0A) else Color.White,
                    modifier = Modifier.size(16.dp),
                )
                Text(
                    text = if (isFavorited) "已收藏" else "收藏",
                    color = if (favFocused) Color(0xFF0A0A0A) else Color.White,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.W600,
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(Color.White.copy(alpha = 0.10f))
                    .padding(horizontal = 13.dp, vertical = 7.dp),
            ) {
                Box(modifier = Modifier.size(8.dp).clip(CircleShape).background(LiveGreen))
                Text(text = "LIVE", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.W800)
            }
        }
    }
}
