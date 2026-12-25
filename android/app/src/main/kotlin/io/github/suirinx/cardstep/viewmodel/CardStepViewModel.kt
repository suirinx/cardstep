package io.github.suirinx.cardstep.viewmodel

import android.net.Uri
import androidx.core.net.toUri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewModelScope
import io.github.suirinx.cardstep.crypto.CardBackupCrypto
import io.github.suirinx.cardstep.data.model.CardStatement
import io.github.suirinx.cardstep.data.model.CardTransaction
import io.github.suirinx.cardstep.data.model.CreditCard
import io.github.suirinx.cardstep.data.model.InstallmentPlan
import io.github.suirinx.cardstep.data.model.LedgerSnapshot
import io.github.suirinx.cardstep.data.repository.AppLocale
import io.github.suirinx.cardstep.data.repository.AppThemeMode
import io.github.suirinx.cardstep.data.repository.CardStepPreferences
import io.github.suirinx.cardstep.data.repository.VaultBootState
import io.github.suirinx.cardstep.domain.AnnualFeeProgress
import io.github.suirinx.cardstep.domain.CardBalance
import io.github.suirinx.cardstep.domain.CardCycleEngine
import io.github.suirinx.cardstep.domain.CardCycleSnapshot
import io.github.suirinx.cardstep.domain.CardLedgerEngine
import io.github.suirinx.cardstep.domain.GraceAdvice
import io.github.suirinx.cardstep.domain.InstallmentProgress
import io.github.suirinx.cardstep.domain.MonthlySpend
import io.github.suirinx.cardstep.domain.OverpaymentException
import io.github.suirinx.cardstep.domain.PortfolioTotals
import io.github.suirinx.cardstep.domain.PrivacyFormatters
import io.github.suirinx.cardstep.notifications.CardReminderEngine
import io.github.suirinx.cardstep.notifications.CardReminderItem
import io.github.suirinx.cardstep.security.PinUnlockResult
import io.github.suirinx.cardstep.sync.CardSyncClient
import io.github.suirinx.cardstep.sync.LanPairingTarget
import io.github.suirinx.cardstep.sync.SyncErrorFormatter
import io.github.suirinx.cardstep.sync.SyncOutcome
import io.github.suirinx.cardstep.sync.SyncOverwriteDirection
import io.github.suirinx.cardstep.sync.SyncOverwritePreview
import io.github.suirinx.cardstep.sync.SyncTransport
import io.github.suirinx.cardstep.update.CardReleaseInfo
import io.github.suirinx.cardstep.update.CardReleaseUpdates
import io.github.suirinx.cardstep.update.CardUpdateAsset
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class CardStepUiState(
    val snapshot: LedgerSnapshot = LedgerSnapshot(),
    val prefs: CardStepPreferences = CardStepPreferences(),
    val bootState: VaultBootState = VaultBootState.Loading,
    val today: LocalDate = LocalDate.now(),
    val balancesByCard: Map<String, CardBalance> = emptyMap(),
    val cyclesByCard: Map<String, CardCycleSnapshot> = emptyMap(),
    val annualFeeByCard: Map<String, AnnualFeeProgress> = emptyMap(),
    val graceRanked: List<GraceAdvice> = emptyList(),
    val totalsByCurrency: Map<String, PortfolioTotals> = emptyMap(),
    val reminders: List<CardReminderItem> = emptyList(),
    val installmentProgress: Map<String, InstallmentProgress> = emptyMap(),
    val monthlySpend: List<MonthlySpend> = emptyList(),
)

data class UpdateUiState(
    val checking: Boolean = false,
    val downloading: Boolean = false,
    val downloadPercent: Int = 0,
    val releaseInfo: CardReleaseInfo? = null,
    val verifiedApkFile: File? = null,
    val error: String? = null,
)

data class AsyncActionFeedback(
    val busy: Boolean = false,
    val message: String? = null,
    val isError: Boolean = false,
)

data class SyncOverwriteUiState(
    val loadingPreview: Boolean = false,
    val executing: Boolean = false,
    val pendingPreview: SyncOverwritePreview? = null,
)

class CardStepViewModel(
    private val container: CardStepAppContainer,
) : ViewModel() {

    private sealed interface PendingOverwriteOperation {
        data class Cloud(
            val uri: Uri,
            val label: String,
            val passphrase: String,
            val direction: SyncOverwriteDirection,
        ) : PendingOverwriteOperation

        data class WebDav(
            val baseUrl: String,
            val username: String,
            val password: String,
            val passphrase: String,
            val direction: SyncOverwriteDirection,
        ) : PendingOverwriteOperation

        data class Lan(
            val target: LanPairingTarget,
            val direction: SyncOverwriteDirection,
        ) : PendingOverwriteOperation
    }

    private val _feedback = MutableStateFlow(AsyncActionFeedback())
    val feedback: StateFlow<AsyncActionFeedback> = _feedback.asStateFlow()

    private val _updateState = MutableStateFlow(UpdateUiState())
    val updateState: StateFlow<UpdateUiState> = _updateState.asStateFlow()

    private val _syncOverwriteState = MutableStateFlow(SyncOverwriteUiState())
    val syncOverwriteState: StateFlow<SyncOverwriteUiState> = _syncOverwriteState.asStateFlow()

    @Volatile
    private var pendingOperation: PendingOverwriteOperation? = null

    val uiState: StateFlow<CardStepUiState> = combine(
        container.repository.snapshot,
        container.preferencesRepo.preferences,
        container.repository.bootState,
    ) { snap, prefs, boot ->
        val today = LocalDate.now()
        val balances = snap.cards.associate { c ->
            c.id to CardLedgerEngine.balance(c, snap.transactions, snap.statements)
        }
        val cycles = snap.cards.associate { c -> c.id to CardCycleEngine.snapshot(c, today) }
        val fees = snap.cards.associate { c -> c.id to CardLedgerEngine.annualFeeProgress(c, snap.transactions, today) }
        val grace = CardCycleEngine.rankGraceAdvice(snap.activeCards, today) { c ->
            balances[c.id]?.availableLimitMinor ?: c.creditLimitMinor
        }
        val totalsByCurrency = snap.activeCards
            .groupBy { it.currency }
            .mapValues { (_, cards) ->
                CardLedgerEngine.totals(cards.mapNotNull { balances[it.id] })
            }
        val reminders = if (prefs.remindersEnabled) CardReminderEngine.evaluate(snap, today) else emptyList()
        val instProg = snap.installments.associate { p -> p.id to CardLedgerEngine.installmentProgress(p) }
        val monthly = CardLedgerEngine.monthlySpend(snap.transactions)

        CardStepUiState(
            snapshot = snap,
            prefs = prefs,
            bootState = boot,
            today = today,
            balancesByCard = balances,
            cyclesByCard = cycles,
            annualFeeByCard = fees,
            graceRanked = grace,
            totalsByCurrency = totalsByCurrency,
            reminders = reminders,
            installmentProgress = instProg,
            monthlySpend = monthly,
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000),
        initialValue = CardStepUiState(
            snapshot = container.repository.snapshot.value,
            prefs = container.preferencesRepo.preferences.value,
            bootState = container.repository.bootState.value,
        ),
    )

    private fun isZh(): Boolean = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN

    fun clearFeedback() {
        _feedback.value = AsyncActionFeedback()
    }

    private fun postSuccess(zh: String, en: String) {
        _feedback.value = AsyncActionFeedback(busy = false, message = if (isZh()) zh else en, isError = false)
    }

    private fun postError(zh: String, en: String) {
        _feedback.value = AsyncActionFeedback(busy = false, message = if (isZh()) zh else en, isError = true)
    }

    // ---- Cards ------------------------------------------------------------------------------

    fun saveCard(card: CreditCard) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.upsertCard(card) }
                .onSuccess { postSuccess("已保存卡片", "Card saved") }
                .onFailure { postError("保存卡片失败，请检查必填字段", "Failed to save card") }
        }
    }

    fun archiveCard(cardId: String, archived: Boolean) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.archiveCard(cardId, archived) }
                .onSuccess {
                    if (archived) postSuccess("已归档卡片", "Card archived")
                    else postSuccess("已恢复卡片", "Card restored")
                }
                .onFailure { postError("操作失败", "Action failed") }
        }
    }

    fun deleteCard(cardId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.deleteCard(cardId) }
                .onSuccess { postSuccess("已删除卡片", "Card deleted") }
                .onFailure { postError("删除失败", "Delete failed") }
        }
    }

    // ---- Transactions & Statements ----------------------------------------------------------

    fun recordTransaction(tx: CardTransaction, onResult: (Result<Unit>) -> Unit = {}) {
        viewModelScope.launch {
            val res = withContext(Dispatchers.IO) {
                runCatching { container.repository.recordTransaction(tx); Unit }
            }
            res.onSuccess {
                postSuccess("已记录流水", "Transaction recorded")
            }.onFailure { err ->
                if (err is OverpaymentException) {
                    postError(
                        "还款金额超出账单待还余额，已阻止超额还款",
                        "Repayment exceeds remaining statement balance (overpayment blocked)",
                    )
                } else {
                    postError("记录流水失败，请检查输入", "Failed to record transaction")
                }
            }
            onResult(res)
        }
    }

    fun reverseTransaction(txId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.reverseTransaction(txId) }
                .onSuccess { postSuccess("已生成不可变冲正记录", "Reversal recorded") }
                .onFailure { postError("无法冲正该笔流水（可能已冲正或本身为冲正记录）", "Unable to reverse this transaction") }
        }
    }

    fun saveStatement(statement: CardStatement) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.upsertStatement(statement) }
                .onSuccess { postSuccess("已保存本期账单", "Statement saved") }
                .onFailure { err ->
                    if (err is OverpaymentException) {
                        postError(
                            "账单总额不能小于已还金额",
                            "Statement total cannot be lower than already paid amount",
                        )
                    } else {
                        postError("保存账单失败，请检查账单日期与金额", "Failed to save statement")
                    }
                }
        }
    }

    fun deleteStatement(statementId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.deleteStatement(statementId) }
                .onSuccess { postSuccess("已删除账单", "Statement deleted") }
                .onFailure { postError("删除失败", "Delete failed") }
        }
    }

    // ---- Installments -----------------------------------------------------------------------

    fun saveInstallment(plan: InstallmentPlan) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.upsertInstallment(plan) }
                .onSuccess { postSuccess("已保存分期计划", "Installment saved") }
                .onFailure { postError("保存分期失败，请检查分期参数", "Failed to save installment") }
        }
    }

    fun markInstallmentTermPaid(planId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.markInstallmentTermPaid(planId) }
                .onSuccess { postSuccess("已记一期已还", "Marked 1 term paid") }
                .onFailure { postError("操作失败", "Failed to update term") }
        }
    }

    fun cancelInstallment(planId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.cancelInstallment(planId) }
                .onSuccess { postSuccess("已取消分期计划", "Installment cancelled") }
                .onFailure { postError("操作失败", "Failed") }
        }
    }

    fun deleteInstallment(planId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.deleteInstallment(planId) }
                .onSuccess { postSuccess("已删除分期计划", "Installment deleted") }
                .onFailure { postError("删除失败", "Delete failed") }
        }
    }

    // ---- Reminders, Preferences & Security --------------------------------------------------

    fun dismissReminders(keys: Collection<String>) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.dismissReminderKeys(keys) }
        }
    }

    fun togglePrivacyMasked() {
        container.preferencesRepo.togglePrivacyMasked()
    }

    fun setLocale(locale: AppLocale) {
        container.preferencesRepo.setLocale(locale)
    }

    fun setThemeMode(mode: AppThemeMode) {
        container.preferencesRepo.setThemeMode(mode)
    }

    fun setRemindersEnabled(enabled: Boolean) {
        container.preferencesRepo.setRemindersEnabled(enabled)
    }

    fun configurePin(newPin: String, currentPin: String? = null, onDone: (Boolean) -> Unit = {}) {
        viewModelScope.launch {
            val alreadyEnabled = container.preferencesRepo.preferences.value.pinLockEnabled
            if (alreadyEnabled) {
                val cur = currentPin.orEmpty()
                val (check, changeRes) = withContext(Dispatchers.Default) {
                    container.lockManager.changeLocalPin(cur, newPin)
                }
                when (check) {
                    is PinUnlockResult.LockedOut -> {
                        val secs = (check.remainingMs + 999L) / 1000L
                        postError("尝试次数过多，请 ${secs} 秒后再试", "Too many attempts. Try again in ${secs}s")
                        onDone(false)
                    }
                    is PinUnlockResult.WrongPin -> {
                        if (check.lockoutMs > 0L) {
                            val secs = (check.lockoutMs + 999L) / 1000L
                            postError("当前 PIN 不正确，已冷却 ${secs} 秒", "Incorrect current PIN; locked out ${secs}s")
                        } else {
                            postError("当前 PIN 不正确", "Current PIN is incorrect")
                        }
                        onDone(false)
                    }
                    PinUnlockResult.PinCorruptedOrMissing -> {
                        postError("本地 PIN 记录异常", "Local PIN record unavailable")
                        onDone(false)
                    }
                    PinUnlockResult.Unlocked -> {
                        if (changeRes?.isSuccess == true) {
                            container.preferencesRepo.setPinLockEnabled(true)
                            postSuccess("本地 PIN 码已更新", "Local PIN updated")
                            onDone(true)
                        } else {
                            postError("新 PIN 需为 4 至 32 位字符", "New PIN must be 4–32 characters")
                            onDone(false)
                        }
                    }
                }
                return@launch
            }

            val res = withContext(Dispatchers.Default) {
                container.lockManager.configureLocalPin(newPin)
            }
            if (res.isSuccess) {
                container.preferencesRepo.setPinLockEnabled(true)
                postSuccess("本地 PIN 锁已启用", "Local PIN lock enabled")
                onDone(true)
            } else {
                postError("PIN 需为 4 至 32 位字符", "PIN must be 4–32 characters")
                onDone(false)
            }
        }
    }

    fun disablePin(currentPin: String, onDone: (Boolean) -> Unit = {}) {
        viewModelScope.launch {
            val result = withContext(Dispatchers.Default) {
                container.lockManager.disableLocalPin(currentPin)
            }
            when (result) {
                PinUnlockResult.Unlocked -> {
                    container.preferencesRepo.setBiometricLockEnabled(false)
                    container.preferencesRepo.setPinLockEnabled(false)
                    postSuccess("已关闭应用锁", "App lock disabled")
                    onDone(true)
                }
                is PinUnlockResult.LockedOut -> {
                    val secs = (result.remainingMs + 999L) / 1000L
                    postError("尝试次数过多，请 ${secs} 秒后再试", "Too many attempts. Try again in ${secs}s")
                    onDone(false)
                }
                is PinUnlockResult.WrongPin -> {
                    if (result.lockoutMs > 0L) {
                        val secs = (result.lockoutMs + 999L) / 1000L
                        postError("当前 PIN 不正确，已冷却 ${secs} 秒", "Incorrect current PIN; locked out ${secs}s")
                    } else {
                        postError("当前 PIN 不正确", "Current PIN is incorrect")
                    }
                    onDone(false)
                }
                PinUnlockResult.PinCorruptedOrMissing -> {
                    postError("本地 PIN 记录异常", "Local PIN record unavailable")
                    onDone(false)
                }
            }
        }
    }

    fun setBiometricEnabled(enabled: Boolean) {
        val res = container.lockManager.setBiometricEnabled(enabled)
        if (res.isSuccess) {
            container.preferencesRepo.setBiometricLockEnabled(enabled)
            if (enabled) postSuccess("已启用生物识别解锁", "Biometric unlock enabled")
            else postSuccess("已关闭生物识别解锁", "Biometric unlock disabled")
        } else {
            postError("请先设置本地 PIN 码", "Set a local PIN first")
        }
    }

    fun lockNow() {
        if (container.preferencesRepo.preferences.value.pinLockEnabled) {
            container.lockManager.lockApp()
        }
    }

    // ---- Backup (.csbackup) & Recovery ------------------------------------------------------

    fun exportBackup(passphrase: String, openOutput: () -> OutputStream?) {
        if (passphrase.length < CardBackupCrypto.MIN_PASSPHRASE_LENGTH) {
            postError(
                "备份加密口令至少需要 ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} 位字符",
                "Backup passphrase must be at least ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} characters",
            )
            return
        }
        _feedback.value = AsyncActionFeedback(busy = true)
        viewModelScope.launch {
            val res = withContext(Dispatchers.IO) {
                runCatching {
                    val out = openOutput() ?: error("Unable to open destination file")
                    out.use { container.repository.exportEncryptedBackup(it, passphrase) }
                }
            }
            res.onSuccess {
                postSuccess("加密备份已导出 (.csbackup)", "Encrypted backup exported (.csbackup)")
            }.onFailure {
                postError("备份导出失败，请检查目标存储权限或剩余空间", "Backup export failed; check storage access and retry")
            }
        }
    }

    fun restoreBackup(passphrase: String, openInput: () -> InputStream?) {
        _feedback.value = AsyncActionFeedback(busy = true)
        viewModelScope.launch {
            val res = withContext(Dispatchers.IO) {
                runCatching {
                    val inp = openInput() ?: error("Unable to open backup file")
                    inp.use { container.repository.restoreEncryptedBackup(it, passphrase) }
                }
            }
            res.onSuccess {
                postSuccess("备份校验通过并已恢复", "Backup verified and restored")
            }.onFailure {
                postError("恢复失败：口令错误或备份文件已损坏", "Restore failed: wrong passphrase or invalid backup")
            }
        }
    }

    fun quarantineAndReset() {
        _feedback.value = AsyncActionFeedback(busy = true)
        viewModelScope.launch {
            val res = withContext(Dispatchers.IO) { container.repository.quarantineAndReset() }
            res.onSuccess {
                postSuccess("已隔离损坏文件并重建空白账本", "Corrupted file quarantined; clean ledger ready")
            }.onFailure {
                postError("重置失败", "Reset failed")
            }
        }
    }

    // ---- Encrypted Direct Overwrite Sync (Cloud Drive SAF, WebDAV & LAN) --------------------

    fun saveCloudSyncConfig(
        uri: String,
        label: String,
        isTree: Boolean,
        providerHint: String,
        passphrase: String?,
    ) {
        if (!passphrase.isNullOrEmpty() && passphrase.length < CardBackupCrypto.MIN_PASSPHRASE_LENGTH) {
            postError(
                "端到端同步口令至少需要 ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} 位字符",
                "Sync passphrase must be at least ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} characters",
            )
            return
        }
        val res = container.preferencesRepo.saveCloudSyncConfig(
            uri = uri,
            label = label,
            isTree = isTree,
            providerHint = providerHint,
            syncPassphrase = passphrase,
        )
        if (res.isSuccess) {
            postSuccess("已绑定云盘同步位置", "Cloud sync location bound")
        } else {
            postError("保存云盘配置失败：设备密钥库不可用", "Failed to save encrypted cloud settings")
        }
    }

    fun saveCloudSyncPassphrase(passphrase: String) {
        if (passphrase.length < CardBackupCrypto.MIN_PASSPHRASE_LENGTH) {
            postError(
                "口令至少需要 ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} 位字符",
                "Passphrase must be at least ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} characters",
            )
            return
        }
        val res = container.preferencesRepo.saveCloudSyncPassphrase(passphrase)
        if (res.isSuccess) {
            postSuccess("云盘端到端同步口令已加密保存", "Cloud sync passphrase saved securely")
        } else {
            postError("保存口令失败：设备密钥库不可用", "Failed to save encrypted sync passphrase")
        }
    }

    fun clearCloudSyncConfig() {
        container.preferencesRepo.clearCloudSyncConfig()
        cancelPendingOverwrite()
        postSuccess("已解绑云盘同步位置", "Cloud sync binding cleared")
    }

    fun requestCloudOverwritePreview(
        direction: SyncOverwriteDirection,
        passphraseOverride: String? = null,
    ) {
        val prefs = container.preferencesRepo.preferences.value
        if (prefs.cloudSyncUri.isBlank()) {
            postError("请先绑定 Google Drive / OneDrive / iCloud Drive 同步文件或目录", "Bind a Cloud Drive sync file or folder first")
            return
        }
        val phrase = passphraseOverride?.takeIf { it.isNotEmpty() }
            ?: container.preferencesRepo.loadCloudSyncPassphrase().orEmpty()
        if (phrase.length < CardBackupCrypto.MIN_PASSPHRASE_LENGTH) {
            postError(
                "请先设置至少 ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} 位的端到端同步口令",
                "Set an E2E sync passphrase (min ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} chars) first",
            )
            return
        }
        val uri = prefs.cloudSyncUri.toUri()
        val label = prefs.cloudSyncLabel.ifBlank { CardSyncClient.SYNC_OBJECT_NAME }

        _syncOverwriteState.value = SyncOverwriteUiState(loadingPreview = true)
        viewModelScope.launch {
            val res = withContext(Dispatchers.IO) {
                runCatching {
                    container.syncClient.previewCloudOverwrite(
                        context = container.appContext,
                        repository = container.repository,
                        uri = uri,
                        syncPassphrase = phrase,
                        direction = direction,
                        targetLabel = label,
                    )
                }
            }
            res.onSuccess { preview ->
                pendingOperation = PendingOverwriteOperation.Cloud(
                    uri = uri,
                    label = label,
                    passphrase = phrase,
                    direction = direction,
                )
                _syncOverwriteState.value = SyncOverwriteUiState(
                    loadingPreview = false,
                    executing = false,
                    pendingPreview = preview,
                )
            }.onFailure { err ->
                pendingOperation = null
                _syncOverwriteState.value = SyncOverwriteUiState()
                val (zhErr, enErr) = SyncErrorFormatter.formatPair(err)
                postError("云盘预览失败：$zhErr", "Cloud preview failed: $enErr")
            }
        }
    }

    fun saveWebDavConfig(url: String, username: String, password: String?, passphrase: String?) {
        if (!passphrase.isNullOrEmpty() && passphrase.length < CardBackupCrypto.MIN_PASSPHRASE_LENGTH) {
            postError(
                "端到端同步口令至少需要 ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} 位字符",
                "Sync passphrase must be at least ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} characters",
            )
            return
        }
        val res = container.preferencesRepo.saveWebDavConfig(url, username, password, passphrase)
        if (res.isSuccess) {
            postSuccess("WebDAV 配置已加密保存", "WebDAV settings saved securely")
        } else {
            postError("保存配置失败：设备密钥库不可用", "Failed to store encrypted settings")
        }
    }

    fun clearWebDavConfig() {
        container.preferencesRepo.clearWebDavConfig()
        cancelPendingOverwrite()
        postSuccess("已清除 WebDAV 配置", "WebDAV configuration cleared")
    }

    fun requestWebDavOverwritePreview(direction: SyncOverwriteDirection) {
        val prefs = container.preferencesRepo.preferences.value
        val pass = container.preferencesRepo.loadWebDavPassword().orEmpty()
        val phrase = container.preferencesRepo.loadSyncPassphrase().orEmpty()
        if (prefs.webDavUrl.isBlank() || phrase.length < CardBackupCrypto.MIN_PASSPHRASE_LENGTH) {
            postError(
                "请先填写 WebDAV 地址与至少 ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} 位端到端同步口令",
                "Configure WebDAV URL and an E2E sync passphrase (min ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} chars) first",
            )
            return
        }
        _syncOverwriteState.value = SyncOverwriteUiState(loadingPreview = true)
        viewModelScope.launch {
            val res = withContext(Dispatchers.IO) {
                runCatching {
                    container.syncClient.previewWebDavOverwrite(
                        repository = container.repository,
                        baseUrl = prefs.webDavUrl,
                        username = prefs.webDavUsername,
                        password = pass,
                        syncPassphrase = phrase,
                        direction = direction,
                    )
                }
            }
            res.onSuccess { preview ->
                pendingOperation = PendingOverwriteOperation.WebDav(
                    baseUrl = prefs.webDavUrl,
                    username = prefs.webDavUsername,
                    password = pass,
                    passphrase = phrase,
                    direction = direction,
                )
                _syncOverwriteState.value = SyncOverwriteUiState(
                    loadingPreview = false,
                    executing = false,
                    pendingPreview = preview,
                )
            }.onFailure { err ->
                pendingOperation = null
                _syncOverwriteState.value = SyncOverwriteUiState()
                val (zhErr, enErr) = SyncErrorFormatter.formatPair(err)
                postError("WebDAV 预览失败：$zhErr", "WebDAV preview failed: $enErr")
            }
        }
    }

    fun requestLanOverwritePreview(
        host: String,
        port: Int,
        code: String,
        direction: SyncOverwriteDirection,
    ) {
        val target = LanPairingTarget(host.trim(), port, code.trim(), direction)
        _syncOverwriteState.value = SyncOverwriteUiState(loadingPreview = true)
        viewModelScope.launch {
            val res = withContext(Dispatchers.IO) {
                runCatching {
                    container.syncClient.previewLanOverwrite(
                        repository = container.repository,
                        target = target,
                        direction = direction,
                    )
                }
            }
            res.onSuccess { preview ->
                pendingOperation = PendingOverwriteOperation.Lan(
                    target = target,
                    direction = direction,
                )
                _syncOverwriteState.value = SyncOverwriteUiState(
                    loadingPreview = false,
                    executing = false,
                    pendingPreview = preview,
                )
            }.onFailure { err ->
                pendingOperation = null
                _syncOverwriteState.value = SyncOverwriteUiState()
                val (zhErr, enErr) = SyncErrorFormatter.formatPair(err)
                postError("局域网参数校验失败：$zhErr", "LAN target invalid: $enErr")
            }
        }
    }

    fun cancelPendingOverwrite() {
        pendingOperation = null
        _syncOverwriteState.value = SyncOverwriteUiState()
    }

    /**
     * Executes the pending direct-overwrite operation ONLY when [confirmedOverwrite] is `true`.
     * Fail-closed: throws `CardSyncException("OVERWRITE_CONFIRMATION_REQUIRED", ...)` synchronously
     * if [confirmedOverwrite] is `false`.
     */
    fun confirmPendingOverwrite(confirmedOverwrite: Boolean) {
        CardSyncClient.requireConfirmedOverwrite(confirmedOverwrite)
        val op = pendingOperation ?: return
        val preview = _syncOverwriteState.value.pendingPreview
        val deviceId = container.preferencesRepo.preferences.value.deviceId

        _syncOverwriteState.value = _syncOverwriteState.value.copy(executing = true)
        _feedback.value = AsyncActionFeedback(busy = true)

        viewModelScope.launch {
            val res = withContext(Dispatchers.IO) {
                runCatching {
                    when (op) {
                        is PendingOverwriteOperation.Cloud -> container.syncClient.executeCloudOverwrite(
                            context = container.appContext,
                            repository = container.repository,
                            deviceId = deviceId,
                            uri = op.uri,
                            syncPassphrase = op.passphrase,
                            direction = op.direction,
                            confirmedOverwrite = true,
                            targetLabel = op.label,
                            expectedRemoteExists = preview?.remoteExists,
                            expectedRemoteSha256 = preview?.remoteContentSha256,
                        )
                        is PendingOverwriteOperation.WebDav -> container.syncClient.executeWebDavOverwrite(
                            repository = container.repository,
                            deviceId = deviceId,
                            baseUrl = op.baseUrl,
                            username = op.username,
                            password = op.password,
                            syncPassphrase = op.passphrase,
                            direction = op.direction,
                            confirmedOverwrite = true,
                            expectedRemoteExists = preview?.remoteExists,
                            expectedRemoteEtag = preview?.remoteEtag,
                            expectedRemoteSha256 = preview?.remoteContentSha256,
                        )
                        is PendingOverwriteOperation.Lan -> container.syncClient.executeLanOverwrite(
                            repository = container.repository,
                            deviceId = deviceId,
                            target = op.target,
                            direction = op.direction,
                            confirmedOverwrite = true,
                        )
                    }
                }
            }
            pendingOperation = null
            _syncOverwriteState.value = SyncOverwriteUiState()
            res.onSuccess { outcome ->
                val transport = preview?.transport ?: when (op) {
                    is PendingOverwriteOperation.Cloud -> SyncTransport.CLOUD_DRIVE
                    is PendingOverwriteOperation.WebDav -> SyncTransport.WEBDAV
                    is PendingOverwriteOperation.Lan -> SyncTransport.LAN
                }
                recordAndAnnounceOverwriteSuccess(transport, outcome)
            }.onFailure { err ->
                val errCode = SyncErrorFormatter.errorCodeOf(err)
                container.preferencesRepo.recordSyncOutcome("ERR:$errCode")
                val (zhErr, enErr) = SyncErrorFormatter.formatPair(err)
                postError("覆盖同步失败：$zhErr", "Overwrite sync failed: $enErr")
            }
        }
    }

    private fun recordAndAnnounceOverwriteSuccess(transport: SyncTransport, outcome: SyncOutcome) {
        val tag = when (transport) {
            SyncTransport.CLOUD_DRIVE -> "CLOUD_${outcome.direction.name}_OK"
            SyncTransport.WEBDAV -> "WEBDAV_${outcome.direction.name}_OK"
            SyncTransport.LAN -> "LAN_${outcome.direction.name}_OK"
        }
        container.preferencesRepo.recordSyncOutcome(tag)
        val masked = container.preferencesRepo.preferences.value.privacyMasked
        val cardsLabel = PrivacyFormatters.count(outcome.cardsCount.toLong(), masked)
        val txLabel = PrivacyFormatters.count(outcome.transactionsCount.toLong(), masked)
        val isPull = outcome.direction == SyncOverwriteDirection.PULL_OVERWRITE
        if (isPull) {
            postSuccess(
                "已保存本地备份并拉取覆盖本机（$cardsLabel 张卡，$txLabel 条流水）",
                "Local backup saved & pull overwrite complete ($cardsLabel cards, $txLabel tx)",
            )
        } else {
            postSuccess(
                "已直接覆盖上传至远端（$cardsLabel 张卡，$txLabel 条流水）",
                "Push overwrite complete ($cardsLabel cards, $txLabel tx)",
            )
        }
    }

    // ---- Software Updates -------------------------------------------------------------------

    fun checkForUpdates() {
        if (_updateState.value.checking) return
        _updateState.value = _updateState.value.copy(checking = true, error = null)
        viewModelScope.launch {
            val res = withContext(Dispatchers.IO) { runCatching { CardReleaseUpdates.checkLatest() } }
            res.onSuccess { info ->
                _updateState.value = _updateState.value.copy(
                    checking = false,
                    releaseInfo = info,
                    error = null,
                )
            }.onFailure {
                _updateState.value = _updateState.value.copy(
                    checking = false,
                    error = if (isZh()) "检查更新失败，请检查网络连接后重试" else "Unable to check for updates; check your network and retry",
                )
            }
        }
    }

    fun downloadUpdate(asset: CardUpdateAsset, onReady: (File) -> Unit) {
        if (_updateState.value.downloading) return
        _updateState.value = _updateState.value.copy(downloading = true, downloadPercent = 0, error = null)
        viewModelScope.launch {
            val target = File(File(container.appContext.cacheDir, "updates"), asset.name)
            val res = withContext(Dispatchers.IO) {
                runCatching {
                    CardReleaseUpdates.download(asset, target) { pct ->
                        _updateState.value = _updateState.value.copy(downloadPercent = pct)
                    }
                    CardReleaseUpdates.verifyFile(target, asset)
                    target
                }
            }
            res.onSuccess { file ->
                _updateState.value = _updateState.value.copy(
                    downloading = false,
                    downloadPercent = 100,
                    verifiedApkFile = file,
                    error = null,
                )
                onReady(file)
            }.onFailure {
                _updateState.value = _updateState.value.copy(
                    downloading = false,
                    error = if (isZh()) "下载或 SHA-256 完整性校验失败，请重试" else "Download or SHA-256 verification failed",
                )
            }
        }
    }
}

/**
 * Activity-retained ViewModel owning the authenticated shell's [ViewModelStore] so configuration
 * changes never discard ViewModels while Activity finish cleanly invokes `clear()`.
 */
internal class RetainedAuthScopeViewModel : ViewModel() {
    private val storesByContainerId = mutableMapOf<Int, ViewModelStore>()

    fun storeFor(container: CardStepAppContainer): ViewModelStore =
        storesByContainerId.getOrPut(System.identityHashCode(container)) { ViewModelStore() }

    override fun onCleared() {
        storesByContainerId.values.forEach { it.clear() }
        storesByContainerId.clear()
    }
}

internal class CardStepViewModelFactory(
    private val container: CardStepAppContainer,
) : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T {
        if (modelClass == CardStepViewModel::class.java) {
            return CardStepViewModel(container) as T
        }
        throw IllegalArgumentException("Unsupported ViewModel: ${modelClass.name}")
    }
}
