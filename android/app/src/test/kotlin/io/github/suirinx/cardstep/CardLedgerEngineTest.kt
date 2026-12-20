package io.github.suirinx.cardstep

import io.github.suirinx.cardstep.data.model.AnnualFeeMode
import io.github.suirinx.cardstep.data.model.CardStatement
import io.github.suirinx.cardstep.data.model.CardTransaction
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.InstallmentPlan
import io.github.suirinx.cardstep.data.model.InstallmentStatus
import io.github.suirinx.cardstep.data.model.StatementStatus
import io.github.suirinx.cardstep.data.model.TxType
import io.github.suirinx.cardstep.domain.CardLedgerEngine
import io.github.suirinx.cardstep.domain.Money
import io.github.suirinx.cardstep.domain.MoneyParseException
import io.github.suirinx.cardstep.domain.OverpaymentException
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class CardLedgerEngineTest {

    private val ts = "2026-03-01T10:00:00.000Z"

    private fun card(
        id: String = "c1",
        limit: Long = 1_000_000L,
        feeMode: String = AnnualFeeMode.NONE,
        targetCount: Long = 0,
        targetMinor: Long = 0,
        manualSwipes: Long = 0,
        cycleStart: String = "",
    ) = CreditCard(
        id = id,
        name = "Gold",
        creditLimitMinor = limit,
        billingDay = 5,
        dueDay = 25,
        annualFeeMode = feeMode,
        annualFeeTargetCount = targetCount,
        annualFeeTargetMinor = targetMinor,
        annualFeeManualSwipes = manualSwipes,
        annualFeeCycleStart = cycleStart,
        createdAt = ts,
        updatedAt = ts,
    )

    private fun tx(
        id: String,
        type: String,
        amount: Long,
        date: String = "2026-03-10",
        reverses: String? = null,
        stmtId: String? = null,
    ) = CardTransaction(
        id = id,
        cardId = "c1",
        txType = type,
        txDate = date,
        amountMinor = amount,
        reversesTxId = reverses,
        statementId = stmtId,
        createdAt = ts,
        updatedAt = ts,
    )

    @Test
    fun moneyParsing_enforcesExactCurrencyDecimals() {
        assertEquals(123450L, Money.parseMinor("1,234.50", "CNY"))
        assertEquals(5000L, Money.parseMinor("5000", "JPY"))
        assertEquals("¥1,234.50", Money.format(123450L, "CNY"))
        assertEquals("JP¥5,000", Money.format(5000L, "JPY"))
        assertThrows(MoneyParseException::class.java) { Money.parseMinor("12.345", "CNY") }
        assertThrows(MoneyParseException::class.java) { Money.parseMinor("10.5", "JPY") }
        assertThrows(MoneyParseException::class.java) { Money.parseMinor("-5", "CNY") }
    }

    @Test
    fun balance_usesMaxOfTxNetAndOpenStatementsAndExcludesReversedRows() {
        val c = card(limit = 1_000_000L)
        val spend1 = tx("t1", TxType.SPEND, 300_000L)
        val spend2 = tx("t2", TxType.SPEND, 200_000L)
        val rev2 = CardLedgerEngine.buildReversal(spend2, "t2-rev", LocalDate.of(2026, 3, 12), ts)
        val refund = tx("t3", TxType.REFUND, 50_000L)
        val stmt = CardStatement(
            id = "s1",
            cardId = "c1",
            cycleMonth = "2026-03",
            statementDate = "2026-03-05",
            dueDate = "2026-03-25",
            statementTotalMinor = 400_000L,
            paidMinor = 100_000L,
            status = StatementStatus.PARTIAL,
            createdAt = ts,
            updatedAt = ts,
        )

        // Active tx net = 300_000 - 50_000 = 250_000 (spend2 + rev2 excluded). Open statement remaining = 300_000 -> effectiveUsed = 300_000!
        val bal = CardLedgerEngine.balance(c, listOf(spend1, spend2, rev2, refund), listOf(stmt))
        assertEquals(250_000L, bal.txNetDebtMinor)
        assertEquals(300_000L, bal.openStatementsRemainingMinor)
        assertEquals(300_000L, bal.effectiveUsedMinor)
        assertEquals(700_000L, bal.availableLimitMinor)
        assertEquals(3000L, bal.utilizationBps)
    }

    @Test
    fun overpaymentGuard_blocksExcessRepaymentAndUpdatesStatusCleanly() {
        val stmt = CardStatement(
            id = "s1",
            cardId = "c1",
            cycleMonth = "2026-03",
            statementDate = "2026-03-05",
            dueDate = "2026-03-25",
            statementTotalMinor = 50_000L,
            paidMinor = 20_000L,
            status = StatementStatus.PARTIAL,
            createdAt = ts,
            updatedAt = ts,
        )
        val ex = assertThrows(OverpaymentException::class.java) {
            CardLedgerEngine.applyRepayment(stmt, 30_001L, LocalDate.of(2026, 3, 20), ts)
        }
        assertEquals("OVERPAYMENT_ERROR", ex.code)
        assertEquals(30_000L, ex.remainingMinor)

        val paid = CardLedgerEngine.applyRepayment(stmt, 30_000L, LocalDate.of(2026, 3, 20), ts)
        assertEquals(50_000L, paid.paidMinor)
        assertEquals(StatementStatus.PAID, paid.status)

        val reverted = CardLedgerEngine.revertRepayment(paid, 30_000L, LocalDate.of(2026, 3, 26), ts)
        assertEquals(20_000L, reverted.paidMinor)
        assertEquals(StatementStatus.OVERDUE, reverted.status)
    }

    @Test
    fun installments_absorbRoundingRemainderAndCompleteOnFinalTerm() {
        val total = 100_000L // 1000.00 across 3 terms: suggested monthly = 33334, last = 33332
        val monthly = CardLedgerEngine.suggestedMonthlyPrincipal(total, 3)
        assertEquals(33_334L, monthly)
        var plan = InstallmentPlan(
            id = "p1",
            cardId = "c1",
            title = "Laptop",
            totalPrincipalMinor = total,
            totalTerms = 3,
            paidTerms = 0,
            monthlyPrincipalMinor = monthly,
            monthlyFeeMinor = 500L,
            startMonth = "2026-03",
            status = InstallmentStatus.ACTIVE,
            createdAt = ts,
            updatedAt = ts,
        )
        assertEquals(33_334L, CardLedgerEngine.termPrincipal(plan, 0))
        assertEquals(33_334L, CardLedgerEngine.termPrincipal(plan, 1))
        assertEquals(33_332L, CardLedgerEngine.termPrincipal(plan, 2))

        plan = CardLedgerEngine.markTermPaid(plan, ts)
        plan = CardLedgerEngine.markTermPaid(plan, ts)
        val progBeforeLast = CardLedgerEngine.installmentProgress(plan)
        assertEquals(1, progBeforeLast.remainingTerms)
        assertEquals(33_332L, progBeforeLast.remainingPrincipalMinor)
        assertEquals(33_832L, progBeforeLast.monthlyBurdenMinor)

        plan = CardLedgerEngine.markTermPaid(plan, ts)
        assertEquals(InstallmentStatus.COMPLETED, plan.status)
        assertEquals(0L, CardLedgerEngine.installmentProgress(plan).monthlyBurdenMinor)
    }

    @Test
    fun annualFeeProgress_tracksSwipeCountAndSpendAmountWithinRollingWindow() {
        val swipeCard = card(
            feeMode = AnnualFeeMode.SWIPE_COUNT,
            targetCount = 6,
            manualSwipes = 4,
            cycleStart = "2025-06-01",
        )
        val txs = listOf(
            tx("t1", TxType.SPEND, 1000L, date = "2025-05-31"), // outside cycle
            tx("t2", TxType.SPEND, 2000L, date = "2025-07-01"), // inside
            tx("t3", TxType.SPEND, 3000L, date = "2026-02-15"), // inside
        )
        val swipeProg = CardLedgerEngine.annualFeeProgress(swipeCard, txs, LocalDate.of(2026, 3, 15))
        assertEquals(6L, swipeProg.current) // 4 manual + 2 active in window
        assertTrue(swipeProg.met)
        assertTrue(swipeProg.waived)

        val spendCard = card(feeMode = AnnualFeeMode.SPEND_AMOUNT, targetMinor = 10_000L)
        val spendProg = CardLedgerEngine.annualFeeProgress(spendCard, txs, LocalDate.of(2026, 3, 15))
        // Default window starts 2026-01-01 -> only t3 (3000) is in 2026!
        assertEquals(3000L, spendProg.current)
        assertFalse(spendProg.met)
        assertEquals(3000L, spendProg.progressBps)
    }

    @Test
    fun monthlySpend_separatesCurrenciesWithoutMixingMinorUnits() {
        val cny = tx("t-cny", TxType.SPEND, 10_000L, date = "2026-03-05").copy(currency = "CNY")
        val usd = tx("t-usd", TxType.SPEND, 5_000L, date = "2026-03-06").copy(currency = "USD")
        val jpy = tx("t-jpy", TxType.SPEND, 8_000L, date = "2026-03-07").copy(currency = "JPY")

        val buckets = CardLedgerEngine.monthlySpend(listOf(cny, usd, jpy))
        assertEquals(3, buckets.size)
        assertEquals(10_000L, buckets.first { it.currency == "CNY" }.spendMinor)
        assertEquals(5_000L, buckets.first { it.currency == "USD" }.spendMinor)
        assertEquals(8_000L, buckets.first { it.currency == "JPY" }.spendMinor)
    }
}
