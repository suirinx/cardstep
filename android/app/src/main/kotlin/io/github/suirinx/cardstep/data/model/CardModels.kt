package io.github.suirinx.cardstep.data.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

const val CARDSTEP_APP_ID = "io.github.suirinx.cardstep"

object TxType {
    const val SPEND = "spend"
    const val REFUND = "refund"
    const val FEE = "fee"
    const val INTEREST = "interest"
    const val REPAYMENT = "repayment"
    const val STATEMENT_ADJUSTMENT = "statement_adjustment"
    val ALL = listOf(SPEND, REFUND, FEE, INTEREST, REPAYMENT, STATEMENT_ADJUSTMENT)
    val DEBITS = setOf(SPEND, FEE, INTEREST, STATEMENT_ADJUSTMENT)
    val CREDITS = setOf(REFUND, REPAYMENT)
}

object StatementStatus {
    const val OPEN = "open"
    const val PARTIAL = "partial"
    const val PAID = "paid"
    const val OVERDUE = "overdue"
}

object InstallmentStatus {
    const val ACTIVE = "active"
    const val COMPLETED = "completed"
    const val CANCELLED = "cancelled"
}

object AnnualFeeMode {
    const val NONE = "none"
    const val SWIPE_COUNT = "swipe_count"
    const val SPEND_AMOUNT = "spend_amount"
    const val FIXED = "fixed"
    val ALL = listOf(NONE, SWIPE_COUNT, SPEND_AMOUNT, FIXED)
}

object RepayMode {
    const val MANUAL = "manual"
    const val AUTO_DEBIT = "auto_debit"
}

/** Row of `credit_cards`; property order mirrors schema column order (used by the merge tiebreak). */
@Serializable
data class CreditCard(
    val id: String,
    val name: String,
    val issuer: String = "",
    val last4: String = "",
    val currency: String = "CNY",
    @SerialName("credit_limit_minor") val creditLimitMinor: Long = 0,
    @SerialName("billing_day") val billingDay: Int,
    @SerialName("due_day") val dueDay: Int,
    @SerialName("repay_mode") val repayMode: String = RepayMode.MANUAL,
    @SerialName("remind_days_json") val remindDaysJson: String = "[3,1,0]",
    @SerialName("reminder_enabled") val reminderEnabled: Int = 1,
    @SerialName("annual_fee_mode") val annualFeeMode: String = AnnualFeeMode.NONE,
    @SerialName("annual_fee_minor") val annualFeeMinor: Long = 0,
    @SerialName("annual_fee_target_count") val annualFeeTargetCount: Long = 0,
    @SerialName("annual_fee_target_minor") val annualFeeTargetMinor: Long = 0,
    @SerialName("annual_fee_cycle_start") val annualFeeCycleStart: String = "",
    @SerialName("annual_fee_manual_swipes") val annualFeeManualSwipes: Long = 0,
    @SerialName("annual_fee_waived") val annualFeeWaived: Int = 0,
    @SerialName("accent_color") val accentColor: String = "#D6B872",
    val memo: String = "",
    @SerialName("sort_order") val sortOrder: Long = 0,
    @SerialName("archived_at") val archivedAt: String? = null,
    @SerialName("created_at") val createdAt: String,
    @SerialName("updated_at") val updatedAt: String,
) {
    val isArchived: Boolean get() = archivedAt != null
    val isReminderEnabled: Boolean get() = reminderEnabled != 0

    fun columns(): List<Any?> = listOf(
        id, name, issuer, last4, currency, creditLimitMinor, billingDay.toLong(), dueDay.toLong(), repayMode,
        remindDaysJson, reminderEnabled.toLong(), annualFeeMode, annualFeeMinor, annualFeeTargetCount,
        annualFeeTargetMinor, annualFeeCycleStart, annualFeeManualSwipes, annualFeeWaived.toLong(), accentColor,
        memo, sortOrder, archivedAt, createdAt, updatedAt,
    )

    /** Parses `remind_days_json` leniently; invalid content falls back to the default `[3,1,0]`. */
    fun remindDays(): List<Int> = parseRemindDays(remindDaysJson)

    companion object {
        fun parseRemindDays(raw: String): List<Int> {
            val body = raw.trim().removePrefix("[").removeSuffix("]").trim()
            if (body.isEmpty()) return emptyList()
            val parsed = body.split(',').map { it.trim().toIntOrNull() }
            if (parsed.any { it == null || it !in 0..31 }) return listOf(3, 1, 0)
            return parsed.filterNotNull().distinct().sortedDescending()
        }

        fun encodeRemindDays(days: List<Int>): String =
            days.filter { it in 0..31 }.distinct().sortedDescending().joinToString(",", "[", "]")
    }
}

@Serializable
data class CardTransaction(
    val id: String,
    @SerialName("card_id") val cardId: String,
    @SerialName("tx_type") val txType: String,
    @SerialName("tx_date") val txDate: String,
    @SerialName("amount_minor") val amountMinor: Long,
    val currency: String = "CNY",
    val category: String = "general",
    val merchant: String = "",
    val note: String = "",
    @SerialName("reverses_tx_id") val reversesTxId: String? = null,
    @SerialName("statement_id") val statementId: String? = null,
    @SerialName("created_at") val createdAt: String,
    @SerialName("updated_at") val updatedAt: String,
) {
    fun columns(): List<Any?> = listOf(
        id, cardId, txType, txDate, amountMinor, currency, category, merchant, note,
        reversesTxId, statementId, createdAt, updatedAt,
    )
}

@Serializable
data class CardStatement(
    val id: String,
    @SerialName("card_id") val cardId: String,
    @SerialName("cycle_month") val cycleMonth: String,
    @SerialName("statement_date") val statementDate: String,
    @SerialName("due_date") val dueDate: String,
    @SerialName("statement_total_minor") val statementTotalMinor: Long,
    @SerialName("min_payment_minor") val minPaymentMinor: Long = 0,
    @SerialName("paid_minor") val paidMinor: Long = 0,
    val status: String = StatementStatus.OPEN,
    val note: String = "",
    @SerialName("created_at") val createdAt: String,
    @SerialName("updated_at") val updatedAt: String,
) {
    val remainingMinor: Long get() = (statementTotalMinor - paidMinor).coerceAtLeast(0)

    fun columns(): List<Any?> = listOf(
        id, cardId, cycleMonth, statementDate, dueDate, statementTotalMinor, minPaymentMinor, paidMinor,
        status, note, createdAt, updatedAt,
    )
}

@Serializable
data class InstallmentPlan(
    val id: String,
    @SerialName("card_id") val cardId: String,
    val title: String,
    @SerialName("total_principal_minor") val totalPrincipalMinor: Long,
    @SerialName("total_terms") val totalTerms: Int,
    @SerialName("paid_terms") val paidTerms: Int = 0,
    @SerialName("monthly_principal_minor") val monthlyPrincipalMinor: Long,
    @SerialName("monthly_fee_minor") val monthlyFeeMinor: Long = 0,
    @SerialName("start_month") val startMonth: String,
    val status: String = InstallmentStatus.ACTIVE,
    val note: String = "",
    @SerialName("created_at") val createdAt: String,
    @SerialName("updated_at") val updatedAt: String,
) {
    fun columns(): List<Any?> = listOf(
        id, cardId, title, totalPrincipalMinor, totalTerms.toLong(), paidTerms.toLong(), monthlyPrincipalMinor,
        monthlyFeeMinor, startMonth, status, note, createdAt, updatedAt,
    )
}

@Serializable
data class ReminderDismissal(
    @SerialName("dedupe_key") val dedupeKey: String,
    @SerialName("dismissed_at") val dismissedAt: String,
)

/** `CardStepSyncEnvelopeV1` exchanged over WebDAV / LAN inside a `CSSYNC01` container. */
@Serializable
data class CardStepSyncEnvelopeV1(
    val schemaVersion: Int = 1,
    val appId: String = CARDSTEP_APP_ID,
    val deviceId: String = "",
    val exportedAt: String = "",
    val cards: List<CreditCard> = emptyList(),
    val statements: List<CardStatement> = emptyList(),
    val transactions: List<CardTransaction> = emptyList(),
    val installments: List<InstallmentPlan> = emptyList(),
    val dismissals: List<ReminderDismissal> = emptyList(),
)

/** Immutable in-memory snapshot of the whole local ledger. */
data class LedgerSnapshot(
    val cards: List<CreditCard> = emptyList(),
    val statements: List<CardStatement> = emptyList(),
    val transactions: List<CardTransaction> = emptyList(),
    val installments: List<InstallmentPlan> = emptyList(),
    val dismissals: List<ReminderDismissal> = emptyList(),
) {
    val activeCards: List<CreditCard> get() = cards.filter { !it.isArchived }
    val dismissedKeys: Set<String> get() = dismissals.mapTo(HashSet()) { it.dedupeKey }
}
