package com.dineflow.merchant.printing

import android.Manifest
import android.content.Intent
import android.os.Build
import android.provider.Settings
import com.dineflow.merchant.MainActivity
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit

@CapacitorPlugin(name = "DineFlowPrinter", permissions = [
    Permission(alias = "bluetooth", strings = [Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN]),
    Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
    Permission(alias = "lan", strings = [Manifest.permission.ACCESS_LOCAL_NETWORK])
])
class DineFlowPrinterPlugin : Plugin() {
    private val runtime by lazy { PrintStationRuntime.get(context) }
    private val listener: (String, JSObject) -> Unit = { name, data -> notifyListeners(name, data) }

    override fun load() { runtime.listeners.add(listener) }
    override fun handleOnDestroy() { runtime.listeners.remove(listener) }

    private fun PluginCall.required(key: String) =
        requireNotNull(getString(key)?.trim()?.takeIf { it.isNotEmpty() }) { "Missing $key" }

    private fun async(call: PluginCall, action: () -> JSObject) {
        runtime.workers.execute {
            try {
                call.resolve(action())
            } catch (e: Exception) {
                val cause = if (e is ExecutionException) e.cause ?: e else e
                val message = cause.message ?: "Printer operation failed"
                runtime.recordError(message)
                if (cause is PrintFailure && cause.mayHaveWritten) {
                    call.reject("Check the printer before retrying: $message", "UnknownNeedsManualCheck")
                } else call.reject(message)
            }
        }
    }

    @PluginMethod fun getStatus(call: PluginCall) = call.resolve(runtime.status())

    @PluginMethod fun pairBridge(call: PluginCall) = async(call) {
        runtime.pair(call.required("serverUrl"), call.required("pairingCode"), call.required("deviceName"),
            call.getBoolean("allowInsecureHttp") == true, call.getInt("cooldownMs"), call.getBoolean("autoStartOnBoot"))
        runtime.status()
    }

    private fun applyScreenPreference() {
        activity.runOnUiThread { (activity as? MainActivity)?.applyScreenPreference() }
    }

    @PluginMethod fun unpairBridge(call: PluginCall) = async(call) {
        changeService(false)
        runtime.unpair()
        applyScreenPreference()
        runtime.status()
    }

    @PluginMethod fun updateServiceConfig(call: PluginCall) = async(call) {
        runtime.store.update(call.getInt("cooldownMs"), call.getBoolean("autoStartOnBoot"), call.getBoolean("keepScreenAwake"))
        applyScreenPreference()
        runtime.publish()
        runtime.status()
    }

    // Resolve with actual lifecycle state, including when Android delays service creation.
    private fun changeService(start: Boolean): JSObject {
        val intent = Intent(context, DineFlowPrintService::class.java)
        val changed = CountDownLatch(1)
        val observer: (String, JSObject) -> Unit = { name, _ ->
            if (name == "serviceStatus" && runtime.running == start) changed.countDown()
        }
        runtime.listeners.add(observer)
        try {
            if (start) {
                check(runtime.store.paired) { "Pair a Print Bridge first" }
                context.startForegroundService(intent)
            } else context.stopService(intent)
            check(runtime.running == start || changed.await(10, TimeUnit.SECONDS)) { "Print service did not change state" }
            return runtime.status()
        } finally {
            runtime.listeners.remove(observer)
        }
    }

    @PluginMethod fun startService(call: PluginCall) = async(call) { changeService(true) }
    @PluginMethod fun stopService(call: PluginCall) = async(call) { changeService(false) }

    @PluginMethod fun runOnce(call: PluginCall) = async(call) {
        val result = runtime.poll(wait = true)
        JSObject().put("claimedJobs", result.claimedJobs).put("claimedTests", result.claimedTests)
            .put("completed", result.completed).put("failed", result.failed).put("unknown", result.unknown)
            .put("lastError", result.lastError ?: JSONObject.NULL)
    }

    @PluginMethod override fun requestPermissions(call: PluginCall) {
        val aliases = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= 31) aliases.add("bluetooth")
        if (Build.VERSION.SDK_INT >= 33) aliases.add("notifications")
        if (Build.VERSION.SDK_INT >= 37) aliases.add("lan")
        if (aliases.isEmpty()) permissionsResult(call)
        else activity.runOnUiThread { requestPermissionForAliases(aliases.toTypedArray(), call, "permissionsResult") }
    }

    @PermissionCallback private fun permissionsResult(call: PluginCall) = call.resolve(runtime.permissions())

    @PluginMethod fun listBluetoothPrinters(call: PluginCall) = async(call) {
        JSObject().put("printers", runtime.bluetooth.printers())
    }

    @PluginMethod fun listUsbPrinters(call: PluginCall) = async(call) {
        JSObject().put("printers", runtime.usb.printers())
    }

    @PluginMethod fun requestUsbPermission(call: PluginCall) {
        activity.runOnUiThread {
            try {
                val key = call.required("key")
                runtime.usb.requestPermission(key) { granted ->
                    call.resolve(JSObject().put("granted", granted).put("key", key))
                }
            } catch (e: Exception) {
                call.reject(e.message ?: "USB permission unavailable")
            }
        }
    }

    @PluginMethod fun printRaw(call: PluginCall) = async(call) {
        runtime.manual(PrinterTarget(call.required("transport"), call.required("printerHost"), call.getInt("printerPort") ?: 0),
            call.required("payloadBase64"), call.getString("payloadSha256"), call.getObject("pacing") ?: JSONObject())
    }

    @PluginMethod fun isIgnoringBatteryOptimizations(call: PluginCall) =
        call.resolve(JSObject().put("ignoring", runtime.ignoring()))

    @PluginMethod fun openBatteryOptimizationSettings(call: PluginCall) {
        activity.runOnUiThread {
            val opened = runCatching {
                activity.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            }.isSuccess
            call.resolve(JSObject().put("opened", opened))
        }
    }
}
