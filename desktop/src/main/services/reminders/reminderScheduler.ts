// Privacy-safe OS due & statement reminder scheduler.
// Contract §6: OS notifications MUST NEVER include amounts, credit limits, last4, memos, or canary 8362517.
import { PRIVACY_CANARY, type AppLocale, type DueAlert } from '../../../shared/types'

export interface NotificationPayload {
  title: string
  body: string
}

/**
 * Formats a strictly privacy-safe OS notification payload.
 * Never embeds amounts, credit limits, last4 digits, memos, or canary strings.
 */
export function formatPrivacySafeNotification(
  alert: DueAlert,
  cardName: string,
  locale: AppLocale,
  privacyMode: boolean
): NotificationPayload {
  const safeName = cardName
    .replaceAll(PRIVACY_CANARY, '')
    .replace(/\b\d{4,}\b/g, '')
    .trim()

  if (privacyMode || !safeName) {
    if (locale === 'en') {
      if (alert.kind === 'overdue') {
        return {
          title: 'CardStep · Payment Reminder',
          body: 'A card statement is past due. Open CardStep to review.'
        }
      }
      if (alert.kind === 'statement_today') {
        return {
          title: 'CardStep · Statement Day',
          body: 'A card statement closes today. Open CardStep to review.'
        }
      }
      return {
        title: 'CardStep · Payment Due Soon',
        body: 'A credit card payment is coming due. Open CardStep to review.'
      }
    }
    if (alert.kind === 'overdue') {
      return {
        title: '卡阶 · 还款提醒',
        body: '您有账单已过还款日，请打开卡阶核对。'
      }
    }
    if (alert.kind === 'statement_today') {
      return {
        title: '卡阶 · 账单日提醒',
        body: '今日有卡片出账，请打开卡阶核对。'
      }
    }
    return {
      title: '卡阶 · 还款日临近',
      body: '您有信用卡即将到期，请打开卡阶核对。'
    }
  }

  if (locale === 'en') {
    if (alert.kind === 'overdue') {
      return {
        title: 'CardStep · Overdue Statement',
        body: `${safeName} statement (${alert.dueDate}) is past due.`
      }
    }
    if (alert.kind === 'statement_today') {
      return {
        title: 'CardStep · Statement Day',
        body: `${safeName} billing statement closes today (${alert.dueDate}).`
      }
    }
    const timing =
      alert.daysUntilDue === 0
        ? 'due today'
        : alert.daysUntilDue === 1
          ? 'due tomorrow'
          : `due in ${alert.daysUntilDue} days`
    return {
      title: 'CardStep · Repayment Reminder',
      body: `${safeName} is ${timing} (${alert.dueDate}).`
    }
  }

  if (alert.kind === 'overdue') {
    return {
      title: '卡阶 · 逾期提醒',
      body: `「${safeName}」账单已过还款日（${alert.dueDate}），请及时核对。`
    }
  }
  if (alert.kind === 'statement_today') {
    return {
      title: '卡阶 · 账单日提醒',
      body: `「${safeName}」今日出账（${alert.dueDate}），可前往核对账单。`
    }
  }
  const timingZh =
    alert.daysUntilDue === 0
      ? '今日到期'
      : alert.daysUntilDue === 1
        ? '明日到期'
        : `距还款日还有 ${alert.daysUntilDue} 天`
  return {
    title: '卡阶 · 还款提醒',
    body: `「${safeName}」${timingZh}（${alert.dueDate}）。`
  }
}

export interface ReminderScanContext {
  getAlerts: () => {
    today: string
    alerts: DueAlert[]
    cardNames: Map<string, string>
    locale: AppLocale
    privacyMode: boolean
    remindersEnabled: boolean
  }
  sendNotification: (payload: NotificationPayload) => void
}

export class ReminderScheduler {
  private readonly ctx: ReminderScanContext
  private timer: ReturnType<typeof setInterval> | null = null
  private lastDay = ''
  private readonly firedKeys = new Set<string>()

  constructor(ctx: ReminderScanContext) {
    this.ctx = ctx
  }

  start(intervalMs = 30 * 60_000): void {
    this.stop()
    this.scanNow()
    this.timer = setInterval(() => {
      this.scanNow()
    }, intervalMs)
    if (typeof this.timer.unref === 'function') {
      this.timer.unref()
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  scanNow(): number {
    const { today, alerts, cardNames, locale, privacyMode, remindersEnabled } = this.ctx.getAlerts()
    if (!remindersEnabled) return 0

    if (today !== this.lastDay) {
      this.firedKeys.clear()
      this.lastDay = today
    }

    let sent = 0
    for (const alert of alerts) {
      if (this.firedKeys.has(alert.dedupeKey)) continue
      const cardName = cardNames.get(alert.cardId) ?? ''
      const payload = formatPrivacySafeNotification(alert, cardName, locale, privacyMode)
      this.ctx.sendNotification(payload)
      this.firedKeys.add(alert.dedupeKey)
      sent += 1
    }
    return sent
  }
}
