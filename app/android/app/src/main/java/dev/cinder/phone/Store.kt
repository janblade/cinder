package dev.cinder.phone

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** AES-GCM with a key that never leaves the Android Keystore. */
private object KeyBox {
    private const val ALIAS = "cinder_key_v1"

    private fun secret(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        g.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build()
        )
        return g.generateKey()
    }

    fun encrypt(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, secret()) }
        val ct = c.doFinal(plain.toByteArray())
        return Base64.encodeToString(c.iv + ct, Base64.NO_WRAP)
    }

    fun decrypt(blob: String): String? = try {
        val all = Base64.decode(blob, Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, secret(), GCMParameterSpec(128, all, 0, 12))
        String(c.doFinal(all, 12, all.size - 12))
    } catch (e: Exception) { null }
}

class Settings(ctx: Context) {
    private val p = ctx.getSharedPreferences("cinder", Context.MODE_PRIVATE)

    var baseUrl: String
        get() = p.getString("base", "") ?: ""
        set(v) { p.edit().putString("base", v).apply() }

    var key: String
        get() = p.getString("key", null)?.let { KeyBox.decrypt(it) } ?: ""
        set(v) { p.edit().putString("key", if (v.isEmpty()) null else KeyBox.encrypt(v)).apply() }

    var model: String
        get() = p.getString("model", "") ?: ""
        set(v) { p.edit().putString("model", v).apply() }

    var thinking: String
        get() = p.getString("thinking", "off") ?: "off"
        set(v) { p.edit().putString("thinking", v).apply() }
}
