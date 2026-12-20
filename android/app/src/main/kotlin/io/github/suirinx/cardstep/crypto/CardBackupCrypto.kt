package io.github.suirinx.cardstep.crypto

import io.github.suirinx.cardstep.data.model.CARDSTEP_APP_ID
import io.github.suirinx.cardstep.domain.CardTime
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.SecureRandom
import java.util.Base64
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.generators.HKDFBytesGenerator
import org.bouncycastle.crypto.generators.SCrypt
import org.bouncycastle.crypto.params.HKDFParameters

class CardCryptoException(message: String, cause: Throwable? = null) : Exception(message, cause)

@Serializable
data class CardContainerKdf(
    val alg: String = "scrypt",
    @Suppress("PropertyName") val N: Int = 16384,
    val r: Int = 8,
    val p: Int = 1,
    val dkLen: Int = 32,
)

@Serializable
data class CardContainerHeader(
    val v: Int = 1,
    val appId: String = CARDSTEP_APP_ID,
    val cipher: String = "aes-256-gcm",
    val compression: String = "gzip",
    val kdf: CardContainerKdf = CardContainerKdf(),
    val saltB64: String,
    val ivB64: String,
    val createdAt: String,
)

/**
 * Streaming `.csbackup` (`CSBACKUP`) and encrypted sync (`CSSYNC01`) binary codec matching
 * `CARDSTEP_V1_CONTRACT.md` §4 & §5 bit-for-bit with CardStep Desktop:
 * - Layout: `magic(8B) || uint32BE(headerLen) || headerJsonUtf8 || AES-256-GCM(gzip(payload)) || tag(16B)`
 * - AAD: `magic(8B) || uint32BE(headerLen) || headerJsonUtf8`
 * - Key derivation: `masterKey = scrypt(UTF8(passphrase), salt, 16384, 8, 1, 32)`, then
 *   `key = HKDF-SHA256(ikm=masterKey, salt=salt, info=info, length=32)`.
 */
object CardBackupCrypto {

    const val BACKUP_MAGIC = "CSBACKUP"
    const val BACKUP_HKDF_INFO = "cardstep-v1-csbackup-file-key"
    const val SYNC_MAGIC = "CSSYNC01"
    const val SYNC_HKDF_INFO = "cardstep-v1-sync-key"
    const val MIN_PASSPHRASE_LENGTH = 6

    const val CHUNK_SIZE = 64 * 1024
    const val MAX_HEADER_BYTES = 64 * 1024
    const val MAX_SYNC_PAYLOAD_BYTES = 32L * 1024 * 1024
    const val MAX_BACKUP_CIPHERTEXT_BYTES = 128L * 1024 * 1024
    const val MAX_BACKUP_PLAIN_BYTES = 256L * 1024 * 1024

    private val RNG = SecureRandom()
    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    /** Derives the 32-byte AES-256-GCM key via scrypt + HKDF-SHA256 (exact raw UTF-8 passphrase). */
    fun deriveKey(passphrase: String, salt: ByteArray, hkdfInfo: String): ByteArray {
        require(salt.size == 16) { "Salt must be 16 bytes" }
        val passBytes = passphrase.toByteArray(Charsets.UTF_8)
        val masterKey = try {
            SCrypt.generate(passBytes, salt, 16384, 8, 1, 32)
        } finally {
            passBytes.fill(0)
        }
        return try {
            val hkdf = HKDFBytesGenerator(SHA256Digest())
            hkdf.init(HKDFParameters(masterKey, salt, hkdfInfo.toByteArray(Charsets.UTF_8)))
            ByteArray(32).also { hkdf.generateBytes(it, 0, 32) }
        } finally {
            masterKey.fill(0)
        }
    }

    /** Streams a SQLite file into an encrypted `.csbackup` container in O(1) memory (64 KiB chunks). */
    fun encryptBackupFile(
        sourceSqliteFile: File,
        output: OutputStream,
        passphrase: String,
        saltOverride: ByteArray? = null,
        ivOverride: ByteArray? = null,
        createdAt: String = CardTime.nowIso(),
    ) {
        sourceSqliteFile.inputStream().use { input ->
            encryptStream(
                input = input,
                output = output,
                passphrase = passphrase,
                magic = BACKUP_MAGIC,
                hkdfInfo = BACKUP_HKDF_INFO,
                saltOverride = saltOverride,
                ivOverride = ivOverride,
                createdAt = createdAt,
            )
        }
    }

    /**
     * Authenticates and decrypts a `.csbackup` stream into [targetSqliteFile] in 64 KiB chunks.
     * Strict fail-closed: GCM auth tag is verified BEFORE gunzipping into [targetSqliteFile], and
     * all temp files are deleted on error or exit.
     */
    fun decryptBackupStreamToFile(
        input: InputStream,
        targetSqliteFile: File,
        tempDir: File,
        passphrase: String,
    ): CardContainerHeader {
        tempDir.mkdirs()
        val tempGz = File.createTempFile("csbackup-dec-", ".gz", tempDir)
        val tempDb = File.createTempFile("csbackup-db-", ".tmp", tempDir)
        try {
            val header = decryptStreamToGzipFile(
                input = input,
                gzipOutFile = tempGz,
                passphrase = passphrase,
                expectedMagic = BACKUP_MAGIC,
                hkdfInfo = BACKUP_HKDF_INFO,
                maxCiphertextBytes = MAX_BACKUP_CIPHERTEXT_BYTES,
            )
            // Authenticated gzip file -> bounded streaming inflate to tempDb -> move to target
            tempGz.inputStream().use { gzFileIn ->
                GZIPInputStream(gzFileIn, CHUNK_SIZE).use { gzIn ->
                    tempDb.outputStream().use { dbOut ->
                        val buf = ByteArray(CHUNK_SIZE)
                        var written = 0L
                        while (true) {
                            val n = gzIn.read(buf)
                            if (n < 0) break
                            written += n
                            if (written > MAX_BACKUP_PLAIN_BYTES) {
                                throw CardCryptoException("Decompressed backup exceeds safety limit")
                            }
                            dbOut.write(buf, 0, n)
                        }
                    }
                }
            }
            if (targetSqliteFile.exists()) targetSqliteFile.delete()
            if (!tempDb.renameTo(targetSqliteFile)) {
                tempDb.copyTo(targetSqliteFile, overwrite = true)
            }
            return header
        } catch (e: CardCryptoException) {
            targetSqliteFile.delete()
            throw e
        } catch (e: Exception) {
            targetSqliteFile.delete()
            throw CardCryptoException("Backup decryption failed", e)
        } finally {
            tempGz.delete()
            tempDb.delete()
        }
    }

    /** Encrypts a UTF-8 JSON sync envelope payload into a `CSSYNC01` binary blob. */
    fun encryptSyncBytes(
        envelopeJsonUtf8: ByteArray,
        passphrase: String,
        saltOverride: ByteArray? = null,
        ivOverride: ByteArray? = null,
        createdAt: String = CardTime.nowIso(),
    ): ByteArray {
        val out = ByteArrayOutputStream()
        encryptStream(
            input = ByteArrayInputStream(envelopeJsonUtf8),
            output = out,
            passphrase = passphrase,
            magic = SYNC_MAGIC,
            hkdfInfo = SYNC_HKDF_INFO,
            saltOverride = saltOverride,
            ivOverride = ivOverride,
            createdAt = createdAt,
        )
        return out.toByteArray()
    }

    /** Decrypts and authenticates a `CSSYNC01` binary blob back to UTF-8 JSON bytes. */
    fun decryptSyncBytes(
        encryptedBlob: ByteArray,
        passphrase: String,
    ): ByteArray {
        if (encryptedBlob.size.toLong() > MAX_SYNC_PAYLOAD_BYTES) {
            throw CardCryptoException("Sync payload exceeds 32 MiB limit")
        }
        val (_, plainGzip) = decryptBytesToGzip(
            input = ByteArrayInputStream(encryptedBlob),
            passphrase = passphrase,
            expectedMagic = SYNC_MAGIC,
            hkdfInfo = SYNC_HKDF_INFO,
            maxCiphertextBytes = MAX_SYNC_PAYLOAD_BYTES,
        )
        return try {
            GZIPInputStream(ByteArrayInputStream(plainGzip), CHUNK_SIZE).use { gz ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(CHUNK_SIZE)
                var total = 0L
                while (true) {
                    val n = gz.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > MAX_SYNC_PAYLOAD_BYTES) {
                        throw CardCryptoException("Decompressed sync payload exceeds 32 MiB limit")
                    }
                    out.write(buf, 0, n)
                }
                out.toByteArray()
            }
        } catch (e: CardCryptoException) {
            throw e
        } catch (e: Exception) {
            throw CardCryptoException("Corrupted gzip payload in sync blob", e)
        }
    }

    /** Generic streaming encryptor shared by `.csbackup` and `CSSYNC01`. */
    internal fun encryptStream(
        input: InputStream,
        output: OutputStream,
        passphrase: String,
        magic: String,
        hkdfInfo: String,
        saltOverride: ByteArray? = null,
        ivOverride: ByteArray? = null,
        createdAt: String = CardTime.nowIso(),
    ) {
        require(passphrase.isNotEmpty()) { "Passphrase must not be empty" }
        val magicBytes = magic.toByteArray(Charsets.US_ASCII)
        require(magicBytes.size == 8) { "Magic must be 8 ASCII bytes" }
        val salt = saltOverride?.copyOf() ?: ByteArray(16).also { RNG.nextBytes(it) }
        val iv = ivOverride?.copyOf() ?: ByteArray(12).also { RNG.nextBytes(it) }
        require(salt.size == 16 && iv.size == 12)

        val header = CardContainerHeader(
            v = 1,
            appId = CARDSTEP_APP_ID,
            cipher = "aes-256-gcm",
            compression = "gzip",
            kdf = CardContainerKdf(alg = "scrypt", N = 16384, r = 8, p = 1, dkLen = 32),
            saltB64 = Base64.getEncoder().encodeToString(salt),
            ivB64 = Base64.getEncoder().encodeToString(iv),
            createdAt = createdAt,
        )
        val headerBytes = json.encodeToString(CardContainerHeader.serializer(), header).toByteArray(Charsets.UTF_8)
        val aad = buildAad(magicBytes, headerBytes)
        val fileKey = deriveKey(passphrase, salt, hkdfInfo)
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(fileKey, "AES"), GCMParameterSpec(128, iv))
            cipher.updateAAD(aad)
            output.write(aad)

            val encryptingSink = object : OutputStream() {
                private val single = ByteArray(1)
                override fun write(b: Int) {
                    single[0] = b.toByte()
                    write(single, 0, 1)
                }

                override fun write(b: ByteArray, off: Int, len: Int) {
                    if (len <= 0) return
                    val enc = cipher.update(b, off, len)
                    if (enc != null && enc.isNotEmpty()) {
                        output.write(enc)
                    }
                }
            }
            val gzipOut = GZIPOutputStream(encryptingSink, CHUNK_SIZE)
            val buf = ByteArray(CHUNK_SIZE)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                gzipOut.write(buf, 0, n)
            }
            gzipOut.finish()
            val tail = cipher.doFinal()
            if (tail != null && tail.isNotEmpty()) {
                output.write(tail)
            }
            output.flush()
        } finally {
            fileKey.fill(0)
        }
    }

    private fun decryptStreamToGzipFile(
        input: InputStream,
        gzipOutFile: File,
        passphrase: String,
        expectedMagic: String,
        hkdfInfo: String,
        maxCiphertextBytes: Long,
    ): CardContainerHeader {
        val (header, aad, salt, iv) = readAndValidateHeader(input, expectedMagic)
        val fileKey = deriveKey(passphrase, salt, hkdfInfo)
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(fileKey, "AES"), GCMParameterSpec(128, iv))
            cipher.updateAAD(aad)

            gzipOutFile.outputStream().use { out ->
                val buf = ByteArray(CHUNK_SIZE)
                var readTotal = 0L
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    readTotal += n
                    if (readTotal > maxCiphertextBytes) {
                        throw CardCryptoException("Encrypted stream exceeds size limit")
                    }
                    val plain = cipher.update(buf, 0, n)
                    if (plain != null && plain.isNotEmpty()) {
                        out.write(plain)
                    }
                }
                if (readTotal < 16L) {
                    throw CardCryptoException("Ciphertext truncated (missing GCM tag)")
                }
                val finalPlain = cipher.doFinal()
                if (finalPlain != null && finalPlain.isNotEmpty()) {
                    out.write(finalPlain)
                }
            }
            return header
        } catch (e: CardCryptoException) {
            throw e
        } catch (e: Exception) {
            throw CardCryptoException("Authentication failed: wrong passphrase or tampered container", e)
        } finally {
            fileKey.fill(0)
        }
    }

    private fun decryptBytesToGzip(
        input: InputStream,
        passphrase: String,
        expectedMagic: String,
        hkdfInfo: String,
        maxCiphertextBytes: Long,
    ): Pair<CardContainerHeader, ByteArray> {
        val (header, aad, salt, iv) = readAndValidateHeader(input, expectedMagic)
        val fileKey = deriveKey(passphrase, salt, hkdfInfo)
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(fileKey, "AES"), GCMParameterSpec(128, iv))
            cipher.updateAAD(aad)

            val out = ByteArrayOutputStream()
            val buf = ByteArray(CHUNK_SIZE)
            var readTotal = 0L
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                readTotal += n
                if (readTotal > maxCiphertextBytes) {
                    throw CardCryptoException("Encrypted payload exceeds size limit")
                }
                val plain = cipher.update(buf, 0, n)
                if (plain != null && plain.isNotEmpty()) out.write(plain)
            }
            if (readTotal < 16L) {
                throw CardCryptoException("Ciphertext truncated (missing GCM tag)")
            }
            val finalPlain = cipher.doFinal()
            if (finalPlain != null && finalPlain.isNotEmpty()) out.write(finalPlain)
            return header to out.toByteArray()
        } catch (e: CardCryptoException) {
            throw e
        } catch (e: Exception) {
            throw CardCryptoException("Authentication failed: wrong passphrase or tampered sync blob", e)
        } finally {
            fileKey.fill(0)
        }
    }

    private data class ParsedHeader(
        val header: CardContainerHeader,
        val aad: ByteArray,
        val salt: ByteArray,
        val iv: ByteArray,
    )

    private fun readAndValidateHeader(input: InputStream, expectedMagic: String): ParsedHeader {
        val magicBytes = readExact(input, 8)
        val magic = String(magicBytes, Charsets.US_ASCII)
        if (magic != expectedMagic) {
            throw CardCryptoException("Invalid magic header: expected $expectedMagic")
        }
        val lenBytes = readExact(input, 4)
        val headerLen = ByteBuffer.wrap(lenBytes).order(ByteOrder.BIG_ENDIAN).int
        if (headerLen <= 0 || headerLen > MAX_HEADER_BYTES) {
            throw CardCryptoException("Invalid header length: $headerLen")
        }
        val headerBytes = readExact(input, headerLen)
        val header = try {
            json.decodeFromString(CardContainerHeader.serializer(), String(headerBytes, Charsets.UTF_8))
        } catch (e: Exception) {
            throw CardCryptoException("Malformed header JSON", e)
        }
        if (header.v != 1) throw CardCryptoException("Unsupported container version: ${header.v}")
        if (header.appId != CARDSTEP_APP_ID) throw CardCryptoException("Unsupported appId: ${header.appId}")
        if (header.cipher != "aes-256-gcm") throw CardCryptoException("Unsupported cipher: ${header.cipher}")
        if (header.compression != "gzip") throw CardCryptoException("Unsupported compression: ${header.compression}")
        val kdf = header.kdf
        if (kdf.alg != "scrypt" || kdf.N != 16384 || kdf.r != 8 || kdf.p != 1 || kdf.dkLen != 32) {
            throw CardCryptoException("Unsupported KDF parameters")
        }
        val salt = try {
            Base64.getDecoder().decode(header.saltB64)
        } catch (e: Exception) {
            throw CardCryptoException("Invalid salt base64", e)
        }
        val iv = try {
            Base64.getDecoder().decode(header.ivB64)
        } catch (e: Exception) {
            throw CardCryptoException("Invalid iv base64", e)
        }
        if (salt.size != 16 || iv.size != 12) {
            throw CardCryptoException("Invalid salt/iv length")
        }
        val aad = ByteArray(8 + 4 + headerBytes.size)
        System.arraycopy(magicBytes, 0, aad, 0, 8)
        System.arraycopy(lenBytes, 0, aad, 8, 4)
        System.arraycopy(headerBytes, 0, aad, 12, headerBytes.size)
        return ParsedHeader(header, aad, salt, iv)
    }

    private fun buildAad(magicBytes: ByteArray, headerBytes: ByteArray): ByteArray {
        val out = ByteArray(8 + 4 + headerBytes.size)
        System.arraycopy(magicBytes, 0, out, 0, 8)
        ByteBuffer.wrap(out, 8, 4).order(ByteOrder.BIG_ENDIAN).putInt(headerBytes.size)
        System.arraycopy(headerBytes, 0, out, 12, headerBytes.size)
        return out
    }

    private fun readExact(input: InputStream, count: Int): ByteArray {
        val out = ByteArray(count)
        var off = 0
        while (off < count) {
            val n = input.read(out, off, count - off)
            if (n < 0) throw CardCryptoException("Unexpected end of stream", EOFException())
            off += n
        }
        return out
    }
}
