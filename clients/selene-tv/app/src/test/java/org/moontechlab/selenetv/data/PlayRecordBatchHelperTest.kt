package org.moontechlab.selenetv.data

import com.quortv.tv.data.PlayRecordBatchHelper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayRecordBatchHelperTest {

    @Test
    fun recordKey_combinesSourceAndId() {
        assertEquals("ffzy+12345", PlayRecordBatchHelper.recordKey("ffzy", "12345"))
    }

    @Test
    fun toggleSelection_addsAndRemovesKey() {
        val s1 = PlayRecordBatchHelper.toggleSelection(emptySet(), "a+1")
        assertEquals(setOf("a+1"), s1)

        val s2 = PlayRecordBatchHelper.toggleSelection(s1, "b+2")
        assertEquals(setOf("a+1", "b+2"), s2)

        val s3 = PlayRecordBatchHelper.toggleSelection(s2, "a+1")
        assertEquals(setOf("b+2"), s3)
    }

    @Test
    fun toggleSelectAll_selectsAllWhenPartialOrEmpty_andClearsWhenAllSelected() {
        val all = listOf("a+1", "b+2", "c+3")

        val fromEmpty = PlayRecordBatchHelper.toggleSelectAll(emptySet(), all)
        assertEquals(all.toSet(), fromEmpty)

        val fromPartial = PlayRecordBatchHelper.toggleSelectAll(setOf("a+1"), all)
        assertEquals(all.toSet(), fromPartial)

        val fromAll = PlayRecordBatchHelper.toggleSelectAll(all.toSet(), all)
        assertEquals(emptySet<String>(), fromAll)
    }

    @Test
    fun pruneSelection_dropsKeysNoLongerInList() {
        val selected = setOf("a+1", "b+2", "stale+99")
        val valid = setOf("a+1", "c+3")
        assertEquals(setOf("a+1"), PlayRecordBatchHelper.pruneSelection(selected, valid))
    }

    @Test
    fun isAllSelected_returnsFalseWhenEmptyOrPartial_trueWhenAllPresent() {
        assertFalse(PlayRecordBatchHelper.isAllSelected(emptySet(), emptyList()))
        assertFalse(PlayRecordBatchHelper.isAllSelected(setOf("a+1"), listOf("a+1", "b+2")))
        assertTrue(PlayRecordBatchHelper.isAllSelected(setOf("a+1", "b+2"), listOf("a+1", "b+2")))
    }

    @Test
    fun shouldUseClearAll_matchesFullSelectionOnly() {
        val all = listOf("a+1", "b+2")
        assertFalse(PlayRecordBatchHelper.shouldUseClearAll(emptySet(), all))
        assertFalse(PlayRecordBatchHelper.shouldUseClearAll(setOf("a+1"), all))
        assertTrue(PlayRecordBatchHelper.shouldUseClearAll(setOf("a+1", "b+2"), all))
    }
}
