package com.dineflow.merchant.printing

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

class PrinterQueueSchedulerTest {
    @Test fun fifoCooldownAndFailedPredecessor() {
        val time = AtomicLong()
        val observed = mutableListOf<Pair<Int, Long>>()
        PrinterQueueScheduler(time::get, { time.addAndGet(it) }).use { queues ->
            val work = (1..3).map { id ->
                queues.submit("kitchen") {
                    observed.add(id to time.get())
                    time.addAndGet(250)
                    check(id != 2)
                }
            }
            work[0].get()
            assertThrows(ExecutionException::class.java) { work[1].get() }
            work[2].get(2, TimeUnit.SECONDS)
            assertEquals(listOf(1 to 0L, 2 to 5250L, 3 to 10500L), observed)
            assertEquals(0, queues.pendingCount())
        }
    }

    @Test fun independentLanesAndBusiestQueueBudget() {
        PrinterQueueScheduler().use { queues ->
            val release = CountDownLatch(1)
            try {
                assertEquals(5, queues.claimBudget())
                assertEquals(1, queues.claimBudget(60000))
                val kitchen = (1..2).map { queues.submit("kitchen", 0) { release.await(3, TimeUnit.SECONDS) } }
                val bar = queues.submit("bar") { 42 }
                assertEquals(42, bar.get(1, TimeUnit.SECONDS))
                assertEquals(2, queues.pendingCount())
                assertEquals(0, queues.claimBudget(60000))
                assertEquals(1, queues.claimBudget(19000))
                assertEquals(5, queues.claimBudget(0))
                release.countDown()
                kitchen.forEach { assertTrue(it.get()) }
            } finally {
                release.countDown()
            }
        }
    }
}
