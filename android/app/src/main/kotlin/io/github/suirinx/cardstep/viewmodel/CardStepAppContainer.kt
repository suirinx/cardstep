package io.github.suirinx.cardstep.viewmodel

import android.content.Context
import io.github.suirinx.cardstep.data.repository.CardStepRepository
import io.github.suirinx.cardstep.data.repository.PreferencesRepository
import io.github.suirinx.cardstep.security.DeviceLockManager
import io.github.suirinx.cardstep.sync.CardSyncClient
import io.github.suirinx.cardstep.update.CardReleaseUpdates
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext

/** Process-scoped dependency container for CardStep Android. */
class CardStepAppContainer(
    val appContext: Context,
    val preferencesRepo: PreferencesRepository = PreferencesRepository(appContext),
    val repository: CardStepRepository = CardStepRepository(appContext),
    val lockManager: DeviceLockManager = DeviceLockManager(preferencesRepo),
    val syncClient: CardSyncClient = CardSyncClient(),
) {
    private val _bootReady = MutableStateFlow(false)
    val bootReady: StateFlow<Boolean> = _bootReady.asStateFlow()

    private val _sensitiveScreenActive = MutableStateFlow(false)
    val sensitiveScreenActive: StateFlow<Boolean> = _sensitiveScreenActive.asStateFlow()

    private val _pendingPairingUri = MutableStateFlow<String?>(null)
    val pendingPairingUri: StateFlow<String?> = _pendingPairingUri.asStateFlow()

    @Volatile
    private var lockInitialized = false

    fun ensureLockInitialized() {
        if (lockInitialized) return
        synchronized(this) {
            if (lockInitialized) return
            val prefs = preferencesRepo.preferences.value
            lockManager.initialize(
                pinLockEnabled = prefs.pinLockEnabled,
                biometricLockEnabled = prefs.biometricLockEnabled,
            )
            lockInitialized = true
        }
    }

    suspend fun boot() {
        ensureLockInitialized()
        if (_bootReady.value) return
        withContext(Dispatchers.IO) {
            repository.boot()
        }
        _bootReady.value = true
    }

    fun setSensitiveScreenActive(active: Boolean) {
        _sensitiveScreenActive.value = active
    }

    fun submitPendingPairingUri(uri: String) {
        _pendingPairingUri.value = uri
    }

    fun consumePendingPairingUri(): String? {
        val current = _pendingPairingUri.value
        _pendingPairingUri.value = null
        return current
    }

    /** Releases SQLite page caches and idle HTTP connection pools under memory pressure. */
    fun trimMemory() {
        repository.shrinkMemory()
        syncClient.trimMemory()
        CardReleaseUpdates.trimMemory()
    }

    companion object {
        @Volatile
        private var instance: CardStepAppContainer? = null

        fun getInstanceOrNull(): CardStepAppContainer? = instance

        fun getInstance(context: Context): CardStepAppContainer {
            return instance ?: synchronized(this) {
                instance ?: CardStepAppContainer(context.applicationContext).also { instance = it }
            }
        }
    }
}
