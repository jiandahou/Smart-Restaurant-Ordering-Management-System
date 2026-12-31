package com.dineflow.merchant.printing

import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class PrinterQueueScheduler(
    private val nowMs: () -> Long = { TimeUnit.NANOSECONDS.toMillis(System.nanoTime()) },
    private val sleepMs: (Long) -> Unit = Thread::sleep
) : AutoCloseable {
    private class Lane {
        var tail: CompletableFuture<*> = CompletableFuture.completedFuture(Unit)
        var pending = 0
        var finishedAt: Long? = null
    }

    private val workers = Executors.newCachedThreadPool()
    private val lanes = mutableMapOf<String, Lane>()

    @Synchronized fun pendingCount() = lanes.values.sumOf { it.pending }

    @Synchronized fun claimBudget(cooldownMs: Int = 5000): Int {
        val capacity = maxOf(1, 60000 / (cooldownMs.coerceIn(0, 60000) + 1000))
        return (capacity - (lanes.values.maxOfOrNull { it.pending } ?: 0)).coerceIn(0, 5)
    }

    @Synchronized fun <T> submit(key: String, cooldownMs: Int = 5000, work: () -> T): CompletableFuture<T> {
        val lane = lanes.getOrPut(key) { Lane() }
        lane.pending++
        // handleAsync runs even if the predecessor threw.
        val future = lane.tail.handleAsync({ _, _ ->
            try {
                lane.finishedAt?.let {
                    val remaining = cooldownMs.coerceIn(0, 60000) - (nowMs() - it)
                    if (remaining > 0) sleepMs(remaining)
                }
                work()
            } finally {
                synchronized(this) {
                    lane.finishedAt = nowMs()
                    lane.pending--
                }
            }
        }, workers)
        lane.tail = future
        return future
    }

    override fun close() = workers.shutdown()
}
