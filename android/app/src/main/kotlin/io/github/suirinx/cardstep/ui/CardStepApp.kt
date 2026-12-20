package io.github.suirinx.cardstep.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import io.github.suirinx.cardstep.data.model.TxType
import io.github.suirinx.cardstep.data.repository.AppLocale
import io.github.suirinx.cardstep.data.repository.VaultBootState
import io.github.suirinx.cardstep.ui.components.CardStepBrandMark
import io.github.suirinx.cardstep.ui.components.CardStepIcons
import io.github.suirinx.cardstep.ui.components.FailClosedLockDialog
import io.github.suirinx.cardstep.ui.components.LocalAppLocked
import io.github.suirinx.cardstep.ui.screens.CardsScreen
import io.github.suirinx.cardstep.ui.screens.InstallmentsScreen
import io.github.suirinx.cardstep.ui.screens.LedgerScreen
import io.github.suirinx.cardstep.ui.screens.MoreHubScreen
import io.github.suirinx.cardstep.ui.screens.MoreRoutes
import io.github.suirinx.cardstep.ui.screens.OverviewScreen
import io.github.suirinx.cardstep.ui.screens.RecoveryScreen
import io.github.suirinx.cardstep.ui.screens.RemindersScreen
import io.github.suirinx.cardstep.ui.screens.SecurityScreen
import io.github.suirinx.cardstep.ui.screens.SyncAndBackupScreen
import io.github.suirinx.cardstep.ui.screens.UpdatesScreen
import io.github.suirinx.cardstep.ui.screens.UserGuideScreen
import io.github.suirinx.cardstep.ui.theme.CardStepTheme
import io.github.suirinx.cardstep.ui.theme.CardStepThemeTokens
import io.github.suirinx.cardstep.viewmodel.CardStepAppContainer
import io.github.suirinx.cardstep.viewmodel.CardStepViewModel
import io.github.suirinx.cardstep.viewmodel.CardStepViewModelFactory
import io.github.suirinx.cardstep.viewmodel.RetainedAuthScopeViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private object TopRoutes {
    const val OVERVIEW = "overview"
    const val CARDS = "cards"
    const val LEDGER = "ledger"
    const val MORE = "more"
}

private data class BottomNavTab(
    val route: String,
    val labelZh: String,
    val labelEn: String,
    val icon: ImageVector,
)

private val BOTTOM_TABS = listOf(
    BottomNavTab(TopRoutes.OVERVIEW, "总览", "Overview", CardStepIcons.Dashboard),
    BottomNavTab(TopRoutes.CARDS, "卡片", "Cards", CardStepIcons.CreditCard),
    BottomNavTab(TopRoutes.LEDGER, "账单", "Ledger", CardStepIcons.ReceiptLong),
    BottomNavTab(TopRoutes.MORE, "更多", "More", CardStepIcons.MoreHoriz),
)

@Composable
fun CardStepApp(
    container: CardStepAppContainer,
    onRequestBiometricUnlock: () -> Unit,
    onApplyLocale: (AppLocale) -> Unit,
    onRequestNotificationPermission: () -> Unit,
) {
    val prefs by container.preferencesRepo.preferences.collectAsStateWithLifecycle()
    val lockState by container.lockManager.state.collectAsStateWithLifecycle()
    val bootState by container.repository.bootState.collectAsStateWithLifecycle()
    val bootReady by container.bootReady.collectAsStateWithLifecycle()
    val pendingPairingUri by container.pendingPairingUri.collectAsStateWithLifecycle()

    val isZh = prefs.locale == AppLocale.ZH_CN
    val coroutineScope = rememberCoroutineScope()
    var hasUnlockedSinceLaunch by rememberSaveable { mutableStateOf(!lockState.isLocked) }
    var isVerifyingPin by remember { mutableStateOf(false) }

    LaunchedEffect(lockState.isLocked) {
        if (!lockState.isLocked) hasUnlockedSinceLaunch = true
    }

    CardStepTheme(themeMode = prefs.themeMode) {
        val colors = CardStepThemeTokens.colors

        Box(modifier = Modifier.fillMaxSize()) {
            // Keep authenticated shell mounted once unlocked so locking never discards navigation
            // or form state; provide LocalAppLocked so every child dialog/popup suppresses its
            // window while locked, strip semantics, and cover with top-most FailClosedLockDialog.
            if (!lockState.isLocked || hasUnlockedSinceLaunch) {
                CompositionLocalProvider(LocalAppLocked provides lockState.isLocked) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .then(if (lockState.isLocked) Modifier.clearAndSetSemantics {} else Modifier),
                    ) {
                        val currentBoot = bootState
                        when {
                            currentBoot is VaultBootState.CorruptedReadOnly -> {
                                val authVm = rememberRetainedViewModel(container)
                                val recoveryFeedback by authVm.feedback.collectAsStateWithLifecycle()
                                RecoveryScreen(
                                    corrupted = currentBoot,
                                    isZh = isZh,
                                    feedback = recoveryFeedback,
                                    onClearFeedback = authVm::clearFeedback,
                                    onBeforeExternalActivity = { container.lockManager.suppressNextPauseLockOnce() },
                                    onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
                                    onRestoreBackup = { pass, openIn -> authVm.restoreBackup(pass, openIn) },
                                    onQuarantineAndReset = { authVm.quarantineAndReset() },
                                )
                            }
                            !bootReady -> {
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(colors.canvas),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    CardStepBrandMark(size = 56.dp)
                                }
                            }
                            else -> {
                                CardStepMainShell(
                                    container = container,
                                    pendingPairingUri = pendingPairingUri,
                                    onApplyLocale = onApplyLocale,
                                    onRequestNotificationPermission = onRequestNotificationPermission,
                                )
                            }
                        }
                    }
                }
            }

            if (lockState.isLocked) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(colors.canvas)
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                            onClick = {},
                        ),
                )
                FailClosedLockDialog(
                    lockState = lockState,
                    isChinese = isZh,
                    isVerifyingPin = isVerifyingPin,
                    onRequestBiometricUnlock = onRequestBiometricUnlock,
                    onSubmitPin = { pin ->
                        if (!isVerifyingPin) {
                            isVerifyingPin = true
                            coroutineScope.launch {
                                withContext(Dispatchers.Default) {
                                    container.lockManager.verifyPinAndUnlock(pin)
                                }
                                isVerifyingPin = false
                            }
                        }
                    },
                )
            }
        }
    }
}

@Composable
private fun rememberRetainedViewModel(container: CardStepAppContainer): CardStepViewModel {
    val activityOwner = LocalViewModelStoreOwner.current
    val retainedScope = remember(activityOwner) {
        activityOwner?.let { ViewModelProvider(it)[RetainedAuthScopeViewModel::class.java] }
    }
    val fallbackStore = remember(container, retainedScope) {
        if (retainedScope == null) ViewModelStore() else null
    }
    val store = remember(container, retainedScope, fallbackStore) {
        retainedScope?.storeFor(container) ?: fallbackStore!!
    }
    val factory = remember(container) { CardStepViewModelFactory(container) }
    val provider = remember(store, factory) { ViewModelProvider(store, factory) }
    return remember(provider) { provider[CardStepViewModel::class.java] }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CardStepMainShell(
    container: CardStepAppContainer,
    pendingPairingUri: String?,
    onApplyLocale: (AppLocale) -> Unit,
    onRequestNotificationPermission: () -> Unit,
) {
    val colors = CardStepThemeTokens.colors
    val vm = rememberRetainedViewModel(container)
    val state by vm.uiState.collectAsStateWithLifecycle()
    val feedback by vm.feedback.collectAsStateWithLifecycle()
    val updateState by vm.updateState.collectAsStateWithLifecycle()
    val syncOverwriteState by vm.syncOverwriteState.collectAsStateWithLifecycle()

    val isZh = state.prefs.locale == AppLocale.ZH_CN
    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route ?: TopRoutes.OVERVIEW
    val snackbarHostState = remember { SnackbarHostState() }

    var createCardTrigger by rememberSaveable { mutableIntStateOf(0) }
    var quickTxTrigger by rememberSaveable { mutableStateOf<String?>(null) }

    LaunchedEffect(feedback.message) {
        val msg = feedback.message ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(msg)
        vm.clearFeedback()
    }

    LaunchedEffect(pendingPairingUri) {
        if (!pendingPairingUri.isNullOrBlank()) {
            navController.navigate(MoreRoutes.SYNC) {
                launchSingleTop = true
            }
        }
    }

    val isTopLevel = currentRoute in setOf(TopRoutes.OVERVIEW, TopRoutes.CARDS, TopRoutes.LEDGER, TopRoutes.MORE)

    fun switchTab(route: String) {
        navController.navigate(route) {
            popUpTo(navController.graph.findStartDestination().id) {
                saveState = true
            }
            launchSingleTop = true
            restoreState = true
        }
    }

    Scaffold(
        containerColor = colors.canvas,
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            if (isTopLevel) {
                TopAppBar(
                    colors = TopAppBarDefaults.topAppBarColors(
                        containerColor = colors.canvas,
                        titleContentColor = colors.inkPrimary,
                    ),
                    title = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            CardStepBrandMark(size = 28.dp)
                            Spacer(Modifier.width(10.dp))
                            Text(
                                text = if (isZh) "卡阶" else "CardStep",
                                style = MaterialTheme.typography.titleLarge,
                                color = colors.inkPrimary,
                            )
                        }
                    },
                    actions = {
                        IconButton(
                            onClick = { vm.togglePrivacyMasked() },
                            modifier = Modifier.testTag("btn_toggle_privacy"),
                        ) {
                            Icon(
                                imageVector = if (state.prefs.privacyMasked) CardStepIcons.VisibilityOff else CardStepIcons.Visibility,
                                contentDescription = if (isZh) "切换隐私隐藏" else "Toggle Privacy Mode",
                                tint = if (state.prefs.privacyMasked) colors.accentText else colors.inkSecondary,
                            )
                        }
                        if (state.prefs.pinLockEnabled) {
                            IconButton(
                                onClick = { vm.lockNow() },
                                modifier = Modifier.testTag("btn_lock_now"),
                            ) {
                                Icon(
                                    imageVector = CardStepIcons.Lock,
                                    contentDescription = if (isZh) "立即锁定" else "Lock Now",
                                    tint = colors.inkSecondary,
                                )
                            }
                        }
                    },
                )
            }
        },
        bottomBar = {
            if (isTopLevel) {
                NavigationBar(
                    containerColor = colors.surface,
                    tonalElevation = 0.dp,
                ) {
                    BOTTOM_TABS.forEach { tab ->
                        val selected = currentRoute == tab.route
                        NavigationBarItem(
                            selected = selected,
                            onClick = { switchTab(tab.route) },
                            icon = {
                                Icon(
                                    imageVector = tab.icon,
                                    contentDescription = if (isZh) tab.labelZh else tab.labelEn,
                                    modifier = Modifier.size(22.dp),
                                )
                            },
                            label = { Text(if (isZh) tab.labelZh else tab.labelEn) },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = colors.onAccent,
                                selectedTextColor = colors.accentText,
                                indicatorColor = colors.accent,
                                unselectedIconColor = colors.inkSecondary,
                                unselectedTextColor = colors.inkSecondary,
                            ),
                        )
                    }
                }
            }
        },
    ) { innerPadding ->
        NavHost(
            navController = navController,
            startDestination = TopRoutes.OVERVIEW,
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            composable(TopRoutes.OVERVIEW) {
                OverviewScreen(
                    state = state,
                    onAddCard = {
                        createCardTrigger++
                        switchTab(TopRoutes.CARDS)
                    },
                    onQuickSpend = {
                        quickTxTrigger = TxType.SPEND
                        switchTab(TopRoutes.LEDGER)
                    },
                    onQuickRepay = {
                        quickTxTrigger = TxType.REPAYMENT
                        switchTab(TopRoutes.LEDGER)
                    },
                    onOpenCards = { switchTab(TopRoutes.CARDS) },
                    onDismissReminders = { vm.dismissReminders(it) },
                )
            }

            composable(TopRoutes.CARDS) {
                CardsScreen(
                    state = state,
                    openCreateTrigger = createCardTrigger,
                    onConsumeCreateTrigger = { createCardTrigger = 0 },
                    onSaveCard = vm::saveCard,
                    onArchiveCard = vm::archiveCard,
                    onDeleteCard = vm::deleteCard,
                )
            }

            composable(TopRoutes.LEDGER) {
                LedgerScreen(
                    state = state,
                    quickTxTypeTrigger = quickTxTrigger,
                    onConsumeQuickTrigger = { quickTxTrigger = null },
                    onRecordTransaction = { vm.recordTransaction(it) },
                    onReverseTransaction = vm::reverseTransaction,
                    onSaveStatement = vm::saveStatement,
                    onDeleteStatement = vm::deleteStatement,
                )
            }

            composable(TopRoutes.MORE) {
                MoreHubScreen(
                    state = state,
                    onNavigate = { route -> navController.navigate(route) { launchSingleTop = true } },
                    onSetLocale = { loc ->
                        vm.setLocale(loc)
                        onApplyLocale(loc)
                    },
                    onSetThemeMode = vm::setThemeMode,
                )
            }

            composable(MoreRoutes.INSTALLMENTS) {
                InstallmentsScreen(
                    state = state,
                    onBack = { navController.popBackStack() },
                    onSavePlan = vm::saveInstallment,
                    onMarkTermPaid = vm::markInstallmentTermPaid,
                    onCancelPlan = vm::cancelInstallment,
                    onDeletePlan = vm::deleteInstallment,
                )
            }

            composable(MoreRoutes.SYNC) {
                SyncAndBackupScreen(
                    state = state,
                    syncOverwriteState = syncOverwriteState,
                    pendingPairingUri = pendingPairingUri,
                    onConsumePairingUri = { container.consumePendingPairingUri() },
                    onBack = { navController.popBackStack() },
                    onBeforeExternalActivity = { container.lockManager.suppressNextPauseLockOnce() },
                    onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
                    onExportBackup = vm::exportBackup,
                    onRestoreBackup = vm::restoreBackup,
                    onSaveCloudBinding = vm::saveCloudSyncConfig,
                    onSaveCloudPassphrase = vm::saveCloudSyncPassphrase,
                    onClearCloudBinding = vm::clearCloudSyncConfig,
                    onPreviewCloudOverwrite = vm::requestCloudOverwritePreview,
                    onSaveWebDav = vm::saveWebDavConfig,
                    onClearWebDav = vm::clearWebDavConfig,
                    onPreviewWebDavOverwrite = vm::requestWebDavOverwritePreview,
                    onPreviewLanOverwrite = vm::requestLanOverwritePreview,
                    onConfirmOverwrite = vm::confirmPendingOverwrite,
                    onCancelOverwrite = vm::cancelPendingOverwrite,
                )
            }

            composable(MoreRoutes.SECURITY) {
                SecurityScreen(
                    state = state,
                    onBack = { navController.popBackStack() },
                    onTogglePrivacy = vm::togglePrivacyMasked,
                    onConfigurePin = { newPin, curPin, cb -> vm.configurePin(newPin, curPin, cb) },
                    onDisablePin = vm::disablePin,
                    onSetBiometric = vm::setBiometricEnabled,
                    onLockNow = vm::lockNow,
                    onSensitiveScreenChanged = { container.setSensitiveScreenActive(it) },
                )
            }

            composable(MoreRoutes.REMINDERS) {
                RemindersScreen(
                    state = state,
                    onBack = { navController.popBackStack() },
                    onToggleGlobal = { enabled ->
                        vm.setRemindersEnabled(enabled)
                        if (enabled) onRequestNotificationPermission()
                    },
                    onToggleCardReminder = { card, enabled ->
                        vm.saveCard(
                            card.copy(
                                reminderEnabled = if (enabled) 1 else 0,
                                updatedAt = io.github.suirinx.cardstep.domain.CardTime.nowIso(),
                            ),
                        )
                    },
                )
            }

            composable(MoreRoutes.GUIDE) {
                UserGuideScreen(isZh = isZh, onBack = { navController.popBackStack() })
            }

            composable(MoreRoutes.UPDATES) {
                UpdatesScreen(
                    isZh = isZh,
                    updateState = updateState,
                    onBack = { navController.popBackStack() },
                    onBeforeExternalActivity = { container.lockManager.suppressNextPauseLockOnce() },
                    onCheckUpdates = vm::checkForUpdates,
                    onDownloadUpdate = vm::downloadUpdate,
                )
            }
        }
    }
}
