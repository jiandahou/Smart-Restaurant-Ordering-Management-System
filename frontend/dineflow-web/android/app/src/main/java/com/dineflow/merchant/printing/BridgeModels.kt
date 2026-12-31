package com.dineflow.merchant.printing

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Base64

class BridgeDevice(
    val serverUrl: String, val deviceId: String, val deviceName: String,
    val restaurantId: String, val restaurantName: String, val deviceToken: String,
    val pollIntervalSeconds: Int, val heartbeatIntervalSeconds: Int, val allowInsecureHttp: Boolean
)

data class Heartbeat(val pollSeconds: Int, val heartbeatSeconds: Int, val stations: JSONArray)

data class BridgeTicket(
    val id: String, val test: Boolean, val stationKey: String, val leaseToken: String?,
    val target: PrinterTarget, val payloadBase64: String, val payloadSha256: String
)

data class PrintEvent(val type: String, val id: String, val stationKey: String, val error: String? = null)
data class PollResult(
    val claimedJobs: Int = 0, val claimedTests: Int = 0, val completed: Int = 0,
    val failed: Int = 0, val unknown: Int = 0, val lastError: String? = null
)

internal fun verifiedBytes(encoded: String, hash: String?): ByteArray {
    val bytes = Base64.getDecoder().decode(encoded)
    require(bytes.isNotEmpty()) { "Empty print ticket" }
    if (hash != null) {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        val hex = digest.joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }
        require(hex.equals(hash, ignoreCase = true)) { "Payload SHA-256 mismatch" }
    }
    return bytes
}

internal fun JSONArray.objects() = List(length()) { getJSONObject(it) }
internal fun JSONObject.interval(key: String, default: Int) = optInt(key, default).coerceIn(1, 3600)
