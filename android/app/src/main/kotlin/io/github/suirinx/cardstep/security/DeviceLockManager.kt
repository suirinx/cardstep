package io.github.suirinx.cardstep.security

import java.security.MessageDigest
import java.security.SecureRandom
import java.text.Normalizer
import java.util.Base64
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.bouncycastle.crypto.generators.SCrypt

@Serializable
data class PinScryptEnvelope(
    val version: Int = 1,
    val saltBase64: String,
    val hashBase64: String,
    val scryptN: Int = 16384,
    val scryptR: Int = 8,
    val scryptP: Int = 1,
    val keyLen: Int = 32,
)

enum class LockErrorKind {
    NONE,
    WRONG_PIN,
    LOCKED_OUT,
    PIN_CORRUPTED,
    BIOMETRIC_UNAVAILABLE,
    BIOMETRIC_FAILED,
}

data class DeviceLockState(
    val isLocked: Boolean = false,
    val pinConfigured: Boolean = false,
    val biometricEnabled: Boolean = false,
    val biometricAllowedNow: Boolean = false,
    val failedPinAttempts: Int = 0,
    val lockoutUntilMs: Long = 0L,
    val errorKind: LockErrorKind = LockErrorKind.NONE,
    val customErrorMessage: String? = null,
)

sealed interface PinUnlockResult {
    data object Unlocked : PinUnlockResult
    data class WrongPin(val failedAttempts: Int, val lockoutMs: Long) : PinUnlockResult
    data class LockedOut(val remainingMs: Long) : PinUnlockResult
    data object PinCorruptedOrMissing : PinUnlockResult
}

interface PinEnvelopeStorage {
    fun loadEnvelopeJson(): String?
    fun saveEnvelopeJson(json: String)
    fun clearEnvelope()
    fun loadFailedAttempts(): Int = 0
    fun saveFailedAttempts(count: Int) {}
    fun loadLockoutUntilMs(): Long = 0L
    fun saveLockoutUntilMs(untilMs: Long) {}
}

class InMemoryPinEnvelopeStorage : PinEnvelopeStorage {
    @Volatile private var stored: String? = null
    @Volatile private var failed = 0
    @Volatile private var until = 0L

    override fun loadEnvelopeJson(): String? = stored
    override fun saveEnvelopeJson(json: String) { stored = json }
    override fun clearEnvelope() {
        stored = null
        failed = 0
        until = 0L
    }

    override fun loadFailedAttempts(): Int = failed
    override fun saveFailedAttempts(count: Int) { failed = count }
    override fun loadLockoutUntilMs(): Long = until
    override fun saveLockoutUntilMs(untilMs: Long) { until = untilMs }
}

/**
 * Strict Fail-Closed Device Lock Manager (contract §6):
 * - Salted `scrypt(N=16384, r=8, p=1, dkLen=32)` local PIN verification.
 * - Exponential backoff after 5 consecutive failed PIN attempts (15s, 30s, 60s, ..., capped at 15m).
 * - Optional BiometricPrompt requiring a configured local fallback PIN; errors/cancellations NEVER unlock.
 * - One-shot `suppressNextPauseLockOnce()` grace window so launching SAF file pickers or system
 *   permission dialogs never locks and discards in-progress flows.
 */
class DeviceLockManager(
    private val pinStorage: PinEnvelopeStorage,
    private val nowMillisProvider: () -> Long = { System.currentTimeMillis() },
) {
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = false
    }
    private val pauseLockSuppressUntilMs = AtomicLong(0L)
    private val pendingExternalReturnDeadlineMs = AtomicLong(0L)

    private val _state = MutableStateFlow(DeviceLockState())
    val state: StateFlow<DeviceLockState> = _state.asStateFlow()

    val isLocked: Boolean get() = _state.value.isLocked

    fun initialize(pinLockEnabled: Boolean, biometricLockEnabled: Boolean) {
        val pinValid = readPinEnvelope() != null
        val shouldLock = pinLockEnabled || biometricLockEnabled
        val attempts = pinStorage.loadFailedAttempts().coerceAtLeast(0)
        val lockout = pinStorage.loadLockoutUntilMs().coerceAtLeast(0L)
        _state.value = DeviceLockState(
            isLocked = shouldLock,
            pinConfigured = pinValid,
            biometricEnabled = biometricLockEnabled && pinValid,
            biometricAllowedNow = biometricLockEnabled && pinValid,
            failedPinAttempts = attempts,
            lockoutUntilMs = lockout,
            errorKind = if (shouldLock && !pinValid) LockErrorKind.PIN_CORRUPTED else LockErrorKind.NONE,
        )
    }

    fun suppressNextPauseLockOnce(ttlMs: Long = DEFAULT_EXTERNAL_ACTIVITY_GRACE_MS) {
        val deadline = nowMillisProvider() + ttlMs.coerceAtLeast(0L)
        pauseLockSuppressUntilMs.set(deadline)
        pendingExternalReturnDeadlineMs.set(deadline)
    }

    fun shouldLockOnPause(pinLockEnabled: Boolean, biometricLockEnabled: Boolean): Boolean {
        if (!pinLockEnabled && !biometricLockEnabled) {
            clearPauseLockSuppression()
            return false
        }
        val until = pauseLockSuppressUntilMs.getAndSet(0L)
        if (until > 0L && nowMillisProvider() <= until) {
            return false
        }
        pendingExternalReturnDeadlineMs.set(0L)
        return true
    }

    fun onActivityResumed(pinLockEnabled: Boolean, biometricLockEnabled: Boolean) {
        pauseLockSuppressUntilMs.set(0L)
        val deadline = pendingExternalReturnDeadlineMs.getAndSet(0L)
        if (deadline > 0L && (pinLockEnabled || biometricLockEnabled) && nowMillisProvider() > deadline) {
            lockApp()
        }
    }

    fun clearPauseLockSuppression() {
        pauseLockSuppressUntilMs.set(0L)
        pendingExternalReturnDeadlineMs.set(0L)
    }

    fun configureLocalPin(pin: String): Result<Unit> {
        val trimmed = pin.trim()
        if (trimmed.length < 4 || trimmed.length > 32) {
            return Result.failure(IllegalArgumentException("PIN length must be 4..32"))
        }
        val salt = ByteArray(16).also { RNG.nextBytes(it) }
        val hash = derivePinScrypt(trimmed, salt)
        val env = PinScryptEnvelope(
            saltBase64 = Base64.getEncoder().encodeToString(salt),
            hashBase64 = Base64.getEncoder().encodeToString(hash),
        )
        hash.fill(0)
        pinStorage.saveEnvelopeJson(json.encodeToString(PinScryptEnvelope.serializer(), env))
        pinStorage.saveFailedAttempts(0)
        pinStorage.saveLockoutUntilMs(0L)
        _state.value = _state.value.copy(
            pinConfigured = true,
            failedPinAttempts = 0,
            lockoutUntilMs = 0L,
            errorKind = LockErrorKind.NONE,
            customErrorMessage = null,
        )
        return Result.success(Unit)
    }

    fun clearPinAndUnlock() {
        pinStorage.clearEnvelope()
        _state.value = DeviceLockState(isLocked = false, pinConfigured = false)
    }

    fun setBiometricEnabled(enabled: Boolean): Result<Unit> {
        if (!enabled) {
            _state.value = _state.value.copy(
                biometricEnabled = false,
                biometricAllowedNow = false,
                errorKind = LockErrorKind.NONE,
                customErrorMessage = null,
            )
            return Result.success(Unit)
        }
        if (readPinEnvelope() == null) {
            return Result.failure(IllegalStateException("Configure a local PIN before enabling biometrics"))
        }
        _state.value = _state.value.copy(
            biometricEnabled = true,
            biometricAllowedNow = true,
            errorKind = LockErrorKind.NONE,
            customErrorMessage = null,
        )
        return Result.success(Unit)
    }

    fun verifyPin(pin: String): Boolean {
        val env = readPinEnvelope() ?: return false
        val salt = runCatching { Base64.getDecoder().decode(env.saltBase64) }.getOrNull() ?: return false
        val expected = runCatching { Base64.getDecoder().decode(env.hashBase64) }.getOrNull() ?: return false
        val candidate = derivePinScrypt(pin.trim(), salt, env.scryptN, env.scryptR, env.scryptP, env.keyLen)
        return try {
            MessageDigest.isEqual(candidate, expected)
        } finally {
            candidate.fill(0)
        }
    }

    fun remainingLockoutMs(): Long =
        (_state.value.lockoutUntilMs - nowMillisProvider()).coerceAtLeast(0L)

    /**
     * Verifies the current PIN for privileged settings actions (Disable Lock / Change PIN) while
     * strictly enforcing `lockoutUntilMs`, `failedPinAttempts`, and exponential backoff so callers
     * cannot brute-force the PIN from an unlocked session.
     */
    fun verifyCurrentPinWithBackoff(pin: String): PinUnlockResult {
        val cur = _state.value
        val now = nowMillisProvider()
        if (cur.lockoutUntilMs > now) {
            return PinUnlockResult.LockedOut(cur.lockoutUntilMs - now)
        }
        val env = readPinEnvelope()
        if (env == null) {
            _state.value = cur.copy(pinConfigured = false)
            return PinUnlockResult.PinCorruptedOrMissing
        }
        val matched = verifyPin(pin)
        if (!matched) {
            val attempts = cur.failedPinAttempts + 1
            val backoff = computeBackoffMs(attempts)
            val until = if (backoff > 0L) now + backoff else 0L
            pinStorage.saveFailedAttempts(attempts)
            pinStorage.saveLockoutUntilMs(until)
            _state.value = cur.copy(
                failedPinAttempts = attempts,
                lockoutUntilMs = until,
            )
            return PinUnlockResult.WrongPin(attempts, backoff)
        }
        pinStorage.saveFailedAttempts(0)
        pinStorage.saveLockoutUntilMs(0L)
        _state.value = cur.copy(
            failedPinAttempts = 0,
            lockoutUntilMs = 0L,
            errorKind = LockErrorKind.NONE,
            customErrorMessage = null,
        )
        return PinUnlockResult.Unlocked
    }

    /** Disables local PIN lock ONLY after verifying [currentPin] with backoff enforcement. */
    fun disableLocalPin(currentPin: String): PinUnlockResult {
        val check = verifyCurrentPinWithBackoff(currentPin)
        if (check is PinUnlockResult.Unlocked) {
            clearPinAndUnlock()
        }
        return check
    }

    /** Rotates an already-configured local PIN ONLY after verifying [currentPin] with backoff. */
    fun changeLocalPin(currentPin: String, newPin: String): Pair<PinUnlockResult, Result<Unit>?> {
        val check = verifyCurrentPinWithBackoff(currentPin)
        if (check !is PinUnlockResult.Unlocked) {
            return check to null
        }
        return check to configureLocalPin(newPin)
    }

    fun verifyPinAndUnlock(pin: String): PinUnlockResult {
        val cur = _state.value
        val now = nowMillisProvider()
        if (cur.lockoutUntilMs > now) {
            val rem = cur.lockoutUntilMs - now
            _state.value = cur.copy(
                isLocked = true,
                errorKind = LockErrorKind.LOCKED_OUT,
                customErrorMessage = null,
            )
            return PinUnlockResult.LockedOut(rem)
        }
        val env = readPinEnvelope()
        if (env == null) {
            _state.value = cur.copy(
                isLocked = true,
                pinConfigured = false,
                errorKind = LockErrorKind.PIN_CORRUPTED,
                customErrorMessage = null,
            )
            return PinUnlockResult.PinCorruptedOrMissing
        }
        val matched = verifyPin(pin)
        if (!matched) {
            val attempts = cur.failedPinAttempts + 1
            val backoff = computeBackoffMs(attempts)
            val until = if (backoff > 0L) now + backoff else 0L
            pinStorage.saveFailedAttempts(attempts)
            pinStorage.saveLockoutUntilMs(until)
            _state.value = cur.copy(
                isLocked = true,
                failedPinAttempts = attempts,
                lockoutUntilMs = until,
                errorKind = if (backoff > 0L) LockErrorKind.LOCKED_OUT else LockErrorKind.WRONG_PIN,
                customErrorMessage = null,
            )
            return PinUnlockResult.WrongPin(attempts, backoff)
        }

        pinStorage.saveFailedAttempts(0)
        pinStorage.saveLockoutUntilMs(0L)
        _state.value = cur.copy(
            isLocked = false,
            failedPinAttempts = 0,
            lockoutUntilMs = 0L,
            biometricAllowedNow = cur.biometricEnabled,
            errorKind = LockErrorKind.NONE,
            customErrorMessage = null,
        )
        return PinUnlockResult.Unlocked
    }

    fun onBiometricPromptOutcome(succeeded: Boolean, errorMessage: String? = null): Boolean {
        val cur = _state.value
        if (!succeeded) {
            _state.value = cur.copy(
                isLocked = true,
                errorKind = LockErrorKind.BIOMETRIC_FAILED,
                customErrorMessage = errorMessage,
            )
            return false
        }
        pinStorage.saveFailedAttempts(0)
        pinStorage.saveLockoutUntilMs(0L)
        _state.value = cur.copy(
            isLocked = false,
            failedPinAttempts = 0,
            lockoutUntilMs = 0L,
            errorKind = LockErrorKind.NONE,
            customErrorMessage = null,
        )
        return true
    }

    fun onBiometricUnavailable(reason: String? = null) {
        _state.value = _state.value.copy(
            isLocked = true,
            biometricAllowedNow = false,
            errorKind = LockErrorKind.BIOMETRIC_UNAVAILABLE,
            customErrorMessage = reason,
        )
    }

    fun lockApp() {
        val cur = _state.value
        _state.value = cur.copy(
            isLocked = true,
            biometricAllowedNow = cur.biometricEnabled && cur.pinConfigured,
            errorKind = LockErrorKind.NONE,
            customErrorMessage = null,
        )
    }

    private fun readPinEnvelope(): PinScryptEnvelope? {
        val raw = pinStorage.loadEnvelopeJson()?.trim().orEmpty()
        if (raw.isEmpty()) return null
        return try {
            val env = json.decodeFromString(PinScryptEnvelope.serializer(), raw)
            val memBytes = 128L * env.scryptN * env.scryptR * env.scryptP
            if (env.scryptN < 1024 || memBytes > 32L * 1024L * 1024L || env.keyLen != 32) null else env
        } catch (_: Exception) {
            null
        }
    }

    private fun derivePinScrypt(
        pin: String,
        salt: ByteArray,
        n: Int = 16384,
        r: Int = 8,
        p: Int = 1,
        keyLen: Int = 32,
    ): ByteArray {
        val nfc = Normalizer.normalize(pin, Normalizer.Form.NFC)
        val bytes = nfc.toByteArray(Charsets.UTF_8)
        return try {
            SCrypt.generate(bytes, salt, n, r, p, keyLen)
        } finally {
            bytes.fill(0)
        }
    }

    companion object {
        const val MAX_FREE_ATTEMPTS = 5
        const val BASE_BACKOFF_MS = 15_000L
        const val MAX_BACKOFF_MS = 900_000L
        const val DEFAULT_EXTERNAL_ACTIVITY_GRACE_MS = 60_000L
        private val RNG = SecureRandom()

        /** Exponential backoff starting on the 5th failed attempt: 15s, 30s, 60s, 120s, 240s, 480s, 900s. */
        fun computeBackoffMs(failedAttempts: Int): Long {
            if (failedAttempts < MAX_FREE_ATTEMPTS) return 0L
            val shift = (failedAttempts - MAX_FREE_ATTEMPTS).coerceAtMost(6)
            return (BASE_BACKOFF_MS shl shift).coerceAtMost(MAX_BACKOFF_MS)
        }
    }
}
