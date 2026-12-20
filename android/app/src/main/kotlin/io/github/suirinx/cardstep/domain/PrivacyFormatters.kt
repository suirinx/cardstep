package io.github.suirinx.cardstep.domain

import java.util.Locale

/**
 * Privacy Mode masking helpers (contract §6):
 * When `privacyMasked == true`, ZERO amounts, limits, last4 digits, memos, notes, merchants, or
 * canary values (`8362517`) may appear in any view, modal, input preview, or OS notification.
 */
object PrivacyFormatters {
    const val MASK_AMOUNT = "••••••"
    const val MASK_LAST4 = "••••"
    const val MASK_TEXT = "••••"
    const val MASK_PERCENT = "••%"

    fun amount(minor: Long, currency: String, masked: Boolean): String =
        if (masked) MASK_AMOUNT else Money.format(minor, currency)

    fun signedAmount(minor: Long, currency: String, isCredit: Boolean, masked: Boolean): String {
        if (masked) return MASK_AMOUNT
        val sign = if (isCredit) "+" else "-"
        return sign + Money.format(minor, currency)
    }

    fun last4(last4: String, masked: Boolean): String {
        val clean = last4.trim()
        if (clean.isEmpty()) return ""
        return if (masked) MASK_LAST4 else clean
    }

    fun text(raw: String, masked: Boolean): String {
        if (raw.isBlank()) return ""
        return if (masked) MASK_TEXT else raw
    }

    fun utilizationPercent(bps: Long, masked: Boolean): String {
        if (masked) return MASK_PERCENT
        val pct = bps / 100.0
        return String.format(Locale.ROOT, "%.1f%%", pct)
    }

    fun count(value: Long, masked: Boolean): String =
        if (masked) "••" else value.toString()
}
