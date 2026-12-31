package com.dineflow.merchant.printing

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

class UsbEscPosTransport(private val context: Context) : PrinterTransport {
    private val manager get() = checkNotNull(context.getSystemService(UsbManager::class.java)) { "USB unavailable" }

    private fun UsbInterface.bulkOut() = (0 until endpointCount).map(::getEndpoint).firstOrNull {
        it.direction == UsbConstants.USB_DIR_OUT && it.type == UsbConstants.USB_ENDPOINT_XFER_BULK
    }

    private fun UsbDevice.interfaces() = (0 until interfaceCount).map(::getInterface)
        .sortedByDescending { it.interfaceClass == UsbConstants.USB_CLASS_PRINTER }

    private fun serial(device: UsbDevice) =
        if (manager.hasPermission(device)) runCatching { device.serialNumber }.getOrNull() else null

    fun printers(): JSONArray {
        val list = JSONArray()
        for (device in manager.deviceList.values) {
            val interfaces = device.interfaces()
            val out = interfaces.firstOrNull { it.bulkOut() != null }
            val klass = (out ?: interfaces.firstOrNull())?.interfaceClass ?: device.deviceClass
            val likely = PrinterIdentifiers.likelyUsbPrinter(device.deviceClass, klass, out != null, device.productName)
                || interfaces.any { it.interfaceClass == UsbConstants.USB_CLASS_PRINTER }
            if (!likely && out == null) continue
            val serial = serial(device)
            list.put(JSONObject().put("deviceId", device.deviceId).put("deviceName", device.deviceName)
                .put("vendorId", device.vendorId).put("productId", device.productId)
                .put("manufacturerName", device.manufacturerName ?: JSONObject.NULL)
                .put("productName", device.productName ?: JSONObject.NULL).put("serialNumber", serial ?: JSONObject.NULL)
                .put("key", PrinterIdentifiers.usbKey(device.vendorId, device.productId, serial))
                .put("hasPermission", manager.hasPermission(device)).put("isLikelyPrinter", likely)
                .put("interfaceClass", klass).put("hasBulkOut", out != null))
        }
        return list
    }

    private fun matches(device: UsbDevice, key: String) =
        PrinterIdentifiers.matchesUsb(key, device.vendorId, device.productId, serial(device))

    private fun find(key: String, requesting: Boolean = false): UsbDevice {
        val devices = manager.deviceList.values
        val exact = devices.filter { matches(it, key) }
        // Serial numbers may be hidden until permission is granted. Never guess between duplicates.
        val candidates = if (requesting && exact.isEmpty()) devices.filter {
            !manager.hasPermission(it) && key.lowercase().startsWith(PrinterIdentifiers.usbKey(it.vendorId, it.productId) + ":")
        } else exact
        return candidates.singleOrNull() ?: error("USB printer unavailable or ambiguous. Check connection and permission.")
    }

    fun requestPermission(key: String, done: (Boolean) -> Unit) {
        val device = find(key, requesting = true)
        if (manager.hasPermission(device)) return done(true)
        val action = context.packageName + ".USB_PERMISSION." + UUID.randomUUID()
        val flags = PendingIntent.FLAG_ONE_SHOT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
        val pending = PendingIntent.getBroadcast(context, 0, Intent(action).setPackage(context.packageName), flags)
        val main = Handler(Looper.getMainLooper())
        val finished = java.util.concurrent.atomic.AtomicBoolean(false)
        val receiver = object : BroadcastReceiver(), Runnable {
            fun finish(granted: Boolean) {
                if (!finished.compareAndSet(false, true)) return
                main.removeCallbacks(this)
                runCatching { context.unregisterReceiver(this) }
                pending.cancel()
                done(granted)
            }

            override fun run() = finish(false)
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.action != action) return
                finish(intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false) &&
                    manager.hasPermission(device) && matches(device, key))
            }
        }
        val filter = IntentFilter(action)
        if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        else context.registerReceiver(receiver, filter)
        main.postDelayed(receiver, 120000)
        try {
            manager.requestPermission(device, pending)
        } catch (_: Exception) {
            receiver.finish(false)
        }
    }

    override fun send(target: PrinterTarget, bytes: ByteArray, config: EscPosPacingConfig, onBeforeWrite: () -> Unit) =
        PacedWrite(bytes, config.clamped(), onBeforeWrite).execute {
            val device = find(target.host)
            check(manager.hasPermission(device)) { "USB permission required" }
            val iface = device.interfaces().firstOrNull { it.bulkOut() != null } ?: error("Missing USB Bulk OUT")
            val endpoint = checkNotNull(iface.bulkOut())
            val connection = manager.openDevice(device) ?: error("Cannot open USB printer")
            try {
                check(connection.claimInterface(iface, true)) { "Cannot claim USB printer interface" }
                try {
                    chunks(connection::close) { offset, size ->
                        connection.bulkTransfer(endpoint, data, offset, size, this.config.writeTimeoutMs)
                    }
                    drain()
                } finally {
                    connection.releaseInterface(iface)
                }
            } finally {
                connection.close()
            }
        }
}
