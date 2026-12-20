package io.github.suirinx.cardstep

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.withFrameNanos
import androidx.core.content.ContextCompat
import androidx.core.os.LocaleListCompat
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.cardstep.data.repository.AppLocale
import io.github.suirinx.cardstep.notifications.CardReminderWorker
import io.github.suirinx.cardstep.ui.CardStepApp
import io.github.suirinx.cardstep.ui.theme.usesDarkPalette
import io.github.suirinx.cardstep.viewmodel.CardStepAppContainer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Main Activity for 卡阶 · CardStep Android.
 *
 * Security & usability invariants:
 * - Edge-to-edge + real predictive back (`enableOnBackInvokedCallback="true"`).
 * - Normal unlocked screenshots remain ALLOWED (even in Privacy Mode!); `FLAG_SECURE` applies
 *   strictly when the app is locked or during PIN/passphrase entry.
 * - Strict Fail-Closed BiometricPrompt: error / unavailable / cancellation NEVER unlocks.
 * - `suppressNextPauseLockOnce()` keeps SAF file pickers & system permission prompts from locking
 *   and interrupting the user flow.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var container: CardStepAppContainer

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                if (::container.isInitialized) {
                    container.lockManager.suppressNextPauseLockOnce()
                }
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        container = CardStepAppContainer.getInstance(applicationContext)
        container.ensureLockInitialized()
        handleIncomingPairingIntent(intent)

        applyWindowProtection(
            protect = container.lockManager.isLocked || container.sensitiveScreenActive.value,
        )

        setContent {
            val prefs by container.preferencesRepo.preferences.collectAsStateWithLifecycle()
            val lockState by container.lockManager.state.collectAsStateWithLifecycle()
            val sensitiveScreen by container.sensitiveScreenActive.collectAsStateWithLifecycle()

            val darkPalette = prefs.themeMode.usesDarkPalette()
            LaunchedEffect(darkPalette) {
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = !darkPalette
                    isAppearanceLightNavigationBars = !darkPalette
                }
            }

            LaunchedEffect(lockState.isLocked, sensitiveScreen) {
                applyWindowProtection(protect = lockState.isLocked || sensitiveScreen)
            }

            LaunchedEffect(Unit) {
                container.boot()
                // Defer non-critical WorkManager scheduling until after the first UI frame renders.
                withFrameNanos { }
                withContext(Dispatchers.IO) {
                    CardReminderWorker.schedule(applicationContext)
                }
            }

            CardStepApp(
                container = container,
                onRequestBiometricUnlock = ::triggerBiometricPromptFailClosed,
                onApplyLocale = ::applyAppLocale,
                onRequestNotificationPermission = ::requestNotificationPermissionIfNeeded,
            )
        }
    }

    override fun onResume() {
        super.onResume()
        val prefs = container.preferencesRepo.preferences.value
        container.lockManager.onActivityResumed(
            pinLockEnabled = prefs.pinLockEnabled,
            biometricLockEnabled = prefs.biometricLockEnabled,
        )
        applyWindowProtection(
            protect = container.lockManager.isLocked || container.sensitiveScreenActive.value,
        )
    }

    override fun onPause() {
        val prefs = container.preferencesRepo.preferences.value
        if (container.lockManager.shouldLockOnPause(
                pinLockEnabled = prefs.pinLockEnabled,
                biometricLockEnabled = prefs.biometricLockEnabled,
            )
        ) {
            container.lockManager.lockApp()
        }
        applyWindowProtection(protect = container.lockManager.isLocked)
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIncomingPairingIntent(intent)
    }

    private fun handleIncomingPairingIntent(intent: Intent?) {
        val data = intent?.dataString?.trim() ?: return
        if (data.startsWith("cardstep://pair", ignoreCase = true)) {
            container.submitPendingPairingUri(data)
        }
    }

    private fun applyWindowProtection(protect: Boolean) {
        if (protect) {
            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            setRecentsScreenshotEnabled(!protect)
        }
    }

    private fun applyAppLocale(locale: AppLocale) {
        AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(locale.languageTag))
    }

    private fun triggerBiometricPromptFailClosed() {
        val lockState = container.lockManager.state.value
        if (!lockState.biometricAllowedNow || container.lockManager.remainingLockoutMs() > 0L) {
            container.lockManager.onBiometricUnavailable(getString(R.string.lock_biometric_unavailable))
            return
        }
        val manager = BiometricManager.from(this)
        val authenticators = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            BiometricManager.Authenticators.BIOMETRIC_STRONG
        } else {
            BiometricManager.Authenticators.BIOMETRIC_WEAK
        }
        if (manager.canAuthenticate(authenticators) != BiometricManager.BIOMETRIC_SUCCESS) {
            container.lockManager.onBiometricUnavailable(getString(R.string.lock_biometric_unavailable))
            return
        }
        val prompt = BiometricPrompt(
            this,
            ContextCompat.getMainExecutor(this),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    container.lockManager.onBiometricPromptOutcome(succeeded = true)
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    container.lockManager.onBiometricPromptOutcome(
                        succeeded = false,
                        errorMessage = errString.toString(),
                    )
                }

                override fun onAuthenticationFailed() {
                    container.lockManager.onBiometricPromptOutcome(
                        succeeded = false,
                        errorMessage = getString(R.string.lock_biometric_failed),
                    )
                }
            },
        )
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(getString(R.string.biometric_prompt_title))
            .setSubtitle(getString(R.string.biometric_prompt_subtitle))
            .setNegativeButtonText(getString(R.string.lock_use_pin_instead))
            .setAllowedAuthenticators(authenticators)
            .build()
        try {
            prompt.authenticate(info)
        } catch (_: Exception) {
            container.lockManager.onBiometricUnavailable(getString(R.string.lock_biometric_unavailable))
        }
    }
}
