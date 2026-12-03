package com.quortv.tv.data

/**
 * 「继续观看」批量选择与删除的状态辅助工具。
 * 保持纯 Kotlin 无 Android 依赖，便于 JVM 单元测试直接覆盖边界行为。
 */
object PlayRecordBatchHelper {
    fun recordKey(source: String, id: String): String = "$source+$id"

    fun toggleSelection(selected: Set<String>, key: String): Set<String> =
        if (key in selected) selected - key else selected + key

    fun isAllSelected(selected: Set<String>, allKeys: List<String>): Boolean =
        allKeys.isNotEmpty() && allKeys.all { it in selected }

    fun toggleSelectAll(selected: Set<String>, allKeys: List<String>): Set<String> =
        if (isAllSelected(selected, allKeys)) emptySet() else allKeys.toSet()

    fun pruneSelection(selected: Set<String>, validKeys: Set<String>): Set<String> =
        selected.intersect(validKeys)

    fun shouldUseClearAll(selected: Set<String>, allKeys: List<String>): Boolean =
        isAllSelected(selected, allKeys)
}
