package io.github.suirinx.cardstep

import android.app.Application
import android.content.ComponentCallbacks2
import io.github.suirinx.cardstep.viewmodel.CardStepAppContainer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Custom Application class for CardStep Android.
 * Releases SQLite page-cache memory (`PRAGMA shrink_memory`) and evicts idle OkHttp pools under
 * OS memory pressure without blocking the main thread or forcing lazy initialization.
 */
class CardStepApplication : Application() {

    private val trimScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
            val container = CardStepAppContainer.getInstanceOrNull() ?: return
            trimScope.launch {
                container.trimMemory()
            }
        }
    }
}
