package org.moontechlab.selenetv.screen.detail

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import org.moontechlab.selenetv.ui.DialogButton

/**
 * 离线缓存选集弹窗（多选）。与 [EpisodePickerDialog] 同为独立 Dialog 窗口，保证 D-pad 焦点不逃到背后详情页。
 *
 * 交互：确定键切换勾选；底部「全选 / 清空 / 开始缓存 / 取消」。
 * [alreadyCached] 中的集数默认不勾选，并在 chip 上标注「已缓存」，避免重复下载。
 */
@Composable
fun CachePickerDialog(
    visible: Boolean,
    title: String,
    episodeCount: Int,
    episodesTitles: List<String>?,
    alreadyCached: Set<Int>,
    onConfirm: (Set<Int>) -> Unit,
    onDismiss: () -> Unit,
) {
    if (!visible) return

    // 每次打开按当前条目重建选择集：默认勾选第一集（未缓存时）
    var selected by remember(title, episodeCount, visible) {
        mutableStateOf(
            if (episodeCount > 0 && 0 !in alreadyCached) setOf(0) else emptySet<Int>()
        )
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        val firstFocus = remember { FocusRequester() }
        LaunchedEffect(Unit) {
            repeat(12) {
                kotlinx.coroutines.delay(30)
                try { firstFocus.requestFocus(); return@LaunchedEffect } catch (_: Exception) {}
            }
        }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.7f)),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .widthIn(max = 960.dp)
                    .background(Color(0xFF1A1A1A).copy(alpha = 0.96f), RoundedCornerShape(16.dp))
                    .padding(32.dp),
            ) {
                Text(
                    text = "离线缓存 · " + title,
                    color = Color.White,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.W700,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = "确定键勾选/取消，可多选；已缓存的集数不会重复下载。",
                    color = Color(0xFF9E9E9E),
                    fontSize = 13.sp,
                )
                Spacer(Modifier.height(16.dp))

                LazyVerticalGrid(
                    columns = GridCells.Fixed(8),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                    contentPadding = PaddingValues(top = 4.dp, bottom = 4.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 360.dp),
                ) {
                    itemsIndexed(List(episodeCount) { it }) { index, _ ->
                        val label = episodesTitles?.getOrNull(index)?.takeIf { it.isNotEmpty() }
                            ?: ("第 " + (index + 1) + " 集")
                        CacheChip(
                            label = if (index in alreadyCached) label + "（已缓存）" else label,
                            selected = index in selected,
                            cached = index in alreadyCached,
                            onClick = {
                                selected = if (index in selected) selected - index else selected + index
                            },
                            modifier = if (index == 0) Modifier.focusRequester(firstFocus) else Modifier,
                        )
                    }
                }

                Spacer(Modifier.height(18.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    DialogButton(
                        text = "全选",
                        onClick = {
                            selected = (0 until episodeCount).filter { it !in alreadyCached }.toSet()
                        },
                    )
                    DialogButton(text = "清空", onClick = { selected = emptySet() })
                    Spacer(Modifier.weight(1f))
                    DialogButton(
                        text = if (selected.isEmpty()) "开始缓存" else "开始缓存（" + selected.size + " 集）",
                        isPrimary = true,
                        onClick = {
                            if (selected.isNotEmpty()) {
                                onConfirm(selected)
                                onDismiss()
                            }
                        },
                    )
                    DialogButton(text = "取消", onClick = onDismiss)
                }
            }
        }
    }
}

@Composable
private fun CacheChip(
    label: String,
    selected: Boolean,
    cached: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (focused) 1.05f else 1f,
        animationSpec = spring(dampingRatio = 0.6f, stiffness = 400f),
        label = "cache_chip_scale",
    )
    val bg = when {
        focused -> Color.White
        selected -> Color(0xFF4CAF50)
        cached -> Color(0x22FFFFFF)
        else -> Color.White.copy(alpha = 0.08f)
    }
    val fg = when {
        focused -> Color(0xFF0A0A0A)
        selected -> Color.Black
        cached -> Color(0xFF9E9E9E)
        else -> Color.White
    }
    Surface(
        onClick = onClick,
        modifier = modifier
            .onFocusChanged { focused = it.isFocused }
            .graphicsLayer { scaleX = scale; scaleY = scale },
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
        shape = ClickableSurfaceDefaults.shape(shape = RoundedCornerShape(8.dp)),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = bg,
            focusedContainerColor = Color.White,
        ),
    ) {
        Box(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                color = fg,
                fontSize = 13.sp,
                fontWeight = if (selected || focused) FontWeight.W600 else FontWeight.W400,
                maxLines = 1,
            )
        }
    }
}
