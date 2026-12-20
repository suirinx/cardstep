package io.github.suirinx.cardstep.notifications

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import io.github.suirinx.cardstep.MainActivity
import io.github.suirinx.cardstep.R
import io.github.suirinx.cardstep.data.repository.AppLocale
import io.github.suirinx.cardstep.data.repository.VaultBootState
import io.github.suirinx.cardstep.viewmodel.CardStepAppContainer
import java.time.LocalDate
import java.util.concurrent.TimeUnit

/**
 * Periodic WorkManager worker posting strictly privacy-safe due & statement-day notifications
 * (zero amounts, limits, last4, memos, or canary values).
 */
class CardReminderWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val container = CardStepAppContainer.getInstance(applicationContext)
        val prefs = container.preferencesRepo.preferences.value
        if (!prefs.remindersEnabled) {
            NotificationManagerCompat.from(applicationContext).cancel(NOTIFICATION_ID)
            return Result.success()
        }
        if (container.repository.bootState.value is VaultBootState.Loading) {
            container.repository.boot()
        }
        if (container.repository.bootState.value !is VaultBootState.Healthy) {
            return Result.success()
        }
        val snapshot = container.repository.reload()
        val items = CardReminderEngine.evaluate(snapshot, LocalDate.now())
        val isZh = prefs.locale == AppLocale.ZH_CN
        val content = CardReminderEngine.formatSafeNotification(
            items = items,
            isChinese = isZh,
            privacyMasked = prefs.privacyMasked || container.lockManager.isLocked,
        ) ?: return Result.success()

        postNotification(applicationContext, content, isZh)
        return Result.success()
    }

    companion object {
        const val CHANNEL_ID = "cardstep_due_reminders"
        const val NOTIFICATION_ID = 41001
        private const val WORK_NAME = "cardstep_periodic_reminders"

        fun schedule(context: Context) {
            val request = PeriodicWorkRequestBuilder<CardReminderWorker>(6, TimeUnit.HOURS).build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                request,
            )
        }

        fun ensureChannel(context: Context, isChinese: Boolean) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val name = if (isChinese) "还款与账单提醒" else "Repayment & Statement Reminders"
            val desc = if (isChinese) {
                "信用卡到期还款与账单日隐私安全提醒（不展示金额与备注）"
            } else {
                "Privacy-safe due date and statement day reminders (no amounts or memos)"
            }
            val channel = NotificationChannel(CHANNEL_ID, name, NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = desc
            }
            nm.createNotificationChannel(channel)
        }

        fun postNotification(context: Context, content: SafeNotificationContent, isChinese: Boolean) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val granted = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.POST_NOTIFICATIONS,
                ) == PackageManager.PERMISSION_GRANTED
                if (!granted) return
            }
            ensureChannel(context, isChinese)
            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val openPending = PendingIntent.getActivity(
                context,
                1,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val dismissIntent = Intent(context, CardReminderDismissReceiver::class.java).apply {
                action = CardReminderDismissReceiver.ACTION_DISMISS
                putStringArrayListExtra(
                    CardReminderDismissReceiver.EXTRA_DEDUPE_KEYS,
                    ArrayList(content.dedupeKeys),
                )
            }
            val dismissPending = PendingIntent.getBroadcast(
                context,
                2,
                dismissIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val dismissLabel = if (isChinese) "已知晓" else "Dismiss"
            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification_card)
                .setContentTitle(content.title)
                .setContentText(content.body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(content.body))
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setAutoCancel(true)
                .setContentIntent(openPending)
                .addAction(0, dismissLabel, dismissPending)
                .build()

            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, notification)
        }
    }
}
