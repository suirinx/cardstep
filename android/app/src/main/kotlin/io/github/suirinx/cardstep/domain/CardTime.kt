package io.github.suirinx.cardstep.domain

import java.math.BigDecimal
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

/** Canonical timestamp / date helpers shared with CardStep Desktop (`YYYY-MM-DDTHH:mm:ss.SSSZ`). */
object CardTime {
    private val ISO_MILLIS: DateTimeFormatter =
        DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).withZone(ZoneOffset.UTC)
    private val YM: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM", Locale.ROOT)

    fun format(instant: Instant): String = ISO_MILLIS.format(instant)
    fun nowIso(): String = format(Instant.now())
    fun newId(): String = UUID.randomUUID().toString().lowercase(Locale.ROOT)
    fun ym(month: YearMonth): String = YM.format(month)
    fun parseYm(raw: String): YearMonth? = runCatching { YearMonth.parse(raw.trim(), YM) }.getOrNull()
    fun parseDate(raw: String): LocalDate? = runCatching { LocalDate.parse(raw.trim()) }.getOrNull()
}

class MoneyParseException(message: String) : IllegalArgumentException(message)

/** Exact integer minor-unit money helpers (`JPY = 0` decimals, everything else `2`). */
object Money {
    val SUPPORTED_CURRENCIES = listOf("CNY", "USD", "HKD", "EUR", "GBP", "JPY")

    fun decimals(currency: String): Int = if (currency.uppercase(Locale.ROOT) == "JPY") 0 else 2

    fun symbol(currency: String): String = when (currency.uppercase(Locale.ROOT)) {
        "CNY" -> "¥"
        "JPY" -> "JP¥"
        "USD" -> "$"
        "HKD" -> "HK$"
        "EUR" -> "€"
        "GBP" -> "£"
        else -> currency.uppercase(Locale.ROOT) + " "
    }

    /** Parses user input like `1,234.50` into exact minor units; rejects excess precision and negatives. */
    fun parseMinor(raw: String, currency: String): Long {
        val cleaned = raw.trim().replace(",", "").replace("，", "")
        if (cleaned.isEmpty()) throw MoneyParseException("empty")
        val value = cleaned.toBigDecimalOrNull() ?: throw MoneyParseException("invalid")
        if (value.signum() < 0) throw MoneyParseException("negative")
        val scaled = value.movePointRight(decimals(currency))
        val exact = try {
            scaled.setScale(0, java.math.RoundingMode.UNNECESSARY)
        } catch (_: ArithmeticException) {
            throw MoneyParseException("precision")
        }
        if (exact > BigDecimal.valueOf(Long.MAX_VALUE / 4)) throw MoneyParseException("overflow")
        return exact.longValueExact()
    }

    /** Plain editable representation without grouping (`1234.50`). */
    fun toPlain(minor: Long, currency: String): String =
        BigDecimal.valueOf(minor).movePointLeft(decimals(currency)).toPlainString()

    /** Grouped display (`¥1,234.50`). */
    fun format(minor: Long, currency: String): String {
        val d = decimals(currency)
        val negative = minor < 0
        val abs = if (minor == Long.MIN_VALUE) Long.MAX_VALUE else kotlin.math.abs(minor)
        val divisor = pow10(d)
        val whole = abs / divisor
        val frac = abs % divisor
        val grouped = whole.toString().reversed().chunked(3).joinToString(",").reversed()
        val body = if (d == 0) grouped else grouped + "." + frac.toString().padStart(d, '0')
        return (if (negative) "-" else "") + symbol(currency) + body
    }

    private fun pow10(n: Int): Long {
        var r = 1L
        repeat(n) { r *= 10 }
        return r
    }
}
