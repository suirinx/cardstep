package io.github.suirinx.cardstep.sync

import io.github.suirinx.cardstep.crypto.CardBackupCrypto
import io.github.suirinx.cardstep.crypto.CardCryptoException
import io.github.suirinx.cardstep.data.model.CardStepSyncEnvelopeV1
import io.github.suirinx.cardstep.data.repository.CardStepRepository
import io.github.suirinx.cardstep.domain.CardSyncMergeEngine
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import okhttp3.Credentials
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

class CardSyncException(
    val code: String,
    override val message: String,
    override val cause: Throwable? = null,
) : Exception(message, cause)

data class LanPairingTarget(
    val host: String,
    val port: Int,
    val code: String,
)

data class SyncOutcome(
    val cardsCount: Int,
    val statementsCount: Int,
    val transactionsCount: Int,
    val installmentsCount: Int,
    val remoteCreated: Boolean = false,
)

/**
 * End-to-end encrypted WebDAV (`cardstep-sync-v1.enc`) and LAN Wi-Fi Direct
 * (`POST /api/sync/v1/exchange`) client implementing `CARDSTEP_V1_CONTRACT.md` §5 and #329.
 */
class CardSyncClient(
    private val httpClient: OkHttpClient = defaultHttpClient(),
    private val allowLoopbackHttpForTest: Boolean = false,
    private val sleepMs: (Long) -> Unit = { Thread.sleep(it) },
) {
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    /**
     * Pull-merge-push encrypted WebDAV sync:
     * - Requires HTTPS on all production URLs (fail-closed, redirects disabled).
     * - Fetches `<baseUrl>/cardstep-sync-v1.enc`; 404 initializes the remote object.
     * - Decrypts `CSSYNC01`, merges deterministically with local SQLite, applies locally, and
     *   uploads the fresh `CSSYNC01` blob using `If-Match` when an ETag was returned.
     * - Retries up to 3 times with bounded exponential backoff on HTTP 423 / 503.
     */
    fun syncWebDav(
        repository: CardStepRepository,
        deviceId: String,
        baseUrl: String,
        username: String,
        password: String,
        syncPassphrase: String,
    ): SyncOutcome {
        val targetUrl = resolveWebDavObjectUrl(baseUrl, allowLoopbackHttpForTest)
        if (syncPassphrase.length < 4) {
            throw CardSyncException("INVALID_PASSPHRASE", "Sync passphrase must be at least 4 characters")
        }
        val authHeader = if (username.isNotBlank() || password.isNotEmpty()) {
            Credentials.basic(username, password, Charsets.UTF_8)
        } else {
            null
        }

        // Pull-merge-push loop: automatically re-pull + merge once on HTTP 412 (ETag conflict).
        for (conflictAttempt in 0..1) {
            var remoteBytes: ByteArray? = null
            var remoteEtag: String? = null
            var remoteMissing = false

            executeWithRetry {
                val reqBuilder = Request.Builder().url(targetUrl).get()
                if (authHeader != null) reqBuilder.header("Authorization", authHeader)
                httpClient.newCall(reqBuilder.build()).execute().use { res ->
                    when (res.code) {
                        200 -> {
                            val body = res.body ?: throw CardSyncException("EMPTY_BODY", "Empty WebDAV response")
                            val len = body.contentLength()
                            if (len > CardBackupCrypto.MAX_SYNC_PAYLOAD_BYTES) {
                                throw CardSyncException("PAYLOAD_TOO_LARGE", "Remote sync blob exceeds 32 MiB")
                            }
                            val bytes = body.bytes()
                            if (bytes.size.toLong() > CardBackupCrypto.MAX_SYNC_PAYLOAD_BYTES) {
                                throw CardSyncException("PAYLOAD_TOO_LARGE", "Remote sync blob exceeds 32 MiB")
                            }
                            remoteBytes = bytes
                            remoteEtag = res.header("ETag")
                        }
                        404 -> remoteMissing = true
                        401, 403 -> throw CardSyncException("AUTH_FAILED", "WebDAV authentication failed (${res.code})")
                        423, 503 -> throw RetryableHttpException(res.code)
                        else -> throw CardSyncException("HTTP_${res.code}", "WebDAV GET failed with HTTP ${res.code}")
                    }
                }
            }

            val pulledBytes = remoteBytes
            val mergedEnvelope = if (pulledBytes != null && pulledBytes.isNotEmpty()) {
                val plainJson = try {
                    CardBackupCrypto.decryptSyncBytes(pulledBytes, syncPassphrase)
                } catch (e: CardCryptoException) {
                    throw CardSyncException("DECRYPT_FAILED", "Wrong sync passphrase or corrupted remote blob", e)
                }
                val remoteEnvelope = try {
                    json.decodeFromString(CardStepSyncEnvelopeV1.serializer(), String(plainJson, Charsets.UTF_8))
                } catch (e: Exception) {
                    throw CardSyncException("BAD_ENVELOPE", "Remote sync envelope JSON is malformed", e)
                }
                CardSyncMergeEngine.validateEnvelope(remoteEnvelope)
                repository.mergeAndApplyEnvelope(remoteEnvelope, deviceId)
            } else {
                repository.exportSyncEnvelope(deviceId)
            }

            val mergedJsonBytes = json.encodeToString(CardStepSyncEnvelopeV1.serializer(), mergedEnvelope)
                .toByteArray(Charsets.UTF_8)
            val encryptedOut = CardBackupCrypto.encryptSyncBytes(mergedJsonBytes, syncPassphrase)
            if (encryptedOut.size.toLong() > CardBackupCrypto.MAX_SYNC_PAYLOAD_BYTES) {
                throw CardSyncException("PAYLOAD_TOO_LARGE", "Encrypted sync blob exceeds 32 MiB")
            }

            var preconditionFailed = false
            executeWithRetry {
                val putBuilder = Request.Builder()
                    .url(targetUrl)
                    .put(encryptedOut.toRequestBody(OCTET_STREAM))
                if (authHeader != null) putBuilder.header("Authorization", authHeader)
                if (!remoteEtag.isNullOrBlank()) putBuilder.header("If-Match", remoteEtag!!)
                httpClient.newCall(putBuilder.build()).execute().use { res ->
                    when (res.code) {
                        in 200..299 -> Unit
                        401, 403 -> throw CardSyncException("AUTH_FAILED", "WebDAV authentication failed (${res.code})")
                        412 -> preconditionFailed = true
                        423, 503 -> throw RetryableHttpException(res.code)
                        else -> throw CardSyncException("HTTP_${res.code}", "WebDAV PUT failed with HTTP ${res.code}")
                    }
                }
            }

            if (!preconditionFailed) {
                return SyncOutcome(
                    cardsCount = mergedEnvelope.cards.size,
                    statementsCount = mergedEnvelope.statements.size,
                    transactionsCount = mergedEnvelope.transactions.size,
                    installmentsCount = mergedEnvelope.installments.size,
                    remoteCreated = remoteMissing,
                )
            }
            if (conflictAttempt == 1) {
                throw CardSyncException("CONFLICT", "Remote sync object changed concurrently; please retry")
            }
        }
        throw CardSyncException("CONFLICT", "Remote sync object changed concurrently; please retry")
    }

    /**
     * LAN Wi-Fi Direct exchange (`POST http://<lan-ip>:<port>/api/sync/v1/exchange`):
     * - Validates RFC1918 private IPv4 (or loopback) and 6-digit pairing code.
     * - Encrypts local envelope with `CSSYNC01` using the 6-digit pairing code as passphrase.
     * - Sends `X-CardStep-Pairing: <code>` header and `application/octet-stream` body.
     * - Decrypts the merged `CSSYNC01` response and applies it atomically to local SQLite.
     */
    fun exchangeLan(
        repository: CardStepRepository,
        deviceId: String,
        target: LanPairingTarget,
    ): SyncOutcome {
        validateLanTarget(target)
        val localEnvelope = repository.exportSyncEnvelope(deviceId)
        val localJson = json.encodeToString(CardStepSyncEnvelopeV1.serializer(), localEnvelope)
            .toByteArray(Charsets.UTF_8)
        val requestBlob = CardBackupCrypto.encryptSyncBytes(localJson, target.code)
        if (requestBlob.size.toLong() > CardBackupCrypto.MAX_SYNC_PAYLOAD_BYTES) {
            throw CardSyncException("PAYLOAD_TOO_LARGE", "Local sync payload exceeds 32 MiB")
        }

        val url = HttpUrl.Builder()
            .scheme("http")
            .host(target.host)
            .port(target.port)
            .addPathSegments("api/sync/v1/exchange")
            .build()

        val request = Request.Builder()
            .url(url)
            .header(HEADER_PAIRING, target.code)
            .post(requestBlob.toRequestBody(OCTET_STREAM))
            .build()

        val responseBytes = try {
            httpClient.newCall(request).execute().use { res ->
                when (res.code) {
                    200 -> {
                        val body = res.body ?: throw CardSyncException("EMPTY_BODY", "Empty LAN response")
                        if (body.contentLength() > CardBackupCrypto.MAX_SYNC_PAYLOAD_BYTES) {
                            throw CardSyncException("PAYLOAD_TOO_LARGE", "Peer sync payload exceeds 32 MiB")
                        }
                        val bytes = body.bytes()
                        if (bytes.size.toLong() > CardBackupCrypto.MAX_SYNC_PAYLOAD_BYTES) {
                            throw CardSyncException("PAYLOAD_TOO_LARGE", "Peer sync payload exceeds 32 MiB")
                        }
                        bytes
                    }
                    400 -> throw CardSyncException("BAD_ENVELOPE", "Peer rejected sync envelope (400)")
                    401 -> throw CardSyncException("INVALID_CODE", "Invalid or expired 6-digit pairing code (401)")
                    410 -> throw CardSyncException("SESSION_EXPIRED", "Pairing session expired or already used (410)")
                    413 -> throw CardSyncException("PAYLOAD_TOO_LARGE", "Sync payload rejected (>32 MiB)")
                    else -> throw CardSyncException("HTTP_${res.code}", "LAN sync failed with HTTP ${res.code}")
                }
            }
        } catch (e: CardSyncException) {
            throw e
        } catch (e: IOException) {
            throw CardSyncException("NETWORK_ERROR", "Unable to reach LAN peer ${target.host}:${target.port}", e)
        }

        val plainJson = try {
            CardBackupCrypto.decryptSyncBytes(responseBytes, target.code)
        } catch (e: CardCryptoException) {
            throw CardSyncException("DECRYPT_FAILED", "Unable to decrypt peer response", e)
        }
        val mergedRemote = try {
            json.decodeFromString(CardStepSyncEnvelopeV1.serializer(), String(plainJson, Charsets.UTF_8))
        } catch (e: Exception) {
            throw CardSyncException("BAD_ENVELOPE", "Malformed merged envelope from peer", e)
        }
        CardSyncMergeEngine.validateEnvelope(mergedRemote)
        val applied = repository.mergeAndApplyEnvelope(mergedRemote, deviceId)
        return SyncOutcome(
            cardsCount = applied.cards.size,
            statementsCount = applied.statements.size,
            transactionsCount = applied.transactions.size,
            installmentsCount = applied.installments.size,
        )
    }

    private class RetryableHttpException(val statusCode: Int) : Exception("HTTP $statusCode")

    private fun <T> executeWithRetry(block: () -> T): T {
        var lastErr: RetryableHttpException? = null
        val delays = longArrayOf(400L, 1200L, 2800L)
        for (attempt in 0..delays.size) {
            try {
                return block()
            } catch (e: RetryableHttpException) {
                lastErr = e
                if (attempt < delays.size) {
                    sleepMs(delays[attempt])
                }
            }
        }
        throw CardSyncException(
            "HTTP_${lastErr?.statusCode ?: 503}",
            "WebDAV server busy (${lastErr?.statusCode ?: 503}) after retries",
        )
    }

    companion object {
        const val WEBDAV_OBJECT_NAME = "cardstep-sync-v1.enc"
        const val HEADER_PAIRING = "X-CardStep-Pairing"
        private val OCTET_STREAM = "application/octet-stream".toMediaType()
        private val PAIRING_CODE_REGEX = Regex("^\\d{6}$")

        fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .callTimeout(90, TimeUnit.SECONDS)
            .build()

        fun resolveWebDavObjectUrl(rawBaseUrl: String, allowLoopbackHttp: Boolean = false): HttpUrl {
            val parsed = rawBaseUrl.trim().toHttpUrlOrNull()
                ?: throw CardSyncException("INVALID_URL", "Invalid WebDAV URL")
            val isLoopback = parsed.host == "127.0.0.1" || parsed.host == "localhost"
            if (!parsed.isHttps && !(allowLoopbackHttp && isLoopback)) {
                throw CardSyncException("HTTPS_REQUIRED", "WebDAV sync strictly requires HTTPS")
            }
            if (parsed.username.isNotEmpty() || parsed.password.isNotEmpty()) {
                throw CardSyncException("URL_CREDENTIALS_FORBIDDEN", "Do not embed credentials in WebDAV URL")
            }
            val segments = parsed.pathSegments.filter { it.isNotEmpty() }
            if (segments.lastOrNull() == WEBDAV_OBJECT_NAME) return parsed
            return parsed.newBuilder().addPathSegment(WEBDAV_OBJECT_NAME).build()
        }

        fun validateLanTarget(target: LanPairingTarget) {
            if (!PAIRING_CODE_REGEX.matches(target.code)) {
                throw CardSyncException("INVALID_CODE", "Pairing code must be 6 digits")
            }
            if (target.port !in 1024..65535) {
                throw CardSyncException("INVALID_PORT", "LAN port must be between 1024 and 65535")
            }
            if (!isAllowedLanHost(target.host)) {
                throw CardSyncException("INVALID_LAN_HOST", "LAN sync only permits private Wi-Fi IPv4 or loopback addresses")
            }
        }

        /** Allows RFC1918 IPv4 (`10/8`, `172.16/12`, `192.168/16`) and loopback; blocks link-local & public hosts. */
        fun isAllowedLanHost(host: String): Boolean {
            val clean = host.trim()
            if (clean == "localhost" || clean == "127.0.0.1") return true
            val parts = clean.split('.')
            if (parts.size != 4) return false
            val octets = parts.map { it.toIntOrNull() ?: return false }
            if (octets.any { it !in 0..255 }) return false
            val addr = runCatching { InetAddress.getByName(clean) as? Inet4Address }.getOrNull() ?: return false
            val b0 = addr.address[0].toInt() and 0xFF
            val b1 = addr.address[1].toInt() and 0xFF
            if (b0 == 169 && b1 == 254) return false // explicitly reject link-local
            return b0 == 10 ||
                (b0 == 172 && b1 in 16..31) ||
                (b0 == 192 && b1 == 168) ||
                b0 == 127
        }

        /** Parses `cardstep://pair?host=<ip>&port=<port>&code=<6digits>` or `cardstep://lan-sync?...`. */
        fun parsePairingUri(uri: String): LanPairingTarget? {
            val trimmed = uri.trim()
            if (!trimmed.startsWith("cardstep://", ignoreCase = true)) return null
            val httpEquivalent = "http://" + trimmed.substringAfter("://")
            val parsed = httpEquivalent.toHttpUrlOrNull() ?: return null
            val host = parsed.queryParameter("host")?.trim().orEmpty()
            val port = parsed.queryParameter("port")?.trim()?.toIntOrNull() ?: return null
            val code = parsed.queryParameter("code")?.trim().orEmpty()
            val target = LanPairingTarget(host, port, code)
            return runCatching { validateLanTarget(target); target }.getOrNull()
        }
    }
}
