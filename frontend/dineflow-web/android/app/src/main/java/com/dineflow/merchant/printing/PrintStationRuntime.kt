package com.dineflow.merchant.printing

import android.Manifest
import android.content.Context
import android.os.Build
import android.os.PowerManager
import com.dineflow.merchant.BuildConfig
import com.getcapacitor.JSObject
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class PrintStationRuntime private constructor(private val app: Context) {
    companion object {
        @Volatile private var instance: PrintStationRuntime? = null
        fun get(context: Context): PrintStationRuntime = instance ?: synchronized(this) {
            instance ?: PrintStationRuntime(context.applicationContext).also { instance = it }
        }
    }

    val store = DeviceCredentialStore(app)
    val bluetooth = BluetoothSppTransport(app)
    val usb = UsbEscPosTransport(app)
    val listeners = CopyOnWriteArraySet<(String, JSObject) -> Unit>()
    val workers = Executors.newCachedThreadPool()
    private val tcp = Tcp9100Transport()
    private val scheduler = PrinterQueueScheduler()
    private val ledger by lazy { PrintLedger(File(app.filesDir, "print-station")) }
    private var engine: BridgePollingEngine? = null
    private val transport = PrinterTransport { target, bytes, config, begin ->
        val printer = when (target.transport) {
            "Tcp9100" -> tcp
            "SerialBluetooth" -> bluetooth
            "Usb" -> usb
            else -> error("Unsupported transport")
        }
        printer.send(target, bytes, config, begin)
    }

    @Volatile var running = false
        private set
    @Volatile private var lastPoll: String? = null
    @Volatile private var lastBeat: String? = null
    @Volatile private var lastPrint: String? = null
    @Volatile private var lastError: String? = null
    @Volatile private var stations = JSONArray()

    fun permissions() = JSObject()
        .put("bluetoothConnect", Build.VERSION.SDK_INT < 31 || app.granted(Manifest.permission.BLUETOOTH_CONNECT))
        .put("bluetoothScan", Build.VERSION.SDK_INT < 31 || app.granted(Manifest.permission.BLUETOOTH_SCAN))
        .put("notifications", Build.VERSION.SDK_INT < 33 || app.granted(Manifest.permission.POST_NOTIFICATIONS))

    fun ignoring() = app.getSystemService(PowerManager::class.java)!!.isIgnoringBatteryOptimizations(app.packageName)

    fun status() = JSObject().put("platform", "android").put("apiLevel", Build.VERSION.SDK_INT)
        .put("paired", store.paired).put("deviceId", store.deviceId ?: JSONObject.NULL)
        .put("deviceName", store.deviceName ?: JSONObject.NULL).put("restaurantId", store.restaurantId ?: JSONObject.NULL)
        .put("restaurantName", store.restaurantName ?: JSONObject.NULL).put("serverUrl", store.serverUrl ?: JSONObject.NULL)
        .put("pollIntervalSeconds", store.pollSeconds).put("heartbeatIntervalSeconds", store.heartbeatSeconds)
        .put("allowInsecureHttp", store.allowHttp).put("cooldownMs", store.cooldownMs)
        .put("autoStartOnBoot", store.autoStartOnBoot).put("keepScreenAwake", store.keepScreenAwake)
        .put("serviceRunning", running).put("lastPollAt", lastPoll ?: JSONObject.NULL)
        .put("lastHeartbeatAt", lastBeat ?: JSONObject.NULL).put("lastPrintAt", lastPrint ?: JSONObject.NULL)
        .put("lastError", lastError ?: JSONObject.NULL).put("pendingQueueCount", scheduler.pendingCount())
        .put("permissions", permissions()).put("ignoringBatteryOptimizations", ignoring())
        .put("assignedStations", stations)

    private fun emit(name: String, data: JSObject) {
        for (listener in listeners) runCatching { listener(name, data) }
    }

    fun publish() = emit("serviceStatus", status())
    fun serviceChanged(started: Boolean) {
        running = started
        publish()
    }

    fun recordError(message: String) {
        lastError = message
        publish()
    }

    private fun printEvent(event: PrintEvent) {
        if (event.type in setOf("completed", "testCompleted")) lastPrint = Instant.now().toString()
        if (event.error != null) lastError = event.error
        emit("printEvent", JSObject().put("type", event.type).put("id", event.id)
            .put("stationKey", event.stationKey).put("error", event.error ?: JSONObject.NULL))
        publish()
    }

    private fun reset() {
        engine = null
        lastPoll = null
        lastBeat = null
        lastPrint = null
        lastError = null
        stations = JSONArray()
        publish()
    }

    @Synchronized fun pair(url: String, code: String, name: String, allowHttp: Boolean, cooldown: Int?, boot: Boolean?) {
        check(!running && engine?.busy() != true) { "Stop automatic printing and wait for queued jobs first" }
        require(BuildConfig.DEBUG || url.startsWith("https://")) { "HTTPS required in release builds" }
        val device = BridgeAgentClient(url, allowHttp).pair(code, name)
        store.save(device, cooldown, boot)
        reset()
    }

    @Synchronized fun unpair() {
        check(!running && engine?.busy() != true) { "Wait for queued print jobs to finish" }
        store.clear()
        reset()
    }

    @Synchronized fun poll(wait: Boolean): PollResult {
        if (!wait && !running) return PollResult()
        check(store.paired) { "Pair a Print Bridge first" }
        val current = engine ?: BridgePollingEngine(store.client(), ledger, scheduler, transport, { beat ->
            lastBeat = Instant.now().toString()
            store.intervals(beat)
            stations = beat.stations
            publish()
        }, ::printEvent, ::recordError).also { engine = it }
        val previous = lastError
        lastError = null
        val result = try {
            current.poll(store.cooldownMs, wait, previous)
        } catch (e: Exception) {
            PollResult(lastError = e.message ?: "Print Bridge poll failed")
        }
        lastPoll = Instant.now().toString()
        result.lastError?.let { lastError = it }
        publish()
        return result
    }

    fun manual(target: PrinterTarget, encoded: String, hash: String?, pacing: JSONObject): JSObject {
        val defaults = EscPosPacingConfig.defaults(target.transport)
        val config = EscPosPacingConfig(
            pacing.optInt("chunkSizeBytes", defaults.chunkSizeBytes), pacing.optInt("chunkDelayMs", defaults.chunkDelayMs),
            pacing.optInt("drainDelayMs", defaults.drainDelayMs), pacing.optInt("cooldownMs", store.cooldownMs),
            pacing.optInt("connectTimeoutMs", defaults.connectTimeoutMs), pacing.optInt("writeTimeoutMs", defaults.writeTimeoutMs)
        ).clamped()
        val id = UUID.randomUUID().toString()
        val bytes = verifiedBytes(encoded, hash)
        val started = System.nanoTime()
        val count = scheduler.submit(target.key, config.cooldownMs) {
            try {
                transport.send(target, bytes, config) { printEvent(PrintEvent("sending", id, "manual")) }
            } catch (e: Exception) {
                val type = if ((e as? PrintFailure)?.mayHaveWritten == true) "unknown" else "failed"
                printEvent(PrintEvent(type, id, "manual", e.message))
                throw e
            }
        }.get()
        printEvent(PrintEvent("completed", id, "manual"))
        return JSObject().put("bytesSent", count).put("durationMs", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started))
            .put("transport", target.transport).put("printerHost", target.host).put("printerPort", target.effectivePort)
            .put("transportAttemptId", id)
    }
}
