package com.dineflow.merchant.printing

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal fun Context.granted(permission: String) =
    checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

@SuppressLint("MissingPermission")
class BluetoothSppTransport(private val context: Context) : PrinterTransport {
    private val spp = UUID.fromString("00001101-0000-1000-8000-00805F9B2104")
    private fun adapter() = context.getSystemService(BluetoothManager::class.java)?.adapter.also {
        check(Build.VERSION.SDK_INT < 31 || context.granted(Manifest.permission.BLUETOOTH_CONNECT)) {
            "Bluetooth connect permission required"
        }
    }

    fun printers(): JSONArray {
        val list = JSONArray()
        for (device in adapter()?.bondedDevices.orEmpty()) {
            val name = device.name ?: device.address
            list.put(JSONObject().put("name", name).put("address", device.address).put("bonded", true)
                .put("isLikelyPrinter", PrinterIdentifiers.likelyBluetoothPrinter(name,
                    device.bluetoothClass?.deviceClass ?: 0)))
        }
        return list
    }

    override fun send(target: PrinterTarget, bytes: ByteArray, config: EscPosPacingConfig, onBeforeWrite: () -> Unit) =
        PacedWrite(bytes, config.clamped(), onBeforeWrite).execute {
            val address = PrinterIdentifiers.bluetoothMac(target.host)
            val bluetooth = checkNotNull(adapter()) { "Bluetooth unavailable" }
            val device = bluetooth.bondedDevices.firstOrNull { it.address == address }
                ?: error("Pair this printer in Android Bluetooth settings first")
            if (Build.VERSION.SDK_INT < 31 || context.granted(Manifest.permission.BLUETOOTH_SCAN)) {
                bluetooth.cancelDiscovery()
            }
            device.createRfcommSocketToServiceRecord(spp).use { socket ->
                withDeadline(this.config.connectTimeoutMs, socket::close, socket::connect)
                stream(socket.outputStream, socket::close)
                drain()
            }
        }
}
