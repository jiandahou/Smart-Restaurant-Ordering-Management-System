package com.dineflow.merchant.printing

object PrinterIdentifiers {
    private val mac = Regex("(?i)[0-9a-f]{2}(:[0-9a-f]{2}){5}")
    private val printer = Regex("(?i)print|thermal|receipt|pos|esc[/ -]?p|hs-m|xp-|epson|bixolon|star micronics|打印|热敏")

    fun bluetoothMac(value: String): String {
        val address = value.trim().uppercase()
        require(mac.matches(address)) { "Expected a paired Bluetooth MAC address" }
        return address
    }

    fun likelyBluetoothPrinter(name: String?, deviceClass: Int = 0) =
        printer.containsMatchIn(name.orEmpty()) || (deviceClass and 0x06c0) == 0x0680

    fun usbKey(vid: Int, pid: Int, serial: String? = null): String {
        require(vid in 0..65535 && pid in 0..65535)
        val base = "%04x:%04x".format(java.util.Locale.ROOT, vid, pid)
        return if (serial.isNullOrBlank()) base else "$base:" + serial.trim().lowercase()
    }

    fun matchesUsb(key: String, vid: Int, pid: Int, serial: String?) =
        key.trim().lowercase() in setOf(usbKey(vid, pid), usbKey(vid, pid, serial))

    fun likelyUsbPrinter(deviceClass: Int, interfaceClass: Int, bulkOut: Boolean, name: String?) =
        deviceClass == 7 || interfaceClass == 7 || bulkOut && printer.containsMatchIn(name.orEmpty())
}

data class PrinterTarget(val transport: String, val host: String, val port: Int = 0) {
    // RFCOMM ignores the desktop baud rate. USB may gain a serial after permission.
    val effectivePort get() = when (transport) {
        "Tcp9100" -> if (port == 0) 9100 else port
        "SerialBluetooth" -> 9600
        else -> 0
    }
    val key: String get() {
        val address = host.trim().lowercase()
        val physical = if (transport == "Usb") address.split(':').take(2).joinToString(":") else address
        return "$transport:$physical:$effectivePort"
    }
}
