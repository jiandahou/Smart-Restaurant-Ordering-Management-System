package com.dineflow.merchant.printing

import org.junit.Assert.*
import org.junit.Test
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class Tcp9100TransportTest {
    private val tcp = Tcp9100Transport()
    private fun target(port: Int) = PrinterTarget("Tcp9100", "127.0.0.1", port)

    @Test fun beforeByteZeroChunkPacingIntegrityAndHalfCloseDrain() {
        ServerSocket(0).use { server ->
            val data = ByteArray(513) { it.toByte() }
            val checkZero = CountDownLatch(1)
            val ready = CompletableFuture<Unit>()
            val receiver = CompletableFuture.supplyAsync {
                server.accept().use { peer ->
                    peer.soTimeout = 60
                    assertTrue(checkZero.await(2, TimeUnit.SECONDS))
                    val input = peer.getInputStream()
                    assertThrows(SocketTimeoutException::class.java) { input.read() }
                    peer.soTimeout = 2000
                    ready.complete(Unit)
                    assertArrayEquals(data, input.readBytes())
                    System.nanoTime()
                }
            }
            var began = 0L
            val count = tcp.send(target(server.localPort), data, EscPosPacingConfig(128, 25, 150)) {
                checkZero.countDown()
                ready.get(2, TimeUnit.SECONDS)
                began = System.nanoTime()
            }
            val ended = System.nanoTime()
            val eof = receiver.get(2, TimeUnit.SECONDS)
            assertEquals(data.size, count)
            assertTrue(eof - began >= 90000000L)
            assertTrue(ended - eof >= 100000000L)
        }
    }

    @Test fun connectRefusedIsPreWrite() {
        val port = ServerSocket(0).use { it.localPort }
        val failure = assertThrows(PrintFailure::class.java) {
            tcp.send(target(port), byteArrayOf(1), EscPosPacingConfig()) { fail("Not connected") }
        }
        assertFalse(failure.mayHaveWritten)
        assertEquals(0, failure.bytesSent)
    }

    @Test fun abortedCallbackDoesNotWrite() {
        ServerSocket(0).use { server ->
            val failure = assertThrows(PrintFailure::class.java) {
                tcp.send(target(server.localPort), byteArrayOf(1), EscPosPacingConfig()) { error("Lost lease") }
            }
            assertFalse(failure.mayHaveWritten)
            server.accept().use { assertEquals(-1, it.getInputStream().read()) }
        }
    }

    @Test fun resetAfterBytesIsUnknown() {
        ServerSocket(0).use { server ->
            val reset = CompletableFuture.runAsync {
                server.accept().use {
                    assertEquals(0, it.getInputStream().read())
                    it.setSoLinger(true, 0)
                }
            }
            val failure = assertThrows(PrintFailure::class.java) {
                tcp.send(target(server.localPort), ByteArray(1024 * 1024), EscPosPacingConfig(1024, 10)) {}
            }
            reset.get(2, TimeUnit.SECONDS)
            assertTrue(failure.mayHaveWritten)
            assertTrue(failure.bytesSent > 0)
        }
    }
}
