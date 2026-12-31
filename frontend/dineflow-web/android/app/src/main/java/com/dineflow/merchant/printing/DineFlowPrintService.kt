package com.dineflow.merchant.printing

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.net.wifi.WifiManager
import android.os.PowerManager
import com.dineflow.merchant.MainActivity
import com.dineflow.merchant.R
import com.getcapacitor.JSObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class DineFlowPrintService : Service() {
    private val runtime by lazy { PrintStationRuntime.get(this) }
    private val loop = Executors.newSingleThreadScheduledExecutor()
    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null
    private val notifications get() = getSystemService(NotificationManager::class.java)!!
    private val channel = "dineflow_print_station"
    private val listener: (String, JSObject) -> Unit = { name, snapshot ->
        if (name == "serviceStatus" && runtime.running) notifications.notify(1, notification(snapshot))
    }

    private fun notification(status: JSObject): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, javaClass).setAction("STOP"), PendingIntent.FLAG_IMMUTABLE)
        val lastError = if (status.isNull("lastError")) null else status.optString("lastError").takeIf { it.isNotEmpty() }
        val lastPollAt = if (status.isNull("lastPollAt")) null else status.optString("lastPollAt").takeIf { it.isNotEmpty() }
        val detail = lastError ?: ("待打印 " + status.optInt("pendingQueueCount") +
            " · " + (lastPollAt ?: "正在连接"))
        return Notification.Builder(this, channel)
            .setSmallIcon(R.mipmap.ic_launcher).setContentTitle("DineFlow 自动出票运行中")
            .setContentText(detail).setSubText(runtime.store.deviceName)
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "停止", stop).build()).build()
    }

    @Suppress("DEPRECATION")
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "STOP" || !runtime.store.paired) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (runtime.running) return START_STICKY
        try {
            notifications.createNotificationChannel(NotificationChannel(channel, "DineFlow 自动出票",
                NotificationManager.IMPORTANCE_LOW))
            startForeground(1, notification(runtime.status()))
            wake = getSystemService(PowerManager::class.java)!!.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "DineFlow:Print")
            wake?.acquire()
            wifi = applicationContext.getSystemService(WifiManager::class.java)
                ?.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "DineFlow:Print")
            wifi?.acquire()
            runtime.listeners.add(listener)
            runtime.serviceChanged(true)
            loop.execute(::tick)
        } catch (e: Exception) {
            runtime.recordError(e.message ?: "Cannot start printing service")
            stopSelf()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    private fun tick() {
        if (loop.isShutdown) return
        try {
            runtime.poll(wait = false)
        } catch (e: Exception) {
            runtime.recordError(e.message ?: "Print station unavailable")
        }
        if (!loop.isShutdown) loop.schedule(::tick, runtime.store.pollSeconds.toLong(), TimeUnit.SECONDS)
    }

    override fun onDestroy() {
        runtime.listeners.remove(listener)
        loop.shutdownNow()
        wifi?.takeIf { it.isHeld }?.release()
        wake?.takeIf { it.isHeld }?.release()
        stopForeground(STOP_FOREGROUND_REMOVE)
        runtime.serviceChanged(false)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?) = null
}
