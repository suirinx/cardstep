package io.github.suirinx.cardstep.domain

import io.github.suirinx.cardstep.data.model.CARDSTEP_APP_ID
import io.github.suirinx.cardstep.data.model.CardStatement
import io.github.suirinx.cardstep.data.model.CardStepSyncEnvelopeV1
import io.github.suirinx.cardstep.data.model.CardTransaction
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.InstallmentPlan
import io.github.suirinx.cardstep.data.model.LedgerSnapshot
import io.github.suirinx.cardstep.data.model.ReminderDismissal
import java.time.LocalDate
import java.time.YearMonth

/**
 * Deterministic, associative, commutative, idempotent merge engine matching the cross-platform
 * contract (schema v1 + interop rules):
 * - Rejects envelopes with `schemaVersion != 1` or mismatched `appId`.
 * - Keyed tables (`cards`, `statements`, `transactions`, `installments`) resolve per-id conflicts
 *   by greatest `updated_at` (fixed `.SSSZ` UTC ISO string), breaking ties column-by-column in
 *   schema order (TEXT UTF-16 compare, INTEGER numeric, null < anything; greater wins).
 * - `statements` additionally deduplicate by `(card_id, cycle_month)` under the exact same winner
 *   rule, remapping any `transaction.statement_id` pointing at a losing statement to the winner.
 * - `dismissals` take the set union keyed by `dedupe_key`, keeping the smaller `dismissed_at`.
 * - Hard-delete tombstones (`tombstone:card:<id>`, `tombstone:statement:<id>`,
 *   `tombstone:installment:<id>`) drop matching rows cleanly with cascade (card tombstone drops
 *   dependent statements, transactions, and installments; statement tombstone clears
 *   `tx.statement_id`).
 * - All output collections are sorted deterministically by `id` ASC (`dedupe_key` ASC for dismissals).
 */
object CardSyncMergeEngine {

    const val TOMBSTONE_CARD_PREFIX = "tombstone:card:"
    const val TOMBSTONE_STATEMENT_PREFIX = "tombstone:statement:"
    const val TOMBSTONE_INSTALLMENT_PREFIX = "tombstone:installment:"

    fun cardTombstoneKey(cardId: String): String = "$TOMBSTONE_CARD_PREFIX$cardId"
    fun statementTombstoneKey(statementId: String): String = "$TOMBSTONE_STATEMENT_PREFIX$statementId"
    fun installmentTombstoneKey(installmentId: String): String = "$TOMBSTONE_INSTALLMENT_PREFIX$installmentId"

    private val ISO_DATE_RE = Regex("^\\d{4}-\\d{2}-\\d{2}$")
    private val ISO_YM_RE = Regex("^\\d{4}-\\d{2}$")

    private fun requireValidIsoDate(value: String, field: String) {
        require(ISO_DATE_RE.matches(value)) { "$field must be a valid ISO date (YYYY-MM-DD): $value" }
        val parsed = runCatching { LocalDate.parse(value) }.getOrNull()
        require(parsed != null && parsed.toString() == value) {
            "$field is not a valid calendar date: $value"
        }
    }

    private fun requireValidIsoYm(value: String, field: String) {
        require(ISO_YM_RE.matches(value)) { "$field must be a valid year-month (YYYY-MM): $value" }
        val parsed = runCatching { YearMonth.parse(value) }.getOrNull()
        require(parsed != null && parsed.toString() == value) {
            "$field is not a valid year-month: $value"
        }
    }

    fun validateEnvelope(envelope: CardStepSyncEnvelopeV1) {
        require(envelope.schemaVersion == 1) { "Unsupported sync schemaVersion: ${envelope.schemaVersion}" }
        require(envelope.appId == CARDSTEP_APP_ID) { "Mismatched sync appId: ${envelope.appId}" }
        envelope.cards.forEachIndexed { idx, card ->
            require(card.billingDay in 1..31) { "cards[$idx].billingDay out of range" }
            require(card.dueDay in 1..31) { "cards[$idx].dueDay out of range" }
            if (card.annualFeeCycleStart.isNotEmpty()) {
                requireValidIsoDate(card.annualFeeCycleStart, "cards[$idx].annualFeeCycleStart")
            }
        }
        envelope.statements.forEachIndexed { idx, stmt ->
            requireValidIsoYm(stmt.cycleMonth, "statements[$idx].cycleMonth")
            requireValidIsoDate(stmt.statementDate, "statements[$idx].statementDate")
            requireValidIsoDate(stmt.dueDate, "statements[$idx].dueDate")
        }
        envelope.transactions.forEachIndexed { idx, tx ->
            requireValidIsoDate(tx.txDate, "transactions[$idx].txDate")
        }
        envelope.installments.forEachIndexed { idx, inst ->
            requireValidIsoYm(inst.startMonth, "installments[$idx].startMonth")
        }
    }

    fun mergeEnvelopes(
        local: CardStepSyncEnvelopeV1,
        remote: CardStepSyncEnvelopeV1,
        deviceId: String = local.deviceId,
        exportedAt: String = CardTime.nowIso(),
    ): CardStepSyncEnvelopeV1 {
        validateEnvelope(local)
        validateEnvelope(remote)
        val merged = mergeSnapshots(
            local = LedgerSnapshot(local.cards, local.statements, local.transactions, local.installments, local.dismissals),
            remote = LedgerSnapshot(remote.cards, remote.statements, remote.transactions, remote.installments, remote.dismissals),
        )
        return CardStepSyncEnvelopeV1(
            schemaVersion = 1,
            appId = CARDSTEP_APP_ID,
            deviceId = deviceId,
            exportedAt = exportedAt,
            cards = merged.cards,
            statements = merged.statements,
            transactions = merged.transactions,
            installments = merged.installments,
            dismissals = merged.dismissals,
        )
    }

    fun mergeSnapshots(local: LedgerSnapshot, remote: LedgerSnapshot): LedgerSnapshot {
        // 1. Dismissals & tombstones: union by dedupe_key, keeping the smaller dismissed_at.
        val dismissalMap = LinkedHashMap<String, ReminderDismissal>()
        for (d in local.dismissals + remote.dismissals) {
            val prev = dismissalMap[d.dedupeKey]
            if (prev == null || d.dismissedAt < prev.dismissedAt) {
                dismissalMap[d.dedupeKey] = d
            }
        }
        val mergedDismissals = dismissalMap.values.sortedBy { it.dedupeKey }

        val deadCards = HashSet<String>()
        val deadStatements = HashSet<String>()
        val deadInstallments = HashSet<String>()
        for (key in dismissalMap.keys) {
            when {
                key.startsWith(TOMBSTONE_CARD_PREFIX) -> deadCards += key.removePrefix(TOMBSTONE_CARD_PREFIX)
                key.startsWith(TOMBSTONE_STATEMENT_PREFIX) -> deadStatements += key.removePrefix(TOMBSTONE_STATEMENT_PREFIX)
                key.startsWith(TOMBSTONE_INSTALLMENT_PREFIX) -> deadInstallments += key.removePrefix(TOMBSTONE_INSTALLMENT_PREFIX)
            }
        }

        // 2. Cards by id
        val mergedCards = mergeByKey(
            items = (local.cards + remote.cards).filter { it.id !in deadCards },
            keyOf = { it.id },
            updatedAtOf = { it.updatedAt },
            columnsOf = { it.columns() },
        ).sortedBy { it.id }
        val liveCardIds = mergedCards.mapTo(HashSet()) { it.id }

        // 3. Statements by id, then by (card_id, cycle_month) with loser -> winner remap.
        val statementsById = mergeByKey(
            items = (local.statements + remote.statements).filter {
                it.id !in deadStatements && it.cardId in liveCardIds
            },
            keyOf = { it.id },
            updatedAtOf = { it.updatedAt },
            columnsOf = { it.columns() },
        )
        val remapStatementId = HashMap<String, String>()
        val winnerByCycle = LinkedHashMap<Pair<String, String>, CardStatement>()
        for (s in statementsById) {
            val cycleKey = s.cardId to s.cycleMonth
            val existing = winnerByCycle[cycleKey]
            if (existing == null) {
                winnerByCycle[cycleKey] = s
            } else {
                val winner = pickWinner(existing, s, { it.updatedAt }, { it.columns() })
                val loser = if (winner === existing) s else existing
                winnerByCycle[cycleKey] = winner
                remapStatementId[loser.id] = winner.id
            }
        }
        // Resolve transitive chains defensively (though 2-way comparison is flat)
        fun resolveStmtId(id: String?): String? {
            if (id == null || id in deadStatements) return null
            var cur: String = id
            val seen = HashSet<String>()
            while (cur in remapStatementId && seen.add(cur)) {
                cur = remapStatementId.getValue(cur)
            }
            return cur
        }
        val mergedStatements = winnerByCycle.values.sortedBy { it.id }
        val liveStatementIds = mergedStatements.mapTo(HashSet()) { it.id }

        // 4. Transactions by id (reversals have distinct ids so they are never dropped).
        val mergedTxRaw = mergeByKey(
            items = (local.transactions + remote.transactions).filter { it.cardId in liveCardIds },
            keyOf = { it.id },
            updatedAtOf = { it.updatedAt },
            columnsOf = { it.columns() },
        )
        val liveTxIds = mergedTxRaw.mapTo(HashSet()) { it.id }
        val mergedTransactions = mergedTxRaw
            .map { tx ->
                val mappedStmt = resolveStmtId(tx.statementId)?.takeIf { it in liveStatementIds }
                val safeRev = tx.reversesTxId?.takeIf { it in liveTxIds }
                if (mappedStmt != tx.statementId || safeRev != tx.reversesTxId) {
                    tx.copy(statementId = mappedStmt, reversesTxId = safeRev)
                } else {
                    tx
                }
            }
            .sortedBy { it.id }

        // 5. Installments by id
        val mergedInstallments = mergeByKey(
            items = (local.installments + remote.installments).filter {
                it.id !in deadInstallments && it.cardId in liveCardIds
            },
            keyOf = { it.id },
            updatedAtOf = { it.updatedAt },
            columnsOf = { it.columns() },
        ).sortedBy { it.id }

        return LedgerSnapshot(
            cards = mergedCards,
            statements = mergedStatements,
            transactions = mergedTransactions,
            installments = mergedInstallments,
            dismissals = mergedDismissals,
        )
    }

    private fun <T> mergeByKey(
        items: List<T>,
        keyOf: (T) -> String,
        updatedAtOf: (T) -> String,
        columnsOf: (T) -> List<Any?>,
    ): List<T> {
        val byKey = LinkedHashMap<String, T>()
        for (item in items) {
            val k = keyOf(item)
            val prev = byKey[k]
            byKey[k] = if (prev == null) item else pickWinner(prev, item, updatedAtOf, columnsOf)
        }
        return byKey.values.toList()
    }

    internal fun <T> pickWinner(
        a: T,
        b: T,
        updatedAtOf: (T) -> String,
        columnsOf: (T) -> List<Any?>,
    ): T {
        val cmpTime = updatedAtOf(a).compareTo(updatedAtOf(b))
        if (cmpTime != 0) return if (cmpTime > 0) a else b
        val cmpCols = compareColumns(columnsOf(a), columnsOf(b))
        return if (cmpCols >= 0) a else b
    }

    internal fun compareColumns(a: List<Any?>, b: List<Any?>): Int {
        val n = minOf(a.size, b.size)
        for (i in 0 until n) {
            val va = a[i]
            val vb = b[i]
            if (va == null && vb == null) continue
            if (va == null) return -1
            if (vb == null) return 1
            val c = when {
                va is Number && vb is Number -> va.toLong().compareTo(vb.toLong())
                else -> va.toString().compareTo(vb.toString()) // UTF-16 code unit order (matches JS `<` / `>`)
            }
            if (c != 0) return c
        }
        return a.size.compareTo(b.size)
    }
}
