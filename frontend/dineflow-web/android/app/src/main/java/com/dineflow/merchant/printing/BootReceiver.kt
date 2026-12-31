package com.dineflow.merchant.printing

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val runtime = PrintStationRuntime.get(context)
        if (runtime.store.paired && runtime.store.autoStartOnBoot) {
            try {
                context.startForegroundService(Intent(context, DineFlowPrintService::class.java))
            } catch (e: RuntimeException) {
                runtime.recordError(e.message ?: "Cannot restart printing service")
            }
        }
    }
}
