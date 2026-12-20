package io.github.suirinx.cardstep

import android.content.ComponentCallbacks2
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.text.TextLayoutResult
import io.github.suirinx.cardstep.data.model.CardStatement
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.LedgerSnapshot
import io.github.suirinx.cardstep.data.repository.AppLocale
import io.github.suirinx.cardstep.data.repository.AppThemeMode
import io.github.suirinx.cardstep.data.repository.CardStepPreferences
import io.github.suirinx.cardstep.data.repository.VaultBootState
import io.github.suirinx.cardstep.domain.PrivacyFormatters
import io.github.suirinx.cardstep.notifications.CardReminderEngine
import io.github.suirinx.cardstep.security.DeviceLockManager
import io.github.suirinx.cardstep.security.DeviceLockState
import io.github.suirinx.cardstep.security.InMemoryPinEnvelopeStorage
import io.github.suirinx.cardstep.security.PinUnlockResult
import io.github.suirinx.cardstep.sync.SyncLedgerCounts
import io.github.suirinx.cardstep.sync.SyncOverwriteDirection
import io.github.suirinx.cardstep.sync.SyncOverwritePreview
import io.github.suirinx.cardstep.sync.SyncPreviewFormatter
import io.github.suirinx.cardstep.sync.SyncTransport
import io.github.suirinx.cardstep.ui.components.FailClosedLockOverlay
import io.github.suirinx.cardstep.ui.components.GuardedDialog
import io.github.suirinx.cardstep.ui.components.LocalAppLocked
import io.github.suirinx.cardstep.ui.screens.RecoveryScreen
import io.github.suirinx.cardstep.ui.screens.SyncAndBackupScreen
import io.github.suirinx.cardstep.ui.screens.SyncOverwriteConfirmDialog
import io.github.suirinx.cardstep.ui.theme.CardStepTheme
import io.github.suirinx.cardstep.update.CardReleaseUpdates
import io.github.suirinx.cardstep.update.CardUpdateAsset
import io.github.suirinx.cardstep.viewmodel.AsyncActionFeedback
import io.github.suirinx.cardstep.viewmodel.CardStepUiState
import io.github.suirinx.cardstep.viewmodel.SyncOverwriteUiState
import java.io.ByteArrayInputStream
import java.io.File
import java.security.MessageDigest
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class SecurityPrivacyAndUpdatesTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun deviceLockManager_exponentialBackoffAndPauseLockSuppression() {
        var now = 1_000_000L
        val mgr = DeviceLockManager(InMemoryPinEnvelopeStorage()) { now }
        assertTrue(mgr.configureLocalPin("246810").isSuccess)
        mgr.lockApp()

        // First 4 wrong attempts: no lockout
        repeat(4) { i ->
            val r = mgr.verifyPinAndUnlock("000000")
            assertTrue(r is PinUnlockResult.WrongPin)
            assertEquals(i + 1, (r as PinUnlockResult.WrongPin).failedAttempts)
            assertEquals(0L, r.lockoutMs)
        }
        // 5th wrong attempt triggers 15s backoff
        val fifth = mgr.verifyPinAndUnlock("000000") as PinUnlockResult.WrongPin
        assertEquals(5, fifth.failedAttempts)
        assertEquals(15_000L, fifth.lockoutMs)

        // Correct PIN during cooldown is STILL blocked (fail-closed)
        val duringCooldown = mgr.verifyPinAndUnlock("246810")
        assertTrue(duringCooldown is PinUnlockResult.LockedOut)
        assertTrue(mgr.isLocked)

        // After 15s, 6th wrong attempt triggers 30s backoff
        now += 15_001L
        val sixth = mgr.verifyPinAndUnlock("000000") as PinUnlockResult.WrongPin
        assertEquals(30_000L, sixth.lockoutMs)

        // Biometric error never unlocks
        assertFalse(mgr.onBiometricPromptOutcome(succeeded = false, errorMessage = "Cancelled"))
        assertTrue(mgr.isLocked)

        // Advance past 30s and unlock with valid PIN
        now += 30_001L
        assertEquals(PinUnlockResult.Unlocked, mgr.verifyPinAndUnlock("246810"))
        assertFalse(mgr.isLocked)
        assertEquals(0, mgr.state.value.failedPinAttempts)

        // suppressNextPauseLockOnce protects SAF file picker within TTL
        mgr.suppressNextPauseLockOnce(ttlMs = 60_000L)
        assertFalse(mgr.shouldLockOnPause(pinLockEnabled = true, biometricLockEnabled = false))
        // Returning within TTL stays unlocked
        now += 10_000L
        mgr.onActivityResumed(pinLockEnabled = true, biometricLockEnabled = false)
        assertFalse(mgr.isLocked)

        // Returning AFTER TTL expires locks fail-closed
        mgr.suppressNextPauseLockOnce(ttlMs = 5_000L)
        assertFalse(mgr.shouldLockOnPause(pinLockEnabled = true, biometricLockEnabled = false))
        now += 6_000L
        mgr.onActivityResumed(pinLockEnabled = true, biometricLockEnabled = false)
        assertTrue(mgr.isLocked)
    }

    @Test
    fun disableAndChangePin_enforceCurrentPinAndBackoff() {
        var now = 2_000_000L
        val mgr = DeviceLockManager(InMemoryPinEnvelopeStorage()) { now }
        assertTrue(mgr.configureLocalPin("135790").isSuccess)

        // 5 failed disable attempts trigger 15s lockout
        repeat(4) {
            val res = mgr.disableLocalPin("000000")
            assertTrue(res is PinUnlockResult.WrongPin)
            assertEquals(0L, (res as PinUnlockResult.WrongPin).lockoutMs)
        }
        val fifth = mgr.disableLocalPin("000000") as PinUnlockResult.WrongPin
        assertEquals(15_000L, fifth.lockoutMs)

        // Even valid current PIN is rejected during cooldown for both disable and change
        assertTrue(mgr.disableLocalPin("135790") is PinUnlockResult.LockedOut)
        assertTrue(mgr.changeLocalPin("135790", "246810").first is PinUnlockResult.LockedOut)
        assertTrue(mgr.state.value.pinConfigured)

        // After 15s cooldown, wrong current PIN on change triggers 30s lockout
        now += 15_001L
        val badChange = mgr.changeLocalPin("999999", "246810")
        assertEquals(30_000L, (badChange.first as PinUnlockResult.WrongPin).lockoutMs)
        assertNull(badChange.second)

        // After 30s cooldown, valid current PIN allows change and subsequent disable
        now += 30_001L
        val okChange = mgr.changeLocalPin("135790", "246810")
        assertEquals(PinUnlockResult.Unlocked, okChange.first)
        assertTrue(okChange.second!!.isSuccess)
        assertTrue(mgr.verifyPin("246810"))
        assertFalse(mgr.verifyPin("135790"))

        assertEquals(PinUnlockResult.Unlocked, mgr.disableLocalPin("246810"))
        assertFalse(mgr.state.value.pinConfigured)
    }

    @Test
    fun localAppLocked_suppressesChildDialogsAndShowsLockOverlay() {
        composeRule.setContent {
            CardStepTheme(themeMode = AppThemeMode.DARK) {
                CompositionLocalProvider(LocalAppLocked provides true) {
                    GuardedDialog(visible = true, onDismissRequest = {}) {
                        Text("SECRET_CHILD_DIALOG_8362517")
                    }
                    FailClosedLockOverlay(
                        lockState = DeviceLockState(isLocked = true, pinConfigured = true),
                        isChinese = false,
                        onRequestBiometricUnlock = {},
                        onSubmitPin = {},
                    )
                }
            }
        }
        composeRule.onNodeWithTag("overlay_device_lock").assertIsDisplayed()
        composeRule.onNodeWithText("SECRET_CHILD_DIALOG_8362517").assertDoesNotExist()
    }

    @Test
    fun privacyCanary8362517_neverLeaksInFormattersOrReminders() {
        val canary = "8362517"
        assertFalse(PrivacyFormatters.amount(8362517L, "CNY", masked = true).contains(canary))
        assertFalse(PrivacyFormatters.last4("5178", masked = true).contains("5178"))
        assertFalse(PrivacyFormatters.text("Memo $canary secret", masked = true).contains(canary))

        val card = CreditCard(
            id = "c1",
            name = "Gold 4321 $canary",
            last4 = "2517",
            creditLimitMinor = 836251700L,
            billingDay = 5,
            dueDay = 25,
            memo = "Secret $canary",
            createdAt = "2026-01-01T00:00:00.000Z",
            updatedAt = "2026-01-01T00:00:00.000Z",
        )
        val stmt = CardStatement(
            id = "s1",
            cardId = "c1",
            cycleMonth = "2026-03",
            statementDate = "2026-03-05",
            dueDate = "2026-03-25",
            statementTotalMinor = 8362517L,
            note = "Canary $canary",
            createdAt = "2026-03-05T00:00:00.000Z",
            updatedAt = "2026-03-05T00:00:00.000Z",
        )
        val items = CardReminderEngine.evaluate(
            LedgerSnapshot(cards = listOf(card), statements = listOf(stmt)),
            today = LocalDate.of(2026, 3, 24),
        )
        assertEquals(1, items.size)

        // Check both normal & privacy-masked notifications in BOTH languages -> ZERO canary / amounts!
        for (zh in listOf(true, false)) {
            for (masked in listOf(true, false)) {
                val notif = CardReminderEngine.formatSafeNotification(items, isChinese = zh, privacyMasked = masked)!!
                val combined = "${notif.title} ${notif.body}"
                assertFalse("Leaked canary in notification: $combined", combined.contains(canary))
                assertFalse("Leaked 4-digit number in notification: $combined", combined.contains("4321"))
                assertFalse("Leaked last4 in notification: $combined", combined.contains("2517"))
                assertFalse("Leaked memo in notification: $combined", combined.contains("Secret"))
            }
        }

        // Verify Privacy Canary 8362517 NEVER leaks in Sync Overwrite preview formatting when masked
        val canaryPreview = SyncOverwritePreview(
            transport = SyncTransport.CLOUD_DRIVE,
            direction = SyncOverwriteDirection.PULL_OVERWRITE,
            targetLabel = "GoogleDrive-$canary/cardstep-sync-v1.enc",
            localCounts = SyncLedgerCounts(cards = 8362517, statements = 83, transactions = 625, installments = 17),
            remoteExists = true,
            remoteCounts = SyncLedgerCounts(cards = 8362517, statements = 12, transactions = 34, installments = 56),
            remoteExportedAt = "2026-08-36T25:17:00.000Z",
            remoteDeviceId = "dev-$canary",
        )
        for (zh in listOf(true, false)) {
            val formatted = SyncPreviewFormatter.formatConfirmation(canaryPreview, isChinese = zh, privacyMasked = true)
            val allText = listOf(
                formatted.title,
                formatted.warningBanner,
                formatted.directionLine,
                formatted.targetLine,
                formatted.localSummaryLine,
                formatted.remoteSummaryLine,
                formatted.confirmButtonLabel,
            ).joinToString(" | ")
            assertFalse("Leaked canary in sync confirmation copy: $allText", allText.contains(canary))
            assertFalse("Leaked timestamp digits in masked sync copy: $allText", allText.contains("25:17"))
        }
    }

    @Test
    fun syncOverwriteConfirmDialog_masksCanary_showsWarning_andHonorsLocalAppLocked() {
        val canary = "8362517"
        val preview = SyncOverwritePreview(
            transport = SyncTransport.CLOUD_DRIVE,
            direction = SyncOverwriteDirection.PULL_OVERWRITE,
            targetLabel = "OneDrive-$canary",
            localCounts = SyncLedgerCounts(cards = 8362517, statements = 2, transactions = 9, installments = 1),
            remoteExists = true,
            remoteCounts = SyncLedgerCounts(cards = 3, statements = 4, transactions = 15, installments = 2),
            remoteExportedAt = "2026-03-19T12:00:00.000Z",
        )
        var confirmed = false
        composeRule.setContent {
            CardStepTheme(themeMode = AppThemeMode.DARK) {
                CompositionLocalProvider(LocalAppLocked provides false) {
                    SyncOverwriteConfirmDialog(
                        preview = preview,
                        executing = false,
                        isZh = true,
                        privacyMasked = true,
                        onCancel = {},
                        onConfirm = { confirmed = true },
                    )
                }
            }
        }
        composeRule.onNodeWithTag("dialog_sync_overwrite_confirm").assertIsDisplayed()
        composeRule.onNodeWithText("每次同步将直接覆盖历史数据", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText(canary, substring = true).assertDoesNotExist()
        composeRule.onNodeWithTag("btn_confirm_sync_overwrite").performClick()
        assertTrue(confirmed)
    }

    @Test
    fun syncOverwriteConfirmDialog_suppressedWhenAppLocked() {
        val preview = SyncOverwritePreview(
            transport = SyncTransport.WEBDAV,
            direction = SyncOverwriteDirection.PUSH_OVERWRITE,
            targetLabel = "dav.example.com",
            localCounts = SyncLedgerCounts(cards = 2, statements = 1, transactions = 5, installments = 0),
            remoteExists = false,
        )
        composeRule.setContent {
            CardStepTheme(themeMode = AppThemeMode.LIGHT) {
                CompositionLocalProvider(LocalAppLocked provides true) {
                    SyncOverwriteConfirmDialog(
                        preview = preview,
                        executing = false,
                        isZh = false,
                        privacyMasked = false,
                        onCancel = {},
                        onConfirm = {},
                    )
                }
            }
        }
        composeRule.onNodeWithTag("dialog_sync_overwrite_confirm").assertDoesNotExist()
    }

    @Test
    fun application_onTrimMemoryRunsSafelyUnderPressure() {
        val app = CardStepApplication()
        app.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN)
        app.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND)
    }

    @Test
    fun syncScreen_masksAllSixPlaintextInputsUnderPrivacyMode_andShowsDesktopAndSubdirCopy() {
        val canary = "8362517"
        val uiState = CardStepUiState(
            prefs = CardStepPreferences(
                locale = AppLocale.ZH_CN,
                privacyMasked = true,
                webDavUrl = "https://dav.$canary.example/cardstep",
                webDavUsername = "alice-$canary",
            ),
        )
        composeRule.setContent {
            CardStepTheme(themeMode = AppThemeMode.DARK) {
                SyncAndBackupScreen(
                    state = uiState,
                    syncOverwriteState = SyncOverwriteUiState(),
                    pendingPairingUri = "cardstep://pair?host=192.168.1.8&port=19455&code=836251&mode=send_overwrite",
                    onConsumePairingUri = {},
                    onBack = {},
                    onBeforeExternalActivity = {},
                    onSensitiveScreenChanged = {},
                    onExportBackup = { _, _ -> },
                    onRestoreBackup = { _, _ -> },
                    onSaveCloudBinding = { _, _, _, _, _ -> },
                    onSaveCloudPassphrase = {},
                    onClearCloudBinding = {},
                    onPreviewCloudOverwrite = { _, _ -> },
                    onSaveWebDav = { _, _, _, _ -> },
                    onClearWebDav = {},
                    onPreviewWebDavOverwrite = {},
                    onPreviewLanOverwrite = { _, _, _, _ -> },
                    onConfirmOverwrite = {},
                    onCancelOverwrite = {},
                )
            }
        }

        // A-2 & A-6 copy checks
        composeRule.onAllNodesWithText("CardStepSync/cardstep-sync-v1.enc", substring = true)
            .onFirst()
            .assertIsDisplayed()
        composeRule.onAllNodesWithText("Windows / macOS", substring = true)
            .onFirst()
            .assertIsDisplayed()

        // Type a pairing URI containing canary into input_lan_uri so all 6 fields have non-empty values
        composeRule.onNodeWithTag("screen_sync_backup").performScrollToNode(hasTestTag("input_lan_uri"))
        composeRule.onNodeWithTag("input_lan_uri").performTextInput("cardstep://pair?host=192.168.1.8&port=19455&code=836251")

        // A-1: Verify all 6 sync inputs are present and masked visually (PasswordVisualTransformation)
        val syncInputTags = listOf(
            "input_lan_uri",
            "input_lan_host",
            "input_lan_port",
            "input_lan_code",
            "input_webdav_url",
            "input_webdav_user",
        )
        for (tag in syncInputTags) {
            composeRule.onNodeWithTag("screen_sync_backup").performScrollToNode(hasTestTag(tag))
            val node = composeRule.onNodeWithTag(tag).assertIsDisplayed().fetchSemanticsNode()
            val editable = node.config.getOrElseNullable(SemanticsProperties.EditableText) { null }
            assertNotNull("Expected editable text on $tag", editable)
            val results = mutableListOf<TextLayoutResult>()
            node.config[SemanticsActions.GetTextLayoutResult].action?.invoke(results)
            assertTrue("Expected layout result on $tag", results.isNotEmpty())
            val rendered = results.first().layoutInput.text.text
            assertFalse("Leaked canary in $tag rendered text: $rendered", rendered.contains(canary))
            assertFalse("Leaked LAN IP in $tag rendered text: $rendered", rendered.contains("192.168"))
            assertFalse("Leaked LAN code in $tag rendered text: $rendered", rendered.contains("836251"))
            assertTrue("Expected bullet masking in $tag but got: $rendered", rendered.isNotEmpty() && rendered.all { it == '\u2022' })
        }
    }

    @Test
    fun recoveryScreen_showsFeedbackSnackbarDisablesWhenBusyAndNotifiesSensitiveFlag() {
        var cleared = false
        val sensitiveEvents = mutableListOf<Boolean>()
        composeRule.setContent {
            CardStepTheme(themeMode = AppThemeMode.DARK) {
                RecoveryScreen(
                    corrupted = VaultBootState.CorruptedReadOnly("Integrity check failed", "/db/cardstep.db"),
                    isZh = true,
                    feedback = AsyncActionFeedback(
                        busy = true,
                        message = "恢复失败：口令错误或备份文件已损坏",
                        isError = true,
                    ),
                    onClearFeedback = { cleared = true },
                    onBeforeExternalActivity = {},
                    onSensitiveScreenChanged = { sensitiveEvents += it },
                    onRestoreBackup = { _, _ -> },
                    onQuarantineAndReset = {},
                )
            }
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithText("恢复失败：口令错误或备份文件已损坏").assertIsDisplayed()
        composeRule.onNodeWithTag("btn_recovery_restore").assertIsNotEnabled()
        composeRule.onNodeWithTag("btn_recovery_quarantine").assertIsNotEnabled()
        assertTrue("Expected onSensitiveScreenChanged to be wired on RecoveryScreen", sensitiveEvents.isNotEmpty())
        assertFalse("Expected sensitive=false when passphrase dialog is closed", sensitiveEvents.last())
        // cleared becomes true once snackbar dismisses or timeout finishes; check snackbar rendered cleanly!
        assertFalse(cleared)
    }

    @Test
    fun releaseUpdates_matchesAbiPreferringSplitWithUniversalFallbackAndSha256() {
        val digestArm64 = "a".repeat(64)
        val digestArm32 = "b".repeat(64)
        val digestUniv = "c".repeat(64)
        val releaseJson = """
            {
              "tag_name": "v1.1.0",
              "draft": false,
              "prerelease": false,
              "body": "## What's New\n- Faster sync",
              "assets": [
                {
                  "name": "CardStep-Android-1.1.0-arm64-v8a.apk",
                  "size": 5242880,
                  "digest": "sha256:$digestArm64",
                  "browser_download_url": "https://github.com/suirinx/cardstep/releases/download/v1.1.0/CardStep-Android-1.1.0-arm64-v8a.apk"
                },
                {
                  "name": "CardStep-Android-1.1.0-armeabi-v7a.apk",
                  "size": 4900000,
                  "digest": "sha256:$digestArm32",
                  "browser_download_url": "https://github.com/suirinx/cardstep/releases/download/v1.1.0/CardStep-Android-1.1.0-armeabi-v7a.apk"
                },
                {
                  "name": "CardStep-Android-1.1.0.apk",
                  "size": 6100000,
                  "digest": "sha256:$digestUniv",
                  "browser_download_url": "https://github.com/suirinx/cardstep/releases/download/v1.1.0/CardStep-Android-1.1.0.apk"
                }
              ]
            }
        """.trimIndent()

        val arm64 = CardReleaseUpdates.parse(releaseJson, currentVersion = "1.0.0", supportedAbis = listOf("arm64-v8a", "armeabi-v7a"))
        assertTrue(arm64.isNewer)
        assertEquals("CardStep-Android-1.1.0-arm64-v8a.apk", arm64.apk?.name)
        assertEquals(digestArm64, arm64.apk?.sha256Hex)

        val arm32 = CardReleaseUpdates.parse(releaseJson, currentVersion = "1.0.0", supportedAbis = listOf("armeabi-v7a"))
        assertEquals("CardStep-Android-1.1.0-armeabi-v7a.apk", arm32.apk?.name)

        val fallback = CardReleaseUpdates.parse(releaseJson, currentVersion = "1.0.0", supportedAbis = listOf("x86_64"))
        assertEquals("CardStep-Android-1.1.0.apk", fallback.apk?.name)

        val sameVer = CardReleaseUpdates.parse(releaseJson, currentVersion = "1.1.0", supportedAbis = listOf("arm64-v8a"))
        assertFalse(sameVer.isNewer)
        assertNull(sameVer.apk)

        // Verified download round-trip & tamper fail-closed
        val payload = "FAKE_APK_BINARY_CONTENT".toByteArray()
        val sha = MessageDigest.getInstance("SHA-256").digest(payload).joinToString("") { "%02x".format(it) }
        val tempDir = kotlin.io.path.createTempDirectory("upd-test-").toFile()
        try {
            val target = File(tempDir, "CardStep.apk")
            val asset = CardUpdateAsset("CardStep.apk", "https://github.com/suirinx/cardstep/releases/download/v1.1.0/CardStep.apk", payload.size.toLong(), sha)
            CardReleaseUpdates.saveVerified(ByteArrayInputStream(payload), asset, target) {}
            assertTrue(target.isFile)
            CardReleaseUpdates.verifyFile(target, asset)

            val badAsset = asset.copy(sha256Hex = "0".repeat(64))
            assertThrows(IllegalStateException::class.java) {
                CardReleaseUpdates.saveVerified(ByteArrayInputStream(payload), badAsset, File(tempDir, "bad.apk")) {}
            }
        } finally {
            tempDir.deleteRecursively()
        }
    }
}
