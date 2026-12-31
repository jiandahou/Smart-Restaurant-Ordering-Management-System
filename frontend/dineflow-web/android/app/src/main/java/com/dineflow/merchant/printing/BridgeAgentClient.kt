package com.dineflow.merchant.printing

import org.json.JSONObject
import org.json.JSONException
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

class BridgeHttpError(val code: Int) : IOException("Print Bridge HTTP $code")

class BridgeAgentClient(serverUrl: String, private val allowInsecureHttp: Boolean = false,
                        private val token: String? = null) {
    private val server = serverUrl.trim().trimEnd('/')

    init {
        val uri = URI(server)
        val loopback = uri.host?.lowercase() in setOf("localhost", "127.0.0.1", "[::1]", "::1", "10.0.2.2")
        require(uri.host != null && uri.userInfo == null && uri.query == null && uri.fragment == null &&
            (uri.scheme == "https" || uri.scheme == "http" && (loopback || allowInsecureHttp))) {
            "Use an HTTPS Print Bridge server URL"
        }
    }

    private fun post(path: String, body: JSONObject): JSONObject {
        val http = URL("$server/api/printing/bridge/agent/$path").openConnection() as HttpURLConnection
        try {
            http.instanceFollowRedirects = false
            http.connectTimeout = 15000
            http.readTimeout = 15000
            http.requestMethod = "POST"
            http.doOutput = true
            http.useCaches = false
            http.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            if (path != "pair") http.setRequestProperty("Authorization", "Bearer " + requireNotNull(token))
            val bytes = body.toString().toByteArray()
            http.setFixedLengthStreamingMode(bytes.size)
            http.outputStream.use { it.write(bytes) }
            val code = http.responseCode
            if (code !in 200..299) throw BridgeHttpError(code)
            return http.inputStream.bufferedReader().use { JSONObject(it.readText()) }
        } catch (_: JSONException) {
            // Never put a raw response (especially a pairing response) into events or exceptions.
            throw IOException("Invalid Print Bridge response")
        } finally {
            http.disconnect()
        }
    }

    fun pair(code: String, name: String): BridgeDevice {
        val json = post("pair", JSONObject().put("pairingCode", code).put("name", name)
            .put("platform", "android-capacitor").put("agentVersion", "1.0"))
        try {
            return BridgeDevice(server, json.getString("deviceId"), json.getString("deviceName"),
                json.getString("restaurantId"), json.getString("restaurantName"), json.getString("deviceToken"),
                json.interval("pollIntervalSeconds", 3), json.interval("heartbeatIntervalSeconds", 15), allowInsecureHttp)
        } catch (_: JSONException) {
            throw IOException("Invalid pairing response")
        }
    }

    fun heartbeat(lastError: String? = null): Heartbeat {
        val json = post("heartbeat", JSONObject().put("agentVersion", "1.0").put("lastError", lastError))
        val summaries = org.json.JSONArray()
        for (station in json.getJSONArray("assignedStations").objects()) {
            summaries.put(JSONObject(station, arrayOf("stationKey", "name", "stationRole", "transport",
                "printerHost", "printerPort", "autoPrintEnabled", "paperWidthMm")))
        }
        return Heartbeat(json.interval("pollIntervalSeconds", 3), json.interval("heartbeatIntervalSeconds", 15), summaries)
    }

    fun claimJobs(maxJobs: Int): List<BridgeTicket> {
        val json = post("jobs/claim", JSONObject().put("maxJobs", maxJobs))
        fun tickets(key: String, test: Boolean) = json.getJSONArray(key).objects().map {
            BridgeTicket(it.getString(if (test) "testId" else "jobId"), test, it.getString("stationKey"),
                if (test) null else it.getString("leaseToken"),
                PrinterTarget(it.getString("transport"), it.getString("printerHost"), it.optInt("printerPort", 0)),
                it.getString("payloadBase64"), it.getString("payloadSha256"))
        }
        return tickets("jobs", false) + tickets("testTickets", true)
    }

    fun reportJobStatus(entry: LedgerEntry, status: String, error: String? = null) {
        post("jobs/" + entry.id + "/status", JSONObject().put("leaseToken", entry.leaseToken)
            .put("transportAttemptId", entry.attemptId).put("status", status)
            .put("bytesSent", entry.bytesSent).put("error", error))
    }

    fun reportTestStatus(id: String, status: String, error: String? = null) {
        post("tests/$id/status", JSONObject().put("status", status).put("error", error))
    }
}
