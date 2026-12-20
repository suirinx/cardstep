package io.github.suirinx.cardstep.data.repository

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import androidx.core.database.sqlite.transaction
import io.github.suirinx.cardstep.crypto.CardBackupCrypto
import io.github.suirinx.cardstep.data.database.CardStepDbHelper
import io.github.suirinx.cardstep.data.database.DbHealthCheckResult
import io.github.suirinx.cardstep.data.model.CARDSTEP_APP_ID
import io.github.suirinx.cardstep.data.model.CardStatement
import io.github.suirinx.cardstep.data.model.CardStepSyncEnvelopeV1
import io.github.suirinx.cardstep.data.model.CardTransaction
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.InstallmentPlan
import io.github.suirinx.cardstep.data.model.InstallmentStatus
import io.github.suirinx.cardstep.data.model.LedgerSnapshot
import io.github.suirinx.cardstep.data.model.ReminderDismissal
import io.github.suirinx.cardstep.data.model.TxType
import io.github.suirinx.cardstep.domain.CardLedgerEngine
import io.github.suirinx.cardstep.domain.CardSyncMergeEngine
import io.github.suirinx.cardstep.domain.CardTime
import io.github.suirinx.cardstep.domain.OverpaymentException
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

sealed interface VaultBootState {
    data object Loading : VaultBootState
    data object Healthy : VaultBootState
    data class CorruptedReadOnly(val reason: String, val dbPath: String) : VaultBootState
}

/**
 * Mutex-guarded SQLite repository owning the live `CardStepDbHelper` lifecycle, all CRUD +
 * accounting operations, atomic sync merge application, and streaming `.csbackup` export/restore.
 */
class CardStepRepository(
    private val context: Context,
    private val dbName: String = CardStepDbHelper.DEFAULT_DB_NAME,
    private val todayProvider: () -> LocalDate = { LocalDate.now() },
) {
    private val dbLock = Any()

    @Volatile
    private var dbHelper: CardStepDbHelper? = null

    private val _bootState = MutableStateFlow<VaultBootState>(VaultBootState.Loading)
    val bootState: StateFlow<VaultBootState> = _bootState.asStateFlow()

    private val _snapshot = MutableStateFlow(LedgerSnapshot())
    val snapshot: StateFlow<LedgerSnapshot> = _snapshot.asStateFlow()

    fun databaseFile(): File = context.getDatabasePath(dbName)

    /**
     * Probes existing DB fail-closed before opening writable. If corrupted, enters
     * [VaultBootState.CorruptedReadOnly] WITHOUT modifying or deleting any raw DB files.
     */
    fun boot(): VaultBootState = synchronized(dbLock) {
        val file = databaseFile()
        if (file.exists()) {
            val check = CardStepDbHelper.verifyCandidateDatabase(file)
            if (check is DbHealthCheckResult.Corrupted) {
                _bootState.value = VaultBootState.CorruptedReadOnly(check.reason, check.dbPath)
                return@synchronized _bootState.value
            }
        }
        try {
            val helper = ensureHelperLocked()
            helper.writableDatabase // triggers schema-v1 creation if new
            _snapshot.value = readSnapshotLocked(helper.readableDatabase)
            _bootState.value = VaultBootState.Healthy
        } catch (e: Exception) {
            closeHelperLocked()
            _bootState.value = VaultBootState.CorruptedReadOnly(
                reason = e.message ?: "Unable to open database",
                dbPath = file.absolutePath,
            )
        }
        _bootState.value
    }

    /** Moves corrupted DB files into a quarantine folder and initializes a fresh empty ledger. */
    fun quarantineAndReset(): Result<File> = synchronized(dbLock) {
        runCatching {
            closeHelperLocked()
            val live = databaseFile()
            val quarantineDir = File(context.filesDir, "quarantine").apply { mkdirs() }
            val stamp = System.currentTimeMillis()
            val moved = File(quarantineDir, "corrupted-$stamp-$dbName")
            if (live.exists()) {
                if (!live.renameTo(moved)) {
                    live.copyTo(moved, overwrite = true)
                    live.delete()
                }
            }
            for (suffix in listOf("-wal", "-shm", "-journal")) {
                val side = File(live.path + suffix)
                if (side.exists()) {
                    side.renameTo(File(quarantineDir, "corrupted-$stamp-$dbName$suffix"))
                    side.delete()
                }
            }
            val helper = ensureHelperLocked()
            helper.writableDatabase
            _snapshot.value = readSnapshotLocked(helper.readableDatabase)
            _bootState.value = VaultBootState.Healthy
            moved
        }
    }

    fun reload(): LedgerSnapshot = synchronized(dbLock) {
        val helper = requireHealthyHelperLocked()
        readSnapshotLocked(helper.readableDatabase).also { _snapshot.value = it }
    }

    fun close() = synchronized(dbLock) {
        closeHelperLocked()
    }

    /** Releases unused SQLite page cache memory when the app is under memory pressure. */
    fun shrinkMemory() = synchronized(dbLock) {
        val helper = dbHelper ?: return@synchronized
        runCatching {
            helper.readableDatabase.execSQL("PRAGMA shrink_memory")
        }
    }

    // ---- Cards ------------------------------------------------------------------------------

    fun upsertCard(card: CreditCard): CreditCard = synchronized(dbLock) {
        require(card.name.isNotBlank()) { "Card name is required" }
        require(card.billingDay in 1..31 && card.dueDay in 1..31) { "Invalid cycle day" }
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        db.transaction {
            upsertByIdLocked(this, "credit_cards", card.id, card.toContentValues())
        }
        _snapshot.value = readSnapshotLocked(db)
        card
    }

    fun archiveCard(cardId: String, archived: Boolean): Unit = synchronized(dbLock) {
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        val now = CardTime.nowIso()
        val cv = ContentValues().apply {
            if (archived) put("archived_at", now) else putNull("archived_at")
            put("updated_at", now)
        }
        db.update("credit_cards", cv, "id = ?", arrayOf(cardId))
        _snapshot.value = readSnapshotLocked(db)
    }

    fun deleteCard(cardId: String): Unit = synchronized(dbLock) {
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        val now = CardTime.nowIso()
        db.transaction {
            // Clear self-referencing reverses_tx_id & statement_id before deleting rows so FK constraints never fail
            execSQL(
                "UPDATE card_transactions SET reverses_tx_id = NULL, statement_id = NULL WHERE card_id = ?",
                arrayOf(cardId),
            )
            delete("card_transactions", "card_id = ?", arrayOf(cardId))
            delete("credit_cards", "id = ?", arrayOf(cardId))
            insertDismissalLocked(this, CardSyncMergeEngine.cardTombstoneKey(cardId), now)
        }
        _snapshot.value = readSnapshotLocked(db)
    }

    // ---- Statements -------------------------------------------------------------------------

    fun upsertStatement(statement: CardStatement): CardStatement = synchronized(dbLock) {
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        val today = todayProvider()
        val finalStmt = db.transaction {
            val existing = findStatementByIdOrCycleLocked(this, statement.id, statement.cardId, statement.cycleMonth)
            val preservedPaid = existing?.paidMinor ?: statement.paidMinor
            if (statement.statementTotalMinor < preservedPaid) {
                throw OverpaymentException(remainingMinor = 0L, attemptedMinor = preservedPaid)
            }
            val computedStatus = CardLedgerEngine.statusFor(
                statement.statementTotalMinor,
                preservedPaid,
                CardTime.parseDate(statement.dueDate),
                today,
            )
            val resolved = statement.copy(
                id = existing?.id ?: statement.id,
                paidMinor = preservedPaid,
                status = computedStatus,
                createdAt = existing?.createdAt ?: statement.createdAt,
            )
            upsertByIdLocked(this, "card_statements", resolved.id, resolved.toContentValues())
            resolved
        }
        _snapshot.value = readSnapshotLocked(db)
        finalStmt
    }

    fun deleteStatement(statementId: String): Unit = synchronized(dbLock) {
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        val now = CardTime.nowIso()
        db.transaction {
            val clearStmt = ContentValues().apply {
                putNull("statement_id")
                put("updated_at", now)
            }
            update("card_transactions", clearStmt, "statement_id = ?", arrayOf(statementId))
            delete("card_statements", "id = ?", arrayOf(statementId))
            insertDismissalLocked(this, CardSyncMergeEngine.statementTombstoneKey(statementId), now)
        }
        _snapshot.value = readSnapshotLocked(db)
    }

    // ---- Transactions & Overpayment-Guarded Repayments --------------------------------------

    fun recordTransaction(tx: CardTransaction): CardTransaction = synchronized(dbLock) {
        require(tx.amountMinor > 0) { "Transaction amount must be positive" }
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        val today = todayProvider()
        val now = CardTime.nowIso()
        db.transaction {
            if (tx.txType == TxType.REPAYMENT && tx.statementId != null) {
                val stmt = findStatementLocked(this, tx.statementId)
                    ?: throw IllegalArgumentException("Statement not found")
                val updated = CardLedgerEngine.applyRepayment(stmt, tx.amountMinor, today, now)
                upsertByIdLocked(this, "card_statements", updated.id, updated.toContentValues())
            }
            insertOrThrow("card_transactions", null, tx.toContentValues())
        }
        _snapshot.value = readSnapshotLocked(db)
        tx
    }

    /** Appends an immutable reversal transaction and updates any linked statement atomically. */
    fun reverseTransaction(originalTxId: String): CardTransaction = synchronized(dbLock) {
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        val today = todayProvider()
        val now = CardTime.nowIso()
        val reversal = db.transaction {
            val allTx = readTransactionsLocked(this)
            val original = allTx.firstOrNull { it.id == originalTxId }
                ?: throw IllegalArgumentException("Transaction not found")
            if (original.reversesTxId != null) {
                throw IllegalStateException("Cannot reverse a reversal row")
            }
            if (allTx.any { it.reversesTxId == originalTxId }) {
                throw IllegalStateException("Transaction already reversed")
            }
            val rev = CardLedgerEngine.buildReversal(original, CardTime.newId(), today, now)
            if (original.txType == TxType.REPAYMENT && original.statementId != null) {
                val stmt = findStatementLocked(this, original.statementId)
                if (stmt != null) {
                    val reverted = CardLedgerEngine.revertRepayment(stmt, original.amountMinor, today, now)
                    upsertByIdLocked(this, "card_statements", reverted.id, reverted.toContentValues())
                }
            }
            insertOrThrow("card_transactions", null, rev.toContentValues())
            rev
        }
        _snapshot.value = readSnapshotLocked(db)
        reversal
    }

    // ---- Installments -----------------------------------------------------------------------

    fun upsertInstallment(plan: InstallmentPlan): InstallmentPlan = synchronized(dbLock) {
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        db.transaction {
            upsertByIdLocked(this, "installment_plans", plan.id, plan.toContentValues())
        }
        _snapshot.value = readSnapshotLocked(db)
        plan
    }

    fun markInstallmentTermPaid(planId: String): InstallmentPlan = synchronized(dbLock) {
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        val now = CardTime.nowIso()
        val next = db.transaction {
            val plan = readInstallmentsLocked(this).firstOrNull { it.id == planId }
                ?: throw IllegalArgumentException("Installment plan not found")
            val updated = CardLedgerEngine.markTermPaid(plan, now)
            upsertByIdLocked(this, "installment_plans", updated.id, updated.toContentValues())
            updated
        }
        _snapshot.value = readSnapshotLocked(db)
        next
    }

    fun cancelInstallment(planId: String): Unit = synchronized(dbLock) {
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        val cv = ContentValues().apply {
            put("status", InstallmentStatus.CANCELLED)
            put("updated_at", CardTime.nowIso())
        }
        db.update("installment_plans", cv, "id = ?", arrayOf(planId))
        _snapshot.value = readSnapshotLocked(db)
    }

    fun deleteInstallment(planId: String): Unit = synchronized(dbLock) {
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        val now = CardTime.nowIso()
        db.transaction {
            delete("installment_plans", "id = ?", arrayOf(planId))
            insertDismissalLocked(this, CardSyncMergeEngine.installmentTombstoneKey(planId), now)
        }
        _snapshot.value = readSnapshotLocked(db)
    }

    // ---- Dismissals -------------------------------------------------------------------------

    fun dismissReminderKey(dedupeKey: String): Unit = synchronized(dbLock) {
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        insertDismissalLocked(db, dedupeKey, CardTime.nowIso())
        _snapshot.value = readSnapshotLocked(db)
    }

    fun dismissReminderKeys(keys: Collection<String>): Unit = synchronized(dbLock) {
        if (keys.isEmpty()) return@synchronized
        val helper = requireHealthyHelperLocked()
        val db = helper.writableDatabase
        val now = CardTime.nowIso()
        db.transaction {
            for (k in keys) insertDismissalLocked(this, k, now)
        }
        _snapshot.value = readSnapshotLocked(db)
    }

    // ---- Sync Envelope Export & Atomic Merge Apply ------------------------------------------

    fun exportSyncEnvelope(deviceId: String): CardStepSyncEnvelopeV1 = synchronized(dbLock) {
        val snap = readSnapshotLocked(requireHealthyHelperLocked().readableDatabase)
        CardStepSyncEnvelopeV1(
            schemaVersion = 1,
            appId = CARDSTEP_APP_ID,
            deviceId = deviceId,
            exportedAt = CardTime.nowIso(),
            cards = snap.cards.sortedBy { it.id },
            statements = snap.statements.sortedBy { it.id },
            transactions = snap.transactions.sortedBy { it.id },
            installments = snap.installments.sortedBy { it.id },
            dismissals = snap.dismissals.sortedBy { it.dedupeKey },
        )
    }

    /**
     * Atomically replaces ALL local ledger tables with [envelope] inside a single SQLite
     * transaction with `PRAGMA foreign_keys = ON`.
     * - Validates envelope schema version & appId first.
     * - Deletes child tables before parent tables (`card_transactions`, `card_statements`,
     *   `installment_plans`, `reminder_dismissals`, `credit_cards`).
     * - Inserts parent tables before child tables (`credit_cards`, `card_statements`,
     *   `card_transactions`, `installment_plans`, `reminder_dismissals`).
     * - Runs `PRAGMA foreign_key_check` before commit and rolls back fail-closed if non-empty.
     */
    fun replaceAllFromEnvelope(envelope: CardStepSyncEnvelopeV1): LedgerSnapshot =
        synchronized(dbLock) {
            CardSyncMergeEngine.validateEnvelope(envelope)
            val helper = requireHealthyHelperLocked()
            val db = helper.writableDatabase
            db.setForeignKeyConstraintsEnabled(true)
            replaceAllLocked(
                db = db,
                snap = LedgerSnapshot(
                    cards = envelope.cards,
                    statements = envelope.statements,
                    transactions = envelope.transactions,
                    installments = envelope.installments,
                    dismissals = envelope.dismissals,
                ),
            )
            readSnapshotLocked(db).also { _snapshot.value = it }
        }

    /**
     * Safely checkpoints WAL and copies the current SQLite database into
     * `<filesDir>/pre_overwrite_backups/pre-overwrite-YYYYMMDD-HHmmss.db` BEFORE any
     * pull-overwrite mutates local data, retaining the 5 most recent backups.
     */
    fun createPreOverwriteBackup(targetContext: Context = context): File {
        val backupDir = File(targetContext.filesDir, PRE_OVERWRITE_BACKUP_DIR).apply { mkdirs() }
        val tempFile = File.createTempFile("bkp", ".db", backupDir)
        try {
            synchronized(dbLock) {
                val helper = requireHealthyHelperLocked()
                val db = helper.writableDatabase
                db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use { it.moveToFirst() }
                databaseFile().copyTo(tempFile, overwrite = true)
            }
            // Convert staged copy to self-contained DELETE journal mode (no -wal/-shm sidecars).
            SQLiteDatabase.openDatabase(tempFile.absolutePath, null, SQLiteDatabase.OPEN_READWRITE).use { copyDb ->
                copyDb.rawQuery("PRAGMA journal_mode = DELETE", null).use { it.moveToFirst() }
            }
            for (suffix in listOf("-wal", "-shm", "-journal")) {
                File(tempFile.path + suffix).delete()
            }
            val destFile = allocatePreOverwriteBackupFile(backupDir)
            if (!tempFile.renameTo(destFile)) {
                tempFile.copyTo(destFile, overwrite = true)
                tempFile.delete()
            }
            prunePreOverwriteBackups(backupDir, keepFile = destFile)
            return destFile
        } finally {
            if (tempFile.exists()) tempFile.delete()
            for (suffix in listOf("-wal", "-shm", "-journal")) {
                File(tempFile.path + suffix).delete()
            }
        }
    }

    fun listPreOverwriteBackups(targetContext: Context = context): List<File> {
        val backupDir = File(targetContext.filesDir, PRE_OVERWRITE_BACKUP_DIR)
        if (!backupDir.isDirectory) return emptyList()
        return backupDir.listFiles { file ->
            file.isFile && file.name.startsWith(PRE_OVERWRITE_PREFIX) && file.name.endsWith(".db")
        }?.sortedByDescending { it.name.removeSuffix(".db") }.orEmpty()
    }

    private fun allocatePreOverwriteBackupFile(backupDir: File): File {
        val stamp = LocalDateTime.now().format(PRE_OVERWRITE_STAMP_FMT)
        val stem = "$PRE_OVERWRITE_PREFIX$stamp"
        val sameSecondFiles = backupDir.listFiles { file ->
            file.isFile && file.name.startsWith(stem) && file.name.endsWith(".db")
        }.orEmpty()
        if (sameSecondFiles.isEmpty()) {
            return File(backupDir, "$stem.db")
        }
        val maxSuffix = sameSecondFiles.maxOfOrNull { f ->
            val rest = f.name.removeSuffix(".db").removePrefix(stem)
            if (rest.startsWith("-")) rest.drop(1).toIntOrNull() ?: 0 else 0
        } ?: 0
        val next = maxSuffix + 1
        return File(backupDir, "$stem-${"%02d".format(Locale.ROOT, next)}.db")
    }

    private fun prunePreOverwriteBackups(backupDir: File, keepFile: File? = null) {
        val existing = backupDir.listFiles { file ->
            file.isFile && file.name.startsWith(PRE_OVERWRITE_PREFIX) && file.name.endsWith(".db")
        }?.sortedByDescending { it.name.removeSuffix(".db") }.orEmpty()
        if (existing.size > MAX_PRE_OVERWRITE_BACKUPS) {
            existing.drop(MAX_PRE_OVERWRITE_BACKUPS).forEach { old ->
                if (keepFile != null && old.absolutePath == keepFile.absolutePath) return@forEach
                old.delete()
                for (suffix in listOf("-wal", "-shm", "-journal")) {
                    File(old.path + suffix).delete()
                }
            }
        }
    }

    /** Atomically replaces the local tables with the deterministically merged snapshot. */
    fun mergeAndApplyEnvelope(remote: CardStepSyncEnvelopeV1, deviceId: String): CardStepSyncEnvelopeV1 =
        synchronized(dbLock) {
            CardSyncMergeEngine.validateEnvelope(remote)
            val helper = requireHealthyHelperLocked()
            val db = helper.writableDatabase
            val localSnap = readSnapshotLocked(db)
            val merged = CardSyncMergeEngine.mergeSnapshots(
                local = localSnap,
                remote = LedgerSnapshot(
                    cards = remote.cards,
                    statements = remote.statements,
                    transactions = remote.transactions,
                    installments = remote.installments,
                    dismissals = remote.dismissals,
                ),
            )
            replaceAllLocked(db, merged)
            _snapshot.value = readSnapshotLocked(db)
            CardStepSyncEnvelopeV1(
                schemaVersion = 1,
                appId = CARDSTEP_APP_ID,
                deviceId = deviceId,
                exportedAt = CardTime.nowIso(),
                cards = merged.cards,
                statements = merged.statements,
                transactions = merged.transactions,
                installments = merged.installments,
                dismissals = merged.dismissals,
            )
        }

    private fun replaceAllLocked(db: SQLiteDatabase, snap: LedgerSnapshot) {
        db.transaction {
            // Delete child tables first; clear self-referencing & cross-table FKs before bulk delete
            execSQL("UPDATE card_transactions SET reverses_tx_id = NULL, statement_id = NULL")
            delete("card_transactions", null, null)
            delete("card_statements", null, null)
            delete("installment_plans", null, null)
            delete("reminder_dismissals", null, null)
            delete("credit_cards", null, null)

            // Insert parents first: credit_cards -> card_statements -> card_transactions (FK-ordered)
            // -> installment_plans -> reminder_dismissals
            for (c in snap.cards) {
                insertOrThrow("credit_cards", null, c.toContentValues())
            }
            for (s in snap.statements) {
                insertOrThrow("card_statements", null, s.toContentValues())
            }
            val insertedTxIds = HashSet<String>(snap.transactions.size)
            val pendingTx = ArrayList(snap.transactions)
            var progressed = true
            while (pendingTx.isNotEmpty() && progressed) {
                progressed = false
                val iter = pendingTx.iterator()
                while (iter.hasNext()) {
                    val t = iter.next()
                    val rev = t.reversesTxId
                    if (rev == null || rev in insertedTxIds) {
                        insertOrThrow("card_transactions", null, t.toContentValues())
                        insertedTxIds += t.id
                        iter.remove()
                        progressed = true
                    }
                }
            }
            // Any remaining tx (e.g. broken reverses_tx_id) will fail FK enforcement and roll back.
            for (t in pendingTx) {
                insertOrThrow("card_transactions", null, t.toContentValues())
            }
            for (p in snap.installments) {
                insertOrThrow("installment_plans", null, p.toContentValues())
            }
            for (d in snap.dismissals) {
                val cv = ContentValues().apply {
                    put("dedupe_key", d.dedupeKey)
                    put("dismissed_at", d.dismissedAt)
                }
                insertWithOnConflict("reminder_dismissals", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
            }
            rawQuery("PRAGMA foreign_key_check", null).use { cursor ->
                if (cursor.moveToFirst()) {
                    val badTable = cursor.getString(0)
                    throw IllegalStateException("Foreign key check failed on table: $badTable")
                }
            }
        }
    }

    // ---- Streaming .csbackup Export & Fail-Closed Restore -----------------------------------

    fun exportEncryptedBackup(output: OutputStream, passphrase: String) {
        val tempDir = File(context.cacheDir, "csb").apply { mkdirs() }
        val stagedDb = File.createTempFile("exp", ".db", tempDir)
        try {
            synchronized(dbLock) {
                val helper = requireHealthyHelperLocked()
                val db = helper.writableDatabase
                db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use { it.moveToFirst() }
                databaseFile().copyTo(stagedDb, overwrite = true)
            }
            // Convert staged copy from WAL to self-contained DELETE journal mode so read-only
            // verification on both Android (API 26+) and Desktop node:sqlite works without sidecars.
            SQLiteDatabase.openDatabase(stagedDb.absolutePath, null, SQLiteDatabase.OPEN_READWRITE).use { copyDb ->
                copyDb.rawQuery("PRAGMA journal_mode = DELETE", null).use { it.moveToFirst() }
            }
            for (suffix in listOf("-wal", "-shm", "-journal")) {
                File(stagedDb.path + suffix).delete()
            }
            CardBackupCrypto.encryptBackupFile(stagedDb, output, passphrase)
        } finally {
            stagedDb.delete()
            for (suffix in listOf("-wal", "-shm", "-journal")) {
                File(stagedDb.path + suffix).delete()
            }
        }
    }

    /**
     * Fail-closed `.csbackup` restore:
     * 1. Stream-decrypts into an isolated temp SQLite file (GCM auth tag verified first).
     * 2. Verifies candidate DB (`user_version <= 1`, `integrity_check == 'ok'`, `foreign_key_check`
     *    empty, all 6 canonical tables exist).
     * 3. Under `dbLock`, closes the live `dbHelper`, removes `-wal`/`-shm`, atomically swaps the
     *    verified DB file (with rollback on IO error), reopens, and reloads state.
     */
    fun restoreEncryptedBackup(input: InputStream, passphrase: String) {
        val tempDir = File(context.cacheDir, "csb").apply { mkdirs() }
        val candidate = File.createTempFile("res", ".db", tempDir)
        try {
            CardBackupCrypto.decryptBackupStreamToFile(input, candidate, tempDir, passphrase)
            val check = CardStepDbHelper.verifyCandidateDatabase(candidate, isIsolatedCandidate = true)
            if (check is DbHealthCheckResult.Corrupted) {
                throw IllegalStateException("Backup database verification failed: ${check.reason}")
            }
            synchronized(dbLock) {
                closeHelperLocked()
                val live = databaseFile()
                live.parentFile?.mkdirs()
                val rollback = File(tempDir, "rollback-${System.currentTimeMillis()}.db")
                val hadLive = live.exists()
                if (hadLive) live.copyTo(rollback, overwrite = true)
                try {
                    for (suffix in listOf("-wal", "-shm", "-journal")) {
                        File(live.path + suffix).delete()
                    }
                    candidate.copyTo(live, overwrite = true)
                    val helper = ensureHelperLocked()
                    val snap = readSnapshotLocked(helper.readableDatabase)
                    _snapshot.value = snap
                    _bootState.value = VaultBootState.Healthy
                } catch (e: Exception) {
                    closeHelperLocked()
                    if (hadLive && rollback.exists()) {
                        rollback.copyTo(live, overwrite = true)
                    }
                    throw e
                } finally {
                    rollback.delete()
                }
            }
        } finally {
            candidate.delete()
        }
    }

    // ---- Internals --------------------------------------------------------------------------

    private fun ensureHelperLocked(): CardStepDbHelper {
        return dbHelper ?: CardStepDbHelper(context, dbName).also { dbHelper = it }
    }

    private fun requireHealthyHelperLocked(): CardStepDbHelper {
        if (_bootState.value is VaultBootState.CorruptedReadOnly) {
            throw IllegalStateException("Vault is in read-only recovery mode")
        }
        return ensureHelperLocked()
    }

    private fun closeHelperLocked() {
        try {
            dbHelper?.close()
        } catch (_: Exception) {
        } finally {
            dbHelper = null
        }
    }

    private fun insertDismissalLocked(db: SQLiteDatabase, key: String, atIso: String) {
        val cv = ContentValues().apply {
            put("dedupe_key", key)
            put("dismissed_at", atIso)
        }
        db.insertWithOnConflict("reminder_dismissals", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
    }

    private fun upsertByIdLocked(db: SQLiteDatabase, table: String, id: String, cv: ContentValues) {
        val rows = db.update(table, cv, "id = ?", arrayOf(id))
        if (rows == 0) {
            db.insertOrThrow(table, null, cv)
        }
    }

    private fun findStatementLocked(db: SQLiteDatabase, id: String): CardStatement? =
        db.rawQuery("SELECT * FROM card_statements WHERE id = ?", arrayOf(id)).use { c ->
            if (c.moveToFirst()) c.toCardStatement() else null
        }

    private fun findStatementByIdOrCycleLocked(
        db: SQLiteDatabase,
        id: String,
        cardId: String,
        cycleMonth: String,
    ): CardStatement? = db.rawQuery(
        "SELECT * FROM card_statements WHERE id = ? OR (card_id = ? AND cycle_month = ?) LIMIT 1",
        arrayOf(id, cardId, cycleMonth),
    ).use { c ->
        if (c.moveToFirst()) c.toCardStatement() else null
    }

    private fun readSnapshotLocked(db: SQLiteDatabase): LedgerSnapshot = LedgerSnapshot(
        cards = readCardsLocked(db),
        statements = readStatementsLocked(db),
        transactions = readTransactionsLocked(db),
        installments = readInstallmentsLocked(db),
        dismissals = readDismissalsLocked(db),
    )

    private fun readCardsLocked(db: SQLiteDatabase): List<CreditCard> {
        val out = ArrayList<CreditCard>()
        db.rawQuery("SELECT * FROM credit_cards ORDER BY sort_order ASC, created_at ASC", null).use { c ->
            while (c.moveToNext()) out += c.toCreditCard()
        }
        return out
    }

    private fun readStatementsLocked(db: SQLiteDatabase): List<CardStatement> {
        val out = ArrayList<CardStatement>()
        db.rawQuery("SELECT * FROM card_statements ORDER BY due_date DESC, id ASC", null).use { c ->
            while (c.moveToNext()) out += c.toCardStatement()
        }
        return out
    }

    private fun readTransactionsLocked(db: SQLiteDatabase): List<CardTransaction> {
        val out = ArrayList<CardTransaction>()
        db.rawQuery("SELECT * FROM card_transactions ORDER BY tx_date DESC, created_at DESC", null).use { c ->
            while (c.moveToNext()) out += c.toCardTransaction()
        }
        return out
    }

    private fun readInstallmentsLocked(db: SQLiteDatabase): List<InstallmentPlan> {
        val out = ArrayList<InstallmentPlan>()
        db.rawQuery("SELECT * FROM installment_plans ORDER BY start_month DESC, id ASC", null).use { c ->
            while (c.moveToNext()) out += c.toInstallmentPlan()
        }
        return out
    }

    private fun readDismissalsLocked(db: SQLiteDatabase): List<ReminderDismissal> {
        val out = ArrayList<ReminderDismissal>()
        db.rawQuery("SELECT dedupe_key, dismissed_at FROM reminder_dismissals ORDER BY dedupe_key ASC", null).use { c ->
            while (c.moveToNext()) out += ReminderDismissal(c.getString(0), c.getString(1))
        }
        return out
    }

    private fun CreditCard.toContentValues() = ContentValues().apply {
        put("id", id)
        put("name", name)
        put("issuer", issuer)
        put("last4", last4)
        put("currency", currency)
        put("credit_limit_minor", creditLimitMinor)
        put("billing_day", billingDay)
        put("due_day", dueDay)
        put("repay_mode", repayMode)
        put("remind_days_json", remindDaysJson)
        put("reminder_enabled", reminderEnabled)
        put("annual_fee_mode", annualFeeMode)
        put("annual_fee_minor", annualFeeMinor)
        put("annual_fee_target_count", annualFeeTargetCount)
        put("annual_fee_target_minor", annualFeeTargetMinor)
        put("annual_fee_cycle_start", annualFeeCycleStart)
        put("annual_fee_manual_swipes", annualFeeManualSwipes)
        put("annual_fee_waived", annualFeeWaived)
        put("accent_color", accentColor)
        put("memo", memo)
        put("sort_order", sortOrder)
        if (archivedAt == null) putNull("archived_at") else put("archived_at", archivedAt)
        put("created_at", createdAt)
        put("updated_at", updatedAt)
    }

    private fun CardStatement.toContentValues() = ContentValues().apply {
        put("id", id)
        put("card_id", cardId)
        put("cycle_month", cycleMonth)
        put("statement_date", statementDate)
        put("due_date", dueDate)
        put("statement_total_minor", statementTotalMinor)
        put("min_payment_minor", minPaymentMinor)
        put("paid_minor", paidMinor)
        put("status", status)
        put("note", note)
        put("created_at", createdAt)
        put("updated_at", updatedAt)
    }

    private fun CardTransaction.toContentValues() = ContentValues().apply {
        put("id", id)
        put("card_id", cardId)
        put("tx_type", txType)
        put("tx_date", txDate)
        put("amount_minor", amountMinor)
        put("currency", currency)
        put("category", category)
        put("merchant", merchant)
        put("note", note)
        if (reversesTxId == null) putNull("reverses_tx_id") else put("reverses_tx_id", reversesTxId)
        if (statementId == null) putNull("statement_id") else put("statement_id", statementId)
        put("created_at", createdAt)
        put("updated_at", updatedAt)
    }

    private fun InstallmentPlan.toContentValues() = ContentValues().apply {
        put("id", id)
        put("card_id", cardId)
        put("title", title)
        put("total_principal_minor", totalPrincipalMinor)
        put("total_terms", totalTerms)
        put("paid_terms", paidTerms)
        put("monthly_principal_minor", monthlyPrincipalMinor)
        put("monthly_fee_minor", monthlyFeeMinor)
        put("start_month", startMonth)
        put("status", status)
        put("note", note)
        put("created_at", createdAt)
        put("updated_at", updatedAt)
    }

    private fun Cursor.toCreditCard() = CreditCard(
        id = getString(getColumnIndexOrThrow("id")),
        name = getString(getColumnIndexOrThrow("name")),
        issuer = getString(getColumnIndexOrThrow("issuer")),
        last4 = getString(getColumnIndexOrThrow("last4")),
        currency = getString(getColumnIndexOrThrow("currency")),
        creditLimitMinor = getLong(getColumnIndexOrThrow("credit_limit_minor")),
        billingDay = getInt(getColumnIndexOrThrow("billing_day")),
        dueDay = getInt(getColumnIndexOrThrow("due_day")),
        repayMode = getString(getColumnIndexOrThrow("repay_mode")),
        remindDaysJson = getString(getColumnIndexOrThrow("remind_days_json")),
        reminderEnabled = getInt(getColumnIndexOrThrow("reminder_enabled")),
        annualFeeMode = getString(getColumnIndexOrThrow("annual_fee_mode")),
        annualFeeMinor = getLong(getColumnIndexOrThrow("annual_fee_minor")),
        annualFeeTargetCount = getLong(getColumnIndexOrThrow("annual_fee_target_count")),
        annualFeeTargetMinor = getLong(getColumnIndexOrThrow("annual_fee_target_minor")),
        annualFeeCycleStart = getString(getColumnIndexOrThrow("annual_fee_cycle_start")),
        annualFeeManualSwipes = getLong(getColumnIndexOrThrow("annual_fee_manual_swipes")),
        annualFeeWaived = getInt(getColumnIndexOrThrow("annual_fee_waived")),
        accentColor = getString(getColumnIndexOrThrow("accent_color")),
        memo = getString(getColumnIndexOrThrow("memo")),
        sortOrder = getLong(getColumnIndexOrThrow("sort_order")),
        archivedAt = getColumnIndexOrThrow("archived_at").let { if (isNull(it)) null else getString(it) },
        createdAt = getString(getColumnIndexOrThrow("created_at")),
        updatedAt = getString(getColumnIndexOrThrow("updated_at")),
    )

    private fun Cursor.toCardStatement() = CardStatement(
        id = getString(getColumnIndexOrThrow("id")),
        cardId = getString(getColumnIndexOrThrow("card_id")),
        cycleMonth = getString(getColumnIndexOrThrow("cycle_month")),
        statementDate = getString(getColumnIndexOrThrow("statement_date")),
        dueDate = getString(getColumnIndexOrThrow("due_date")),
        statementTotalMinor = getLong(getColumnIndexOrThrow("statement_total_minor")),
        minPaymentMinor = getLong(getColumnIndexOrThrow("min_payment_minor")),
        paidMinor = getLong(getColumnIndexOrThrow("paid_minor")),
        status = getString(getColumnIndexOrThrow("status")),
        note = getString(getColumnIndexOrThrow("note")),
        createdAt = getString(getColumnIndexOrThrow("created_at")),
        updatedAt = getString(getColumnIndexOrThrow("updated_at")),
    )

    private fun Cursor.toCardTransaction() = CardTransaction(
        id = getString(getColumnIndexOrThrow("id")),
        cardId = getString(getColumnIndexOrThrow("card_id")),
        txType = getString(getColumnIndexOrThrow("tx_type")),
        txDate = getString(getColumnIndexOrThrow("tx_date")),
        amountMinor = getLong(getColumnIndexOrThrow("amount_minor")),
        currency = getString(getColumnIndexOrThrow("currency")),
        category = getString(getColumnIndexOrThrow("category")),
        merchant = getString(getColumnIndexOrThrow("merchant")),
        note = getString(getColumnIndexOrThrow("note")),
        reversesTxId = getColumnIndexOrThrow("reverses_tx_id").let { if (isNull(it)) null else getString(it) },
        statementId = getColumnIndexOrThrow("statement_id").let { if (isNull(it)) null else getString(it) },
        createdAt = getString(getColumnIndexOrThrow("created_at")),
        updatedAt = getString(getColumnIndexOrThrow("updated_at")),
    )

    private fun Cursor.toInstallmentPlan() = InstallmentPlan(
        id = getString(getColumnIndexOrThrow("id")),
        cardId = getString(getColumnIndexOrThrow("card_id")),
        title = getString(getColumnIndexOrThrow("title")),
        totalPrincipalMinor = getLong(getColumnIndexOrThrow("total_principal_minor")),
        totalTerms = getInt(getColumnIndexOrThrow("total_terms")),
        paidTerms = getInt(getColumnIndexOrThrow("paid_terms")),
        monthlyPrincipalMinor = getLong(getColumnIndexOrThrow("monthly_principal_minor")),
        monthlyFeeMinor = getLong(getColumnIndexOrThrow("monthly_fee_minor")),
        startMonth = getString(getColumnIndexOrThrow("start_month")),
        status = getString(getColumnIndexOrThrow("status")),
        note = getString(getColumnIndexOrThrow("note")),
        createdAt = getString(getColumnIndexOrThrow("created_at")),
        updatedAt = getString(getColumnIndexOrThrow("updated_at")),
    )

    companion object {
        const val PRE_OVERWRITE_BACKUP_DIR = "pre_overwrite_backups"
        const val PRE_OVERWRITE_PREFIX = "pre-overwrite-"
        const val MAX_PRE_OVERWRITE_BACKUPS = 5
        private val PRE_OVERWRITE_STAMP_FMT = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss", Locale.ROOT)
    }
}
