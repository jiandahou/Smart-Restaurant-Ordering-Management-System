package com.dineflow.merchant.printing

import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

class BridgePollingEngine(
    private val client: BridgeAgentClient,
    private val ledger: PrintLedger,
    private val scheduler: PrinterQueueScheduler,
    private val transport: PrinterTransport,
    private val onHeartbeat: (Heartbeat) -> Unit = {},
    private val onEvent: (PrintEvent) -> Unit = {},
    private val onError: (String) -> Unit = {}
) {
    private val active = mutableMapOf<String, CompletableFuture<Outcome>>()
    private var nextHeartbeat: Long? = null
    private data class Outcome(val status: String, val error: String? = null)

    @Synchronized fun busy() = active.values.any { !it.isDone }

    // Only polling is serialized. The foreground loop never waits for a slow printer.
    @Synchronized fun poll(cooldownMs: Int = 5000, wait: Boolean = true, lastError: String? = null): PollResult {
        active.entries.removeAll { it.value.isDone }
        for (entry in ledger.pending()) {
            if (entry.id !in active) settle(entry)
        }
        if (wait || nextHeartbeat?.let { System.nanoTime() >= it } != false) {
            val beat = client.heartbeat(lastError)
            nextHeartbeat = System.nanoTime() + TimeUnit.SECONDS.toNanos(beat.heartbeatSeconds.toLong())
            onHeartbeat(beat)
        }

        val budget = scheduler.claimBudget(cooldownMs)
        if (budget == 0) return PollResult()
        val tickets = client.claimJobs(budget)
        val work = tickets.mapNotNull { ticket ->
            if (ticket.id in active) return@mapNotNull null
            onEvent(PrintEvent("claimed", ticket.id, ticket.stationKey))
            val task = scheduler.submit(ticket.target.key, cooldownMs) {
                try {
                    dispatch(ticket, cooldownMs)
                } catch (e: Exception) {
                    // The printer outcome and server acknowledgement are independent.
                    val message = e.message ?: "Print Bridge status unavailable"
                    onError(message)
                    val status = when (ledger[ticket.id]?.state) {
                        LedgerState.BytesWritten -> "Completed"
                        LedgerState.Sending -> "UnknownNeedsManualCheck"
                        else -> "Failed"
                    }
                    Outcome(status, message)
                }
            }
            active[ticket.id] = task
            task
        }
        val results = if (wait) work.map { it.get() } else emptyList()
        return PollResult(tickets.count { !it.test }, tickets.count { it.test },
            results.count { it.status == "Completed" }, results.count { it.status == "Failed" },
            results.count { it.status == "UnknownNeedsManualCheck" }, results.firstNotNullOfOrNull { it.error })
    }

    private fun settle(entry: LedgerEntry): Outcome {
        val status = when (entry.state) {
            LedgerState.Sending, LedgerState.ReportedUnknown -> "UnknownNeedsManualCheck"
            LedgerState.Failed, LedgerState.ReportedFailed -> "Failed"
            else -> "Completed"
        }
        val error = entry.error ?: if (status == "UnknownNeedsManualCheck") "Interrupted during send. Check printer." else null
        var finalState = when (status) {
            "UnknownNeedsManualCheck" -> LedgerState.ReportedUnknown
            "Failed" -> LedgerState.ReportedFailed
            else -> LedgerState.Acked
        }
        try {
            if (entry.test) client.reportTestStatus(entry.id, status, error)
            else client.reportJobStatus(entry, status, error)
        } catch (e: BridgeHttpError) {
            if (e.code != 404 && e.code != 409) throw e
            if (status == "Completed") finalState = LedgerState.Closed
        }
        ledger.record(entry.copy(state = finalState))
        return Outcome(status, error)
    }

    private fun dispatch(ticket: BridgeTicket, cooldownMs: Int): Outcome {
        val previous = ledger[ticket.id]
        if (previous != null) {
            when (previous.state) {
                LedgerState.BytesWritten, LedgerState.Acked, LedgerState.Closed ->
                    return settle(previous.copy(leaseToken = ticket.leaseToken))
                LedgerState.ReportedUnknown, LedgerState.ReportedFailed -> {
                    // A fresh lease after staff resolution (or a pre-write failure) permits retry.
                    if (previous.leaseToken == ticket.leaseToken) return settle(previous)
                }
                else -> return settle(previous)
            }
        }
        val entry = LedgerEntry(ticket.id, ticket.test, ticket.leaseToken, UUID.randomUUID().toString(),
            LedgerState.Sending, stationKey = ticket.stationKey)
        fun event(type: String, error: String? = null) =
            onEvent(PrintEvent(type, ticket.id, ticket.stationKey, error))

        var sending = false
        var reporting = false
        val sent = try {
            val bytes = verifiedBytes(ticket.payloadBase64, ticket.payloadSha256)
            transport.send(ticket.target, bytes, EscPosPacingConfig.defaults(ticket.target.transport).copy(cooldownMs = cooldownMs)) {
                reporting = true
                if (!ticket.test) client.reportJobStatus(entry, "Sending")
                ledger.record(entry)
                sending = true
                reporting = false
                event("sending")
            }
        } catch (e: Exception) {
            // A rejected or lost Sending response must never authorize a write.
            if (reporting) throw e
            val failure = e as? PrintFailure
            val unknown = sending || failure?.mayHaveWritten == true || (failure?.bytesSent ?: 0) > 0
            val failed = entry.copy(state = if (unknown) LedgerState.Sending else LedgerState.Failed,
                bytesSent = failure?.bytesSent ?: 0, error = e.message ?: "Printer failure")
            ledger.record(failed)
            event(if (ticket.test) "testFailed" else if (unknown) "unknown" else "failed", failed.error)
            return settle(failed)
        }
        val written = entry.copy(state = LedgerState.BytesWritten, bytesSent = sent)
        ledger.record(written)
        event(if (ticket.test) "testCompleted" else "completed")
        return settle(written)
    }
}
