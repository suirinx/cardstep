package io.github.suirinx.cardstep.data.database

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteException
import android.database.sqlite.SQLiteOpenHelper
import java.io.File

sealed interface DbHealthCheckResult {
    data object Healthy : DbHealthCheckResult
    data class Corrupted(val reason: String, val dbPath: String) : DbHealthCheckResult
}

/**
 * Canonical SQLite helper for CardStep (`schema-v1.sql`, `PRAGMA user_version = 1`, WAL +
 * `foreign_keys = ON`).
 */
class CardStepDbHelper(
    context: Context,
    dbName: String = DEFAULT_DB_NAME,
) : SQLiteOpenHelper(context, dbName, null, SCHEMA_VERSION) {

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.setForeignKeyConstraintsEnabled(true)
        db.enableWriteAheadLogging()
        db.execSQL("PRAGMA cache_size = -4000")
        db.execSQL("PRAGMA temp_store = MEMORY")
    }

    override fun onCreate(db: SQLiteDatabase) {
        execSchemaStatements(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 1) {
            execSchemaStatements(db)
        }
    }

    companion object {
        const val DEFAULT_DB_NAME = "cardstep.db"
        const val SCHEMA_VERSION = 1

        private val REQUIRED_TABLES = setOf(
            "app_meta",
            "credit_cards",
            "card_transactions",
            "card_statements",
            "installment_plans",
            "reminder_dismissals",
        )

        fun loadSchemaSql(): String {
            val stream = CardStepDbHelper::class.java.classLoader
                ?.getResourceAsStream("schema-v1.sql")
                ?: error("Missing schema-v1.sql resource")
            return stream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        }

        internal fun parseSqlStatements(sql: String): List<String> {
            val stripped = sql.lines()
                .map { line -> line.substringBefore("--").trim() }
                .filter { it.isNotEmpty() }
                .joinToString("\n")
            return stripped.split(';')
                .map { it.trim() }
                .filter { it.isNotEmpty() }
        }

        private fun execSchemaStatements(db: SQLiteDatabase) {
            for (stmt in parseSqlStatements(loadSchemaSql())) {
                if (stmt.startsWith("PRAGMA", ignoreCase = true)) continue
                db.execSQL(stmt)
            }
        }

        /**
         * Fail-closed verification on an isolated SQLite candidate file (used for boot health
         * probe and before swapping any restored `.csbackup` database).
         * Checks:
         * 1. SQLite file header & readability
         * 2. `PRAGMA user_version <= 1`
         * 3. `PRAGMA integrity_check == 'ok'`
         * 4. `PRAGMA foreign_key_check` returns 0 rows
         * 5. All 6 canonical CardStep tables exist
         */
        fun verifyCandidateDatabase(
            file: File,
            isIsolatedCandidate: Boolean = false,
        ): DbHealthCheckResult {
            if (!file.isFile || file.length() < 100L) {
                return DbHealthCheckResult.Corrupted("Database file is missing or truncated", file.absolutePath)
            }
            // Verify SQLite magic header before opening
            val header = ByteArray(16)
            val readLen = runCatching {
                file.inputStream().use { it.read(header) }
            }.getOrDefault(-1)
            if (readLen < 16 || String(header, Charsets.US_ASCII) != "SQLite format 3\u0000") {
                return DbHealthCheckResult.Corrupted("Invalid SQLite file header", file.absolutePath)
            }
            var db: SQLiteDatabase? = null
            return try {
                val flags = if (isIsolatedCandidate) {
                    SQLiteDatabase.OPEN_READWRITE
                } else {
                    SQLiteDatabase.OPEN_READONLY
                }
                db = SQLiteDatabase.openDatabase(file.absolutePath, null, flags)
                val userVersion = db.rawQuery("PRAGMA user_version", null).use { c ->
                    if (c.moveToFirst()) c.getInt(0) else -1
                }
                if (userVersion !in 0..SCHEMA_VERSION) {
                    return DbHealthCheckResult.Corrupted("Unsupported schema version: $userVersion", file.absolutePath)
                }
                val integrity = db.rawQuery("PRAGMA integrity_check", null).use { c ->
                    if (c.moveToFirst()) c.getString(0) else ""
                }
                if (!integrity.equals("ok", ignoreCase = true)) {
                    return DbHealthCheckResult.Corrupted("Integrity check failed: $integrity", file.absolutePath)
                }
                val fkBroken = db.rawQuery("PRAGMA foreign_key_check", null).use { c -> c.moveToFirst() }
                if (fkBroken) {
                    return DbHealthCheckResult.Corrupted("Foreign key constraint violation detected", file.absolutePath)
                }
                val tables = HashSet<String>()
                db.rawQuery("SELECT name FROM sqlite_master WHERE type='table'", null).use { c ->
                    while (c.moveToNext()) tables += c.getString(0)
                }
                val missing = REQUIRED_TABLES - tables
                if (missing.isNotEmpty()) {
                    return DbHealthCheckResult.Corrupted("Missing tables: ${missing.sorted().joinToString()}", file.absolutePath)
                }
                DbHealthCheckResult.Healthy
            } catch (e: SQLiteException) {
                DbHealthCheckResult.Corrupted(e.message ?: "SQLite open failed", file.absolutePath)
            } catch (e: Exception) {
                DbHealthCheckResult.Corrupted(e.message ?: "Database validation failed", file.absolutePath)
            } finally {
                try {
                    db?.close()
                } catch (_: Exception) {
                }
            }
        }
    }
}
