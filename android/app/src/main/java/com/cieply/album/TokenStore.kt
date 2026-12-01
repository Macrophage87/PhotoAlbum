package com.cieply.album

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Where the album's address and this phone's sign-in token are kept. The token is encrypted with a key that lives
 * in the phone's own keystore and cannot be copied off it, and the app is left out of backups, so a token never
 * turns up on another device.
 */
class TokenStore(context: Context) {
    private val prefs = context.getSharedPreferences("album", Context.MODE_PRIVATE)

    data class SignIn(val baseUrl: String, val token: String)

    fun read(): SignIn? {
        val baseUrl = prefs.getString(KEY_URL, null) ?: return null
        val sealed = prefs.getString(KEY_TOKEN, null) ?: return null
        return try {
            val parts = sealed.split(":")
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)))
            SignIn(baseUrl, String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), Charsets.UTF_8))
        } catch (e: Exception) {
            // Only when the phone's own key can no longer open it (a restored phone, a cleared keystore) or what was
            // kept is damaged is the sign-in thrown away: signing in again is then the only way back. A keystore that
            // is just busy or not ready yet (just after the phone starts, say) gives other errors, and the sign-in is
            // kept for the next try, as GarminKey.read does.
            if (isPermanent(e)) clear()
            null
        }
    }

    /** Whether a sign-in is kept at all, whether or not the keystore could open it just now. */
    fun hasSignIn(): Boolean = prefs.getString(KEY_URL, null) != null && prefs.getString(KEY_TOKEN, null) != null

    fun save(signIn: SignIn) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val sealed = cipher.doFinal(signIn.token.toByteArray(Charsets.UTF_8))
        prefs.edit()
            .putString(KEY_URL, signIn.baseUrl)
            .putString(KEY_TOKEN, Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(sealed, Base64.NO_WRAP))
            .apply()
    }

    /**
     * A sign-in that has been asked for and not yet answered: which album, the secret that proves it was us, and when
     * it was asked for (0 when not known, from an older version of the app).
     */
    data class Pending(val baseUrl: String, val verifier: String, val askedAt: Long = 0L)

    fun pending(): Pending? {
        val baseUrl = prefs.getString(KEY_PENDING_URL, null) ?: return null
        val verifier = prefs.getString(KEY_PENDING_VERIFIER, null) ?: return null
        return Pending(baseUrl, verifier, prefs.getLong(KEY_PENDING_AT, 0L))
    }

    fun savePending(pending: Pending) {
        prefs.edit().putString(KEY_PENDING_URL, pending.baseUrl).putString(KEY_PENDING_VERIFIER, pending.verifier).putLong(KEY_PENDING_AT, pending.askedAt).apply()
    }

    fun clearPending() {
        prefs.edit().remove(KEY_PENDING_URL).remove(KEY_PENDING_VERIFIER).remove(KEY_PENDING_AT).apply()
    }

    /**
     * The sign-in to ask for when Sign in is tapped: the one still waiting, when it is for the same album and was last
     * asked for recently enough that an email from it may still work, otherwise a new one. Every email asked for in one round is tied to the same
     * secret, so tapping Sign in again while an email is on its way does not spoil the link in it.
     */
    fun pendingFor(baseUrl: String, now: Long = System.currentTimeMillis()): Pending {
        val kept = pending()
        if (kept != null && reusable(kept, baseUrl, now)) return kept.copy(askedAt = now).also { savePending(it) }
        return Pending(baseUrl, Helpers.newVerifier(), now).also { savePending(it) }
    }

    /** Forgets the sign-in. Who it was is kept (see [member]) until [forgetMember]. */
    fun clear() {
        prefs.edit().remove(KEY_URL).remove(KEY_TOKEN).remove(KEY_REFUSED).apply()
    }

    /**
     * Whether the album has refused the kept sign-in (it was signed out from the website, say). Kept, so that after a
     * restart, with no connection, the phone still says so rather than opening on the album.
     */
    fun refused(): Boolean = prefs.getBoolean(KEY_REFUSED, false)

    fun markRefused(refused: Boolean) {
        if (refused != refused()) prefs.edit().putBoolean(KEY_REFUSED, refused).apply()
    }

    /**
     * Who last signed in on this phone, and to which album: kept so that the same member signing in again (after the
     * album signed this phone out, say) finds what was waiting to be added still waiting. It is not a sign-in.
     */
    fun member(): String? = prefs.getString(KEY_MEMBER, null)

    fun saveMember(baseUrl: String, email: String) {
        val who = memberKey(baseUrl, email)
        if (who != member()) prefs.edit().putString(KEY_MEMBER, who).apply()
    }

    /** Signing out of this phone on purpose: the next sign-in starts with nothing of this member's. */
    fun forgetMember() {
        prefs.edit().remove(KEY_MEMBER).apply()
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (store.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return generator.generateKey()
    }

    companion object {
        /** A failed read that will fail the same way every time: the key is gone, or what was kept is damaged. */
        /**
         * How long one round of signing in keeps its secret after the sign-in page was last opened: longer than the
         * album's sign-in email works (15 minutes), so no link the member may still follow is spoilt by a new secret.
         */
        const val PENDING_KEPT_MS = 20 * 60 * 1000L

        fun reusable(pending: Pending, baseUrl: String, now: Long): Boolean =
            pending.baseUrl == baseUrl && pending.askedAt > 0L && now - pending.askedAt in 0 until PENDING_KEPT_MS

        fun isPermanent(e: Exception): Boolean =
            e is javax.crypto.AEADBadTagException || e is android.security.keystore.KeyPermanentlyInvalidatedException ||
                e is IllegalArgumentException || e is IndexOutOfBoundsException

        /** One member of one album, as [member] keeps it. */
        fun memberKey(baseUrl: String, email: String): String = "$baseUrl|${email.trim().lowercase(java.util.Locale.US)}"

        private const val KEY_MEMBER = "member"
        private const val KEYSTORE = "AndroidKeyStore"
        private const val ALIAS = "album-token"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val KEY_URL = "baseUrl"
        private const val KEY_TOKEN = "token"
        private const val KEY_PENDING_URL = "pendingBaseUrl"
        private const val KEY_PENDING_VERIFIER = "pendingVerifier"
        private const val KEY_PENDING_AT = "pendingAt"
        private const val KEY_REFUSED = "refused"
    }
}
