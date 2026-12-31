package com.dineflow.merchant.printing

import com.sun.net.httpserver.HttpServer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

class BridgeAgentClientAndEngineTest {
    @get:Rule val temp = TemporaryFolder()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val url = "http://127.0.0.1:" + server.address.port
    private val requests = CopyOnWriteArrayList<JSONObject>()
    private val events = CopyOnWriteArrayList<PrintEvent>()
    private val statusCodes = AtomicInteger(200)
    private val queues = PrinterQueueScheduler()
    private lateinit var ledger: PrintLedger
    private val client = BridgeAgentClient(url, token = "secret")
    private val paths = CopyOnWriteArrayList<String>()
    private val writes = AtomicInteger()
    private var printer = PrinterTransport { _, data, _, begin ->
        begin()
        assertEquals(LedgerState.Sending, PrintLedger(temp.root)["id"]?.state)
        assertArrayEquals("abc".toByteArray(), data)
        writes.incrementAndGet()
        data.size
    }
    @Volatile private var batch = JSONObject().put("jobs", JSONArray()).put("testTickets", JSONArray())
    private val ticket = JSONObject().put("jobId", "id").put("leaseToken", "lease").put("stationKey", "kitchen")
        .put("transport", "Tcp9100").put("printerHost", "localhost").put("printerPort", 9100)
        .put("payloadBase64", "YWJj")
        .put("payloadSha256", "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD")

    private fun engine() = BridgePollingEngine(client, ledger, queues, printer, onEvent = { events.add(it) })
    private fun statuses() = requests.mapNotNull { it.opt("status") as? String }

    @Before fun start() {
        ledger = PrintLedger(temp.root)
        batch.getJSONArray("jobs").put(ticket)
        server.createContext("/api/printing/bridge/agent/") { exchange ->
            exchange.use {
                val path = it.requestURI.path.substringAfter("agent/")
                paths.add(path)
                val body = JSONObject(it.requestBody.bufferedReader().readText())
                requests.add(body)
                val auth = it.requestHeaders.getFirst("Authorization")
                var code = 200
                val response = when (path) {
                    "pair" -> {
                        if (auth != null || body.getString("platform") != "android-capacitor") code = 400
                        JSONObject().put("deviceId", "device").put("deviceName", body.getString("name"))
                            .put("deviceToken", "secret").put("restaurantId", "rest").put("restaurantName", "Cafe")
                    }
                    "heartbeat" -> JSONObject().put("assignedStations", JSONArray())
                    "jobs/claim" -> batch
                    else -> {
                        if (body.optString("status") != "Sending") code = statusCodes.getAndSet(200)
                        JSONObject()
                    }
                }
                if (path != "pair" && auth != "Bearer secret") code = 401
                val bytes = response.toString().toByteArray()
                it.sendResponseHeaders(code, bytes.size.toLong())
                it.responseBody.write(bytes)
            }
        }
        server.start()
    }

    @After fun stop() {
        server.stop(0)
        queues.close()
    }

    @Test fun urlPolicyAndRedirects() {
        for (invalid in listOf("http://lan", "https://user:pass@lan", "https://host?q=1", "ftp://localhost", "http://localhost.example")) {
            assertThrows(IllegalArgumentException::class.java) { BridgeAgentClient(invalid) }
        }
        for (valid in listOf("https://lan", "http://localhost", "http://10.0.2.2", "http://[::1]")) BridgeAgentClient(valid)
        BridgeAgentClient("http://lan", true)
        server.createContext("/redirect/") {
            it.responseHeaders.add("Location", "$url/api/printing/bridge/agent/pair")
            it.sendResponseHeaders(307, -1)
            it.close()
        }
        assertEquals(307, assertThrows(BridgeHttpError::class.java) {
            BridgeAgentClient("$url/redirect").pair("code", "tablet")
        }.code)
        assertTrue(paths.isEmpty())
    }

    @Test fun pairHeartbeatClaimSendingCompletedAndReplayDeduplication() {
        val device = BridgeAgentClient(url).pair("DF-TEST", "tablet")
        val paired = BridgeAgentClient(device.serverUrl, token = device.deviceToken)
        val poller = BridgePollingEngine(paired, ledger, queues, printer, onEvent = { events.add(it) })
        assertEquals(PollResult(1, 0, 1), poller.poll(0))
        assertEquals(listOf("pair", "heartbeat", "jobs/claim", "jobs/id/status", "jobs/id/status"), paths)
        assertEquals(listOf("Sending", "Completed"), statuses())
        assertEquals("lease", requests[3].getString("leaseToken"))
        assertEquals(requests[3].getString("transportAttemptId"), requests[4].getString("transportAttemptId"))
        assertEquals(3, requests[4].getInt("bytesSent"))
        assertEquals(listOf("claimed", "sending", "completed"), events.map { it.type })
        assertEquals(LedgerState.Acked, ledger["id"]!!.state)
        poller.poll(0)
        assertEquals(1, writes.get())
    }

    @Test fun mismatchBeforeOpen() {
        ticket.put("payloadSha256", "invalid")
        printer = PrinterTransport { _, _, _, _ -> throw AssertionError("Opened printer") }
        assertEquals(1, engine().poll().failed)
        assertEquals(listOf("Failed"), statuses())
        assertEquals(0, requests.last().getInt("bytesSent"))
    }

    @Test fun preWriteFailure() {
        printer = PrinterTransport { _, _, _, _ -> error("refused") }
        assertEquals(1, engine().poll().failed)
        assertEquals(listOf("Failed"), statuses())
    }

    @Test fun postWriteFailureAndOnlyFreshManualLeaseAllowsRetry() {
        printer = PrinterTransport { _, _, _, begin ->
            begin()
            writes.incrementAndGet()
            throw PrintFailure(true, 1, Exception("reset"))
        }
        val poller = engine()
        assertEquals(1, poller.poll(0).unknown)
        assertEquals(listOf("Sending", "UnknownNeedsManualCheck"), statuses())
        assertEquals(1, requests.last().getInt("bytesSent"))
        poller.poll(0)
        assertEquals(1, writes.get())
        ticket.put("leaseToken", "staff-retry")
        poller.poll(0)
        assertEquals(2, writes.get())
    }

    @Test fun lateAckAfterRestart() {
        statusCodes.set(503)
        assertNotNull(engine().poll(0).lastError)
        ledger = PrintLedger(temp.root)
        assertEquals(LedgerState.BytesWritten, ledger["id"]!!.state)
        batch.put("jobs", JSONArray())
        engine().poll(0)
        assertEquals(listOf("Sending", "Completed", "Completed"), statuses())
        assertEquals(LedgerState.Acked, ledger["id"]!!.state)
        assertEquals(1, writes.get())
    }

    @Test fun staleSendingAndConsumedTest() {
        ledger.record(LedgerEntry("id", false, "lease", "attempt", LedgerState.Sending))
        ledger.record(LedgerEntry("test", true, null, "attempt", LedgerState.BytesWritten))
        batch.put("jobs", JSONArray())
        ledger = PrintLedger(temp.root)
        engine().poll()
        assertEquals(listOf("UnknownNeedsManualCheck", "Completed"), statuses())
        assertEquals(LedgerState.ReportedUnknown, ledger["id"]!!.state)
        assertEquals("tests/test/status", paths[1])
        assertEquals(0, writes.get())
    }

    @Test fun testTicketDoesNotSendJobStatusAndClosesOnConflict() {
        batch.put("jobs", JSONArray()).put("testTickets", JSONArray().put(ticket.put("testId", "id")))
        statusCodes.set(409)
        assertEquals(PollResult(0, 1, 1), engine().poll())
        assertEquals(listOf("Completed"), statuses())
        assertEquals("tests/id/status", paths.last())
        assertEquals("testCompleted", events.last().type)
        assertEquals(LedgerState.Closed, ledger["id"]!!.state)
    }
}
