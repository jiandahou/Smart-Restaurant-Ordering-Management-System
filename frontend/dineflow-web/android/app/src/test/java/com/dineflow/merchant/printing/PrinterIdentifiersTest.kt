package com.dineflow.merchant.printing

import org.junit.Assert.*
import org.junit.Test

class PrinterIdentifiersTest {
    @Test fun pairedBluetooth() {
        assertEquals("AA:BB:CC:DD:EE:FF", PrinterIdentifiers.bluetoothMac(" aa:bb:cc:dd:ee:ff "))
        for (bad in listOf("COM3", "AA:BB:CC:DD:EE", "AA:BB:CC:DD:EE:GG", "AA-BB-CC-DD-EE-FF")) {
            assertThrows(IllegalArgumentException::class.java) { PrinterIdentifiers.bluetoothMac(bad) }
        }
        assertTrue(PrinterIdentifiers.likelyBluetoothPrinter("HS-M80"))
        assertTrue(PrinterIdentifiers.likelyBluetoothPrinter("POS-58"))
        assertFalse(PrinterIdentifiers.likelyBluetoothPrinter("Headphones"))
        assertEquals(PrinterTarget("SerialBluetooth", "aa:bb", 9600).key, PrinterTarget("SerialBluetooth", "AA:BB").key)
    }

    @Test fun stableUsbIdentity() {
        assertEquals("0416:5011", PrinterIdentifiers.usbKey(0x416, 0x5011))
        assertEquals("0416:5011:sn123", PrinterIdentifiers.usbKey(0x416, 0x5011, "SN123"))
        assertTrue(PrinterIdentifiers.matchesUsb("0416:5011", 0x416, 0x5011, "SN123"))
        assertTrue(PrinterIdentifiers.matchesUsb("0416:5011:sn123", 0x416, 0x5011, "SN123"))
        assertFalse(PrinterIdentifiers.matchesUsb("0416:5011:sn123", 0x416, 0x5011, null))
        assertFalse(PrinterIdentifiers.matchesUsb("0416:5011:sn123", 0x416, 0x5011, "different"))
        assertTrue(PrinterIdentifiers.likelyUsbPrinter(0, 7, false, null))
        assertTrue(PrinterIdentifiers.likelyUsbPrinter(7, 0, true, null))
        assertTrue(PrinterIdentifiers.likelyUsbPrinter(0, 255, true, "Thermal POS"))
        assertFalse(PrinterIdentifiers.likelyUsbPrinter(0, 8, true, "Storage"))
    }
}
