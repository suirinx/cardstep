package io.github.suirinx.cardstep

import android.content.Context
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.cardstep.crypto.CardBackupCrypto
import io.github.suirinx.cardstep.crypto.CardCryptoException
import io.github.suirinx.cardstep.crypto.InMemorySecretCipher
import io.github.suirinx.cardstep.data.database.CardStepDbHelper
import io.github.suirinx.cardstep.data.database.DbHealthCheckResult
import io.github.suirinx.cardstep.data.model.CardStatement
import io.github.suirinx.cardstep.data.model.CardStepSyncEnvelopeV1
import io.github.suirinx.cardstep.data.model.CardTransaction
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.InstallmentPlan
import io.github.suirinx.cardstep.data.model.ReminderDismissal
import io.github.suirinx.cardstep.data.model.TxType
import io.github.suirinx.cardstep.data.repository.CardStepRepository
import io.github.suirinx.cardstep.data.repository.PreferencesRepository
import io.github.suirinx.cardstep.sync.CardSyncClient
import io.github.suirinx.cardstep.sync.CardSyncException
import io.github.suirinx.cardstep.sync.LanPairingTarget
import io.github.suirinx.cardstep.sync.SafCloudSyncFileStore
import io.github.suirinx.cardstep.sync.SyncErrorFormatter
import io.github.suirinx.cardstep.sync.SyncOverwriteDirection
import io.github.suirinx.cardstep.sync.SyncPreviewFormatter
import io.github.suirinx.cardstep.sync.SyncTransport
import io.github.suirinx.cardstep.viewmodel.CardStepAppContainer
import io.github.suirinx.cardstep.viewmodel.CardStepViewModel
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
import org.junit.Assert.assertNull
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

    private fun locateVectorDir(): File {
        val candidates = listOf(
            File("../../docs/test-vectors"),
            File("../docs/test-vectors"),
            File("docs/test-vectors"),
        )
        return requireNotNull(candidates.firstOrNull { it.isDirectory }) {
            "Expected docs/test-vectors directory to exist"
        }
    }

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
        val vectorDir = locateVectorDir()

        // 1. CSBACKUP v1 golden vector
        val backupVec = Json.parseToJsonElement(File(vectorDir, "csbackup-v1.json").readText()).jsonObject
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
    fun cloudDriveSaf_pushPullOverwriteAndBackup() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val cloudDir = kotlin.io.path.createTempDirectory("cloud-drive-saf-").toFile()
        val repo = CardStepRepository(context, dbName = "cloud-saf-test.db")
        repo.boot()
        try {
            // Seed local phone card before syncing
            repo.upsertCard(
                CreditCard(
                    id = "phone-only-card",
                    name = "Phone Local Card",
                    billingDay = 6,
                    dueDay = 24,
                    createdAt = "2026-03-01T00:00:00.000Z",
                    updatedAt = "2026-03-01T00:00:00.000Z",
                ),
            )

            // 1. Place Desktop-generated CSSYNC01 golden blob into cloud folder as cardstep-sync-v1.enc
            val syncVec = Json.parseToJsonElement(File(locateVectorDir(), "cssync01-v1.json").readText()).jsonObject
            val desktopPass = syncVec.getValue("passphrase").jsonPrimitive.content
            val desktopBlob = Base64.getDecoder().decode(syncVec.getValue("blobB64").jsonPrimitive.content)
            val syncFile = File(cloudDir, CardSyncClient.SYNC_OBJECT_NAME).apply { writeBytes(desktopBlob) }
            val folderUri = Uri.fromFile(cloudDir)
            val client = CardSyncClient()

            // 2. Preview pull overwrite decodes Desktop envelope accurately without mutating local DB
            val pullPreview = client.previewCloudOverwrite(
                context = context,
                repository = repo,
                uri = folderUri,
                syncPassphrase = desktopPass,
                direction = SyncOverwriteDirection.PULL_OVERWRITE,
                targetLabel = "Google Drive",
            )
            assertEquals(SyncTransport.CLOUD_DRIVE, pullPreview.transport)
            assertEquals(SyncOverwriteDirection.PULL_OVERWRITE, pullPreview.direction)
            assertEquals(1, pullPreview.localCounts.cards)
            assertTrue(pullPreview.remoteExists)
            val remoteCounts = requireNotNull(pullPreview.remoteCounts)
            assertEquals(1, remoteCounts.cards)
            assertEquals(1, remoteCounts.statements)
            assertEquals(1, remoteCounts.transactions)
            assertEquals(1, remoteCounts.installments)
            assertEquals("2026-01-15T08:30:00.000Z", pullPreview.remoteExportedAt)
            // Still local phone card before confirmation!
            assertEquals("phone-only-card", repo.snapshot.value.cards.single().id)

            // 3. Fail-closed: calling execute without confirmedOverwrite == true MUST throw OVERWRITE_CONFIRMATION_REQUIRED
            val unconfirmedErr = assertThrows(CardSyncException::class.java) {
                client.executeCloudOverwrite(
                    context = context,
                    repository = repo,
                    deviceId = "android-1",
                    uri = folderUri,
                    syncPassphrase = desktopPass,
                    direction = SyncOverwriteDirection.PULL_OVERWRITE,
                    confirmedOverwrite = false,
                )
            }
            assertEquals(CardSyncClient.ERROR_OVERWRITE_CONFIRMATION_REQUIRED, unconfirmedErr.code)
            assertEquals("phone-only-card", repo.snapshot.value.cards.single().id)

            // 4. Confirmed pull overwrite creates automatic local pre-overwrite backup AND replaces all local rows
            val pullOutcome = client.executeCloudOverwrite(
                context = context,
                repository = repo,
                deviceId = "android-1",
                uri = folderUri,
                syncPassphrase = desktopPass,
                direction = SyncOverwriteDirection.PULL_OVERWRITE,
                confirmedOverwrite = true,
            )
            assertEquals(SyncOverwriteDirection.PULL_OVERWRITE, pullOutcome.direction)
            assertEquals(1, pullOutcome.cardsCount)
            assertEquals(1, pullOutcome.statementsCount)
            assertEquals(1, pullOutcome.transactionsCount)
            assertEquals(1, pullOutcome.installmentsCount)
            assertNotNull(pullOutcome.preOverwriteBackupPath)
            val backupFile = File(pullOutcome.preOverwriteBackupPath!!)
            assertTrue(backupFile.isFile)
            assertTrue(backupFile.name.startsWith(CardStepRepository.PRE_OVERWRITE_PREFIX))
            assertEquals(DbHealthCheckResult.Healthy, CardStepDbHelper.verifyCandidateDatabase(backupFile))

            // Local ledger is now exact Desktop golden envelope (phone-only-card was cleanly replaced!)
            assertEquals("CMB Classic", repo.snapshot.value.cards.single().name)
            assertEquals(1, repo.snapshot.value.statements.size)
            assertEquals(1, repo.snapshot.value.transactions.size)
            assertEquals(1, repo.snapshot.value.installments.size)
            assertEquals(1, repo.snapshot.value.dismissals.size)

            // 5. Mutate locally and execute confirmed PUSH_OVERWRITE to a direct file URI
            repo.upsertCard(
                CreditCard(
                    id = "android-pushed-card",
                    name = "Android Pushed Platinum",
                    billingDay = 12,
                    dueDay = 28,
                    createdAt = "2026-03-10T00:00:00.000Z",
                    updatedAt = "2026-03-10T00:00:00.000Z",
                ),
            )
            val pushOutcome = client.executeCloudOverwrite(
                context = context,
                repository = repo,
                deviceId = "android-1",
                uri = Uri.fromFile(syncFile),
                syncPassphrase = desktopPass,
                direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                confirmedOverwrite = true,
            )
            assertEquals(SyncOverwriteDirection.PUSH_OVERWRITE, pushOutcome.direction)
            assertEquals(2, pushOutcome.cardsCount)
            assertNull(pushOutcome.preOverwriteBackupPath)

            // Verify cloud file bytes decrypt cleanly as CSSYNC01 with both cards
            val writtenPlain = CardBackupCrypto.decryptSyncBytes(syncFile.readBytes(), desktopPass)
            val writtenEnv = json.decodeFromString(CardStepSyncEnvelopeV1.serializer(), String(writtenPlain, Charsets.UTF_8))
            assertEquals(2, writtenEnv.cards.size)
            assertTrue(writtenEnv.cards.any { it.id == "android-pushed-card" })
        } finally {
            repo.close()
            cloudDir.deleteRecursively()
        }
    }

    @Test
    fun webDavDirectOverwrite_httpsConfirmAndBackup() {
        // Production HTTPS enforcement
        assertThrows(CardSyncException::class.java) {
            CardSyncClient.resolveWebDavObjectUrl("http://example.com/dav", allowLoopbackHttp = false)
        }
        assertEquals(
            "https://dav.example.com/cardstep/cardstep-sync-v1.enc",
            CardSyncClient.resolveWebDavObjectUrl("https://dav.example.com/cardstep/").toString(),
        )

        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CardStepRepository(context, dbName = "webdav-overwrite-test.db")
        repo.boot()
        try {
            repo.upsertCard(
                CreditCard(
                    id = "c-local-only",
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
                        id = "c-remote-only",
                        name = "Desktop Card",
                        billingDay = 10,
                        dueDay = 28,
                        createdAt = "2026-03-02T00:00:00.000Z",
                        updatedAt = "2026-03-02T00:00:00.000Z",
                    ),
                ),
                statements = listOf(
                    CardStatement(
                        id = "s-remote-1",
                        cardId = "c-remote-only",
                        cycleMonth = "2026-03",
                        statementDate = "2026-03-10",
                        dueDate = "2026-03-28",
                        statementTotalMinor = 45_000L,
                        createdAt = "2026-03-10T00:00:00.000Z",
                        updatedAt = "2026-03-10T00:00:00.000Z",
                    ),
                ),
                transactions = listOf(
                    CardTransaction(
                        id = "t-remote-1",
                        cardId = "c-remote-only",
                        txType = TxType.SPEND,
                        txDate = "2026-03-02",
                        amountMinor = 45_000L,
                        statementId = "s-remote-1",
                        createdAt = "2026-03-02T00:00:00.000Z",
                        updatedAt = "2026-03-02T00:00:00.000Z",
                    ),
                ),
                installments = listOf(
                    InstallmentPlan(
                        id = "i-remote-1",
                        cardId = "c-remote-only",
                        title = "Desk 3m",
                        totalPrincipalMinor = 90_000L,
                        totalTerms = 3,
                        monthlyPrincipalMinor = 30_000L,
                        startMonth = "2026-03",
                        createdAt = "2026-03-02T00:00:00.000Z",
                        updatedAt = "2026-03-02T00:00:00.000Z",
                    ),
                ),
                dismissals = listOf(ReminderDismissal("due:c-remote-only:2026-03-28", "2026-03-02T01:00:00.000Z")),
            )
            val remoteBlob = CardBackupCrypto.encryptSyncBytes(
                json.encodeToString(CardStepSyncEnvelopeV1.serializer(), remoteEnvelope).toByteArray(Charsets.UTF_8),
                "sync-pass-99",
            )

            val server = MockWebServer()
            // 1) Preview GET: 423 retry -> 200
            server.enqueue(MockResponse().setResponseCode(423))
            server.enqueue(MockResponse().setResponseCode(200).addHeader("ETag", "\"etag-1\"").setBody(Buffer().write(remoteBlob)))
            // 2) Confirmed Pull Overwrite GET -> 200
            server.enqueue(MockResponse().setResponseCode(200).setBody(Buffer().write(remoteBlob)))
            // 3) Confirmed Push Overwrite PUT -> 204
            server.enqueue(MockResponse().setResponseCode(204))
            server.start()
            try {
                val client = CardSyncClient(allowLoopbackHttpForTest = true, sleepMs = {})
                val baseUrl = server.url("/dav").toString()

                // Preview
                val preview = client.previewWebDavOverwrite(
                    repository = repo,
                    baseUrl = baseUrl,
                    username = "alice",
                    password = "secret",
                    syncPassphrase = "sync-pass-99",
                    direction = SyncOverwriteDirection.PULL_OVERWRITE,
                )
                assertTrue(preview.remoteExists)
                assertEquals(1, preview.localCounts.cards)
                val remoteCounts = requireNotNull(preview.remoteCounts)
                assertEquals(1, remoteCounts.cards)
                assertEquals(1, remoteCounts.installments)

                // Fail-closed when unconfirmed
                val unconfirmed = assertThrows(CardSyncException::class.java) {
                    client.executeWebDavOverwrite(
                        repository = repo,
                        deviceId = "android-1",
                        baseUrl = baseUrl,
                        username = "alice",
                        password = "secret",
                        syncPassphrase = "sync-pass-99",
                        direction = SyncOverwriteDirection.PULL_OVERWRITE,
                        confirmedOverwrite = false,
                    )
                }
                assertEquals(CardSyncClient.ERROR_OVERWRITE_CONFIRMATION_REQUIRED, unconfirmed.code)
                assertEquals("c-local-only", repo.snapshot.value.cards.single().id)

                // Confirmed PULL_OVERWRITE directly replaces local DB (does NOT merge c-local-only!)
                val pullRes = client.executeWebDavOverwrite(
                    repository = repo,
                    deviceId = "android-1",
                    baseUrl = baseUrl,
                    username = "alice",
                    password = "secret",
                    syncPassphrase = "sync-pass-99",
                    direction = SyncOverwriteDirection.PULL_OVERWRITE,
                    confirmedOverwrite = true,
                )
                assertEquals(1, pullRes.cardsCount)
                assertEquals("c-remote-only", repo.snapshot.value.cards.single().id)
                assertTrue(File(pullRes.preOverwriteBackupPath!!).isFile)

                // Confirmed PUSH_OVERWRITE uploads current local DB via PUT
                val pushRes = client.executeWebDavOverwrite(
                    repository = repo,
                    deviceId = "android-1",
                    baseUrl = baseUrl,
                    username = "alice",
                    password = "secret",
                    syncPassphrase = "sync-pass-99",
                    direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                    confirmedOverwrite = true,
                )
                assertEquals(SyncOverwriteDirection.PUSH_OVERWRITE, pushRes.direction)
                assertEquals(1, pushRes.cardsCount)

                assertEquals("GET", server.takeRequest().method) // 423
                assertEquals("GET", server.takeRequest().method) // preview 200
                assertEquals("GET", server.takeRequest().method) // pull 200
                val putReq = server.takeRequest()
                assertEquals("PUT", putReq.method)
                val pushedEnv = json.decodeFromString(
                    CardStepSyncEnvelopeV1.serializer(),
                    String(CardBackupCrypto.decryptSyncBytes(putReq.body.readByteArray(), "sync-pass-99"), Charsets.UTF_8),
                )
                assertEquals(listOf("c-remote-only"), pushedEnv.cards.map { it.id })
            } finally {
                server.shutdown()
            }
        } finally {
            repo.close()
        }
    }

    @Test
    fun lanDirectOverwrite_modeHeaderConfirmAndBackup() {
        assertTrue(CardSyncClient.isAllowedLanHost("192.168.1.25"))
        assertTrue(CardSyncClient.isAllowedLanHost("10.0.0.5"))
        assertTrue(CardSyncClient.isAllowedLanHost("172.16.0.10"))
        assertFalse(CardSyncClient.isAllowedLanHost("169.254.1.1"))
        assertFalse(CardSyncClient.isAllowedLanHost("8.8.8.8"))

        // Parse QR URIs with and without mode=
        assertEquals(
            LanPairingTarget("192.168.1.8", 19455, "654321", direction = null),
            CardSyncClient.parsePairingUri("cardstep://pair?host=192.168.1.8&port=19455&code=654321"),
        )
        assertEquals(
            LanPairingTarget("192.168.1.8", 19455, "654321", direction = SyncOverwriteDirection.PULL_OVERWRITE),
            CardSyncClient.parsePairingUri("cardstep://pair?host=192.168.1.8&port=19455&code=654321&mode=send_overwrite"),
        )
        assertEquals(
            LanPairingTarget("192.168.1.8", 19455, "654321", direction = SyncOverwriteDirection.PUSH_OVERWRITE),
            CardSyncClient.parsePairingUri("cardstep://pair?host=192.168.1.8&port=19455&code=654321&mode=receive_overwrite"),
        )

        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CardStepRepository(context, dbName = "lan-overwrite-test.db")
        repo.boot()
        try {
            repo.upsertCard(
                CreditCard(
                    id = "phone-card-before-lan",
                    name = "Old Phone Card",
                    billingDay = 5,
                    dueDay = 25,
                    createdAt = "2026-03-01T00:00:00.000Z",
                    updatedAt = "2026-03-01T00:00:00.000Z",
                ),
            )
            val desktopEnvelope = CardStepSyncEnvelopeV1(
                deviceId = "desktop-lan",
                exportedAt = "2026-03-05T00:00:00.000Z",
                cards = listOf(
                    CreditCard(
                        id = "desktop-lan-card",
                        name = "Desktop Authoritative Card",
                        billingDay = 8,
                        dueDay = 26,
                        createdAt = "2026-03-05T00:00:00.000Z",
                        updatedAt = "2026-03-05T00:00:00.000Z",
                    ),
                ),
            )
            val peerBlob = CardBackupCrypto.encryptSyncBytes(
                json.encodeToString(CardStepSyncEnvelopeV1.serializer(), desktopEnvelope).toByteArray(Charsets.UTF_8),
                "482910",
            )

            val server = MockWebServer()
            server.enqueue(MockResponse().setResponseCode(200).setBody(Buffer().write(peerBlob))) // pull overwrite
            server.enqueue(MockResponse().setResponseCode(200).setBody(Buffer().write(peerBlob))) // push overwrite echo
            server.start()
            try {
                val client = CardSyncClient()
                val target = LanPairingTarget(server.hostName, server.port, "482910")

                // Preview does NOT consume server request
                val preview = client.previewLanOverwrite(repo, target, SyncOverwriteDirection.PULL_OVERWRITE)
                assertEquals(SyncTransport.LAN, preview.transport)
                assertEquals(0, server.requestCount)

                // Unconfirmed call rejected fail-closed
                val err = assertThrows(CardSyncException::class.java) {
                    client.executeLanOverwrite(
                        repository = repo,
                        deviceId = "android-lan",
                        target = target,
                        direction = SyncOverwriteDirection.PULL_OVERWRITE,
                        confirmedOverwrite = false,
                    )
                }
                assertEquals(CardSyncClient.ERROR_OVERWRITE_CONFIRMATION_REQUIRED, err.code)
                assertEquals(0, server.requestCount)

                // Confirmed PULL_OVERWRITE sends X-CardStep-Mode: pull_overwrite, saves backup, replaces DB
                val pullRes = client.executeLanOverwrite(
                    repository = repo,
                    deviceId = "android-lan",
                    target = target,
                    direction = SyncOverwriteDirection.PULL_OVERWRITE,
                    confirmedOverwrite = true,
                )
                assertEquals(1, pullRes.cardsCount)
                assertEquals("desktop-lan-card", repo.snapshot.value.cards.single().id)
                assertTrue(File(pullRes.preOverwriteBackupPath!!).isFile)

                val pullReq = server.takeRequest()
                assertEquals("/api/sync/v1/exchange", pullReq.path)
                val pullPairing = requireNotNull(pullReq.getHeader(CardSyncClient.HEADER_PAIRING))
                assertTrue("Expected v2 derived LAN auth header: $pullPairing", pullPairing.matches(Regex("^v2\\.[0-9a-f]{32}\\.[0-9a-f]{64}$")))
                assertFalse("Raw pairing code must never appear in plaintext header", pullPairing.contains("482910"))
                assertEquals("pull_overwrite", pullReq.getHeader(CardSyncClient.HEADER_MODE))

                // Confirmed PUSH_OVERWRITE sends X-CardStep-Mode: push_overwrite and keeps local DB intact
                val pushRes = client.executeLanOverwrite(
                    repository = repo,
                    deviceId = "android-lan",
                    target = target,
                    direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                    confirmedOverwrite = true,
                )
                assertEquals(SyncOverwriteDirection.PUSH_OVERWRITE, pushRes.direction)
                assertNull(pushRes.preOverwriteBackupPath)
                val pushReq = server.takeRequest()
                val pushPairing = requireNotNull(pushReq.getHeader(CardSyncClient.HEADER_PAIRING))
                assertTrue(pushPairing.matches(Regex("^v2\\.[0-9a-f]{32}\\.[0-9a-f]{64}$")))
                assertFalse(pushPairing.contains("482910"))
                assertEquals("push_overwrite", pushReq.getHeader(CardSyncClient.HEADER_MODE))
            } finally {
                server.shutdown()
            }
        } finally {
            repo.close()
        }
    }

    @Test
    fun viewModel_rejectsUnconfirmedOverwriteFailClosed() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CardStepRepository(context, dbName = "vm-confirm-guard.db")
        repo.boot()
        try {
            val container = CardStepAppContainer(
                appContext = context,
                preferencesRepo = PreferencesRepository(context),
                repository = repo,
            )
            val vm = CardStepViewModel(container)
            val ex = assertThrows(CardSyncException::class.java) {
                vm.confirmPendingOverwrite(confirmedOverwrite = false)
            }
            assertEquals(CardSyncClient.ERROR_OVERWRITE_CONFIRMATION_REQUIRED, ex.code)
        } finally {
            repo.close()
        }
    }

    @Test
    fun cloudFolderSubdirAlignment_cardStepSyncSubdirAndFallbackRead() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val rootDir = kotlin.io.path.createTempDirectory("cloud-root-").toFile()
        val repo = CardStepRepository(context, dbName = "cloud-subdir.db")
        repo.boot()
        try {
            repo.upsertCard(
                CreditCard(
                    id = "c-sub",
                    name = "Subdir Card",
                    billingDay = 5,
                    dueDay = 25,
                    createdAt = "2026-03-01T00:00:00.000Z",
                    updatedAt = "2026-03-01T00:00:00.000Z",
                ),
            )
            val client = CardSyncClient()
            val rootUri = Uri.fromFile(rootDir)

            // 1. Writing to a generic cloud root creates <root>/CardStepSync/cardstep-sync-v1.enc
            val pushOutcome = client.executeCloudOverwrite(
                context = context,
                repository = repo,
                deviceId = "android-1",
                uri = rootUri,
                syncPassphrase = "pass-123456",
                direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                confirmedOverwrite = true,
            )
            assertEquals(1, pushOutcome.cardsCount)
            val nestedFile = File(File(rootDir, CardSyncClient.CLOUD_SYNC_SUBDIR_NAME), CardSyncClient.SYNC_OBJECT_NAME)
            assertTrue("Expected file at <root>/CardStepSync/cardstep-sync-v1.enc", nestedFile.isFile)
            assertFalse("Must not create stray root file when CardStepSync subdir is used", File(rootDir, CardSyncClient.SYNC_OBJECT_NAME).exists())

            // 2. Reading from <root> falls back to <root>/CardStepSync/cardstep-sync-v1.enc
            val previewFromRoot = client.previewCloudOverwrite(
                context = context,
                repository = repo,
                uri = rootUri,
                syncPassphrase = "pass-123456",
                direction = SyncOverwriteDirection.PULL_OVERWRITE,
            )
            assertTrue(previewFromRoot.remoteExists)
            assertEquals(1, requireNotNull(previewFromRoot.remoteCounts).cards)

            // 3. Picking the CardStepSync folder itself writes directly inside it (no double nesting!)
            val cardStepSyncDir = File(rootDir, CardSyncClient.CLOUD_SYNC_SUBDIR_NAME)
            client.executeCloudOverwrite(
                context = context,
                repository = repo,
                deviceId = "android-1",
                uri = Uri.fromFile(cardStepSyncDir),
                syncPassphrase = "pass-123456",
                direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                confirmedOverwrite = true,
            )
            assertFalse(File(cardStepSyncDir, CardSyncClient.CLOUD_SYNC_SUBDIR_NAME).exists())
            assertTrue(nestedFile.isFile)
        } finally {
            repo.close()
            rootDir.deleteRecursively()
        }
    }

    @Test
    fun passphraseMinLength6_andUnreadableRemotePushPreview() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val cloudDir = kotlin.io.path.createTempDirectory("cloud-a3-").toFile()
        val repo = CardStepRepository(context, dbName = "a3-d2.db")
        repo.boot()
        try {
            val client = CardSyncClient(allowLoopbackHttpForTest = true, sleepMs = {})
            val prefsRepo = PreferencesRepository(context, secretCipher = InMemorySecretCipher())
            val dirUri = Uri.fromFile(cloudDir)

            // D-2: 5-char passphrase MUST fail everywhere; 6-char succeeds
            assertTrue(prefsRepo.saveCloudSyncPassphrase("12345").isFailure)
            assertTrue(prefsRepo.saveWebDavConfig("https://dav.example.com", "u", "p", "12345").isFailure)
            val shortErr = assertThrows(CardSyncException::class.java) {
                client.previewCloudOverwrite(
                    context = context,
                    repository = repo,
                    uri = dirUri,
                    syncPassphrase = "12345",
                    direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                )
            }
            assertEquals("INVALID_PASSPHRASE", shortErr.code)
            assertTrue(prefsRepo.saveCloudSyncPassphrase("123456").isSuccess)

            // Seed remote cloud file encrypted with an OLD passphrase
            client.executeCloudOverwrite(
                context = context,
                repository = repo,
                deviceId = "android-1",
                uri = dirUri,
                syncPassphrase = "old-pass-111",
                direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                confirmedOverwrite = true,
            )

            // A-3 (Cloud): PUSH_OVERWRITE preview with NEW passphrase succeeds with remoteExists=true, remoteCounts=null
            val cloudPushPreview = client.previewCloudOverwrite(
                context = context,
                repository = repo,
                uri = dirUri,
                syncPassphrase = "new-pass-222",
                direction = SyncOverwriteDirection.PUSH_OVERWRITE,
            )
            assertTrue(cloudPushPreview.remoteExists)
            assertNull(cloudPushPreview.remoteCounts)
            val zhCopy = SyncPreviewFormatter.formatConfirmation(cloudPushPreview, isChinese = true, privacyMasked = false)
            val enCopy = SyncPreviewFormatter.formatConfirmation(cloudPushPreview, isChinese = false, privacyMasked = false)
            assertTrue(zhCopy.remoteSummaryLine.contains("无法解密"))
            assertTrue(enCopy.remoteSummaryLine.contains("cannot be decrypted"))

            // A-3 (Cloud): PULL_OVERWRITE preview with wrong passphrase MUST still fail closed!
            val cloudPullErr = assertThrows(CardSyncException::class.java) {
                client.previewCloudOverwrite(
                    context = context,
                    repository = repo,
                    uri = dirUri,
                    syncPassphrase = "new-pass-222",
                    direction = SyncOverwriteDirection.PULL_OVERWRITE,
                )
            }
            assertEquals("DECRYPT_FAILED", cloudPullErr.code)

            // A-3 (WebDAV): PUSH_OVERWRITE preview succeeds on unreadable remote; PULL_OVERWRITE fails closed
            val unreadableBytes = "NOT_DECRYPTABLE_BLOB".toByteArray()
            val server = MockWebServer()
            server.enqueue(MockResponse().setResponseCode(200).addHeader("ETag", "\"e-old\"").setBody(Buffer().write(unreadableBytes)))
            server.enqueue(MockResponse().setResponseCode(200).setBody(Buffer().write(unreadableBytes)))
            server.start()
            try {
                val baseUrl = server.url("/dav").toString()
                val davPushPreview = client.previewWebDavOverwrite(
                    repository = repo,
                    baseUrl = baseUrl,
                    username = "u",
                    password = "p",
                    syncPassphrase = "new-pass-222",
                    direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                )
                assertTrue(davPushPreview.remoteExists)
                assertNull(davPushPreview.remoteCounts)

                val davPullErr = assertThrows(CardSyncException::class.java) {
                    client.previewWebDavOverwrite(
                        repository = repo,
                        baseUrl = baseUrl,
                        username = "u",
                        password = "p",
                        syncPassphrase = "new-pass-222",
                        direction = SyncOverwriteDirection.PULL_OVERWRITE,
                    )
                }
                assertEquals("DECRYPT_FAILED", davPullErr.code)
            } finally {
                server.shutdown()
            }
        } finally {
            repo.close()
            cloudDir.deleteRecursively()
        }
    }

    @Test
    fun syncErrorFormatter_neverLeaksRawMessageIpPortOrPaths() {
        val rawNetworkErr = CardSyncException("NETWORK_ERROR", "Unable to reach 192.168.1.88:19455 canary 8362517")
        val rawPathErr = CardSyncException("SAF_READ_FAILED", "Failed reading content://com.google/8362517/secret")
        val rawUnknown = RuntimeException("SocketTimeoutException to 10.0.0.5:8443 /data/user/8362517")

        assertEquals("NETWORK_ERROR", SyncErrorFormatter.errorCodeOf(rawNetworkErr))
        assertEquals("SAF_READ_FAILED", SyncErrorFormatter.errorCodeOf(rawPathErr))
        assertEquals("UNKNOWN_ERROR", SyncErrorFormatter.errorCodeOf(rawUnknown))

        for (err in listOf(rawNetworkErr, rawPathErr, rawUnknown)) {
            val (zh, en) = SyncErrorFormatter.formatPair(err)
            for (text in listOf(zh, en)) {
                assertFalse("Leaked IP in $text", text.contains("192.168.1.88") || text.contains("10.0.0.5"))
                assertFalse("Leaked port in $text", text.contains("19455") || text.contains("8443"))
                assertFalse("Leaked canary in $text", text.contains("8362517"))
                assertFalse("Leaked path in $text", text.contains("content://") || text.contains("/data/user"))
            }
            // zh-CN string must not contain raw English exception names
            assertFalse("Leaked English exception in zh: $zh", zh.contains("Exception") || zh.contains("Unable"))
        }
        // Verify SafCloudSyncFileStore direct-root read compatibility
        val rootDir = kotlin.io.path.createTempDirectory("cloud-direct-").toFile()
        try {
            val directFile = File(rootDir, CardSyncClient.SYNC_OBJECT_NAME)
            directFile.writeBytes(byteArrayOf(1, 2, 3, 4))
            val store = SafCloudSyncFileStore(ApplicationProvider.getApplicationContext(), Uri.fromFile(rootDir))
            assertArrayEquals(byteArrayOf(1, 2, 3, 4), store.readBytesOrNull())
        } finally {
            rootDir.deleteRecursively()
        }

        // Verify ViewModel enforces >= 6 chars on exportBackup & saveCloudSyncPassphrase in zh-CN
        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CardStepRepository(context, dbName = "vm-err.db")
        repo.boot()
        try {
            val container = CardStepAppContainer(
                appContext = context,
                preferencesRepo = PreferencesRepository(context),
                repository = repo,
            )
            val vm = CardStepViewModel(container)
            vm.exportBackup("12345") { ByteArrayOutputStream() }
            val exportMsg = requireNotNull(vm.feedback.value.message)
            assertTrue("Expected localized 6-char warning: $exportMsg", exportMsg.contains("6"))
            assertTrue(vm.feedback.value.isError)

            vm.saveCloudSyncPassphrase("12345")
            val cloudMsg = requireNotNull(vm.feedback.value.message)
            assertTrue("Expected localized 6-char warning: $cloudMsg", cloudMsg.contains("6"))
            assertTrue(vm.feedback.value.isError)
        } finally {
            repo.close()
        }
    }

    @Test
    fun auditHardening_n03VersionConflict_cloudFailClosed_n04InvalidDates_andSafTruncation() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CardStepRepository(context, dbName = "audit-hardening.db")
        repo.boot()
        try {
            repo.upsertCard(
                CreditCard(
                    id = "c-audit-1",
                    name = "Audit Card",
                    billingDay = 5,
                    dueDay = 25,
                    createdAt = "2026-03-01T00:00:00.000Z",
                    updatedAt = "2026-03-01T00:00:00.000Z",
                ),
            )

            // 1. N04: CardSyncMergeEngine rejects impossible calendar dates
            val badDateEnv = CardStepSyncEnvelopeV1(
                deviceId = "d1",
                exportedAt = "2026-03-01T00:00:00.000Z",
                cards = listOf(
                    CreditCard(
                        id = "c1",
                        name = "Bad Date Card",
                        billingDay = 5,
                        dueDay = 25,
                        annualFeeCycleStart = "2026-02-31",
                        createdAt = "2026-03-01T00:00:00.000Z",
                        updatedAt = "2026-03-01T00:00:00.000Z",
                    ),
                ),
            )
            assertThrows(IllegalArgumentException::class.java) {
                io.github.suirinx.cardstep.domain.CardSyncMergeEngine.validateEnvelope(badDateEnv)
            }

            // 2. N03: Android executeCloudOverwrite push FAILS CLOSED when read throws permission/read error
            var writeAttempted = false
            val failingStore = object : io.github.suirinx.cardstep.sync.CloudSyncFileStore {
                override val displayLabel: String = "Broken Cloud"
                override fun readBytesOrNull(): ByteArray? {
                    throw CardSyncException("SAF_PERMISSION_DENIED", "Permission expired")
                }
                override fun writeBytes(bytes: ByteArray) {
                    writeAttempted = true
                }
            }
            val client = CardSyncClient(allowLoopbackHttpForTest = true, sleepMs = {})
            val cloudErr = assertThrows(CardSyncException::class.java) {
                client.executeCloudOverwrite(
                    repository = repo,
                    deviceId = "android-1",
                    store = failingStore,
                    syncPassphrase = "sync-pass-99",
                    direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                    confirmedOverwrite = true,
                )
            }
            assertEquals("SAF_PERMISSION_DENIED", cloudErr.code)
            assertFalse("Must not write when pre-read fails", writeAttempted)

            // 3. N03: WebDAV ETag If-Match 412 conflict aborts with REMOTE_CONFLICT
            val remoteBlobV1 = CardBackupCrypto.encryptSyncBytes(
                json.encodeToString(
                    CardStepSyncEnvelopeV1.serializer(),
                    repo.exportSyncEnvelope("desktop-1"),
                ).toByteArray(Charsets.UTF_8),
                "sync-pass-99",
            )
            val server = MockWebServer()
            server.enqueue(MockResponse().setResponseCode(200).addHeader("ETag", "\"etag-1\"").setBody(Buffer().write(remoteBlobV1)))
            server.enqueue(MockResponse().setResponseCode(412))
            server.start()
            try {
                val baseUrl = server.url("/dav").toString()
                val preview = client.previewWebDavOverwrite(
                    repository = repo,
                    baseUrl = baseUrl,
                    username = "alice",
                    password = "secret",
                    syncPassphrase = "sync-pass-99",
                    direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                )
                assertEquals("\"etag-1\"", preview.remoteEtag)
                assertNotNull(preview.remoteContentSha256)

                val conflictErr = assertThrows(CardSyncException::class.java) {
                    client.executeWebDavOverwrite(
                        repository = repo,
                        deviceId = "android-1",
                        baseUrl = baseUrl,
                        username = "alice",
                        password = "secret",
                        syncPassphrase = "sync-pass-99",
                        direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                        confirmedOverwrite = true,
                        expectedRemoteExists = preview.remoteExists,
                        expectedRemoteEtag = preview.remoteEtag,
                        expectedRemoteSha256 = preview.remoteContentSha256,
                    )
                }
                assertEquals("REMOTE_CONFLICT", conflictErr.code)
                server.takeRequest() // preview GET
                val putReq = server.takeRequest()
                assertEquals("PUT", putReq.method)
                assertEquals("\"etag-1\"", putReq.getHeader("If-Match"))
            } finally {
                server.shutdown()
            }

            // 4. SAF local file overwrite shorter payload leaves zero trailing bytes
            val safDir = kotlin.io.path.createTempDirectory("saf-trunc-").toFile()
            try {
                val safFile = File(safDir, CardSyncClient.SYNC_OBJECT_NAME)
                val store = SafCloudSyncFileStore(context, Uri.fromFile(safFile))
                store.writeBytes(ByteArray(4096) { 0x5A })
                val shorter = ByteArray(128) { 0x33 }
                store.writeBytes(shorter)
                assertArrayEquals(shorter, store.readBytesOrNull())
            } finally {
                safDir.deleteRecursively()
            }

            // 5. P1-04: Android WebDAV weak/no ETag without LOCK fails closed (no unconditional PUT), and LOCK+re-verify+PUT+UNLOCK succeeds
            val noEtagServer = MockWebServer()
            noEtagServer.enqueue(MockResponse().setResponseCode(200).addHeader("ETag", "W/\"weak\"").setBody(Buffer().write(remoteBlobV1)))
            noEtagServer.enqueue(MockResponse().setResponseCode(405)) // LOCK unsupported
            noEtagServer.start()
            try {
                val baseUrl = noEtagServer.url("/dav").toString()
                val p = client.previewWebDavOverwrite(repo, baseUrl, "u", "p", "sync-pass-99", SyncOverwriteDirection.PUSH_OVERWRITE)
                val err = assertThrows(CardSyncException::class.java) {
                    client.executeWebDavOverwrite(
                        repository = repo,
                        deviceId = "android-1",
                        baseUrl = baseUrl,
                        username = "u",
                        password = "p",
                        syncPassphrase = "sync-pass-99",
                        direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                        confirmedOverwrite = true,
                        expectedRemoteExists = p.remoteExists,
                        expectedRemoteEtag = p.remoteEtag,
                        expectedRemoteSha256 = p.remoteContentSha256,
                    )
                }
                assertEquals("REMOTE_CONFLICT", err.code)
                assertEquals(2, noEtagServer.requestCount) // GET preview + LOCK 405; NO PUT!
            } finally {
                noEtagServer.shutdown()
            }

            val lockedServer = MockWebServer()
            lockedServer.enqueue(MockResponse().setResponseCode(200).setBody(Buffer().write(remoteBlobV1))) // preview GET (no ETag)
            lockedServer.enqueue(MockResponse().setResponseCode(200).addHeader("Lock-Token", "<opaquelocktoken:and-1>").setBody("<D:prop/>")) // LOCK
            lockedServer.enqueue(MockResponse().setResponseCode(200).setBody(Buffer().write(remoteBlobV1))) // locked re-GET
            lockedServer.enqueue(MockResponse().setResponseCode(204)) // PUT
            lockedServer.enqueue(MockResponse().setResponseCode(204)) // UNLOCK
            lockedServer.start()
            try {
                val baseUrl = lockedServer.url("/dav").toString()
                val p = client.previewWebDavOverwrite(repo, baseUrl, "u", "p", "sync-pass-99", SyncOverwriteDirection.PUSH_OVERWRITE)
                val res = client.executeWebDavOverwrite(
                    repository = repo,
                    deviceId = "android-1",
                    baseUrl = baseUrl,
                    username = "u",
                    password = "p",
                    syncPassphrase = "sync-pass-99",
                    direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                    confirmedOverwrite = true,
                    expectedRemoteExists = p.remoteExists,
                    expectedRemoteEtag = p.remoteEtag,
                    expectedRemoteSha256 = p.remoteContentSha256,
                )
                assertEquals(SyncOverwriteDirection.PUSH_OVERWRITE, res.direction)
                assertEquals("GET", lockedServer.takeRequest().method)
                assertEquals("LOCK", lockedServer.takeRequest().method)
                assertEquals("GET", lockedServer.takeRequest().method)
                val putReq = lockedServer.takeRequest()
                assertEquals("PUT", putReq.method)
                assertEquals("(<opaquelocktoken:and-1>)", putReq.getHeader("If"))
                val unlockReq = lockedServer.takeRequest()
                assertEquals("UNLOCK", unlockReq.method)
                assertEquals("<opaquelocktoken:and-1>", unlockReq.getHeader("Lock-Token"))
            } finally {
                lockedServer.shutdown()
            }

            // 6. P1-05: Bound SAF content:// URI returning FileNotFoundException/null stream MUST fail closed with SAF_READ_FAILED
            val missingContentStore = SafCloudSyncFileStore(
                context = context,
                uri = Uri.parse("content://io.github.suirinx.cardstep.missing/document/1"),
            )
            val safReadErr = assertThrows(CardSyncException::class.java) {
                missingContentStore.readBytesOrNull()
            }
            assertEquals("SAF_READ_FAILED", safReadErr.code)

            // 7. P1-07: Deterministic cross-platform LAN v2 auth header check
            val fixedNonce = byteArrayOf(
                0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77,
                0x88.toByte(), 0x99.toByte(), 0xaa.toByte(), 0xbb.toByte(),
                0xcc.toByte(), 0xdd.toByte(), 0xee.toByte(), 0xff.toByte(),
            )
            val androidLanHeader = CardSyncClient.buildPairingAuthHeader(
                code = "482910",
                mode = "pull_overwrite",
                encryptedBody = "cardstep-lan-golden-body".toByteArray(Charsets.UTF_8),
                nonceOverride = fixedNonce,
            )
            assertEquals(
                "v2.00112233445566778899aabbccddeeff.d472f122be43ff3155a48251953a87c4ddd8802732df5e42adaf4843436e3dd7",
                androidLanHeader,
            )
            assertFalse(androidLanHeader.contains("482910"))
        } finally {
            repo.close()
        }
    }
}
