package com.dineflow.merchant.printing

import java.io.IOException
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class PrintFailure(val mayHaveWritten: Boolean, val bytesSent: Int, cause: Exception) :
    IOException(cause.message ?: "Printer I/O failed", cause)

fun interface PrinterTransport {
    fun send(target: PrinterTarget, bytes: ByteArray, config: EscPosPacingConfig, onBeforeWrite: () -> Unit): Int
}

// Socket.soTimeout only limits reads. Closing the socket interrupts blocked writes and RFCOMM connects.
private val deadlines = ScheduledThreadPoolExecutor(1) { task ->
    Thread(task, "printer-deadline").apply { isDaemon = true }
}.apply { removeOnCancelPolicy = true }

internal fun withDeadline(ms: Int, abort: () -> Unit, work: () -> Unit) {
    val active = AtomicBoolean(true)
    val alarm = deadlines.schedule({
        if (active.getAndSet(false)) abort()
    }, ms.toLong(), TimeUnit.MILLISECONDS)
    try {
        work()
        if (!active.getAndSet(false)) throw SocketTimeoutException("Printer timeout")
    } finally {
        alarm.cancel(false)
    }
}

internal class PacedWrite(val data: ByteArray, val config: EscPosPacingConfig, private val begin: () -> Unit) {
    private var started = false
    private var sent = 0

    fun execute(openAndSend: PacedWrite.() -> Unit): Int {
        try {
            require(data.isNotEmpty()) { "Empty print payload" }
            openAndSend()
            check(sent == data.size)
            return sent
        } catch (e: Exception) {
            throw PrintFailure(started, sent, e)
        }
    }

    fun chunks(abort: () -> Unit, flush: () -> Unit = {}, write: (Int, Int) -> Int) {
        begin()
        started = true
        withDeadline(config.writeTimeoutMs, abort) {
            while (sent < data.size) {
                if (sent > 0) Thread.sleep(config.chunkDelayMs.toLong())
                val size = minOf(config.chunkSizeBytes, data.size - sent)
                val written = write(sent, size)
                if (written !in 1..size) throw IOException("Invalid printer write count: $written")
                sent += written
            }
            flush()
        }
    }

    fun stream(output: OutputStream, abort: () -> Unit) {
        chunks(abort, output::flush) { offset, size ->
            output.write(data, offset, size)
            size
        }
    }

    fun drain() = Thread.sleep(config.drainDelayMs.toLong())
}

class Tcp9100Transport : PrinterTransport {
    override fun send(target: PrinterTarget, bytes: ByteArray, config: EscPosPacingConfig, onBeforeWrite: () -> Unit) =
        PacedWrite(bytes, config.clamped(), onBeforeWrite).execute {
            require(target.host.isNotBlank() && target.effectivePort in 1..65535)
            Socket().use { socket ->
                socket.tcpNoDelay = true
                socket.connect(InetSocketAddress(target.host, target.effectivePort), this.config.connectTimeoutMs)
                stream(socket.getOutputStream(), socket::close)
                socket.shutdownOutput()
                drain()
            }
        }
}
