package io.github.suirinx.cardstep.domain

import io.github.suirinx.cardstep.data.model.AnnualFeeMode
import io.github.suirinx.cardstep.data.model.CardStatement
import io.github.suirinx.cardstep.data.model.CardTransaction
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.InstallmentPlan
import io.github.suirinx.cardstep.data.model.InstallmentStatus
import io.github.suirinx.cardstep.data.model.StatementStatus
import io.github.suirinx.cardstep.data.model.TxType
import java.time.LocalDate
import java.time.YearMonth

/** Raised when a repayment exceeds the remaining balance of its statement (contract §2). */
class OverpaymentException(val remainingMinor: Long, val attemptedMinor: Long) :
    IllegalArgumentException("OVERPAYMENT_ERROR") {
    val code: String get() = CODE

    companion object {
        const val CODE = "OVERPAYMENT_ERROR"
    }
}

data class CardBalance(
    val cardId: String,
    val txNetDebtMinor: Long,
    val openStatementsRemainingMinor: Long,
    val effectiveUsedMinor: Long,
    val creditLimitMinor: Long,
    val availableLimitMinor: Long,
    val utilizationBps: Long,
)

data class PortfolioTotals(
    val totalLimitMinor: Long,
    val totalUsedMinor: Long,
    val totalAvailableMinor: Long,
    val utilizationBps: Long,
)

data class AnnualFeeProgress(
    val mode: String,
    val windowStart: LocalDate,
    val windowEndExclusive: LocalDate,
    val current: Long,
    val target: Long,
    val met: Boolean,
    val remaining: Long,
    /** Progress in basis points (0..10000). */
    val progressBps: Long,
    val waived: Boolean,
)

data class InstallmentProgress(
    val planId: String,
    val remainingTerms: Int,
    val paidPrincipalMinor: Long,
    val remainingPrincipalMinor: Long,
    val nextTermPrincipalMinor: Long,
    val monthlyBurdenMinor: Long,
    val endMonth: YearMonth?,
)

data class MonthlySpend(
    val month: String,
    val currency: String,
    val spendMinor: Long,
    val refundMinor: Long,
    val count: Int,
)

/** Pure exact-Long ledger math (contract §2). All additions are overflow-checked. */
object CardLedgerEngine {

    /** Ids excluded from active totals: reversed originals AND the reversal rows themselves. */
    fun inactiveIds(transactions: List<CardTransaction>): Set<String> {
        val out = HashSet<String>()
        for (t in transactions) {
            val target = t.reversesTxId ?: continue
            out += target
            out += t.id
        }
        return out
    }

    fun activeTransactions(transactions: List<CardTransaction>): List<CardTransaction> {
        val inactive = inactiveIds(transactions)
        return transactions.filter { it.id !in inactive && it.reversesTxId == null }
    }

    fun txNetDebtMinor(cardId: String, transactions: List<CardTransaction>): Long {
        var debit = 0L
        var credit = 0L
        for (t in activeTransactions(transactions)) {
            if (t.cardId != cardId) continue
            when (t.txType) {
                in TxType.DEBITS -> debit = Math.addExact(debit, t.amountMinor)
                in TxType.CREDITS -> credit = Math.addExact(credit, t.amountMinor)
            }
        }
        return (debit - credit).coerceAtLeast(0)
    }

    fun openStatementsRemainingMinor(cardId: String, statements: List<CardStatement>): Long {
        var sum = 0L
        for (s in statements) {
            if (s.cardId != cardId || s.status == StatementStatus.PAID) continue
            sum = Math.addExact(sum, s.remainingMinor)
        }
        return sum
    }

    fun utilizationBps(usedMinor: Long, limitMinor: Long): Long =
        if (limitMinor <= 0) 0 else Math.multiplyExact(usedMinor, 10_000L) / limitMinor

    fun balance(card: CreditCard, transactions: List<CardTransaction>, statements: List<CardStatement>): CardBalance {
        val txNet = txNetDebtMinor(card.id, transactions)
        val open = openStatementsRemainingMinor(card.id, statements)
        val used = maxOf(txNet, open)
        return CardBalance(
            cardId = card.id,
            txNetDebtMinor = txNet,
            openStatementsRemainingMinor = open,
            effectiveUsedMinor = used,
            creditLimitMinor = card.creditLimitMinor,
            availableLimitMinor = (card.creditLimitMinor - used).coerceAtLeast(0),
            utilizationBps = utilizationBps(used, card.creditLimitMinor),
        )
    }

    /** Totals across active cards, grouped by the given currency only (no FX conversion). */
    fun totals(balances: List<CardBalance>): PortfolioTotals {
        var limit = 0L
        var used = 0L
        var available = 0L
        for (b in balances) {
            limit = Math.addExact(limit, b.creditLimitMinor)
            used = Math.addExact(used, b.effectiveUsedMinor)
            available = Math.addExact(available, b.availableLimitMinor)
        }
        return PortfolioTotals(limit, used, available, utilizationBps(used, limit))
    }

    /** Overpayment conservation guard: throws [OverpaymentException] when `amount > total - paid`. */
    fun validateRepayment(statement: CardStatement, amountMinor: Long) {
        require(amountMinor > 0) { "amount must be positive" }
        val remaining = Math.subtractExact(statement.statementTotalMinor, statement.paidMinor)
        if (amountMinor > remaining) throw OverpaymentException(remaining.coerceAtLeast(0), amountMinor)
    }

    fun statusFor(totalMinor: Long, paidMinor: Long, dueDate: LocalDate?, today: LocalDate): String = when {
        paidMinor >= totalMinor -> StatementStatus.PAID
        dueDate != null && today.isAfter(dueDate) -> StatementStatus.OVERDUE
        paidMinor > 0 -> StatementStatus.PARTIAL
        else -> StatementStatus.OPEN
    }

    /** Returns the statement after applying a validated repayment of [amountMinor]. */
    fun applyRepayment(statement: CardStatement, amountMinor: Long, today: LocalDate, nowIso: String): CardStatement {
        validateRepayment(statement, amountMinor)
        val paid = Math.addExact(statement.paidMinor, amountMinor)
        return statement.copy(
            paidMinor = paid,
            status = statusFor(statement.statementTotalMinor, paid, CardTime.parseDate(statement.dueDate), today),
            updatedAt = nowIso,
        )
    }

    /** Statement paid amount after a repayment reversal (never below zero). */
    fun revertRepayment(statement: CardStatement, amountMinor: Long, today: LocalDate, nowIso: String): CardStatement {
        val paid = (statement.paidMinor - amountMinor).coerceAtLeast(0)
        return statement.copy(
            paidMinor = paid,
            status = statusFor(statement.statementTotalMinor, paid, CardTime.parseDate(statement.dueDate), today),
            updatedAt = nowIso,
        )
    }

    /** Builds an immutable reversal row for [original]; the original row is never mutated. */
    fun buildReversal(original: CardTransaction, newId: String, today: LocalDate, nowIso: String): CardTransaction {
        require(original.reversesTxId == null) { "cannot reverse a reversal" }
        return CardTransaction(
            id = newId,
            cardId = original.cardId,
            txType = original.txType,
            txDate = today.toString(),
            amountMinor = original.amountMinor,
            currency = original.currency,
            category = original.category,
            merchant = original.merchant,
            note = original.note,
            reversesTxId = original.id,
            statementId = original.statementId,
            createdAt = nowIso,
            updatedAt = nowIso,
        )
    }

    // ---- Annual fee waiver ------------------------------------------------------------------

    fun annualFeeWindow(card: CreditCard, today: LocalDate): Pair<LocalDate, LocalDate> {
        val anchor = CardTime.parseDate(card.annualFeeCycleStart) ?: LocalDate.of(today.year, 1, 1)
        var start = anchor
        if (start.isAfter(today)) {
            while (start.isAfter(today)) start = start.minusYears(1)
        } else {
            while (!start.plusYears(1).isAfter(today)) start = start.plusYears(1)
        }
        return start to start.plusYears(1)
    }

    fun annualFeeProgress(card: CreditCard, transactions: List<CardTransaction>, today: LocalDate): AnnualFeeProgress {
        val (start, end) = annualFeeWindow(card, today)
        val spends = activeTransactions(transactions).filter { t ->
            t.cardId == card.id && t.txType == TxType.SPEND &&
                CardTime.parseDate(t.txDate)?.let { !it.isBefore(start) && it.isBefore(end) } == true
        }
        val (current, target) = when (card.annualFeeMode) {
            AnnualFeeMode.SWIPE_COUNT -> Math.addExact(spends.size.toLong(), card.annualFeeManualSwipes) to card.annualFeeTargetCount
            AnnualFeeMode.SPEND_AMOUNT -> spends.fold(0L) { acc, t -> Math.addExact(acc, t.amountMinor) } to card.annualFeeTargetMinor
            else -> 0L to 0L
        }
        val trackable = card.annualFeeMode == AnnualFeeMode.SWIPE_COUNT || card.annualFeeMode == AnnualFeeMode.SPEND_AMOUNT
        val met = trackable && target > 0 && current >= target
        val bps = if (!trackable || target <= 0) 0 else (Math.multiplyExact(current.coerceAtMost(target), 10_000L) / target)
        return AnnualFeeProgress(
            mode = card.annualFeeMode,
            windowStart = start,
            windowEndExclusive = end,
            current = current,
            target = target,
            met = met,
            remaining = (target - current).coerceAtLeast(0),
            progressBps = bps,
            waived = card.annualFeeWaived != 0 || met,
        )
    }

    // ---- Installments -----------------------------------------------------------------------

    /** Principal of term [termIndex] (0-based); the final term absorbs the rounding remainder. */
    fun termPrincipal(plan: InstallmentPlan, termIndex: Int): Long {
        if (termIndex < 0 || termIndex >= plan.totalTerms) return 0
        val regular = plan.monthlyPrincipalMinor
        if (termIndex < plan.totalTerms - 1) return regular
        return (plan.totalPrincipalMinor - Math.multiplyExact(regular, (plan.totalTerms - 1).toLong())).coerceAtLeast(0)
    }

    fun installmentProgress(plan: InstallmentPlan): InstallmentProgress {
        val paidTerms = plan.paidTerms.coerceIn(0, plan.totalTerms)
        var paidPrincipal = 0L
        for (i in 0 until paidTerms) paidPrincipal = Math.addExact(paidPrincipal, termPrincipal(plan, i))
        val remainingPrincipal = (plan.totalPrincipalMinor - paidPrincipal).coerceAtLeast(0)
        val active = plan.status == InstallmentStatus.ACTIVE && paidTerms < plan.totalTerms
        val next = if (active) termPrincipal(plan, paidTerms) else 0
        return InstallmentProgress(
            planId = plan.id,
            remainingTerms = plan.totalTerms - paidTerms,
            paidPrincipalMinor = paidPrincipal,
            remainingPrincipalMinor = if (plan.status == InstallmentStatus.CANCELLED) 0 else remainingPrincipal,
            nextTermPrincipalMinor = next,
            monthlyBurdenMinor = if (active) Math.addExact(next, plan.monthlyFeeMinor) else 0,
            endMonth = CardTime.parseYm(plan.startMonth)?.plusMonths((plan.totalTerms - 1).toLong()),
        )
    }

    /** Suggested equal monthly principal (ceil division keeps the last term `<=` regular). */
    fun suggestedMonthlyPrincipal(totalPrincipalMinor: Long, totalTerms: Int): Long {
        require(totalPrincipalMinor > 0 && totalTerms in 1..120)
        return (totalPrincipalMinor + totalTerms - 1) / totalTerms
    }

    fun markTermPaid(plan: InstallmentPlan, nowIso: String): InstallmentPlan {
        require(plan.status == InstallmentStatus.ACTIVE) { "plan is not active" }
        val paid = (plan.paidTerms + 1).coerceAtMost(plan.totalTerms)
        return plan.copy(
            paidTerms = paid,
            status = if (paid >= plan.totalTerms) InstallmentStatus.COMPLETED else InstallmentStatus.ACTIVE,
            updatedAt = nowIso,
        )
    }

    fun monthlyInstallmentBurden(plans: List<InstallmentPlan>): Long =
        plans.fold(0L) { acc, p -> Math.addExact(acc, installmentProgress(p).monthlyBurdenMinor) }

    // ---- Analytics --------------------------------------------------------------------------

    fun monthlySpend(transactions: List<CardTransaction>, cardId: String? = null): List<MonthlySpend> =
        activeTransactions(transactions)
            .filter { cardId == null || it.cardId == cardId }
            .groupBy { it.txDate.take(7) to it.currency }
            .map { (key, rows) ->
                val (month, currency) = key
                MonthlySpend(
                    month = month,
                    currency = currency,
                    spendMinor = rows.filter { it.txType == TxType.SPEND }.fold(0L) { a, t -> Math.addExact(a, t.amountMinor) },
                    refundMinor = rows.filter { it.txType == TxType.REFUND }.fold(0L) { a, t -> Math.addExact(a, t.amountMinor) },
                    count = rows.count { it.txType == TxType.SPEND },
                )
            }
            .sortedWith(compareByDescending<MonthlySpend> { it.month }.thenBy { it.currency })
}
