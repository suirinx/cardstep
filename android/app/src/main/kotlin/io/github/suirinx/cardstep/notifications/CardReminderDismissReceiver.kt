package io.github.suirinx.cardstep.notifications

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import io.github.suirinx.cardstep.data.repository.VaultBootState
import io.github.suirinx.cardstep.viewmodel.CardStepAppContainer

/** Internal non-exported receiver handling 1-tap dismissal on CardStep due reminders. */
class CardReminderDismissReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != ACTION_DISMISS) return
        val keys = intent.getStringArrayListExtra(EXTRA_DEDUPE_KEYS).orEmpty()
        if (keys.isNotEmpty()) {
            val container = CardStepAppContainer.getInstance(context.applicationContext)
            if (container.repository.bootState.value is VaultBootState.Loading) {
                container.repository.boot()
            }
            if (container.repository.bootState.value is VaultBootState.Healthy) {
                runCatching { container.repository.dismissReminderKeys(keys) }
            }
        }
        NotificationManagerCompat.from(context).cancel(CardReminderWorker.NOTIFICATION_ID)
    }

    companion object {
        const val ACTION_DISMISS = "io.github.suirinx.cardstep.ACTION_DISMISS_REMINDER"
        const val EXTRA_DEDUPE_KEYS = "dedupe_keys"
    }
}
