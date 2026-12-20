package io.github.suirinx.cardstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.cardstep.data.database.CardStepDbHelper
import io.github.suirinx.cardstep.data.database.DbHealthCheckResult
import io.github.suirinx.cardstep.data.model.CardStatement
import io.github.suirinx.cardstep.data.model.CardStepSyncEnvelopeV1
import io.github.suirinx.cardstep.data.model.CardTransaction
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.InstallmentPlan
import io.github.suirinx.cardstep.data.model.ReminderDismissal
import io.github.suirinx.cardstep.data.model.StatementStatus
import io.github.suirinx.cardstep.data.model.TxType
import io.github.suirinx.cardstep.data.repository.CardStepRepository
import io.github.suirinx.cardstep.data.repository.VaultBootState
import io.github.suirinx.cardstep.domain.CardSyncMergeEngine
import io.github.suirinx.cardstep.domain.OverpaymentException
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class CardStepDatabaseAndRecoveryTest {

    private val ts = "2026-03-10T10:00:00.000Z"

    @Test
    fun backupRestoreAndRecovery() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CardStepRepository(
            context = context,
            dbName = "db-recovery-test.db",
            todayProvider = { LocalDate.of(2026, 3, 15) },
        )
        assertEquals(VaultBootState.Healthy, repo.boot())
        assertEquals(DbHealthCheckResult.Healthy, CardStepDbHelper.verifyCandidateDatabase(repo.databaseFile()))

        val card = CreditCard(
            id = "card-1",
            name = "Primary Gold",
            last4 = "8888",
            creditLimitMinor = 2_000_000L,
            billingDay = 5,
            dueDay = 25,
            createdAt = ts,
            updatedAt = ts,
        )
        repo.upsertCard(card)

        val stmt = repo.upsertStatement(
            CardStatement(
                id = "stmt-1",
                cardId = "card-1",
                cycleMonth = "2026-03",
                statementDate = "2026-03-05",
                dueDate = "2026-03-25",
                statementTotalMinor = 50_000L,
                paidMinor = 0L,
                createdAt = ts,
                updatedAt = ts,
            ),
        )

        // Overpayment rejected
        assertThrows(OverpaymentException::class.java) {
            repo.recordTransaction(
                CardTransaction(
                    id = "tx-over",
                    cardId = "card-1",
                    txType = TxType.REPAYMENT,
                    txDate = "2026-03-15",
                    amountMinor = 50_001L,
                    statementId = stmt.id,
                    createdAt = ts,
                    updatedAt = ts,
                ),
            )
        }

        // Exact repayment updates statement & reversal restores remaining balance
        repo.recordTransaction(
            CardTransaction(
                id = "tx-pay",
                cardId = "card-1",
                txType = TxType.REPAYMENT,
                txDate = "2026-03-15",
                amountMinor = 50_000L,
                statementId = stmt.id,
                createdAt = ts,
                updatedAt = ts,
            ),
        )
        assertEquals(50_000L, repo.snapshot.value.statements.single().paidMinor)

        // Export encrypted .csbackup before mutating
        val backupOut = ByteArrayOutputStream()
        repo.exportEncryptedBackup(backupOut, "backup-secret-1")
        val backupBytes = backupOut.toByteArray()

        // Reverse repayment and add another card
        repo.reverseTransaction("tx-pay")
        assertEquals(0L, repo.snapshot.value.statements.single().paidMinor)
        repo.upsertCard(card.copy(id = "card-2", name = "Temporary Card"))
        assertEquals(2, repo.snapshot.value.cards.size)

        // Corrupted backup restore MUST fail closed without touching live DB
        assertThrows(Exception::class.java) {
            repo.restoreEncryptedBackup(ByteArrayInputStream(byteArrayOf(1, 2, 3, 4)), "backup-secret-1")
        }
        assertEquals(2, repo.snapshot.value.cards.size)

        // Valid .csbackup restore swaps live DB atomically back to 1 card with paid statement
        repo.restoreEncryptedBackup(ByteArrayInputStream(backupBytes), "backup-secret-1")
        assertEquals(1, repo.snapshot.value.cards.size)
        assertEquals(50_000L, repo.snapshot.value.statements.single().paidMinor)
        repo.close()

        // Corrupt the DB file on disk -> boot MUST enter read-only recovery WITHOUT overwriting it!
        val dbFile = repo.databaseFile()
        val corruptBytes = "NOT_A_SQLITE_DATABASE_CORRUPTED_BYTES".repeat(10).toByteArray()
        dbFile.writeBytes(corruptBytes)

        val repo2 = CardStepRepository(context, dbName = "db-recovery-test.db")
        val bootState = repo2.boot()
        assertTrue(bootState is VaultBootState.CorruptedReadOnly)
        assertEquals(corruptBytes.size.toLong(), dbFile.length()) // untouched raw file!

        // Quarantine & reset recovers cleanly
        val quarantineResult = repo2.quarantineAndReset()
        assertTrue(quarantineResult.isSuccess)
        assertTrue(quarantineResult.getOrThrow().exists())
        assertEquals(VaultBootState.Healthy, repo2.bootState.value)
        assertEquals(0, repo2.snapshot.value.cards.size)
        repo2.close()
    }

    @Test
    fun editCardPreservesChildren_partialRepayments_statementConservation_andFkSafeDelete() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CardStepRepository(
            context = context,
            dbName = "fk-regression-test.db",
            todayProvider = { LocalDate.of(2026, 3, 18) },
        )
        assertEquals(VaultBootState.Healthy, repo.boot())
        try {
            val card = CreditCard(
                id = "c-fk",
                name = "Obsidian Platinum",
                last4 = "1234",
                creditLimitMinor = 5_000_000L,
                billingDay = 5,
                dueDay = 25,
                createdAt = ts,
                updatedAt = ts,
            )
            repo.upsertCard(card)

            val stmt = repo.upsertStatement(
                CardStatement(
                    id = "s-fk",
                    cardId = "c-fk",
                    cycleMonth = "2026-03",
                    statementDate = "2026-03-05",
                    dueDate = "2026-03-25",
                    statementTotalMinor = 100_000L,
                    paidMinor = 0L,
                    createdAt = ts,
                    updatedAt = ts,
                ),
            )
            repo.recordTransaction(
                CardTransaction(
                    id = "tx-spend-1",
                    cardId = "c-fk",
                    txType = TxType.SPEND,
                    txDate = "2026-03-01",
                    amountMinor = 100_000L,
                    createdAt = ts,
                    updatedAt = ts,
                ),
            )
            repo.upsertInstallment(
                InstallmentPlan(
                    id = "inst-fk",
                    cardId = "c-fk",
                    title = "Monitor",
                    totalPrincipalMinor = 120_000L,
                    totalTerms = 6,
                    paidTerms = 0,
                    monthlyPrincipalMinor = 20_000L,
                    monthlyFeeMinor = 0L,
                    startMonth = "2026-03",
                    createdAt = ts,
                    updatedAt = ts,
                ),
            )

            // P0 regression: editing a card MUST NOT cascade-delete child rows
            repo.upsertCard(card.copy(name = "Obsidian Renamed", reminderEnabled = 0, updatedAt = "2026-03-11T00:00:00.000Z"))
            assertEquals("Obsidian Renamed", repo.snapshot.value.cards.single().name)
            assertEquals(1, repo.snapshot.value.statements.size)
            assertEquals(1, repo.snapshot.value.transactions.size)
            assertEquals(1, repo.snapshot.value.installments.size)

            // P0 regression: two partial repayments + reversing one on same statement
            repo.recordTransaction(
                CardTransaction(
                    id = "tx-rep-1",
                    cardId = "c-fk",
                    txType = TxType.REPAYMENT,
                    txDate = "2026-03-15",
                    amountMinor = 30_000L,
                    statementId = stmt.id,
                    createdAt = ts,
                    updatedAt = ts,
                ),
            )
            repo.recordTransaction(
                CardTransaction(
                    id = "tx-rep-2",
                    cardId = "c-fk",
                    txType = TxType.REPAYMENT,
                    txDate = "2026-03-16",
                    amountMinor = 40_000L,
                    statementId = stmt.id,
                    createdAt = ts,
                    updatedAt = ts,
                ),
            )
            assertEquals(70_000L, repo.snapshot.value.statements.single().paidMinor)
            assertEquals(StatementStatus.PARTIAL, repo.snapshot.value.statements.single().status)

            // P1 regression: re-saving statement preserves existing paid_minor & guards total < paid
            val updatedStmt = repo.upsertStatement(
                CardStatement(
                    id = "new-id-same-cycle",
                    cardId = "c-fk",
                    cycleMonth = "2026-03",
                    statementDate = "2026-03-05",
                    dueDate = "2026-03-25",
                    statementTotalMinor = 120_000L,
                    paidMinor = 0L,
                    createdAt = ts,
                    updatedAt = "2026-03-17T00:00:00.000Z",
                ),
            )
            assertEquals("s-fk", updatedStmt.id)
            assertEquals(70_000L, updatedStmt.paidMinor)

            assertThrows(OverpaymentException::class.java) {
                repo.upsertStatement(
                    updatedStmt.copy(statementTotalMinor = 60_000L, paidMinor = 0L),
                )
            }

            // Reversing 1st partial repayment lowers paid_minor cleanly to 40_000
            repo.reverseTransaction("tx-rep-1")
            assertEquals(40_000L, repo.snapshot.value.statements.single().paidMinor)

            // P1 regression: deleteStatement clears statement_id AND bumps tx.updated_at
            repo.deleteStatement("s-fk")
            val rep2AfterDelete = repo.snapshot.value.transactions.first { it.id == "tx-rep-2" }
            assertNull(rep2AfterDelete.statementId)
            assertNotEquals(ts, rep2AfterDelete.updatedAt)

            // P1 regression: applySnapshotLocked succeeds when DB already has reversed transactions
            val env = repo.exportSyncEnvelope("dev-1")
            repo.mergeAndApplyEnvelope(
                CardStepSyncEnvelopeV1(
                    deviceId = "dev-2",
                    exportedAt = "2026-03-18T12:00:00.000Z",
                    cards = env.cards,
                    statements = env.statements,
                    transactions = env.transactions,
                    installments = env.installments,
                    dismissals = env.dismissals,
                ),
                deviceId = "dev-1",
            )
            assertEquals(1, repo.snapshot.value.cards.size)

            // P1 regression: deleteCard succeeds even with statement-linked repayments & reversals
            val stmt2 = repo.upsertStatement(
                CardStatement(
                    id = "s-fk-2",
                    cardId = "c-fk",
                    cycleMonth = "2026-04",
                    statementDate = "2026-04-05",
                    dueDate = "2026-04-25",
                    statementTotalMinor = 50_000L,
                    createdAt = ts,
                    updatedAt = ts,
                ),
            )
            repo.recordTransaction(
                CardTransaction(
                    id = "tx-rep-3",
                    cardId = "c-fk",
                    txType = TxType.REPAYMENT,
                    txDate = "2026-03-18",
                    amountMinor = 10_000L,
                    statementId = stmt2.id,
                    createdAt = ts,
                    updatedAt = ts,
                ),
            )
            repo.deleteCard("c-fk")
            assertEquals(0, repo.snapshot.value.cards.size)
            assertEquals(0, repo.snapshot.value.transactions.size)
            assertTrue(repo.snapshot.value.dismissedKeys.contains(CardSyncMergeEngine.cardTombstoneKey("c-fk")))
        } finally {
            repo.close()
        }
    }

    @Test
    fun replaceAllFromEnvelope_fkRollbackAndBackups() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CardStepRepository(context, dbName = "rep-fk.db")
        assertEquals(VaultBootState.Healthy, repo.boot())
        try {
            // Verify SQLite memory pragmas configured on the primary connection in CardStepDbHelper
            val helper = CardStepDbHelper(context, "pragma-check-test.db")
            helper.use { h ->
                val db = h.writableDatabase
                db.beginTransaction()
                try {
                    val cacheSize = db.rawQuery("PRAGMA cache_size", null).use { c ->
                        if (c.moveToFirst()) c.getInt(0) else 0
                    }
                    val tempStore = db.rawQuery("PRAGMA temp_store", null).use { c ->
                        if (c.moveToFirst()) c.getInt(0) else 0
                    }
                    assertEquals(-4000, cacheSize)
                    assertEquals(2, tempStore) // 2 == MEMORY
                } finally {
                    db.endTransaction()
                }
            }

            // Initial local ledger
            repo.upsertCard(
                CreditCard(
                    id = "orig-card",
                    name = "Original Card",
                    billingDay = 5,
                    dueDay = 25,
                    createdAt = ts,
                    updatedAt = ts,
                ),
            )
            repo.shrinkMemory()

            // Full replacement with cards, statements, tx + reversal (even reversed order in list!), installments, dismissals
            val validEnvelope = CardStepSyncEnvelopeV1(
                deviceId = "desktop-master",
                exportedAt = "2026-03-20T00:00:00.000Z",
                cards = listOf(
                    CreditCard(
                        id = "new-card",
                        name = "Replaced Master Card",
                        billingDay = 10,
                        dueDay = 28,
                        createdAt = ts,
                        updatedAt = ts,
                    ),
                ),
                statements = listOf(
                    CardStatement(
                        id = "new-stmt",
                        cardId = "new-card",
                        cycleMonth = "2026-03",
                        statementDate = "2026-03-10",
                        dueDate = "2026-03-28",
                        statementTotalMinor = 25_000L,
                        createdAt = ts,
                        updatedAt = ts,
                    ),
                ),
                // Intentionally place reversal BEFORE original to test topological FK insertion
                transactions = listOf(
                    CardTransaction(
                        id = "new-tx-rev",
                        cardId = "new-card",
                        txType = TxType.REFUND,
                        txDate = "2026-03-12",
                        amountMinor = 25_000L,
                        reversesTxId = "new-tx-orig",
                        statementId = "new-stmt",
                        createdAt = ts,
                        updatedAt = ts,
                    ),
                    CardTransaction(
                        id = "new-tx-orig",
                        cardId = "new-card",
                        txType = TxType.SPEND,
                        txDate = "2026-03-11",
                        amountMinor = 25_000L,
                        statementId = "new-stmt",
                        createdAt = ts,
                        updatedAt = ts,
                    ),
                ),
                installments = listOf(
                    InstallmentPlan(
                        id = "new-inst",
                        cardId = "new-card",
                        title = "Chair 6m",
                        totalPrincipalMinor = 60_000L,
                        totalTerms = 6,
                        monthlyPrincipalMinor = 10_000L,
                        startMonth = "2026-03",
                        createdAt = ts,
                        updatedAt = ts,
                    ),
                ),
                dismissals = listOf(ReminderDismissal("due:new-card:2026-03-28", ts)),
            )

            val replaced = repo.replaceAllFromEnvelope(validEnvelope)
            assertEquals(listOf("new-card"), replaced.cards.map { it.id })
            assertEquals(1, replaced.statements.size)
            assertEquals(2, replaced.transactions.size)
            assertEquals(1, replaced.installments.size)
            assertEquals(1, replaced.dismissals.size)

            // Fail-closed: broken FK (transaction referencing missing card) MUST roll back completely
            val brokenFkEnvelope = CardStepSyncEnvelopeV1(
                deviceId = "bad-peer",
                exportedAt = "2026-03-21T00:00:00.000Z",
                cards = emptyList(),
                transactions = listOf(
                    CardTransaction(
                        id = "orphan-tx",
                        cardId = "non-existent-card",
                        txType = TxType.SPEND,
                        txDate = "2026-03-21",
                        amountMinor = 5_000L,
                        createdAt = ts,
                        updatedAt = ts,
                    ),
                ),
            )
            assertThrows(Exception::class.java) {
                repo.replaceAllFromEnvelope(brokenFkEnvelope)
            }
            // Prior committed data must remain 100% intact after rollback!
            assertEquals(listOf("new-card"), repo.reload().cards.map { it.id })
            assertEquals(2, repo.snapshot.value.transactions.size)

            // Automatic pre-overwrite backups retain strictly the last 5 verified SQLite files
            repeat(7) {
                val backup = repo.createPreOverwriteBackup(context)
                assertTrue(backup.isFile)
                assertTrue(backup.name.startsWith(CardStepRepository.PRE_OVERWRITE_PREFIX))
                assertEquals(DbHealthCheckResult.Healthy, CardStepDbHelper.verifyCandidateDatabase(backup))
            }
            val retained = repo.listPreOverwriteBackups(context)
            assertEquals(CardStepRepository.MAX_PRE_OVERWRITE_BACKUPS, retained.size)
        } finally {
            repo.close()
        }
    }
}
