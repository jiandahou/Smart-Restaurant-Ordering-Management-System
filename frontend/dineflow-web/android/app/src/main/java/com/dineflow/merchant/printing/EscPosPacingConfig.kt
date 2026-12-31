package com.dineflow.merchant.printing

data class EscPosPacingConfig(
    val chunkSizeBytes: Int = 2048,
    val chunkDelayMs: Int = 15,
    val drainDelayMs: Int = 250,
    val cooldownMs: Int = 5000,
    val connectTimeoutMs: Int = 5000,
    val writeTimeoutMs: Int = 30000
) {
    fun clamped() = EscPosPacingConfig(
        chunkSizeBytes.coerceIn(128, 16384), chunkDelayMs.coerceIn(0, 500),
        drainDelayMs.coerceIn(0, 5000), cooldownMs.coerceIn(0, 60000),
        connectTimeoutMs.coerceIn(1, 60000), writeTimeoutMs.coerceIn(1, 120000)
    )

    companion object {
        fun defaults(transport: String) = when (transport) {
            "Tcp9100" -> EscPosPacingConfig()
            "SerialBluetooth" -> EscPosPacingConfig(1024, 20, 300, 5000, 10000, 15000)
            "Usb" -> EscPosPacingConfig(chunkDelayMs = 10, writeTimeoutMs = 15000)
            else -> error("Unsupported transport: $transport")
        }
    }
}
