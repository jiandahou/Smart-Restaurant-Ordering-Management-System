package com.dineflow.merchant.printing

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption

enum class LedgerState { Sending, BytesWritten, Acked, Closed, ReportedUnknown, ReportedFailed, Failed }

data class LedgerEntry(
    val id: String, val test: Boolean, val leaseToken: String?, val attemptId: String,
    val state: LedgerState, val bytesSent: Int = 0, val stationKey: String = "", val error: String? = null
) {
    fun json() = JSONObject().put("id", id).put("test", test).put("leaseToken", leaseToken)
        .put("attemptId", attemptId).put("state", state.name).put("bytesSent", bytesSent)
        .put("stationKey", stationKey).put("error", error)
}

class PrintLedger(private val directory: File) {
    private val file = File(directory, "ledger.json")
    private val entries = linkedMapOf<String, LedgerEntry>()

    init {
        if (file.exists()) for (row in JSONArray(file.readText()).objects()) {
            val entry = LedgerEntry(row.getString("id"), row.getBoolean("test"), row.opt("leaseToken") as? String,
                row.getString("attemptId"), LedgerState.valueOf(row.getString("state")), row.getInt("bytesSent"),
                row.getString("stationKey"), row.opt("error") as? String)
            entries[entry.id] = entry
        }
    }

    @Synchronized operator fun get(id: String) = entries[id]

    @Synchronized fun pending() = entries.values.filter {
        it.state == LedgerState.Sending || it.state == LedgerState.BytesWritten || it.state == LedgerState.Failed
    }

    @Synchronized fun record(entry: LedgerEntry) {
        directory.mkdirs()
        val tmp = File(directory, "ledger.json.tmp")
        val json = JSONArray()
        entries.values.forEach { if (it.id != entry.id) json.put(it.json()) }
        json.put(entry.json())
        tmp.outputStream().use { stream ->
            stream.write(json.toString().toByteArray())
            stream.fd.sync()
        }
        Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        entries[entry.id] = entry
    }
}
