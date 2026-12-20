package io.github.suirinx.cardstep

import io.github.suirinx.cardstep.data.model.CardStatement
import io.github.suirinx.cardstep.data.model.CardStepSyncEnvelopeV1
import io.github.suirinx.cardstep.data.model.CardTransaction
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.InstallmentPlan
import io.github.suirinx.cardstep.data.model.LedgerSnapshot
import io.github.suirinx.cardstep.data.model.ReminderDismissal
import io.github.suirinx.cardstep.data.model.TxType
import io.github.suirinx.cardstep.domain.CardSyncMergeEngine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class CardSyncMergeEngineTest {

    private fun card(id: String, name: String, updated: String) = CreditCard(
        id = id,
        name = name,
        billingDay = 5,
        dueDay = 25,
        createdAt = "2026-01-01T00:00:00.000Z",
        updatedAt = updated,
    )

    @Test
    fun merge_isCommutativeAssociativeAndIdempotentWithTiebreak() {
        val a = LedgerSnapshot(
            cards = listOf(
                card("c1", "Alpha", "2026-03-01T10:00:00.000Z"),
                card("c2", "TieA", "2026-03-02T10:00:00.000Z"),
            ),
            dismissals = listOf(ReminderDismissal("due:c1:2026-03-25", "2026-03-20T09:00:00.000Z")),
        )
        val b = LedgerSnapshot(
            cards = listOf(
                card("c1", "Alpha Newer", "2026-03-01T12:00:00.000Z"),
                card("c2", "TieB", "2026-03-02T10:00:00.000Z"), // same updated_at -> "TieB" > "TieA"
            ),
            dismissals = listOf(ReminderDismissal("due:c1:2026-03-25", "2026-03-20T08:00:00.000Z")),
        )
        val c = LedgerSnapshot(
            cards = listOf(card("c3", "Gamma", "2026-03-03T10:00:00.000Z")),
        )

        val ab = CardSyncMergeEngine.mergeSnapshots(a, b)
        val ba = CardSyncMergeEngine.mergeSnapshots(b, a)
        assertEquals(ab, ba)
        assertEquals("Alpha Newer", ab.cards.first { it.id == "c1" }.name)
        assertEquals("TieB", ab.cards.first { it.id == "c2" }.name)
        // Dismissals keep smaller dismissed_at
        assertEquals("2026-03-20T08:00:00.000Z", ab.dismissals.single().dismissedAt)

        // Idempotent
        assertEquals(ab, CardSyncMergeEngine.mergeSnapshots(ab, ab))
        // Associative
        assertEquals(
            CardSyncMergeEngine.mergeSnapshots(ab, c),
            CardSyncMergeEngine.mergeSnapshots(a, CardSyncMergeEngine.mergeSnapshots(b, c)),
        )
    }

    @Test
    fun merge_deduplicatesStatementsByCycleAndRemapsTransactions() {
        val c1 = card("c1", "Card 1", "2026-01-01T00:00:00.000Z")
        val loserStmt = CardStatement(
            id = "s-old",
            cardId = "c1",
            cycleMonth = "2026-03",
            statementDate = "2026-03-05",
            dueDate = "2026-03-25",
            statementTotalMinor = 10_000L,
            createdAt = "2026-03-05T00:00:00.000Z",
            updatedAt = "2026-03-05T01:00:00.000Z",
        )
        val winnerStmt = loserStmt.copy(id = "s-new", updatedAt = "2026-03-06T01:00:00.000Z")
        val txOnLoser = CardTransaction(
            id = "tx1",
            cardId = "c1",
            txType = TxType.REPAYMENT,
            txDate = "2026-03-10",
            amountMinor = 5_000L,
            statementId = "s-old",
            createdAt = "2026-03-10T00:00:00.000Z",
            updatedAt = "2026-03-10T00:00:00.000Z",
        )

        val merged = CardSyncMergeEngine.mergeSnapshots(
            LedgerSnapshot(cards = listOf(c1), statements = listOf(loserStmt), transactions = listOf(txOnLoser)),
            LedgerSnapshot(cards = listOf(c1), statements = listOf(winnerStmt)),
        )
        assertEquals(1, merged.statements.size)
        assertEquals("s-new", merged.statements.single().id)
        assertEquals("s-new", merged.transactions.single().statementId)
    }

    @Test
    fun merge_appliesTombstonesWithCascade() {
        val c1 = card("c1", "Gone", "2026-03-01T00:00:00.000Z")
        val c2 = card("c2", "Keep", "2026-03-01T00:00:00.000Z")
        val stmt1 = CardStatement("s1", "c1", "2026-03", "2026-03-05", "2026-03-25", 1000L, createdAt = "2026-03-01T00:00:00.000Z", updatedAt = "2026-03-01T00:00:00.000Z")
        val stmt2 = CardStatement("s2", "c2", "2026-03", "2026-03-05", "2026-03-25", 1000L, createdAt = "2026-03-01T00:00:00.000Z", updatedAt = "2026-03-01T00:00:00.000Z")
        val tx1 = CardTransaction("tx1", "c1", TxType.SPEND, "2026-03-02", 500L, statementId = "s1", createdAt = "2026-03-01T00:00:00.000Z", updatedAt = "2026-03-01T00:00:00.000Z")
        val tx2 = CardTransaction("tx2", "c2", TxType.REPAYMENT, "2026-03-02", 500L, statementId = "s2", createdAt = "2026-03-01T00:00:00.000Z", updatedAt = "2026-03-01T00:00:00.000Z")
        val inst1 = InstallmentPlan("i1", "c1", "Plan", 1000L, 2, 0, 500L, 0, "2026-03", createdAt = "2026-03-01T00:00:00.000Z", updatedAt = "2026-03-01T00:00:00.000Z")

        val merged = CardSyncMergeEngine.mergeSnapshots(
            LedgerSnapshot(
                cards = listOf(c1, c2),
                statements = listOf(stmt1, stmt2),
                transactions = listOf(tx1, tx2),
                installments = listOf(inst1),
            ),
            LedgerSnapshot(
                dismissals = listOf(
                    ReminderDismissal(CardSyncMergeEngine.cardTombstoneKey("c1"), "2026-03-05T00:00:00.000Z"),
                    ReminderDismissal(CardSyncMergeEngine.statementTombstoneKey("s2"), "2026-03-05T00:00:00.000Z"),
                ),
            ),
        )
        assertEquals(listOf("c2"), merged.cards.map { it.id })
        assertEquals(emptyList<CardStatement>(), merged.statements)
        assertEquals(listOf("tx2"), merged.transactions.map { it.id })
        assertNull(merged.transactions.single().statementId)
        assertEquals(emptyList<InstallmentPlan>(), merged.installments)
    }

    @Test
    fun validateEnvelope_rejectsWrongVersionOrAppId() {
        assertThrows(IllegalArgumentException::class.java) {
            CardSyncMergeEngine.validateEnvelope(CardStepSyncEnvelopeV1(schemaVersion = 2))
        }
        assertThrows(IllegalArgumentException::class.java) {
            CardSyncMergeEngine.validateEnvelope(CardStepSyncEnvelopeV1(appId = "io.other.app"))
        }
    }
}
