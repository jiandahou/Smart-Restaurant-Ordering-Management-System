package com.dineflow.merchant.printing

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class PrintLedgerTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun durableReplacementAndStaleTemp() {
        val dir = temp.newFolder()
        val entry = LedgerEntry("id", false, "lease", "attempt", LedgerState.Sending)
        PrintLedger(dir).record(entry)
        File(dir, "ledger.json.tmp").writeText("partial")
        assertEquals(listOf(entry), PrintLedger(dir).pending())
        val written = entry.copy(state = LedgerState.BytesWritten, bytesSent = 20)
        PrintLedger(dir).record(written)
        assertEquals(listOf(written), PrintLedger(dir).pending())
        assertFalse(File(dir, "ledger.json.tmp").exists())
        PrintLedger(dir).record(written.copy(state = LedgerState.Acked))
        assertTrue(PrintLedger(dir).pending().isEmpty())
        assertEquals(20, PrintLedger(dir)["id"]!!.bytesSent)
    }

    @Test fun corruptLedgerDoesNotSilentlyAuthorizeReprint() {
        val dir = temp.newFolder()
        File(dir, "ledger.json").writeText("[truncated")
        assertThrows(org.json.JSONException::class.java) { PrintLedger(dir) }
    }
}
