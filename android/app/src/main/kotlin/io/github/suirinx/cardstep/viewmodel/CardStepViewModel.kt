package io.github.suirinx.cardstep.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewModelScope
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
import io.github.suirinx.cardstep.notifications.CardReminderEngine
import io.github.suirinx.cardstep.notifications.CardReminderItem
import io.github.suirinx.cardstep.security.PinUnlockResult
import io.github.suirinx.cardstep.sync.LanPairingTarget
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

class CardStepViewModel(
    private val container: CardStepAppContainer,
) : ViewModel() {

    private val _feedback = MutableStateFlow(AsyncActionFeedback())
    val feedback: StateFlow<AsyncActionFeedback> = _feedback.asStateFlow()

    private val _updateState = MutableStateFlow(UpdateUiState())
    val updateState: StateFlow<UpdateUiState> = _updateState.asStateFlow()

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
                .onFailure { postError("保存卡片失败：${it.message}", "Failed to save card: ${it.message}") }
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
                    postError("记录失败：${err.message}", "Failed: ${err.message}")
                }
            }
            onResult(res)
        }
    }

    fun reverseTransaction(txId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { container.repository.reverseTransaction(txId) }
                .onSuccess { postSuccess("已生成不可变冲正记录", "Reversal recorded") }
                .onFailure { postError("冲正失败：${it.message}", "Reversal failed: ${it.message}") }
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
                        postError("保存账单失败：${err.message}", "Failed to save statement: ${err.message}")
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
                .onFailure { postError("保存分期失败：${it.message}", "Failed to save installment") }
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
            }.onFailure { err ->
                postError("备份导出失败：${err.message}", "Backup export failed: ${err.message}")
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
            }.onFailure { err ->
                postError("恢复失败：口令错误或文件已损坏", "Restore failed: wrong passphrase or invalid backup (${err.message})")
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

    // ---- Encrypted Sync (WebDAV & LAN) ------------------------------------------------------

    fun saveWebDavConfig(url: String, username: String, password: String?, passphrase: String?) {
        val res = container.preferencesRepo.saveWebDavConfig(url, username, password, passphrase)
        if (res.isSuccess) {
            postSuccess("WebDAV 配置已加密保存", "WebDAV settings saved securely")
        } else {
            postError("保存配置失败：设备密钥库不可用", "Failed to store encrypted settings")
        }
    }

    fun clearWebDavConfig() {
        container.preferencesRepo.clearWebDavConfig()
        postSuccess("已清除 WebDAV 配置", "WebDAV configuration cleared")
    }

    fun runWebDavSync() {
        val prefs = container.preferencesRepo.preferences.value
        val pass = container.preferencesRepo.loadWebDavPassword().orEmpty()
        val phrase = container.preferencesRepo.loadSyncPassphrase().orEmpty()
        if (prefs.webDavUrl.isBlank() || phrase.isBlank()) {
            postError("请先填写 WebDAV 地址与端到端同步口令", "Configure WebDAV URL and sync passphrase first")
            return
        }
        _feedback.value = AsyncActionFeedback(busy = true)
        viewModelScope.launch {
            val res = withContext(Dispatchers.IO) {
                runCatching {
                    container.syncClient.syncWebDav(
                        repository = container.repository,
                        deviceId = prefs.deviceId,
                        baseUrl = prefs.webDavUrl,
                        username = prefs.webDavUsername,
                        password = pass,
                        syncPassphrase = phrase,
                    )
                }
            }
            res.onSuccess { outcome ->
                container.preferencesRepo.recordSyncOutcome("OK")
                postSuccess(
                    "WebDAV 同步完成（${outcome.cardsCount} 张卡，${outcome.transactionsCount} 条流水）",
                    "WebDAV sync complete (${outcome.cardsCount} cards, ${outcome.transactionsCount} tx)",
                )
            }.onFailure { err ->
                container.preferencesRepo.recordSyncOutcome("ERR: ${err.message}")
                postError("WebDAV 同步失败：${err.message}", "WebDAV sync failed: ${err.message}")
            }
        }
    }

    fun runLanSync(host: String, port: Int, code: String) {
        val prefs = container.preferencesRepo.preferences.value
        _feedback.value = AsyncActionFeedback(busy = true)
        viewModelScope.launch {
            val res = withContext(Dispatchers.IO) {
                runCatching {
                    container.syncClient.exchangeLan(
                        repository = container.repository,
                        deviceId = prefs.deviceId,
                        target = LanPairingTarget(host.trim(), port, code.trim()),
                    )
                }
            }
            res.onSuccess { outcome ->
                container.preferencesRepo.recordSyncOutcome("LAN_OK")
                postSuccess(
                    "局域网同步完成（${outcome.cardsCount} 张卡，${outcome.transactionsCount} 条流水）",
                    "LAN sync complete (${outcome.cardsCount} cards, ${outcome.transactionsCount} tx)",
                )
            }.onFailure { err ->
                container.preferencesRepo.recordSyncOutcome("LAN_ERR")
                postError("局域网同步失败：${err.message}", "LAN sync failed: ${err.message}")
            }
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
            }.onFailure { err ->
                _updateState.value = _updateState.value.copy(
                    checking = false,
                    error = err.message ?: "Network error",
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
            }.onFailure { err ->
                _updateState.value = _updateState.value.copy(
                    downloading = false,
                    error = err.message ?: "Download verification failed",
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
