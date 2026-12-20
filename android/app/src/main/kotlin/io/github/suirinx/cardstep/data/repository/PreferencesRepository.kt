package io.github.suirinx.cardstep.data.repository

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import io.github.suirinx.cardstep.crypto.AndroidKeystoreSecretCipher
import io.github.suirinx.cardstep.crypto.SecretCipher
import io.github.suirinx.cardstep.domain.CardTime
import io.github.suirinx.cardstep.security.PinEnvelopeStorage
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

enum class AppLocale(val languageTag: String) {
    ZH_CN("zh-CN"),
    EN("en"),
    ;

    companion object {
        fun fromTag(tag: String?): AppLocale =
            if (tag != null && tag.startsWith("en", ignoreCase = true)) EN else ZH_CN
    }
}

enum class AppThemeMode(val key: String) {
    SYSTEM("system"),
    DARK("dark"),
    LIGHT("light"),
    ;

    companion object {
        fun fromKey(key: String?): AppThemeMode = entries.firstOrNull { it.key == key } ?: SYSTEM
    }
}

data class CardStepPreferences(
    val locale: AppLocale = AppLocale.ZH_CN,
    val themeMode: AppThemeMode = AppThemeMode.SYSTEM,
    val privacyMasked: Boolean = false,
    val pinLockEnabled: Boolean = false,
    val biometricLockEnabled: Boolean = false,
    val remindersEnabled: Boolean = true,
    val webDavUrl: String = "",
    val webDavUsername: String = "",
    val hasWebDavPassword: Boolean = false,
    val hasSyncPassphrase: Boolean = false,
    val lastSyncAt: String = "",
    val lastSyncStatus: String = "",
    val deviceId: String = "",
)

/**
 * Local settings + Keystore-encrypted sync credentials (WebDAV password, sync passphrase)
 * and salted PIN envelope storage. Plaintext secrets are NEVER persisted to SharedPreferences.
 */
class PreferencesRepository(
    private val prefs: SharedPreferences,
    private val secretCipher: SecretCipher = AndroidKeystoreSecretCipher(),
) : PinEnvelopeStorage {

    constructor(context: Context, secretCipher: SecretCipher = AndroidKeystoreSecretCipher()) : this(
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE),
        secretCipher,
    )

    private val _preferences = MutableStateFlow(readPrefs())
    val preferences: StateFlow<CardStepPreferences> = _preferences.asStateFlow()

    private fun ensureDeviceId(): String {
        val existing = prefs.getString(KEY_DEVICE_ID, null)?.takeIf { it.isNotBlank() }
        if (existing != null) return existing
        val created = CardTime.newId()
        prefs.edit { putString(KEY_DEVICE_ID, created) }
        return created
    }

    private fun readPrefs(): CardStepPreferences = CardStepPreferences(
        locale = AppLocale.fromTag(prefs.getString(KEY_LOCALE, null)),
        themeMode = AppThemeMode.fromKey(prefs.getString(KEY_THEME, null)),
        privacyMasked = prefs.getBoolean(KEY_PRIVACY, false),
        pinLockEnabled = prefs.getBoolean(KEY_PIN_LOCK, false),
        biometricLockEnabled = prefs.getBoolean(KEY_BIOMETRIC_LOCK, false),
        remindersEnabled = prefs.getBoolean(KEY_REMINDERS, true),
        webDavUrl = prefs.getString(KEY_WEBDAV_URL, "").orEmpty(),
        webDavUsername = prefs.getString(KEY_WEBDAV_USER, "").orEmpty(),
        hasWebDavPassword = !prefs.getString(KEY_WEBDAV_PASS_ENC, null).isNullOrBlank(),
        hasSyncPassphrase = !prefs.getString(KEY_SYNC_PASSPHRASE_ENC, null).isNullOrBlank(),
        lastSyncAt = prefs.getString(KEY_LAST_SYNC_AT, "").orEmpty(),
        lastSyncStatus = prefs.getString(KEY_LAST_SYNC_STATUS, "").orEmpty(),
        deviceId = ensureDeviceId(),
    )

    private fun refresh() {
        _preferences.value = readPrefs()
    }

    fun setLocale(locale: AppLocale) {
        prefs.edit { putString(KEY_LOCALE, locale.languageTag) }
        refresh()
    }

    fun setThemeMode(mode: AppThemeMode) {
        prefs.edit { putString(KEY_THEME, mode.key) }
        refresh()
    }

    fun setPrivacyMasked(masked: Boolean) {
        prefs.edit { putBoolean(KEY_PRIVACY, masked) }
        refresh()
    }

    fun togglePrivacyMasked(): Boolean {
        val next = !_preferences.value.privacyMasked
        setPrivacyMasked(next)
        return next
    }

    fun setPinLockEnabled(enabled: Boolean) {
        prefs.edit { putBoolean(KEY_PIN_LOCK, enabled) }
        refresh()
    }

    fun setBiometricLockEnabled(enabled: Boolean) {
        prefs.edit { putBoolean(KEY_BIOMETRIC_LOCK, enabled) }
        refresh()
    }

    fun setRemindersEnabled(enabled: Boolean) {
        prefs.edit { putBoolean(KEY_REMINDERS, enabled) }
        refresh()
    }

    fun saveWebDavConfig(
        url: String,
        username: String,
        password: String?,
        syncPassphrase: String?,
    ): Result<Unit> = runCatching {
        val encPass = password?.takeIf { it.isNotEmpty() }?.let { secretCipher.encryptString(it) }
        val encPhrase = syncPassphrase?.takeIf { it.isNotEmpty() }?.let { secretCipher.encryptString(it) }
        prefs.edit {
            putString(KEY_WEBDAV_URL, url.trim())
            putString(KEY_WEBDAV_USER, username.trim())
            if (encPass != null) putString(KEY_WEBDAV_PASS_ENC, encPass)
            if (encPhrase != null) putString(KEY_SYNC_PASSPHRASE_ENC, encPhrase)
        }
        refresh()
    }

    fun clearWebDavConfig() {
        prefs.edit {
            remove(KEY_WEBDAV_URL)
            remove(KEY_WEBDAV_USER)
            remove(KEY_WEBDAV_PASS_ENC)
            remove(KEY_SYNC_PASSPHRASE_ENC)
        }
        refresh()
    }

    fun loadWebDavPassword(): String? {
        val enc = prefs.getString(KEY_WEBDAV_PASS_ENC, null)?.takeIf { it.isNotBlank() } ?: return null
        return runCatching { secretCipher.decryptString(enc) }.getOrNull()
    }

    fun loadSyncPassphrase(): String? {
        val enc = prefs.getString(KEY_SYNC_PASSPHRASE_ENC, null)?.takeIf { it.isNotBlank() } ?: return null
        return runCatching { secretCipher.decryptString(enc) }.getOrNull()
    }

    fun recordSyncOutcome(status: String, atIso: String = CardTime.nowIso()) {
        prefs.edit {
            putString(KEY_LAST_SYNC_AT, atIso)
            putString(KEY_LAST_SYNC_STATUS, status)
        }
        refresh()
    }

    // ---- PinEnvelopeStorage -----------------------------------------------------------------

    override fun loadEnvelopeJson(): String? = prefs.getString(KEY_PIN_ENVELOPE, null)

    override fun saveEnvelopeJson(json: String) {
        prefs.edit { putString(KEY_PIN_ENVELOPE, json) }
    }

    override fun clearEnvelope() {
        prefs.edit {
            remove(KEY_PIN_ENVELOPE)
            remove(KEY_PIN_FAILED_ATTEMPTS)
            remove(KEY_PIN_LOCKOUT_UNTIL)
        }
    }

    override fun loadFailedAttempts(): Int = prefs.getInt(KEY_PIN_FAILED_ATTEMPTS, 0)
    override fun saveFailedAttempts(count: Int) {
        prefs.edit { putInt(KEY_PIN_FAILED_ATTEMPTS, count) }
    }

    override fun loadLockoutUntilMs(): Long = prefs.getLong(KEY_PIN_LOCKOUT_UNTIL, 0L)
    override fun saveLockoutUntilMs(untilMs: Long) {
        prefs.edit { putLong(KEY_PIN_LOCKOUT_UNTIL, untilMs) }
    }

    companion object {
        private const val PREFS_NAME = "cardstep_preferences"
        private const val KEY_LOCALE = "locale"
        private const val KEY_THEME = "theme_mode"
        private const val KEY_PRIVACY = "privacy_masked"
        private const val KEY_PIN_LOCK = "pin_lock_enabled"
        private const val KEY_BIOMETRIC_LOCK = "biometric_lock_enabled"
        private const val KEY_REMINDERS = "reminders_enabled"
        private const val KEY_WEBDAV_URL = "webdav_url"
        private const val KEY_WEBDAV_USER = "webdav_username"
        private const val KEY_WEBDAV_PASS_ENC = "webdav_password_enc"
        private const val KEY_SYNC_PASSPHRASE_ENC = "sync_passphrase_enc"
        private const val KEY_LAST_SYNC_AT = "last_sync_at"
        private const val KEY_LAST_SYNC_STATUS = "last_sync_status"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_PIN_ENVELOPE = "pin_scrypt_envelope"
        private const val KEY_PIN_FAILED_ATTEMPTS = "pin_failed_attempts"
        private const val KEY_PIN_LOCKOUT_UNTIL = "pin_lockout_until_ms"
    }
}
