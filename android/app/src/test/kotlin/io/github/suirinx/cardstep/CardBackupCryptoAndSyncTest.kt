package io.github.suirinx.cardstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.cardstep.crypto.CardBackupCrypto
import io.github.suirinx.cardstep.crypto.CardCryptoException
import io.github.suirinx.cardstep.data.model.CardStepSyncEnvelopeV1
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.repository.CardStepRepository
import io.github.suirinx.cardstep.sync.CardSyncClient
import io.github.suirinx.cardstep.sync.CardSyncException
import io.github.suirinx.cardstep.sync.LanPairingTarget
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Base64
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class CardBackupCryptoAndSyncTest {

    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    private fun hexToBytes(hex: String): ByteArray =
        ByteArray(hex.length / 2) { i -> hex.substring(i * 2, i * 2 + 2).toInt(16).toByte() }

    private fun bytesToHex(bytes: ByteArray): String =
        bytes.joinToString("") { "%02x".format(it) }

    @Test
    fun csbackup_streamingRoundTripAndTamperRejection() {
        val tempDir = kotlin.io.path.createTempDirectory("csbackup-test-").toFile()
        try {
            // 200 KiB payload (> 3 chunks of 64 KiB)
            val source = File(tempDir, "source.bin")
            val original = ByteArray(200_000) { i -> ((i * 31 + 7) and 0xFF).toByte() }
            source.writeBytes(original)

            val encryptedOut = ByteArrayOutputStream()
            CardBackupCrypto.encryptBackupFile(source, encryptedOut, "strong-pass-123")
            val blob = encryptedOut.toByteArray()
            assertEquals("CSBACKUP", String(blob.copyOfRange(0, 8), Charsets.US_ASCII))

            val restored = File(tempDir, "restored.bin")
            CardBackupCrypto.decryptBackupStreamToFile(
                ByteArrayInputStream(blob),
                restored,
                tempDir,
                "strong-pass-123",
            )
            assertArrayEquals(original, restored.readBytes())

            // Wrong passphrase fails closed
            assertThrows(CardCryptoException::class.java) {
                CardBackupCrypto.decryptBackupStreamToFile(
                    ByteArrayInputStream(blob),
                    File(tempDir, "bad1.bin"),
                    tempDir,
                    "wrong-pass",
                )
            }

            // Tampered ciphertext/tag fails closed
            val tampered = blob.copyOf().also { it[it.size - 1] = (it[it.size - 1].toInt() xor 0xFF).toByte() }
            assertThrows(CardCryptoException::class.java) {
                CardBackupCrypto.decryptBackupStreamToFile(
                    ByteArrayInputStream(tampered),
                    File(tempDir, "bad2.bin"),
                    tempDir,
                    "strong-pass-123",
                )
            }

            // Domain separation: CSBACKUP blob must NEVER decrypt as CSSYNC01
            assertThrows(CardCryptoException::class.java) {
                CardBackupCrypto.decryptSyncBytes(blob, "strong-pass-123")
            }
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun desktopCrossPlatformGoldenVectors_decryptBitExactOnAndroid() {
        // Locate docs/test-vectors/ relative to android/app working directory
        val candidates = listOf(
            File("../../docs/test-vectors"),
            File("../docs/test-vectors"),
            File("docs/test-vectors"),
        )
        val vectorDir = candidates.firstOrNull { it.isDirectory }
        assertNotNull("Expected docs/test-vectors directory to exist", vectorDir)

        // 1. CSBACKUP v1 golden vector
        val backupVec = Json.parseToJsonElement(File(vectorDir!!, "csbackup-v1.json").readText()).jsonObject
        val backupPass = backupVec.getValue("passphrase").jsonPrimitive.content
        val backupSalt = hexToBytes(backupVec.getValue("saltHex").jsonPrimitive.content)
        val expectedBackupKey = backupVec.getValue("derivedKeyHex").jsonPrimitive.content
        assertEquals(
            expectedBackupKey,
            bytesToHex(CardBackupCrypto.deriveKey(backupPass, backupSalt, CardBackupCrypto.BACKUP_HKDF_INFO)),
        )
        val backupBlob = Base64.getDecoder().decode(backupVec.getValue("blobB64").jsonPrimitive.content)
        val tempDir = kotlin.io.path.createTempDirectory("csbackup-vec-").toFile()
        try {
            val outFile = File(tempDir, "plain.txt")
            CardBackupCrypto.decryptBackupStreamToFile(ByteArrayInputStream(backupBlob), outFile, tempDir, backupPass)
            assertEquals(backupVec.getValue("plaintextUtf8").jsonPrimitive.content, outFile.readText(Charsets.UTF_8))
        } finally {
            tempDir.deleteRecursively()
        }

        // 2. CSSYNC01 v1 golden vector
        val syncVec = Json.parseToJsonElement(File(vectorDir, "cssync01-v1.json").readText()).jsonObject
        val syncPass = syncVec.getValue("passphrase").jsonPrimitive.content
        val syncSalt = hexToBytes(syncVec.getValue("saltHex").jsonPrimitive.content)
        val expectedSyncKey = syncVec.getValue("derivedKeyHex").jsonPrimitive.content
        assertEquals(
            expectedSyncKey,
            bytesToHex(CardBackupCrypto.deriveKey(syncPass, syncSalt, CardBackupCrypto.SYNC_HKDF_INFO)),
        )
        val syncBlob = Base64.getDecoder().decode(syncVec.getValue("blobB64").jsonPrimitive.content)
        val decryptedSyncJson = String(CardBackupCrypto.decryptSyncBytes(syncBlob, syncPass), Charsets.UTF_8)
        assertEquals(syncVec.getValue("plaintextUtf8").jsonPrimitive.content, decryptedSyncJson)

        val decoded = json.decodeFromString(CardStepSyncEnvelopeV1.serializer(), decryptedSyncJson)
        assertEquals(1, decoded.schemaVersion)
        assertEquals("CMB Classic", decoded.cards.single().name)
        assertEquals(12800L, decoded.transactions.single().amountMinor)
        assertEquals(600000L, decoded.installments.single().totalPrincipalMinor)
    }

    @Test
    fun syncClient_webDavEnforcesHttpsAndHandles423RetryAndMerge() {
        // Production HTTPS enforcement
        assertThrows(CardSyncException::class.java) {
            CardSyncClient.resolveWebDavObjectUrl("http://example.com/dav", allowLoopbackHttp = false)
        }
        assertEquals(
            "https://dav.example.com/cardstep/cardstep-sync-v1.enc",
            CardSyncClient.resolveWebDavObjectUrl("https://dav.example.com/cardstep/").toString(),
        )

        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CardStepRepository(context, dbName = "webdav-sync-test.db")
        repo.boot()
        try {
            repo.upsertCard(
                CreditCard(
                    id = "c-local",
                    name = "Local Card",
                    billingDay = 5,
                    dueDay = 25,
                    createdAt = "2026-03-01T00:00:00.000Z",
                    updatedAt = "2026-03-01T00:00:00.000Z",
                ),
            )
            val remoteEnvelope = CardStepSyncEnvelopeV1(
                deviceId = "desktop-1",
                exportedAt = "2026-03-02T00:00:00.000Z",
                cards = listOf(
                    CreditCard(
                        id = "c-remote",
                        name = "Desktop Card",
                        billingDay = 10,
                        dueDay = 28,
                        createdAt = "2026-03-02T00:00:00.000Z",
                        updatedAt = "2026-03-02T00:00:00.000Z",
                    ),
                ),
            )
            val remoteBlob = CardBackupCrypto.encryptSyncBytes(
                json.encodeToString(CardStepSyncEnvelopeV1.serializer(), remoteEnvelope).toByteArray(Charsets.UTF_8),
                "sync-pass-99",
            )

            val server = MockWebServer()
            // First GET returns 423 Locked, second GET succeeds with ETag, PUT returns 204
            server.enqueue(MockResponse().setResponseCode(423))
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .addHeader("ETag", "\"etag-1\"")
                    .setBody(Buffer().write(remoteBlob)),
            )
            server.enqueue(MockResponse().setResponseCode(204))
            server.start()
            try {
                val client = CardSyncClient(allowLoopbackHttpForTest = true, sleepMs = {})
                val outcome = client.syncWebDav(
                    repository = repo,
                    deviceId = "android-1",
                    baseUrl = server.url("/dav").toString(),
                    username = "alice",
                    password = "secret",
                    syncPassphrase = "sync-pass-99",
                )
                assertEquals(2, outcome.cardsCount)
                assertEquals(2, repo.snapshot.value.cards.size)

                val req1 = server.takeRequest()
                assertEquals("GET", req1.method)
                val req2 = server.takeRequest()
                assertEquals("GET", req2.method)
                val putReq = server.takeRequest()
                assertEquals("PUT", putReq.method)
                assertEquals("\"etag-1\"", putReq.getHeader("If-Match"))
                val pushed = CardBackupCrypto.decryptSyncBytes(putReq.body.readByteArray(), "sync-pass-99")
                val pushedEnv = json.decodeFromString(CardStepSyncEnvelopeV1.serializer(), String(pushed, Charsets.UTF_8))
                assertEquals(listOf("c-local", "c-remote"), pushedEnv.cards.map { it.id })
            } finally {
                server.shutdown()
            }
        } finally {
            repo.close()
        }
    }

    @Test
    fun syncClient_webDavRetriesOnceOn412ConflictAndMergesNewRemote() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CardStepRepository(context, dbName = "webdav-412-test.db")
        repo.boot()
        try {
            repo.upsertCard(
                CreditCard(
                    id = "c-local",
                    name = "Local",
                    billingDay = 5,
                    dueDay = 25,
                    createdAt = "2026-03-01T00:00:00.000Z",
                    updatedAt = "2026-03-01T00:00:00.000Z",
                ),
            )
            val env1 = CardStepSyncEnvelopeV1(deviceId = "d1", exportedAt = "2026-03-01T00:00:00.000Z")
            val env2 = CardStepSyncEnvelopeV1(
                deviceId = "d2",
                exportedAt = "2026-03-02T00:00:00.000Z",
                cards = listOf(
                    CreditCard(
                        id = "c-concurrent",
                        name = "Concurrent Desktop",
                        billingDay = 12,
                        dueDay = 28,
                        createdAt = "2026-03-02T00:00:00.000Z",
                        updatedAt = "2026-03-02T00:00:00.000Z",
                    ),
                ),
            )
            val blob1 = CardBackupCrypto.encryptSyncBytes(
                json.encodeToString(CardStepSyncEnvelopeV1.serializer(), env1).toByteArray(Charsets.UTF_8),
                "sync-412-pass",
            )
            val blob2 = CardBackupCrypto.encryptSyncBytes(
                json.encodeToString(CardStepSyncEnvelopeV1.serializer(), env2).toByteArray(Charsets.UTF_8),
                "sync-412-pass",
            )

            val server = MockWebServer()
            server.enqueue(MockResponse().setResponseCode(200).addHeader("ETag", "\"e1\"").setBody(Buffer().write(blob1)))
            server.enqueue(MockResponse().setResponseCode(412)) // ETag changed!
            server.enqueue(MockResponse().setResponseCode(200).addHeader("ETag", "\"e2\"").setBody(Buffer().write(blob2)))
            server.enqueue(MockResponse().setResponseCode(204))
            server.start()
            try {
                val client = CardSyncClient(allowLoopbackHttpForTest = true, sleepMs = {})
                val outcome = client.syncWebDav(
                    repository = repo,
                    deviceId = "android-1",
                    baseUrl = server.url("/dav").toString(),
                    username = "u",
                    password = "p",
                    syncPassphrase = "sync-412-pass",
                )
                assertEquals(2, outcome.cardsCount)
                assertEquals(listOf("c-concurrent", "c-local"), repo.snapshot.value.cards.map { it.id }.sorted())
                assertEquals("GET", server.takeRequest().method)
                assertEquals("\"e1\"", server.takeRequest().getHeader("If-Match"))
                assertEquals("GET", server.takeRequest().method)
                assertEquals("\"e2\"", server.takeRequest().getHeader("If-Match"))
            } finally {
                server.shutdown()
            }
        } finally {
            repo.close()
        }
    }

    @Test
    fun syncClient_lanExchangeValidatesHostsAndMergesEncryptedResponse() {
        assertTrue(CardSyncClient.isAllowedLanHost("192.168.1.25"))
        assertTrue(CardSyncClient.isAllowedLanHost("10.0.0.5"))
        assertTrue(CardSyncClient.isAllowedLanHost("172.16.0.10"))
        assertFalse(CardSyncClient.isAllowedLanHost("169.254.1.1"))
        assertFalse(CardSyncClient.isAllowedLanHost("8.8.8.8"))

        val parsed = CardSyncClient.parsePairingUri("cardstep://pair?host=192.168.1.8&port=19455&code=654321")
        assertEquals(LanPairingTarget("192.168.1.8", 19455, "654321"), parsed)

        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CardStepRepository(context, dbName = "lan-sync-test.db")
        repo.boot()
        try {
            val server = MockWebServer()
            val mergedFromPeer = CardStepSyncEnvelopeV1(
                deviceId = "desktop-lan",
                exportedAt = "2026-03-05T00:00:00.000Z",
                cards = listOf(
                    CreditCard(
                        id = "lan-card-1",
                        name = "LAN Synced Card",
                        billingDay = 8,
                        dueDay = 26,
                        createdAt = "2026-03-05T00:00:00.000Z",
                        updatedAt = "2026-03-05T00:00:00.000Z",
                    ),
                ),
            )
            val peerBlob = CardBackupCrypto.encryptSyncBytes(
                json.encodeToString(CardStepSyncEnvelopeV1.serializer(), mergedFromPeer).toByteArray(Charsets.UTF_8),
                "482910",
            )
            server.enqueue(MockResponse().setResponseCode(200).setBody(Buffer().write(peerBlob)))
            server.start()
            try {
                val client = CardSyncClient()
                val res = client.exchangeLan(
                    repository = repo,
                    deviceId = "android-lan",
                    target = LanPairingTarget(server.hostName, server.port, "482910"),
                )
                assertEquals(1, res.cardsCount)
                assertEquals("LAN Synced Card", repo.snapshot.value.cards.single().name)

                val req = server.takeRequest()
                assertEquals("/api/sync/v1/exchange", req.path)
                assertEquals("482910", req.getHeader(CardSyncClient.HEADER_PAIRING))
            } finally {
                server.shutdown()
            }
        } finally {
            repo.close()
        }
    }
}
