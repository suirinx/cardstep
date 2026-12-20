package io.github.suirinx.cardstep.update

import android.os.Build
import io.github.suirinx.cardstep.BuildConfig
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request

data class CardUpdateAsset(
    val name: String,
    val url: String,
    val size: Long,
    val sha256Hex: String,
)

data class CardReleaseInfo(
    val version: String,
    val notes: String,
    val isNewer: Boolean,
    val apk: CardUpdateAsset?,
)

/**
 * ABI-aware release updater targeting `https://api.github.com/repos/suirinx/cardstep/releases/latest`.
 * Prefers `CardStep-Android-<ver>-<abi>.apk` (`arm64-v8a`, `armeabi-v7a`) matching device ABIs
 * with fallback to `CardStep-Android-<ver>.apk`, enforcing strict `sha256:` digest, exact URL,
 * bounded size, and HTTPS-only GitHub host allowlist.
 */
object CardReleaseUpdates {
    const val LATEST_URL = "https://api.github.com/repos/suirinx/cardstep/releases/latest"
    private const val MAX_JSON_BYTES = 256 * 1024
    private const val MAX_APK_BYTES = 150L * 1024 * 1024
    private val VERSION_REGEX = Regex("""(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)""")
    private val DIGEST_REGEX = Regex("""sha256:[a-fA-F0-9]{64}""")
    private val SUPPORTED_SPLIT_ABIS = setOf("arm64-v8a", "armeabi-v7a")
    private val ALLOWED_DOWNLOAD_HOSTS = setOf(
        "github.com",
        "release-assets.githubusercontent.com",
        "objects.githubusercontent.com",
    )

    private val clientDelegate = lazy {
        OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(25, TimeUnit.SECONDS)
            .callTimeout(5, TimeUnit.MINUTES)
            .build()
    }
    private val client: OkHttpClient get() = clientDelegate.value

    /** Evicts idle connections if the update client was previously initialized. */
    fun trimMemory() {
        if (clientDelegate.isInitialized()) {
            runCatching { clientDelegate.value.connectionPool.evictAll() }
        }
    }

    private fun defaultSupportedAbis(): List<String> =
        runCatching { Build.SUPPORTED_ABIS?.toList() }.getOrNull().orEmpty()

    private fun parseVersionParts(version: String): List<Int> {
        require(VERSION_REGEX.matches(version)) { "Invalid semver: $version" }
        return version.split('.').map { it.toInt() }
    }

    fun parse(
        rawJson: String,
        currentVersion: String = BuildConfig.VERSION_NAME,
        supportedAbis: List<String> = defaultSupportedAbis(),
    ): CardReleaseInfo {
        require(rawJson.toByteArray(Charsets.UTF_8).size <= MAX_JSON_BYTES) { "Release JSON too large" }
        val doc = Json.parseToJsonElement(rawJson).jsonObject
        require(doc["draft"] == JsonPrimitive(false) && doc["prerelease"] == JsonPrimitive(false)) {
            "Draft or prerelease ignored"
        }
        val tag = doc.getValue("tag_name").jsonPrimitive.content
        require(tag.startsWith("v")) { "Unexpected tag: $tag" }
        val version = tag.drop(1)
        val next = parseVersionParts(version)
        val current = parseVersionParts(currentVersion)
        val newer = next.zip(current).firstOrNull { it.first != it.second }?.let { it.first > it.second } ?: false

        val assets = doc["assets"]?.jsonArray?.map { it.jsonObject }.orEmpty()
        val candidateAbis = supportedAbis.map { it.trim() }.filter { it in SUPPORTED_SPLIT_ABIS }.distinct()
        val candidateNames = candidateAbis.map { abi -> "CardStep-Android-$version-$abi.apk" } +
            "CardStep-Android-$version.apk"

        val selected = candidateNames.firstNotNullOfOrNull { candidateName ->
            val matches = assets.filter { it["name"]?.jsonPrimitive?.content == candidateName }
            if (matches.isEmpty()) null else candidateName to matches.singleOrNull()
        }

        val asset = selected?.let { (name, obj) ->
            val entry = obj ?: return@let null
            val expectedUrl = "https://github.com/suirinx/cardstep/releases/download/$tag/$name"
            val digest = entry["digest"]?.jsonPrimitive?.content ?: return@let null
            val size = entry["size"]?.jsonPrimitive?.longOrNull ?: return@let null
            val actualUrl = entry["browser_download_url"]?.jsonPrimitive?.content
            if (!DIGEST_REGEX.matches(digest) || size !in 1..MAX_APK_BYTES || actualUrl != expectedUrl) {
                return@let null
            }
            CardUpdateAsset(
                name = name,
                url = expectedUrl,
                size = size,
                sha256Hex = digest.substringAfter(':').lowercase(),
            )
        }

        val notes = doc["body"]?.jsonPrimitive?.contentOrNull.orEmpty()
            .substringBefore("### Included Artifacts")
            .substringBefore("\n---")
            .replace(Regex("""<!--[\s\S]*?-->"""), "")
            .replace(Regex("""[\p{Cf}\p{Cc}&&[^\n]]"""), "")
            .replace("**", "")
            .replace(Regex("(?m)^#{1,6} +"), "")
            .trim()
            .take(600)

        return CardReleaseInfo(
            version = version,
            notes = notes,
            isNewer = newer,
            apk = asset.takeIf { newer },
        )
    }

    private fun <T> get(url: String, limit: Long, read: (InputStream) -> T): T {
        val isMeta = url == LATEST_URL
        var target = url.toHttpUrl()
        repeat(5) {
            require(target.isHttps && target.port == 443 && target.username.isEmpty() && target.password.isEmpty())
            require(if (isMeta) target.toString() == LATEST_URL else target.host in ALLOWED_DOWNLOAD_HOSTS)
            val request = Request.Builder()
                .url(target)
                .header("User-Agent", "CardStep/${BuildConfig.VERSION_NAME}")
                .header("Accept", if (isMeta) "application/vnd.github+json" else "application/octet-stream")
                .build()
            val call = client.newCall(request)
            if (isMeta) call.timeout().timeout(12, TimeUnit.SECONDS)
            call.execute().use { res ->
                if (!isMeta && res.isRedirect) {
                    target = requireNotNull(target.resolve(requireNotNull(res.header("Location"))))
                } else {
                    check(res.code == 200) { "HTTP ${res.code}" }
                    val body = requireNotNull(res.body)
                    require(body.contentLength() <= limit) { "Response exceeds limit" }
                    return read(body.byteStream())
                }
            }
        }
        error("Redirect limit exceeded")
    }

    fun checkLatest(): CardReleaseInfo = get(LATEST_URL, MAX_JSON_BYTES.toLong()) { input ->
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            require(out.size() + n <= MAX_JSON_BYTES)
            out.write(buf, 0, n)
        }
        parse(out.toString("UTF-8"))
    }

    fun saveVerified(input: InputStream, asset: CardUpdateAsset, target: File, onProgress: (Int) -> Unit) {
        require(asset.size in 1..MAX_APK_BYTES)
        val parent = requireNotNull(target.parentFile).apply { mkdirs() }
        val tmp = File.createTempFile("cardstep-upd-", ".part", parent)
        try {
            var count = 0L
            val sha = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(64 * 1024)
            var lastPct = -1
            tmp.outputStream().buffered().use { out ->
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    count += n
                    require(count <= asset.size) { "Download exceeded declared asset size" }
                    sha.update(buf, 0, n)
                    out.write(buf, 0, n)
                    val pct = (100 * count / asset.size).toInt()
                    if (pct != lastPct) {
                        lastPct = pct
                        onProgress(pct)
                    }
                }
            }
            check(count == asset.size && sha.digest().toHex() == asset.sha256Hex) {
                "APK integrity check failed"
            }
            if (target.exists()) target.delete()
            check(tmp.renameTo(target)) { "Failed to finalize verified APK" }
        } finally {
            tmp.delete()
        }
    }

    fun verifyFile(file: File, asset: CardUpdateAsset) {
        check(file.isFile && file.length() == asset.size && asset.size in 1..MAX_APK_BYTES)
        val sha = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { stream ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = stream.read(buf)
                if (n < 0) break
                sha.update(buf, 0, n)
            }
        }
        check(sha.digest().toHex() == asset.sha256Hex) { "APK SHA-256 mismatch" }
    }

    fun download(asset: CardUpdateAsset, target: File, onProgress: (Int) -> Unit) {
        get(asset.url, asset.size) { saveVerified(it, asset, target, onProgress) }
    }

    private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }
}
