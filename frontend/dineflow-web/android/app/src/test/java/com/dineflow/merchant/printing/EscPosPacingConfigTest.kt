package com.dineflow.merchant.printing

import org.junit.Assert.*
import org.junit.Test

class EscPosPacingConfigTest {
    @Test fun hardwareDefaults() {
        assertEquals(EscPosPacingConfig(2048, 15, 250, 5000, 5000, 30000), EscPosPacingConfig.defaults("Tcp9100"))
        assertEquals(EscPosPacingConfig(1024, 20, 300, 5000, 10000, 15000), EscPosPacingConfig.defaults("SerialBluetooth"))
        assertEquals(EscPosPacingConfig(2048, 10, 250, 5000, 5000, 15000), EscPosPacingConfig.defaults("Usb"))
    }

    @Test fun clampsAndAvoidsInfiniteTimeouts() {
        assertEquals(EscPosPacingConfig(128, 0, 0, 0, 1, 1), EscPosPacingConfig(-1, -1, -1, -1, 0, 0).clamped())
        val max = Int.MAX_VALUE
        assertEquals(EscPosPacingConfig(16384, 500, 5000, 60000, 60000, 120000),
            EscPosPacingConfig(max, max, max, max, max, max).clamped())
    }
}
