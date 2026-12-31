package com.dineflow.merchant.printing

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class DeviceCredentialStore(context: Context) {
    private val prefs = context.getSharedPreferences("print-station", Context.MODE_PRIVATE)

    val paired get() = prefs.contains("encryptedToken")
    val keepScreenAwake get() = prefs.getBoolean("keepScreenAwake", false)
    val autoStartOnBoot get() = prefs.getBoolean("autoStartOnBoot", false)
    val cooldownMs get() = prefs.getInt("cooldownMs", 5000)
    val pollSeconds get() = prefs.getInt("pollIntervalSeconds", 3)
    val heartbeatSeconds get() = prefs.getInt("heartbeatIntervalSeconds", 15)
    val allowHttp get() = prefs.getBoolean("allowInsecureHttp", false)
    val serverUrl get() = prefs.getString("serverUrl", null)
    val deviceId get() = prefs.getString("deviceId", null)
    val deviceName get() = prefs.getString("deviceName", null)
    val restaurantId get() = prefs.getString("restaurantId", null)
    val restaurantName get() = prefs.getString("restaurantName", null)

    private fun key(): SecretKey {
        val alias = "DineFlowPrintStation"
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            generateKey()
        }
    }

    fun save(device: BridgeDevice, cooldown: Int?, boot: Boolean?) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(device.serverUrl.toByteArray())
        val encrypted = cipher.doFinal(device.deviceToken.toByteArray())
        val encoder = Base64.getEncoder()
        check(prefs.edit().putString("encryptedToken", encoder.encodeToString(encrypted))
            .putString("iv", encoder.encodeToString(cipher.iv)).putString("serverUrl", device.serverUrl)
            .putString("deviceId", device.deviceId).putString("deviceName", device.deviceName)
            .putString("restaurantId", device.restaurantId).putString("restaurantName", device.restaurantName)
            .putBoolean("allowInsecureHttp", device.allowInsecureHttp)
            .putInt("pollIntervalSeconds", device.pollIntervalSeconds)
            .putInt("heartbeatIntervalSeconds", device.heartbeatIntervalSeconds)
            .putInt("cooldownMs", (cooldown ?: cooldownMs).coerceIn(0, 60000))
            .putBoolean("autoStartOnBoot", boot ?: autoStartOnBoot).commit())
    }

    fun client(): BridgeAgentClient {
        val server = checkNotNull(serverUrl) { "Pair a Print Bridge first" }
        val decoder = Base64.getDecoder()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, decoder.decode(prefs.getString("iv", null))))
        cipher.updateAAD(server.toByteArray())
        val token = cipher.doFinal(decoder.decode(prefs.getString("encryptedToken", null)))
        return BridgeAgentClient(server, allowHttp, token.decodeToString())
    }

    fun update(cooldown: Int?, boot: Boolean?, awake: Boolean?) {
        val editor = prefs.edit()
        cooldown?.let { editor.putInt("cooldownMs", it.coerceIn(0, 60000)) }
        boot?.let { editor.putBoolean("autoStartOnBoot", it) }
        awake?.let { editor.putBoolean("keepScreenAwake", it) }
        check(editor.commit())
    }

    fun intervals(heartbeat: Heartbeat) {
        prefs.edit().putInt("pollIntervalSeconds", heartbeat.pollSeconds)
            .putInt("heartbeatIntervalSeconds", heartbeat.heartbeatSeconds).apply()
    }

    fun clear() = check(prefs.edit().clear().commit())
}
