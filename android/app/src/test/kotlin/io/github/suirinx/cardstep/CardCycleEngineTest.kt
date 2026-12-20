package io.github.suirinx.cardstep

import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.domain.CardCycleEngine
import io.github.suirinx.cardstep.domain.DueUrgency
import java.time.LocalDate
import java.time.YearMonth
import org.junit.Assert.assertEquals
import org.junit.Test

class CardCycleEngineTest {

    private fun card(
        id: String,
        billingDay: Int,
        dueDay: Int,
        limit: Long = 500_000L,
        archivedAt: String? = null,
    ) = CreditCard(
        id = id,
        name = "Card $id",
        billingDay = billingDay,
        dueDay = dueDay,
        creditLimitMinor = limit,
        archivedAt = archivedAt,
        createdAt = "2026-01-01T00:00:00.000Z",
        updatedAt = "2026-01-01T00:00:00.000Z",
    )

    @Test
    fun clampDay_handlesCommonFebLeapFebAnd30DayMonths() {
        assertEquals(LocalDate.of(2025, 2, 28), CardCycleEngine.clampDay(YearMonth.of(2025, 2), 31))
        assertEquals(LocalDate.of(2024, 2, 29), CardCycleEngine.clampDay(YearMonth.of(2024, 2), 31))
        assertEquals(LocalDate.of(2026, 4, 30), CardCycleEngine.clampDay(YearMonth.of(2026, 4), 31))
        assertEquals(LocalDate.of(2026, 1, 31), CardCycleEngine.clampDay(YearMonth.of(2026, 1), 31))
    }

    @Test
    fun dueDateFor_handlesSameMonthAndCrossMonthWindows() {
        // Same-month: billing 5, due 25 -> due in same month
        assertEquals(
            LocalDate.of(2026, 3, 25),
            CardCycleEngine.dueDateFor(YearMonth.of(2026, 3), billingDay = 5, dueDay = 25),
        )
        // Cross-month: billing 20, due 8 -> due in next month
        assertEquals(
            LocalDate.of(2026, 4, 8),
            CardCycleEngine.dueDateFor(YearMonth.of(2026, 3), billingDay = 20, dueDay = 8),
        )
        // Year rollover: Dec billing 25, due 12 -> Jan next year
        assertEquals(
            LocalDate.of(2027, 1, 12),
            CardCycleEngine.dueDateFor(YearMonth.of(2026, 12), billingDay = 25, dueDay = 12),
        )
        // Cross-month clamping into leap Feb: Jan billing 31, due 30 -> Feb 29 2024
        assertEquals(
            LocalDate.of(2024, 2, 29),
            CardCycleEngine.dueDateFor(YearMonth.of(2024, 1), billingDay = 31, dueDay = 30),
        )
    }

    @Test
    fun graceAdvisor_ranksDayAfterBillingHighestAndExcludesArchived() {
        val today = LocalDate.of(2026, 3, 11)
        // Card A: billing 10, due 28 -> today (Mar 11) > 10 -> lands on Apr 10 statement -> due Apr 28 (48 days!)
        val cardA = card("a", billingDay = 10, dueDay = 28, limit = 100_000L)
        // Card B: billing 11, due 28 -> today (Mar 11) <= 11 -> lands on Mar 11 statement -> due Mar 28 (17 days)
        val cardB = card("b", billingDay = 11, dueDay = 28, limit = 900_000L)
        // Card C: same grace as A (48 days), higher available limit -> must rank BEFORE A!
        val cardC = card("c", billingDay = 10, dueDay = 28, limit = 300_000L)
        // Archived card must be excluded
        val archived = card("z", billingDay = 10, dueDay = 30, limit = 999_999L, archivedAt = "2026-02-01T00:00:00.000Z")

        val ranked = CardCycleEngine.rankGraceAdvice(listOf(cardA, cardB, cardC, archived), today) { it.creditLimitMinor }
        assertEquals(listOf("c", "a", "b"), ranked.map { it.cardId })
        assertEquals(48L, ranked[0].graceDays)
        assertEquals(LocalDate.of(2026, 4, 10), ranked[0].statementDate)
        assertEquals(LocalDate.of(2026, 4, 28), ranked[0].dueDate)
        assertEquals(17L, ranked[2].graceDays)
    }

    @Test
    fun snapshotAndUrgency_calculateCountdownsAndOverdueCorrectly() {
        val c = card("c1", billingDay = 20, dueDay = 8)
        val snap = CardCycleEngine.snapshot(c, LocalDate.of(2026, 4, 5))
        // Last statement was Mar 20 -> due Apr 8 (upcoming, 3 days away)
        assertEquals(LocalDate.of(2026, 3, 20), snap.lastStatementDate)
        assertEquals(LocalDate.of(2026, 4, 20), snap.nextStatementDate)
        assertEquals(LocalDate.of(2026, 4, 8), snap.upcomingDueDate)
        assertEquals(3L, snap.daysUntilDue)
        assertEquals(15L, snap.daysUntilStatement)

        assertEquals(DueUrgency.OVERDUE, CardCycleEngine.urgency(-2, 1000))
        assertEquals(DueUrgency.DUE_TODAY, CardCycleEngine.urgency(0, 1000))
        assertEquals(DueUrgency.SOON, CardCycleEngine.urgency(3, 1000))
        assertEquals(DueUrgency.LATER, CardCycleEngine.urgency(10, 1000))
        assertEquals(DueUrgency.SETTLED, CardCycleEngine.urgency(-5, 0))
        assertEquals(4L, CardCycleEngine.overdueDays(LocalDate.of(2026, 4, 1), LocalDate.of(2026, 4, 5)))
    }
}
