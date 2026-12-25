package io.github.suirinx.cardstep.sync

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import io.github.suirinx.cardstep.crypto.CardBackupCrypto
import io.github.suirinx.cardstep.crypto.CardCryptoException
import io.github.suirinx.cardstep.data.model.CardStepSyncEnvelopeV1
import io.github.suirinx.cardstep.data.model.LedgerSnapshot
import io.github.suirinx.cardstep.data.repository.CardStepRepository
import io.github.suirinx.cardstep.domain.CardSyncMergeEngine
import io.github.suirinx.cardstep.domain.PrivacyFormatters
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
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

enum class SyncTransport {
    CLOUD_DRIVE,
    WEBDAV,
    LAN,
}

enum class SyncOverwriteDirection(val wireHeaderValue: String) {
    /** Overwrite remote (Cloud Drive / WebDAV / Desktop) using this phone's local ledger. */
    PUSH_OVERWRITE("push_overwrite"),

    /** Overwrite this phone's local ledger using remote data (after taking local backup). */
    PULL_OVERWRITE("pull_overwrite"),
}

data class SyncLedgerCounts(
    val cards: Int,
    val statements: Int,
    val transactions: Int,
    val installments: Int,
    val dismissals: Int = 0,
) {
    companion object {
        fun fromSnapshot(snap: LedgerSnapshot): SyncLedgerCounts = SyncLedgerCounts(
            cards = snap.cards.size,
            statements = snap.statements.size,
            transactions = snap.transactions.size,
            installments = snap.installments.size,
            dismissals = snap.dismissals.size,
        )

        fun fromEnvelope(env: CardStepSyncEnvelopeV1): SyncLedgerCounts = SyncLedgerCounts(
            cards = env.cards.size,
            statements = env.statements.size,
            transactions = env.transactions.size,
            installments = env.installments.size,
            dismissals = env.dismissals.size,
        )
    }
}

data class LanPairingTarget(
    val host: String,
    val port: Int,
    val code: String,
    val direction: SyncOverwriteDirection? = null,
)

data class SyncOverwritePreview(
    val transport: SyncTransport,
    val direction: SyncOverwriteDirection,
    val targetLabel: String,
    val localCounts: SyncLedgerCounts,
    val remoteExists: Boolean,
    val remoteCounts: SyncLedgerCounts? = null,
    val remoteExportedAt: String? = null,
    val remoteDeviceId: String? = null,
    val remoteEtag: String? = null,
    val remoteContentSha256: String? = null,
    val lanTarget: LanPairingTarget? = null,
)

data class SyncOutcome(
    val cardsCount: Int,
    val statementsCount: Int,
    val transactionsCount: Int,
    val installmentsCount: Int,
    val remoteCreated: Boolean = false,
    val direction: SyncOverwriteDirection = SyncOverwriteDirection.PUSH_OVERWRITE,
    val preOverwriteBackupPath: String? = null,
)

/** Abstraction for reading/writing the encrypted `cardstep-sync-v1.enc` blob in cloud/SAF storage. */
interface CloudSyncFileStore {
    val displayLabel: String

    /** Reads raw encrypted bytes, or returns null when the file does not exist yet or is empty. */
    fun readBytesOrNull(): ByteArray?

    /** Overwrites the target sync file completely with [bytes]. */
    fun writeBytes(bytes: ByteArray)
}

/**
 * Android Storage Access Framework (SAF) store supporting Google Drive, OneDrive, iCloud Drive
 * document providers, and local/cloud folders:
 * - Single document URIs (`ACTION_OPEN_DOCUMENT` / `ACTION_CREATE_DOCUMENT`)
 * - Folder tree URIs (`ACTION_OPEN_DOCUMENT_TREE`), aligned with Desktop `CardStepSync/cardstep-sync-v1.enc`:
 *   - Read: checks `<picked>/cardstep-sync-v1.enc`, falling back to `<picked>/CardStepSync/cardstep-sync-v1.enc`.
 *   - Write: if `<picked>` is named `CardStepSync` (case-insensitive) or already contains
 *     `cardstep-sync-v1.enc`, writes directly inside `<picked>`; otherwise resolves or creates
 *     `CardStepSync` and writes `CardStepSync/cardstep-sync-v1.enc`.
 * - Local `file://` URIs (for unit tests and direct file/folder paths with identical subfolder logic).
 */
class SafCloudSyncFileStore(
    private val context: Context,
    private val uri: Uri,
    label: String? = null,
    private val targetFileName: String = CardSyncClient.SYNC_OBJECT_NAME,
    private val subdirName: String = CardSyncClient.CLOUD_SYNC_SUBDIR_NAME,
) : CloudSyncFileStore {

    override val displayLabel: String = label?.takeIf { it.isNotBlank() }
        ?: resolveSafDisplayLabel(context, uri)

    override fun readBytesOrNull(): ByteArray? {
        if (uri.scheme.equals("file", ignoreCase = true)) {
            val file = resolveLocalFileForRead() ?: return null
            if (!file.exists()) return null
            if (!file.isFile) {
                throw CardSyncException("SAF_READ_FAILED", "Cloud sync path is not a regular file")
            }
            if (file.length() == 0L) return null
            if (file.length() > CardBackupCrypto.MAX_SYNC_PAYLOAD_BYTES) {
                throw CardSyncException("PAYLOAD_TOO_LARGE", "Cloud sync file exceeds 32 MiB limit")
            }
            return try {
                file.readBytes()
            } catch (e: IOException) {
                throw CardSyncException("SAF_READ_FAILED", "Unable to read local cloud sync file", e)
            }
        }

        val isTree = DocumentsContract.isTreeUri(uri)
        val docUri = resolveReadableDocumentUri() ?: return null
        // P1-05: Once a document URI is bound (single doc) or located inside a tree, ANY open/read
        // failure (including FileNotFoundException or null stream) MUST fail closed — NEVER treat it
        // as "remote does not exist" which could truncate an existing sync file on subsequent push.
        val stream = try {
            context.contentResolver.openInputStream(docUri)
        } catch (e: FileNotFoundException) {
            throw CardSyncException("SAF_READ_FAILED", "Bound cloud sync document could not be opened; please re-bind", e)
        } catch (e: SecurityException) {
            throw CardSyncException("SAF_PERMISSION_DENIED", "Cloud file permission expired; please re-bind", e)
        } catch (e: Exception) {
            throw CardSyncException("SAF_READ_FAILED", "Unable to open cloud sync file", e)
        } ?: throw CardSyncException("SAF_READ_FAILED", "Cloud provider returned null input stream")

        val bytes = try {
            stream.use { readBoundedBytes(it) }
        } catch (e: CardSyncException) {
            throw e
        } catch (e: Exception) {
            throw CardSyncException("SAF_READ_FAILED", "Failed reading cloud sync file", e)
        }

        if (bytes.isEmpty()) {
            val declaredSize = queryDocumentSizeOrNull(docUri)
            // Only an explicitly confirmed 0-byte newly created single document (ACTION_CREATE_DOCUMENT)
            // may be treated as uninitialized; empty reads on unknown/non-zero or tree files fail closed.
            if (!isTree && declaredSize == 0L) {
                return null
            }
            throw CardSyncException(
                "SAF_READ_FAILED",
                "Cloud provider returned empty stream for bound sync document (declared size=$declaredSize)",
            )
        }
        return bytes
    }

    override fun writeBytes(bytes: ByteArray) {
        if (bytes.size.toLong() > CardBackupCrypto.MAX_SYNC_PAYLOAD_BYTES) {
            throw CardSyncException("PAYLOAD_TOO_LARGE", "Encrypted sync blob exceeds 32 MiB limit")
        }
        if (uri.scheme.equals("file", ignoreCase = true)) {
            val file = resolveLocalFileForWrite()
            file.parentFile?.mkdirs()
            val tmp = File(file.parentFile, "${file.name}.tmp")
            try {
                tmp.writeBytes(bytes)
                if (!tmp.renameTo(file)) {
                    tmp.copyTo(file, overwrite = true)
                    tmp.delete()
                }
                val verified = file.readBytes()
                if (verified.size != bytes.size || !verified.contentEquals(bytes)) {
                    throw CardSyncException("SAF_WRITE_FAILED", "Post-write verification failed on local sync file")
                }
            } finally {
                if (tmp.exists()) tmp.delete()
            }
            return
        }

        val docUri = resolveWritableDocumentUri()
        val output = try {
            // "wt" guarantees truncation so shorter payloads never leave trailing bytes on Android 10+.
            try {
                context.contentResolver.openOutputStream(docUri, "wt")
            } catch (_: IllegalArgumentException) {
                try {
                    context.contentResolver.openOutputStream(docUri, "rwt")
                } catch (_: IllegalArgumentException) {
                    context.contentResolver.openOutputStream(docUri)
                } catch (_: UnsupportedOperationException) {
                    context.contentResolver.openOutputStream(docUri)
                }
            } catch (_: UnsupportedOperationException) {
                try {
                    context.contentResolver.openOutputStream(docUri, "rwt")
                } catch (_: IllegalArgumentException) {
                    context.contentResolver.openOutputStream(docUri)
                } catch (_: UnsupportedOperationException) {
                    context.contentResolver.openOutputStream(docUri)
                }
            }
        } catch (e: SecurityException) {
            throw CardSyncException("SAF_PERMISSION_DENIED", "Cloud write permission denied; please re-bind", e)
        } catch (e: Exception) {
            throw CardSyncException("SAF_WRITE_FAILED", "Unable to write cloud sync file", e)
        } ?: throw CardSyncException("SAF_WRITE_FAILED", "Cloud provider returned null output stream")

        try {
            output.use { out ->
                if (out is FileOutputStream) {
                    runCatching { out.channel.truncate(0L) }
                }
                out.write(bytes)
                out.flush()
                if (out is FileOutputStream) {
                    runCatching {
                        out.channel.truncate(bytes.size.toLong())
                        out.fd.sync()
                    }
                }
            }
        } catch (e: IOException) {
            throw CardSyncException("SAF_WRITE_FAILED", "Failed writing cloud sync file", e)
        }

        // Post-write verification: catch non-truncating SAF providers that leave trailing old bytes
        // which would otherwise corrupt the trailing 16-byte AES-GCM authentication tag.
        val verifyStream = try {
            context.contentResolver.openInputStream(docUri)
        } catch (e: SecurityException) {
            throw CardSyncException("SAF_PERMISSION_DENIED", "Cloud read permission denied during write verification", e)
        } catch (e: Exception) {
            throw CardSyncException("SAF_WRITE_FAILED", "Unable to verify cloud sync file after write", e)
        } ?: throw CardSyncException("SAF_WRITE_FAILED", "Cloud provider returned null stream during write verification")

        val writtenBytes = try {
            verifyStream.use { readBoundedBytes(it) }
        } catch (e: CardSyncException) {
            throw e
        } catch (e: Exception) {
            throw CardSyncException("SAF_WRITE_FAILED", "Failed reading back cloud sync file after write", e)
        }
        if (writtenBytes.size != bytes.size || !writtenBytes.contentEquals(bytes)) {
            throw CardSyncException(
                "SAF_WRITE_FAILED",
                "Cloud sync file post-write verification failed (expected ${bytes.size} bytes, got ${writtenBytes.size} bytes)",
            )
        }
    }

    private fun resolveLocalFileForRead(): File? {
        val raw = File(uri.path ?: throw CardSyncException("INVALID_URI", "Invalid local file URI"))
        if (!raw.isDirectory) return raw
        val direct = File(raw, targetFileName)
        if (direct.isFile && direct.length() > 0L) return direct
        val exactSubdir = File(raw, subdirName)
        if (exactSubdir.isDirectory) {
            val nested = File(exactSubdir, targetFileName)
            if (nested.isFile && nested.length() > 0L) return nested
        }
        val ciSubdir = raw.listFiles()?.firstOrNull { it.isDirectory && it.name.equals(subdirName, ignoreCase = true) }
        if (ciSubdir != null) {
            val nested = File(ciSubdir, targetFileName)
            if (nested.isFile && nested.length() > 0L) return nested
        }
        return null
    }

    private fun resolveLocalFileForWrite(): File {
        val raw = File(uri.path ?: throw CardSyncException("INVALID_URI", "Invalid local file URI"))
        if (!raw.isDirectory) return raw
        val direct = File(raw, targetFileName)
        if (raw.name.equals(subdirName, ignoreCase = true) || direct.isFile) {
            return direct
        }
        val existingSubdir = raw.listFiles()?.firstOrNull {
            it.isDirectory && it.name.equals(subdirName, ignoreCase = true)
        } ?: File(raw, subdirName).apply { mkdirs() }
        return File(existingSubdir, targetFileName)
    }

    private fun queryDocumentSizeOrNull(docUri: Uri): Long? = runCatching {
        context.contentResolver.query(
            docUri,
            arrayOf(OpenableColumns.SIZE),
            null,
            null,
            null,
        )?.use { cursor ->
            val idx = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (idx >= 0 && cursor.moveToFirst() && !cursor.isNull(idx)) {
                cursor.getLong(idx).takeIf { it >= 0L }
            } else {
                null
            }
        }
    }.getOrNull()

    private fun resolveReadableDocumentUri(): Uri? {
        if (!DocumentsContract.isTreeUri(uri)) return uri
        val rootDocId = try {
            DocumentsContract.getTreeDocumentId(uri)
        } catch (e: Exception) {
            throw CardSyncException("SAF_READ_FAILED", "Invalid or expired cloud folder tree URI", e)
        } ?: throw CardSyncException("SAF_READ_FAILED", "Cloud folder tree document ID is missing")
        findChildEntryInTree(uri, rootDocId, targetFileName, requireDir = false)?.let { directDocId ->
            return DocumentsContract.buildDocumentUriUsingTree(uri, directDocId)
        }
        val subDirDocId = findChildEntryInTree(
            treeUri = uri,
            parentDocId = rootDocId,
            childName = subdirName,
            requireDir = true,
            ignoreCase = true,
        ) ?: return null
        val nestedFileDocId = findChildEntryInTree(
            treeUri = uri,
            parentDocId = subDirDocId,
            childName = targetFileName,
            requireDir = false,
        ) ?: return null
        return DocumentsContract.buildDocumentUriUsingTree(uri, nestedFileDocId)
    }

    private fun resolveWritableDocumentUri(): Uri {
        if (!DocumentsContract.isTreeUri(uri)) return uri
        val rootDocId = DocumentsContract.getTreeDocumentId(uri)
        // 1. If <picked> already contains cardstep-sync-v1.enc, reuse it directly.
        findChildEntryInTree(uri, rootDocId, targetFileName, requireDir = false)?.let { directDocId ->
            return DocumentsContract.buildDocumentUriUsingTree(uri, directDocId)
        }
        val rootDocUri = DocumentsContract.buildDocumentUriUsingTree(uri, rootDocId)
        val rootName = resolveTreeRootName(uri) ?: displayLabel
        // 2. If <picked> itself is named CardStepSync (case-insensitive), create directly inside it.
        if (rootName.equals(subdirName, ignoreCase = true)) {
            return createDocumentInParent(rootDocUri, "application/octet-stream", targetFileName)
        }
        // 3. Otherwise resolve or create child directory CardStepSync, then resolve or create target file inside it.
        val existingSubDirId = findChildEntryInTree(
            treeUri = uri,
            parentDocId = rootDocId,
            childName = subdirName,
            requireDir = true,
            ignoreCase = true,
        )
        val subDirUri: Uri
        val subDirDocId: String
        if (existingSubDirId != null) {
            subDirDocId = existingSubDirId
            subDirUri = DocumentsContract.buildDocumentUriUsingTree(uri, existingSubDirId)
        } else {
            subDirUri = createDocumentInParent(rootDocUri, DocumentsContract.Document.MIME_TYPE_DIR, subdirName)
            subDirDocId = runCatching { DocumentsContract.getDocumentId(subDirUri) }.getOrNull().orEmpty()
        }
        if (subDirDocId.isNotEmpty()) {
            findChildEntryInTree(uri, subDirDocId, targetFileName, requireDir = false)?.let { nestedDocId ->
                return DocumentsContract.buildDocumentUriUsingTree(uri, nestedDocId)
            }
        }
        return createDocumentInParent(subDirUri, "application/octet-stream", targetFileName)
    }

    private fun createDocumentInParent(parentDocUri: Uri, mimeType: String, name: String): Uri =
        try {
            DocumentsContract.createDocument(context.contentResolver, parentDocUri, mimeType, name)
                ?: throw CardSyncException("SAF_CREATE_FAILED", "Cloud folder refused to create sync target")
        } catch (e: CardSyncException) {
            throw e
        } catch (e: SecurityException) {
            throw CardSyncException("SAF_PERMISSION_DENIED", "Cloud folder write permission denied", e)
        } catch (e: Exception) {
            throw CardSyncException("SAF_CREATE_FAILED", "Unable to create sync target in cloud folder", e)
        }

    private fun resolveTreeRootName(treeUri: Uri): String? = runCatching {
        val docId = DocumentsContract.getTreeDocumentId(treeUri)
        val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
        context.contentResolver.query(
            docUri,
            arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
            null,
            null,
            null,
        )?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }
    }.getOrNull()

    private fun findChildEntryInTree(
        treeUri: Uri,
        parentDocId: String,
        childName: String,
        requireDir: Boolean,
        ignoreCase: Boolean = false,
    ): String? {
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
        )
        return try {
            context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
                val idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                val mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                if (idIdx < 0 || nameIdx < 0) return@use null
                while (cursor.moveToNext()) {
                    val name = cursor.getString(nameIdx) ?: continue
                    val matchesName = if (ignoreCase) name.equals(childName, ignoreCase = true) else name == childName
                    if (!matchesName) continue
                    val mime = if (mimeIdx >= 0) cursor.getString(mimeIdx) else null
                    val isDir = mime == DocumentsContract.Document.MIME_TYPE_DIR
                    if (requireDir && !isDir) continue
                    if (!requireDir && isDir) continue
                    return@use cursor.getString(idIdx)
                }
                null
            }
        } catch (e: SecurityException) {
            throw CardSyncException("SAF_PERMISSION_DENIED", "Cloud folder permission expired; please re-bind", e)
        } catch (e: Exception) {
            throw CardSyncException("SAF_READ_FAILED", "Unable to query cloud folder contents", e)
        }
    }

    private fun readBoundedBytes(input: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(16 * 1024)
        var total = 0L
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            total += n
            if (total > CardBackupCrypto.MAX_SYNC_PAYLOAD_BYTES) {
                throw CardSyncException("PAYLOAD_TOO_LARGE", "Cloud sync file exceeds 32 MiB limit")
            }
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    companion object {
        fun resolveSafDisplayLabel(context: Context, uri: Uri): String {
            if (uri.scheme.equals("file", ignoreCase = true)) {
                val f = uri.path?.let { File(it) }
                return f?.name?.takeIf { it.isNotBlank() } ?: CardSyncClient.SYNC_OBJECT_NAME
            }
            val fromTree = runCatching {
                if (DocumentsContract.isTreeUri(uri)) {
                    val docId = DocumentsContract.getTreeDocumentId(uri)
                    val docUri = DocumentsContract.buildDocumentUriUsingTree(uri, docId)
                    context.contentResolver.query(
                        docUri,
                        arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
                        null,
                        null,
                        null,
                    )?.use { c ->
                        if (c.moveToFirst()) c.getString(0) else null
                    }
                } else {
                    context.contentResolver.query(
                        uri,
                        arrayOf(OpenableColumns.DISPLAY_NAME),
                        null,
                        null,
                        null,
                    )?.use { c ->
                        if (c.moveToFirst()) c.getString(0) else null
                    }
                }
            }.getOrNull()
            return fromTree?.takeIf { it.isNotBlank() }
                ?: uri.lastPathSegment?.substringAfterLast('/')?.substringAfterLast(':')?.takeIf { it.isNotBlank() }
                ?: CardSyncClient.SYNC_OBJECT_NAME
        }
    }
}

/**
 * Privacy-safe confirmation dialog copy formatter for Direct Overwrite previews.
 * Ensures zero amounts, identifiers, or Privacy Canary (`8362517`) values leak when masked.
 */
data class FormattedOverwriteDialogCopy(
    val title: String,
    val warningBanner: String,
    val directionLine: String,
    val targetLine: String,
    val localSummaryLine: String,
    val remoteSummaryLine: String,
    val confirmButtonLabel: String,
)

object SyncPreviewFormatter {
    fun formatConfirmation(
        preview: SyncOverwritePreview,
        isChinese: Boolean,
        privacyMasked: Boolean,
    ): FormattedOverwriteDialogCopy {
        val isPush = preview.direction == SyncOverwriteDirection.PUSH_OVERWRITE
        val title = if (isPush) {
            if (isChinese) "确认覆盖上传？" else "Confirm Push Overwrite?"
        } else {
            if (isChinese) "确认拉取并覆盖本机？" else "Confirm Pull Overwrite?"
        }
        val warningBanner = if (isChinese) {
            "每次同步将直接覆盖历史数据，拉取覆盖本机前会自动保存本地恢复备份。"
        } else {
            "Every sync directly overwrites existing data. A local recovery backup is automatically saved before pulling over this device."
        }
        val directionLine = when (preview.transport) {
            SyncTransport.CLOUD_DRIVE -> if (isPush) {
                if (isChinese) "方向：本机数据 -> 直接覆盖云盘文件" else "Direction: This phone -> Overwrite cloud file"
            } else {
                if (isChinese) "方向：云盘文件 -> 直接覆盖本机数据" else "Direction: Cloud file -> Overwrite this phone"
            }
            SyncTransport.WEBDAV -> if (isPush) {
                if (isChinese) "方向：本机数据 -> 直接覆盖 WebDAV 远端" else "Direction: This phone -> Overwrite WebDAV remote"
            } else {
                if (isChinese) "方向：WebDAV 远端 -> 直接覆盖本机数据" else "Direction: WebDAV remote -> Overwrite this phone"
            }
            SyncTransport.LAN -> if (isPush) {
                if (isChinese) "方向：本机数据 -> 直接覆盖电脑端" else "Direction: This phone -> Overwrite Desktop"
            } else {
                if (isChinese) "方向：电脑端数据 -> 直接覆盖本机" else "Direction: Desktop -> Overwrite this phone"
            }
        }

        val safeTarget = if (privacyMasked) {
            when (preview.transport) {
                SyncTransport.CLOUD_DRIVE -> if (isChinese) "云盘同步文件 (${PrivacyFormatters.MASK_TEXT})" else "Cloud Sync (${PrivacyFormatters.MASK_TEXT})"
                SyncTransport.WEBDAV -> if (isChinese) "WebDAV (${PrivacyFormatters.MASK_TEXT})" else "WebDAV (${PrivacyFormatters.MASK_TEXT})"
                SyncTransport.LAN -> if (isChinese) "局域网设备 (${PrivacyFormatters.MASK_TEXT})" else "LAN Peer (${PrivacyFormatters.MASK_TEXT})"
            }
        } else {
            preview.targetLabel
        }
        val targetLine = (if (isChinese) "目标：" else "Target: ") + safeTarget

        val lc = preview.localCounts
        val localSummaryLine = if (isChinese) {
            "本机当前：${PrivacyFormatters.count(lc.cards.toLong(), privacyMasked)} 张卡 · " +
                "${PrivacyFormatters.count(lc.statements.toLong(), privacyMasked)} 期账单 · " +
                "${PrivacyFormatters.count(lc.transactions.toLong(), privacyMasked)} 条流水 · " +
                "${PrivacyFormatters.count(lc.installments.toLong(), privacyMasked)} 笔分期"
        } else {
            "Local now: ${PrivacyFormatters.count(lc.cards.toLong(), privacyMasked)} cards · " +
                "${PrivacyFormatters.count(lc.statements.toLong(), privacyMasked)} statements · " +
                "${PrivacyFormatters.count(lc.transactions.toLong(), privacyMasked)} tx · " +
                "${PrivacyFormatters.count(lc.installments.toLong(), privacyMasked)} plans"
        }

        val rc = preview.remoteCounts
        val remoteSummaryLine = when {
            preview.transport == SyncTransport.LAN -> if (isChinese) {
                "远端电脑：确认后将使用一次性 6 位配对码建立加密直连"
            } else {
                "Desktop peer: Encrypted 1-time pairing exchange starts upon confirmation"
            }
            !preview.remoteExists -> if (isChinese) {
                "远端状态：尚无同步文件，确认后将新建加密文件"
            } else {
                "Remote status: No sync file yet; a new encrypted file will be created"
            }
            rc == null -> if (isChinese) {
                "远端状态：云端文件已存在但当前口令无法解密，推送将直接覆盖"
            } else {
                "Remote status: Remote file exists but cannot be decrypted with current passphrase; pushing will overwrite it"
            }
            else -> {
                val timePart = preview.remoteExportedAt?.takeIf { it.isNotBlank() }?.let { ts ->
                    val displayTs = if (privacyMasked) PrivacyFormatters.MASK_TEXT else ts.take(19).replace('T', ' ')
                    if (isChinese) "（导出于 $displayTs）" else " (exported $displayTs)"
                }.orEmpty()
                if (isChinese) {
                    "远端快照：${PrivacyFormatters.count(rc.cards.toLong(), privacyMasked)} 张卡 · " +
                        "${PrivacyFormatters.count(rc.statements.toLong(), privacyMasked)} 期账单 · " +
                        "${PrivacyFormatters.count(rc.transactions.toLong(), privacyMasked)} 条流水 · " +
                        "${PrivacyFormatters.count(rc.installments.toLong(), privacyMasked)} 笔分期$timePart"
                } else {
                    "Remote snapshot: ${PrivacyFormatters.count(rc.cards.toLong(), privacyMasked)} cards · " +
                        "${PrivacyFormatters.count(rc.statements.toLong(), privacyMasked)} statements · " +
                        "${PrivacyFormatters.count(rc.transactions.toLong(), privacyMasked)} tx · " +
                        "${PrivacyFormatters.count(rc.installments.toLong(), privacyMasked)} plans$timePart"
                }
            }
        }

        val confirmButtonLabel = if (isPush) {
            if (isChinese) "确认覆盖上传" else "Confirm Push Overwrite"
        } else {
            if (isChinese) "确认备份并覆盖本机" else "Backup & Pull Overwrite"
        }

        return FormattedOverwriteDialogCopy(
            title = title,
            warningBanner = warningBanner,
            directionLine = directionLine,
            targetLine = targetLine,
            localSummaryLine = localSummaryLine,
            remoteSummaryLine = remoteSummaryLine,
            confirmButtonLabel = confirmButtonLabel,
        )
    }
}

/**
 * Maps sync exceptions to privacy-safe, strictly localized `zh-CN` / `en` messages and sanitized
 * error codes without ever exposing raw exception text, host:port strings, or file/URI paths.
 */
object SyncErrorFormatter {
    fun errorCodeOf(error: Throwable): String =
        if (error is CardSyncException) error.code else "UNKNOWN_ERROR"

    fun formatPair(error: Throwable): Pair<String, String> {
        val code = (error as? CardSyncException)?.code
        return when {
            code == CardSyncClient.ERROR_OVERWRITE_CONFIRMATION_REQUIRED ->
                "需要明确确认后才能覆盖数据" to "Explicit confirmation is required before overwriting"
            code == "INVALID_PASSPHRASE" ->
                "端到端同步口令至少需要 ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} 位字符" to
                    "Sync passphrase must be at least ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} characters"
            code == "REMOTE_NOT_FOUND" ->
                "未找到加密同步文件 cardstep-sync-v1.enc" to "Encrypted sync file cardstep-sync-v1.enc was not found"
            code == "REMOTE_CONFLICT" ->
                "远端同步文件在预览后发生变化，请重新预览确认后再覆盖" to "Remote sync file changed after preview; preview again before overwriting"
            code == "DECRYPT_FAILED" ->
                "同步口令不正确或加密文件已损坏" to "Wrong sync passphrase or corrupted encrypted file"
            code == "BAD_ENVELOPE" ->
                "同步数据格式无效或版本不兼容" to "Sync payload format is invalid or unsupported"
            code == "PAYLOAD_TOO_LARGE" ->
                "同步文件超过 32 MiB 安全限制" to "Sync payload exceeds the 32 MiB safety limit"
            code == "SAF_PERMISSION_DENIED" ->
                "云盘访问权限已失效，请重新绑定文件或目录" to "Cloud storage permission expired; please re-bind"
            code == "SAF_READ_FAILED" ->
                "无法读取所选云盘文件，请检查云盘连接与权限" to "Unable to read the selected cloud file"
            code == "SAF_WRITE_FAILED" ->
                "无法写入所选云盘文件，请检查写入权限与空间" to "Unable to write to the selected cloud file"
            code == "SAF_CREATE_FAILED" ->
                "无法在云盘目录中创建同步文件，请检查目录权限" to "Unable to create sync file in the selected cloud folder"
            code == "INVALID_URI" ->
                "云盘绑定路径无效，请重新选择" to "Invalid cloud binding; please re-select"
            code == "INVALID_URL" ->
                "WebDAV 地址格式无效" to "Invalid WebDAV URL"
            code == "HTTPS_REQUIRED" ->
                "WebDAV 同步强制要求使用 HTTPS 加密连接" to "WebDAV sync strictly requires HTTPS"
            code == "URL_CREDENTIALS_FORBIDDEN" ->
                "请勿在 WebDAV 地址中直接嵌入账号或密码" to "Do not embed credentials inside the WebDAV URL"
            code == "AUTH_FAILED" ->
                "WebDAV 账号或密码验证失败" to "WebDAV authentication failed"
            code == "EMPTY_BODY" ->
                "远端返回空数据，请稍后重试" to "Remote returned an empty response"
            code == "INVALID_CODE" ->
                "6 位配对码无效或已过期" to "Invalid or expired 6-digit pairing code"
            code == "INVALID_PORT" ->
                "局域网端口需在 1024–65535 之间" to "LAN port must be between 1024 and 65535"
            code == "INVALID_LAN_HOST" ->
                "局域网同步仅允许私有 Wi-Fi IPv4 地址" to "LAN sync only permits private Wi-Fi IPv4 addresses"
            code == "MODE_MISMATCH" ->
                "同步方向与桌面端当前会话不一致" to "Overwrite direction does not match the Desktop session"
            code == "SESSION_EXPIRED" ->
                "局域网配对会话已过期或已使用，请在桌面端重新开启" to "LAN pairing session expired or already used; restart it on Desktop"
            code == "NETWORK_ERROR" ->
                "网络连接失败，请检查网络或桌面端状态后重试" to "Network connection failed; check connectivity and retry"
            code != null && code.startsWith("HTTP_") ->
                "远端服务返回异常状态，请稍后重试" to "Remote server returned an unexpected status; please retry"
            else ->
                "操作未能完成，请检查配置后重试" to "Operation could not be completed; check settings and retry"
        }
    }
}

/**
 * End-to-end encrypted Direct Overwrite sync client (`CSSYNC01` `cardstep-sync-v1.enc`) across
 * Cloud Drive SAF (Google Drive / OneDrive / iCloud Drive), HTTPS WebDAV, and LAN Wi-Fi Direct.
 *
 * Security & data-safety invariants:
 * - Locked direct-overwrite mode: every transport uses a two-step Preview -> Confirmed Execute flow.
 * - Fail-closed confirmation gate: calling any `execute*Overwrite` without `confirmedOverwrite == true`
 *   throws `CardSyncException("OVERWRITE_CONFIRMATION_REQUIRED", ...)`.
 * - Every `PULL_OVERWRITE` decrypts & validates the remote envelope first, then takes an automatic
 *   local pre-overwrite SQLite backup before calling atomic FK-safe `replaceAllFromEnvelope`.
 * - OkHttpClient is initialized lazily so cold app startup avoids TLS/pool allocation.
 */
class CardSyncClient(
    httpClient: OkHttpClient? = null,
    private val allowLoopbackHttpForTest: Boolean = false,
    private val sleepMs: (Long) -> Unit = { Thread.sleep(it) },
) {
    private val httpClientDelegate = lazy { httpClient ?: defaultHttpClient() }
    private val httpClient: OkHttpClient get() = httpClientDelegate.value

    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    /** Evicts idle OkHttp connections under memory pressure without triggering lazy client creation. */
    fun trimMemory() {
        if (httpClientDelegate.isInitialized()) {
            runCatching { httpClientDelegate.value.connectionPool.evictAll() }
        }
    }

    // ---- 1. Cloud Drive SAF File Sync (Google Drive / OneDrive / iCloud Drive) --------------

    fun previewCloudOverwrite(
        context: Context,
        repository: CardStepRepository,
        uri: Uri,
        syncPassphrase: String,
        direction: SyncOverwriteDirection,
        targetLabel: String? = null,
    ): SyncOverwritePreview = previewCloudOverwrite(
        repository = repository,
        store = SafCloudSyncFileStore(context, uri, label = targetLabel),
        syncPassphrase = syncPassphrase,
        direction = direction,
    )

    fun previewCloudOverwrite(
        repository: CardStepRepository,
        store: CloudSyncFileStore,
        syncPassphrase: String,
        direction: SyncOverwriteDirection,
    ): SyncOverwritePreview {
        requireValidPassphrase(syncPassphrase)
        val localCounts = SyncLedgerCounts.fromSnapshot(repository.reload())
        val remoteBytes = store.readBytesOrNull()
        if (remoteBytes == null || remoteBytes.isEmpty()) {
            if (direction == SyncOverwriteDirection.PULL_OVERWRITE) {
                throw CardSyncException(
                    "REMOTE_NOT_FOUND",
                    "No encrypted cardstep-sync-v1.enc file found in the selected cloud target",
                )
            }
            return SyncOverwritePreview(
                transport = SyncTransport.CLOUD_DRIVE,
                direction = direction,
                targetLabel = store.displayLabel,
                localCounts = localCounts,
                remoteExists = false,
            )
        }
        val remoteSha256 = sha256Hex(remoteBytes)
        val remoteEnvelope = try {
            decryptAndValidateEnvelope(remoteBytes, syncPassphrase)
        } catch (e: CardSyncException) {
            if (direction == SyncOverwriteDirection.PUSH_OVERWRITE) {
                return SyncOverwritePreview(
                    transport = SyncTransport.CLOUD_DRIVE,
                    direction = direction,
                    targetLabel = store.displayLabel,
                    localCounts = localCounts,
                    remoteExists = true,
                    remoteCounts = null,
                    remoteContentSha256 = remoteSha256,
                )
            }
            throw e
        }
        return SyncOverwritePreview(
            transport = SyncTransport.CLOUD_DRIVE,
            direction = direction,
            targetLabel = store.displayLabel,
            localCounts = localCounts,
            remoteExists = true,
            remoteCounts = SyncLedgerCounts.fromEnvelope(remoteEnvelope),
            remoteExportedAt = remoteEnvelope.exportedAt,
            remoteDeviceId = remoteEnvelope.deviceId,
            remoteContentSha256 = remoteSha256,
        )
    }

    fun executeCloudOverwrite(
        context: Context,
        repository: CardStepRepository,
        deviceId: String,
        uri: Uri,
        syncPassphrase: String,
        direction: SyncOverwriteDirection,
        confirmedOverwrite: Boolean,
        targetLabel: String? = null,
        expectedRemoteExists: Boolean? = null,
        expectedRemoteSha256: String? = null,
    ): SyncOutcome = executeCloudOverwrite(
        repository = repository,
        deviceId = deviceId,
        store = SafCloudSyncFileStore(context, uri, label = targetLabel),
        syncPassphrase = syncPassphrase,
        direction = direction,
        confirmedOverwrite = confirmedOverwrite,
        expectedRemoteExists = expectedRemoteExists,
        expectedRemoteSha256 = expectedRemoteSha256,
    )

    fun executeCloudOverwrite(
        repository: CardStepRepository,
        deviceId: String,
        store: CloudSyncFileStore,
        syncPassphrase: String,
        direction: SyncOverwriteDirection,
        confirmedOverwrite: Boolean,
        expectedRemoteExists: Boolean? = null,
        expectedRemoteSha256: String? = null,
    ): SyncOutcome {
        requireConfirmedOverwrite(confirmedOverwrite)
        requireValidPassphrase(syncPassphrase)

        return when (direction) {
            SyncOverwriteDirection.PUSH_OVERWRITE -> {
                // Fail-closed: NEVER swallow SAF/transport/permission errors as "file does not exist".
                val existingBytes = store.readBytesOrNull()
                val existed = existingBytes != null && existingBytes.isNotEmpty()
                if (expectedRemoteExists != null) {
                    if (expectedRemoteExists != existed) {
                        throw CardSyncException(
                            "REMOTE_CONFLICT",
                            "Cloud sync file existence changed since preview; preview again before overwriting",
                        )
                    }
                    if (expectedRemoteExists && expectedRemoteSha256 != null && existingBytes != null) {
                        if (sha256Hex(existingBytes) != expectedRemoteSha256) {
                            throw CardSyncException(
                                "REMOTE_CONFLICT",
                                "Cloud sync file changed since preview; preview again before overwriting",
                            )
                        }
                    }
                }
                val localEnvelope = repository.exportSyncEnvelope(deviceId)
                val encrypted = encryptEnvelope(localEnvelope, syncPassphrase)
                store.writeBytes(encrypted)
                SyncOutcome(
                    cardsCount = localEnvelope.cards.size,
                    statementsCount = localEnvelope.statements.size,
                    transactionsCount = localEnvelope.transactions.size,
                    installmentsCount = localEnvelope.installments.size,
                    remoteCreated = !existed,
                    direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                )
            }

            SyncOverwriteDirection.PULL_OVERWRITE -> {
                val remoteBytes = store.readBytesOrNull()
                if (remoteBytes == null || remoteBytes.isEmpty()) {
                    throw CardSyncException(
                        "REMOTE_NOT_FOUND",
                        "No encrypted cardstep-sync-v1.enc file found in the selected cloud target",
                    )
                }
                if (expectedRemoteSha256 != null && sha256Hex(remoteBytes) != expectedRemoteSha256) {
                    throw CardSyncException(
                        "REMOTE_CONFLICT",
                        "Cloud sync file changed since preview; preview again before pulling",
                    )
                }
                val remoteEnvelope = decryptAndValidateEnvelope(remoteBytes, syncPassphrase)
                val backupFile = repository.createPreOverwriteBackup()
                val applied = repository.replaceAllFromEnvelope(remoteEnvelope)
                SyncOutcome(
                    cardsCount = applied.cards.size,
                    statementsCount = applied.statements.size,
                    transactionsCount = applied.transactions.size,
                    installmentsCount = applied.installments.size,
                    direction = SyncOverwriteDirection.PULL_OVERWRITE,
                    preOverwriteBackupPath = backupFile.absolutePath,
                )
            }
        }
    }

    // ---- 2. HTTPS WebDAV Direct Overwrite ---------------------------------------------------

    fun previewWebDavOverwrite(
        repository: CardStepRepository,
        baseUrl: String,
        username: String,
        password: String,
        syncPassphrase: String,
        direction: SyncOverwriteDirection,
    ): SyncOverwritePreview {
        val targetUrl = resolveWebDavObjectUrl(baseUrl, allowLoopbackHttpForTest)
        requireValidPassphrase(syncPassphrase)
        val authHeader = buildBasicAuthHeader(username, password)
        val localCounts = SyncLedgerCounts.fromSnapshot(repository.reload())
        val remoteFetch = fetchWebDavObject(targetUrl, authHeader)

        if (remoteFetch == null) {
            if (direction == SyncOverwriteDirection.PULL_OVERWRITE) {
                throw CardSyncException("REMOTE_NOT_FOUND", "Remote cardstep-sync-v1.enc not found (404)")
            }
            return SyncOverwritePreview(
                transport = SyncTransport.WEBDAV,
                direction = direction,
                targetLabel = targetUrl.host,
                localCounts = localCounts,
                remoteExists = false,
            )
        }

        val remoteSha256 = sha256Hex(remoteFetch.bytes)
        val remoteEnvelope = try {
            decryptAndValidateEnvelope(remoteFetch.bytes, syncPassphrase)
        } catch (e: CardSyncException) {
            if (direction == SyncOverwriteDirection.PUSH_OVERWRITE) {
                return SyncOverwritePreview(
                    transport = SyncTransport.WEBDAV,
                    direction = direction,
                    targetLabel = targetUrl.host,
                    localCounts = localCounts,
                    remoteExists = true,
                    remoteCounts = null,
                    remoteEtag = remoteFetch.etag,
                    remoteContentSha256 = remoteSha256,
                )
            }
            throw e
        }
        return SyncOverwritePreview(
            transport = SyncTransport.WEBDAV,
            direction = direction,
            targetLabel = targetUrl.host,
            localCounts = localCounts,
            remoteExists = true,
            remoteCounts = SyncLedgerCounts.fromEnvelope(remoteEnvelope),
            remoteExportedAt = remoteEnvelope.exportedAt,
            remoteDeviceId = remoteEnvelope.deviceId,
            remoteEtag = remoteFetch.etag,
            remoteContentSha256 = remoteSha256,
        )
    }

    fun executeWebDavOverwrite(
        repository: CardStepRepository,
        deviceId: String,
        baseUrl: String,
        username: String,
        password: String,
        syncPassphrase: String,
        direction: SyncOverwriteDirection,
        confirmedOverwrite: Boolean,
        expectedRemoteExists: Boolean? = null,
        expectedRemoteEtag: String? = null,
        expectedRemoteSha256: String? = null,
    ): SyncOutcome {
        requireConfirmedOverwrite(confirmedOverwrite)
        val targetUrl = resolveWebDavObjectUrl(baseUrl, allowLoopbackHttpForTest)
        requireValidPassphrase(syncPassphrase)
        val authHeader = buildBasicAuthHeader(username, password)

        return when (direction) {
            SyncOverwriteDirection.PUSH_OVERWRITE -> {
                var acquiredLockToken: String? = null
                try {
                    if (expectedRemoteExists == false) {
                        val current = fetchWebDavObject(targetUrl, authHeader)
                        if (current != null) {
                            throw CardSyncException(
                                "REMOTE_CONFLICT",
                                "Remote WebDAV file was created after preview; preview again before overwriting",
                            )
                        }
                    } else if (expectedRemoteExists == true && !isStrongEtag(expectedRemoteEtag)) {
                        // P1-04: Remote exists without a strong ETag (missing or weak W/ ETag).
                        // NEVER perform an unsafe unconditional PUT — require an exclusive RFC 4918 LOCK
                        // and re-verify content hash under lock, or fail closed.
                        val lockToken = acquireWebDavLock(targetUrl, authHeader)
                            ?: throw CardSyncException(
                                "REMOTE_CONFLICT",
                                "Remote WebDAV server did not provide a strong ETag or exclusive LOCK; refusing unsafe unconditional overwrite",
                            )
                        acquiredLockToken = lockToken
                        val current = fetchWebDavObject(targetUrl, authHeader)
                        if (current == null) {
                            throw CardSyncException(
                                "REMOTE_CONFLICT",
                                "Remote WebDAV file was deleted after preview; preview again before overwriting",
                            )
                        }
                        if (expectedRemoteSha256 != null && sha256Hex(current.bytes) != expectedRemoteSha256) {
                            throw CardSyncException(
                                "REMOTE_CONFLICT",
                                "Remote WebDAV content changed since preview; preview again before overwriting",
                            )
                        }
                    }

                    val localEnvelope = repository.exportSyncEnvelope(deviceId)
                    val encryptedOut = encryptEnvelope(localEnvelope, syncPassphrase)
                    var created = false
                    executeWithRetry {
                        val putBuilder = Request.Builder()
                            .url(targetUrl)
                            .put(encryptedOut.toRequestBody(OCTET_STREAM))
                        if (authHeader != null) putBuilder.header("Authorization", authHeader)
                        if (expectedRemoteExists == false) {
                            putBuilder.header("If-None-Match", "*")
                        } else if (expectedRemoteExists == true && isStrongEtag(expectedRemoteEtag)) {
                            putBuilder.header("If-Match", expectedRemoteEtag!!)
                        } else if (acquiredLockToken != null) {
                            putBuilder.header("If", "(<$acquiredLockToken>)")
                        }
                        httpClient.newCall(putBuilder.build()).execute().use { res ->
                            when (res.code) {
                                201 -> created = true
                                in 200..299 -> Unit
                                412 -> throw CardSyncException(
                                    "REMOTE_CONFLICT",
                                    "Remote WebDAV file changed since preview (412)",
                                )
                                401, 403 -> throw CardSyncException("AUTH_FAILED", "WebDAV authentication failed (${res.code})")
                                423, 503 -> throw RetryableHttpException(res.code)
                                else -> throw CardSyncException("HTTP_${res.code}", "WebDAV PUT failed with HTTP ${res.code}")
                            }
                        }
                    }
                    SyncOutcome(
                        cardsCount = localEnvelope.cards.size,
                        statementsCount = localEnvelope.statements.size,
                        transactionsCount = localEnvelope.transactions.size,
                        installmentsCount = localEnvelope.installments.size,
                        remoteCreated = created,
                        direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                    )
                } finally {
                    acquiredLockToken?.let { token ->
                        runCatching { releaseWebDavLock(targetUrl, authHeader, token) }
                    }
                }
            }

            SyncOverwriteDirection.PULL_OVERWRITE -> {
                val fetched = fetchWebDavObject(targetUrl, authHeader)
                    ?: throw CardSyncException("REMOTE_NOT_FOUND", "Remote cardstep-sync-v1.enc not found (404)")
                if (!expectedRemoteEtag.isNullOrBlank() && !fetched.etag.isNullOrBlank() && fetched.etag != expectedRemoteEtag) {
                    throw CardSyncException(
                        "REMOTE_CONFLICT",
                        "Remote WebDAV ETag changed since preview; preview again before pulling",
                    )
                }
                if (expectedRemoteSha256 != null && sha256Hex(fetched.bytes) != expectedRemoteSha256) {
                    throw CardSyncException(
                        "REMOTE_CONFLICT",
                        "Remote WebDAV content changed since preview; preview again before pulling",
                    )
                }
                val remoteEnvelope = decryptAndValidateEnvelope(fetched.bytes, syncPassphrase)
                val backupFile = repository.createPreOverwriteBackup()
                val applied = repository.replaceAllFromEnvelope(remoteEnvelope)
                SyncOutcome(
                    cardsCount = applied.cards.size,
                    statementsCount = applied.statements.size,
                    transactionsCount = applied.transactions.size,
                    installmentsCount = applied.installments.size,
                    direction = SyncOverwriteDirection.PULL_OVERWRITE,
                    preOverwriteBackupPath = backupFile.absolutePath,
                )
            }
        }
    }

    // ---- 3. LAN Wi-Fi Direct Overwrite ------------------------------------------------------

    /**
     * Validates LAN pairing parameters and computes local ledger counts WITHOUT consuming the
     * one-time pairing session on Desktop.
     */
    fun previewLanOverwrite(
        repository: CardStepRepository,
        target: LanPairingTarget,
        direction: SyncOverwriteDirection,
    ): SyncOverwritePreview {
        validateLanTarget(target)
        val localCounts = SyncLedgerCounts.fromSnapshot(repository.reload())
        return SyncOverwritePreview(
            transport = SyncTransport.LAN,
            direction = direction,
            targetLabel = "${target.host}:${target.port}",
            localCounts = localCounts,
            remoteExists = true,
            lanTarget = target.copy(direction = direction),
        )
    }

    /**
     * Executes confirmed LAN direct overwrite (`POST /api/sync/v1/exchange`) sending
     * `X-CardStep-Pairing: <code>` and `X-CardStep-Mode: push_overwrite | pull_overwrite`.
     * - `PUSH_OVERWRITE`: uploads local encrypted envelope to overwrite Desktop (phone DB untouched).
     * - `PULL_OVERWRITE`: decrypts Desktop's response envelope, takes automatic pre-overwrite local
     *   backup, and calls FK-safe `replaceAllFromEnvelope`.
     */
    fun executeLanOverwrite(
        repository: CardStepRepository,
        deviceId: String,
        target: LanPairingTarget,
        direction: SyncOverwriteDirection,
        confirmedOverwrite: Boolean,
    ): SyncOutcome {
        requireConfirmedOverwrite(confirmedOverwrite)
        validateLanTarget(target)

        val localEnvelope = repository.exportSyncEnvelope(deviceId)
        val requestBlob = encryptEnvelope(localEnvelope, target.code)

        val url = HttpUrl.Builder()
            .scheme("http")
            .host(target.host)
            .port(target.port)
            .addPathSegments("api/sync/v1/exchange")
            .build()

        val pairingAuthHeader = buildPairingAuthHeader(target.code, direction.wireHeaderValue, requestBlob)
        val request = Request.Builder()
            .url(url)
            .header(HEADER_PAIRING, pairingAuthHeader)
            .header(HEADER_MODE, direction.wireHeaderValue)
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
                    204 -> ByteArray(0)
                    400 -> throw CardSyncException("BAD_ENVELOPE", "Peer rejected sync envelope (400)")
                    401 -> throw CardSyncException("INVALID_CODE", "Invalid or expired 6-digit pairing code (401)")
                    409 -> throw CardSyncException("MODE_MISMATCH", "Peer rejected overwrite direction (409)")
                    410 -> throw CardSyncException("SESSION_EXPIRED", "Pairing session expired or already used (410)")
                    413 -> throw CardSyncException("PAYLOAD_TOO_LARGE", "Sync payload rejected (>32 MiB)")
                    else -> throw CardSyncException("HTTP_${res.code}", "LAN sync failed with HTTP ${res.code}")
                }
            }
        } catch (e: CardSyncException) {
            throw e
        } catch (e: IOException) {
            throw CardSyncException("NETWORK_ERROR", "Unable to reach LAN sync peer", e)
        }

        return when (direction) {
            SyncOverwriteDirection.PUSH_OVERWRITE -> {
                if (responseBytes.isNotEmpty()) {
                    // Authenticate response container if peer echoed the applied envelope.
                    decryptAndValidateEnvelope(responseBytes, target.code)
                }
                SyncOutcome(
                    cardsCount = localEnvelope.cards.size,
                    statementsCount = localEnvelope.statements.size,
                    transactionsCount = localEnvelope.transactions.size,
                    installmentsCount = localEnvelope.installments.size,
                    direction = SyncOverwriteDirection.PUSH_OVERWRITE,
                )
            }

            SyncOverwriteDirection.PULL_OVERWRITE -> {
                if (responseBytes.isEmpty()) {
                    throw CardSyncException("EMPTY_BODY", "Empty LAN response for pull overwrite")
                }
                val remoteEnvelope = decryptAndValidateEnvelope(responseBytes, target.code)
                val backupFile = repository.createPreOverwriteBackup()
                val applied = repository.replaceAllFromEnvelope(remoteEnvelope)
                SyncOutcome(
                    cardsCount = applied.cards.size,
                    statementsCount = applied.statements.size,
                    transactionsCount = applied.transactions.size,
                    installmentsCount = applied.installments.size,
                    direction = SyncOverwriteDirection.PULL_OVERWRITE,
                    preOverwriteBackupPath = backupFile.absolutePath,
                )
            }
        }
    }

    // ---- Internal Helpers -------------------------------------------------------------------

    private data class RemoteObject(val bytes: ByteArray, val etag: String?)

    private fun acquireWebDavLock(targetUrl: HttpUrl, authHeader: String?): String? {
        val lockXml = """
            <?xml version="1.0" encoding="utf-8" ?>
            <D:lockinfo xmlns:D="DAV:">
              <D:lockscope><D:exclusive/></D:lockscope>
              <D:locktype><D:write/></D:locktype>
            </D:lockinfo>
        """.trimIndent()
        var token: String? = null
        executeWithRetry {
            val reqBuilder = Request.Builder()
                .url(targetUrl)
                .method("LOCK", lockXml.toRequestBody("application/xml; charset=utf-8".toMediaType()))
                .header("Depth", "0")
                .header("Timeout", "Second-60")
            if (authHeader != null) reqBuilder.header("Authorization", authHeader)
            httpClient.newCall(reqBuilder.build()).execute().use { res ->
                when (res.code) {
                    in 200..299 -> {
                        val hdr = res.header("Lock-Token")?.trim()?.trim('<', '>')
                        if (!hdr.isNullOrBlank()) {
                            token = hdr
                        } else {
                            val bodyText = res.body?.string().orEmpty()
                            val match = Regex("<(?:[A-Za-z0-9_-]+:)?href>\\s*([^<\\s]+)\\s*</(?:[A-Za-z0-9_-]+:)?href>", RegexOption.IGNORE_CASE)
                                .find(bodyText)
                            token = match?.groupValues?.get(1)?.trim()?.takeIf { it.isNotEmpty() }
                        }
                    }
                    401, 403 -> throw CardSyncException("AUTH_FAILED", "WebDAV authentication failed (${res.code})")
                    423, 503 -> throw RetryableHttpException(res.code)
                    else -> token = null
                }
            }
        }
        return token
    }

    private fun releaseWebDavLock(targetUrl: HttpUrl, authHeader: String?, lockToken: String) {
        val reqBuilder = Request.Builder()
            .url(targetUrl)
            .method("UNLOCK", null)
            .header("Lock-Token", "<$lockToken>")
        if (authHeader != null) reqBuilder.header("Authorization", authHeader)
        httpClient.newCall(reqBuilder.build()).execute().use { /* best-effort unlock */ }
    }

    private fun fetchWebDavObject(targetUrl: HttpUrl, authHeader: String?): RemoteObject? {
        var result: RemoteObject? = null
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
                        result = if (bytes.isEmpty()) null else RemoteObject(bytes, res.header("ETag"))
                    }
                    404 -> result = null
                    401, 403 -> throw CardSyncException("AUTH_FAILED", "WebDAV authentication failed (${res.code})")
                    423, 503 -> throw RetryableHttpException(res.code)
                    else -> throw CardSyncException("HTTP_${res.code}", "WebDAV GET failed with HTTP ${res.code}")
                }
            }
        }
        return result
    }

    private fun encryptEnvelope(envelope: CardStepSyncEnvelopeV1, passphrase: String): ByteArray {
        val jsonBytes = json.encodeToString(CardStepSyncEnvelopeV1.serializer(), envelope)
            .toByteArray(Charsets.UTF_8)
        val encrypted = CardBackupCrypto.encryptSyncBytes(jsonBytes, passphrase)
        if (encrypted.size.toLong() > CardBackupCrypto.MAX_SYNC_PAYLOAD_BYTES) {
            throw CardSyncException("PAYLOAD_TOO_LARGE", "Encrypted sync blob exceeds 32 MiB")
        }
        return encrypted
    }

    private fun decryptAndValidateEnvelope(blob: ByteArray, passphrase: String): CardStepSyncEnvelopeV1 {
        val plainJson = try {
            CardBackupCrypto.decryptSyncBytes(blob, passphrase)
        } catch (e: CardCryptoException) {
            throw CardSyncException("DECRYPT_FAILED", "Wrong sync passphrase or corrupted sync blob", e)
        }
        val envelope = try {
            json.decodeFromString(CardStepSyncEnvelopeV1.serializer(), String(plainJson, Charsets.UTF_8))
        } catch (e: Exception) {
            throw CardSyncException("BAD_ENVELOPE", "Sync envelope JSON is malformed", e)
        }
        try {
            CardSyncMergeEngine.validateEnvelope(envelope)
        } catch (e: IllegalArgumentException) {
            throw CardSyncException("BAD_ENVELOPE", e.message ?: "Invalid sync envelope", e)
        }
        return envelope
    }

    private fun requireValidPassphrase(passphrase: String) {
        if (passphrase.length < CardBackupCrypto.MIN_PASSPHRASE_LENGTH) {
            throw CardSyncException(
                "INVALID_PASSPHRASE",
                "Sync passphrase must be at least ${CardBackupCrypto.MIN_PASSPHRASE_LENGTH} characters",
            )
        }
    }

    private fun buildBasicAuthHeader(username: String, password: String): String? =
        if (username.isNotBlank() || password.isNotEmpty()) {
            Credentials.basic(username, password, Charsets.UTF_8)
        } else {
            null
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
            } catch (e: IOException) {
                throw CardSyncException("NETWORK_ERROR", "WebDAV network request failed", e)
            }
        }
        throw CardSyncException(
            "HTTP_${lastErr?.statusCode ?: 503}",
            "WebDAV server busy (${lastErr?.statusCode ?: 503}) after retries",
        )
    }

    companion object {
        const val SYNC_OBJECT_NAME = "cardstep-sync-v1.enc"
        const val CLOUD_SYNC_SUBDIR_NAME = "CardStepSync"
        const val WEBDAV_OBJECT_NAME = SYNC_OBJECT_NAME
        const val HEADER_PAIRING = "X-CardStep-Pairing"
        const val HEADER_MODE = "X-CardStep-Mode"
        const val LAN_AUTH_HKDF_INFO = "cardstep-v1-lan-auth-key"
        const val ERROR_OVERWRITE_CONFIRMATION_REQUIRED = "OVERWRITE_CONFIRMATION_REQUIRED"

        private val OCTET_STREAM = "application/octet-stream".toMediaType()
        private val PAIRING_CODE_REGEX = Regex("^\\d{6}$")
        private val LAN_AUTH_RNG = SecureRandom()

        fun isStrongEtag(etag: String?): Boolean {
            if (etag == null) return false
            val t = etag.trim()
            return t.isNotEmpty() && !t.startsWith("W/", ignoreCase = true)
        }

        private fun toHexLower(bytes: ByteArray): String =
            bytes.joinToString("") { "%02x".format(it) }

        private fun sha256Hex(bytes: ByteArray): String =
            toHexLower(MessageDigest.getInstance("SHA-256").digest(bytes))

        /**
         * Derives a per-request `v2.<nonceHex>.<macHex>` LAN auth header using scrypt+HKDF+HMAC-SHA256
         * bound to [mode] and SHA-256([encryptedBody]) so the raw pairing code never travels in plaintext.
         */
        fun buildPairingAuthHeader(
            code: String,
            mode: String,
            encryptedBody: ByteArray,
            nonceOverride: ByteArray? = null,
        ): String {
            val nonce = nonceOverride ?: ByteArray(16).also { LAN_AUTH_RNG.nextBytes(it) }
            require(nonce.size == 16) { "LAN auth nonce must be 16 bytes" }
            val authKey = CardBackupCrypto.deriveKey(code, nonce, LAN_AUTH_HKDF_INFO)
            val bodySha256 = sha256Hex(encryptedBody)
            val mac = Mac.getInstance("HmacSHA256").apply {
                init(SecretKeySpec(authKey, "HmacSHA256"))
            }
            val proof = mac.doFinal("cardstep-lan-v2|$mode|$bodySha256".toByteArray(Charsets.UTF_8))
            authKey.fill(0)
            return "v2.${toHexLower(nonce)}.${toHexLower(proof)}"
        }

        fun requireConfirmedOverwrite(confirmedOverwrite: Boolean) {
            if (!confirmedOverwrite) {
                throw CardSyncException(
                    ERROR_OVERWRITE_CONFIRMATION_REQUIRED,
                    "Explicit user overwrite confirmation is required before modifying data",
                )
            }
        }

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

        /**
         * Parses `cardstep://pair?host=<ip>&port=<port>&code=<6digits>[&mode=send_overwrite|receive_overwrite]`.
         * Mapping from Desktop QR perspective to Android client action:
         * - `mode=send_overwrite` (Desktop sends to overwrite phone) -> `PULL_OVERWRITE`
         * - `mode=receive_overwrite` (Desktop receives phone data) -> `PUSH_OVERWRITE`
         * - `mode=pull_overwrite` / `mode=push_overwrite` also accepted directly.
         */
        fun parsePairingUri(uri: String): LanPairingTarget? {
            val trimmed = uri.trim()
            if (!trimmed.startsWith("cardstep://", ignoreCase = true)) return null
            val httpEquivalent = "http://" + trimmed.substringAfter("://")
            val parsed = httpEquivalent.toHttpUrlOrNull() ?: return null
            val host = parsed.queryParameter("host")?.trim().orEmpty()
            val port = parsed.queryParameter("port")?.trim()?.toIntOrNull() ?: return null
            val code = parsed.queryParameter("code")?.trim().orEmpty()
            val rawMode = parsed.queryParameter("mode")?.trim()?.lowercase().orEmpty()
            val direction = when (rawMode) {
                "" -> null
                "send_overwrite", "pull_overwrite" -> SyncOverwriteDirection.PULL_OVERWRITE
                "receive_overwrite", "push_overwrite" -> SyncOverwriteDirection.PUSH_OVERWRITE
                else -> null
            }
            val target = LanPairingTarget(host, port, code, direction)
            return runCatching { validateLanTarget(target); target }.getOrNull()
        }
    }
}
