// Software updates service querying GitHub Releases and verifying SHA256SUMS.txt digests.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { APP_VERSION, type UpdateCheckResult, type UpdateDownloadResult } from '../../../shared/types'
import { AppError } from '../../db/sqliteEngine'

export const RELEASES_API_URL = 'https://api.github.com/repos/suirinx/cardstep/releases/latest'
export const RELEASES_PAGE_URL = 'https://github.com/suirinx/cardstep/releases/latest'
export const MAX_UPDATE_DOWNLOAD_BYTES = 250 * 1024 * 1024
export const MAX_CHECKSUM_BYTES = 256 * 1024
const DEFAULT_METADATA_TIMEOUT_MS = 20_000
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120_000
const MAX_REDIRECT_HOPS = 5

export type InstallKind = 'installer' | 'portable' | 'unpackaged'

interface GithubReleaseAsset {
  name: string
  browser_download_url: string
  size: number
}

interface GithubReleasePayload {
  tag_name: string
  html_url: string
  published_at?: string | null
  body?: string | null
  assets?: GithubReleaseAsset[]
}

export function detectInstallKind(isPackaged: boolean, env: NodeJS.ProcessEnv = process.env): InstallKind {
  if (!isPackaged) return 'unpackaged'
  if (env.PORTABLE_EXECUTABLE_DIR || env.PORTABLE_EXECUTABLE_FILE) return 'portable'
  return 'installer'
}

export function parseSemver(raw: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim())
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

export function parseSha256Sums(text: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const m = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line)
    if (m) {
      map.set(m[2].trim(), m[1].toLowerCase())
    }
  }
  return map
}

function assertAllowedGithubUrl(url: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new AppError('HTTPS_REQUIRED', 'Invalid release download URL')
  }
  const allowedHosts = new Set([
    'github.com',
    'api.github.com',
    'objects.githubusercontent.com',
    'release-assets.githubusercontent.com'
  ])
  if (parsed.protocol !== 'https:' || !allowedHosts.has(parsed.hostname.toLowerCase())) {
    throw new AppError('HTTPS_REQUIRED', 'Untrusted release host')
  }
}

export function resolveExpectedReleaseAssetName(
  version: string,
  installKind: InstallKind,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  if (platform === 'darwin') {
    return arch === 'arm64'
      ? `CardStep-${version}-mac-arm64.dmg`
      : `CardStep-${version}-mac-x64.dmg`
  }
  return installKind === 'portable'
    ? `CardStep-${version}-portable.exe`
    : `CardStep-Setup-${version}.exe`
}

export interface UpdateServiceDeps {
  fetchFn?: typeof fetch
  updatesDir: string
  currentVersion?: string
  installKind: InstallKind
  platform?: NodeJS.Platform
  arch?: string
  timeoutMs?: number
  downloadTimeoutMs?: number
  maxDownloadBytes?: number
  openPath: (targetPath: string) => Promise<void>
  showItemInFolder: (targetPath: string) => void
  openExternal: (url: string) => Promise<void>
}

export class UpdateService {
  private readonly fetchFn: typeof fetch
  private readonly updatesDir: string
  private readonly currentVersion: string
  private readonly installKind: InstallKind
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly timeoutMs: number
  private readonly downloadTimeoutMs: number
  private readonly maxDownloadBytes: number
  private readonly openPath: (targetPath: string) => Promise<void>
  private readonly showItemInFolder: (targetPath: string) => void
  private readonly openExternal: (url: string) => Promise<void>

  private lastRelease: {
    version: string
    asset: GithubReleaseAsset | null
    checksumAsset: GithubReleaseAsset | null
    releaseUrl: string
  } | null = null

  private downloadedFilePath: string | null = null

  constructor(deps: UpdateServiceDeps) {
    this.fetchFn = deps.fetchFn ?? fetch
    this.updatesDir = path.resolve(deps.updatesDir)
    this.currentVersion = deps.currentVersion ?? APP_VERSION
    this.installKind = deps.installKind
    this.platform = deps.platform ?? process.platform
    this.arch = deps.arch ?? process.arch
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS
    this.downloadTimeoutMs = deps.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS
    this.maxDownloadBytes = deps.maxDownloadBytes ?? MAX_UPDATE_DOWNLOAD_BYTES
    this.openPath = deps.openPath
    this.showItemInFolder = deps.showItemInFolder
    this.openExternal = deps.openExternal
  }

  private async fetchWithAllowedRedirects(
    initialUrl: string,
    headers: Record<string, string>,
    timeoutMs: number,
    networkErrorMessage: string
  ): Promise<Response> {
    let currentUrl = initialUrl
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      assertAllowedGithubUrl(currentUrl)
      let resp: Response
      try {
        resp = await this.fetchFn(currentUrl, {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs)
        })
      } catch {
        throw new AppError('NETWORK_ERROR', networkErrorMessage)
      }

      if (resp.type === 'opaqueredirect' || (resp.status >= 300 && resp.status < 400)) {
        const location = resp.headers.get('location')?.trim() ?? ''
        if (!location) {
          throw new AppError('HTTPS_REQUIRED', 'Release redirect missing Location header')
        }
        let nextUrl: string
        try {
          nextUrl = new URL(location, currentUrl).toString()
        } catch {
          throw new AppError('HTTPS_REQUIRED', 'Invalid release redirect URL')
        }
        assertAllowedGithubUrl(nextUrl)
        currentUrl = nextUrl
        continue
      }

      return resp
    }
    throw new AppError('NETWORK_ERROR', 'Too many redirects while fetching release')
  }

  private async streamToFileAndHash(resp: Response, destPartPath: string): Promise<string> {
    const contentLengthHeader = resp.headers.get('content-length')
    if (contentLengthHeader) {
      const declared = Number.parseInt(contentLengthHeader, 10)
      if (Number.isFinite(declared) && declared > this.maxDownloadBytes) {
        throw new AppError(
          'INVALID_FILE',
          `Update package exceeds maximum allowed size (${this.maxDownloadBytes} bytes)`
        )
      }
    }

    const hash = crypto.createHash('sha256')
    let totalBytes = 0
    const fd = fs.openSync(destPartPath, 'wx')
    try {
      if (resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader()
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (!value || value.byteLength === 0) continue
            totalBytes += value.byteLength
            if (totalBytes > this.maxDownloadBytes) {
              throw new AppError(
                'INVALID_FILE',
                `Update package exceeds maximum allowed size (${this.maxDownloadBytes} bytes)`
              )
            }
            const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
            hash.update(chunk)
            fs.writeSync(fd, chunk)
          }
        } finally {
          reader.releaseLock()
        }
      } else {
        const buf = Buffer.from(await resp.arrayBuffer())
        if (buf.length > this.maxDownloadBytes) {
          throw new AppError(
            'INVALID_FILE',
            `Update package exceeds maximum allowed size (${this.maxDownloadBytes} bytes)`
          )
        }
        hash.update(buf)
        fs.writeSync(fd, buf)
      }
    } finally {
      fs.closeSync(fd)
    }

    return hash.digest('hex').toLowerCase()
  }

  async checkForUpdates(): Promise<UpdateCheckResult> {
    const resp = await this.fetchWithAllowedRedirects(
      RELEASES_API_URL,
      {
        Accept: 'application/vnd.github+json',
        'User-Agent': `CardStep/${this.currentVersion}`
      },
      this.timeoutMs,
      'Unable to reach GitHub Releases'
    )

    if (resp.status === 404) {
      return {
        currentVersion: this.currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: RELEASES_PAGE_URL,
        publishedAt: null,
        notes: '',
        assetName: null,
        assetSize: null,
        installKind: this.installKind
      }
    }

    if (!resp.ok) {
      throw new AppError('NETWORK_ERROR', `GitHub Releases returned HTTP ${resp.status}`)
    }

    const data = (await resp.json()) as GithubReleasePayload
    const parsedLatest = parseSemver(data.tag_name ?? '')
    const latestVersion = parsedLatest ? parsedLatest.join('.') : null
    const updateAvailable = Boolean(
      latestVersion && compareSemver(latestVersion, this.currentVersion) > 0
    )

    const assets = Array.isArray(data.assets) ? data.assets : []
    const expectedName =
      latestVersion === null
        ? null
        : resolveExpectedReleaseAssetName(latestVersion, this.installKind, this.platform, this.arch)

    const matchedAsset =
      expectedName !== null
        ? assets.find((a) => a.name === expectedName) ?? null
        : null
    const checksumAsset = assets.find((a) => a.name === 'SHA256SUMS.txt') ?? null
    const releaseUrl =
      typeof data.html_url === 'string' &&
      (data.html_url === 'https://github.com/suirinx/cardstep' ||
        data.html_url.startsWith('https://github.com/suirinx/cardstep/'))
        ? data.html_url
        : RELEASES_PAGE_URL

    this.lastRelease = latestVersion
      ? {
          version: latestVersion,
          asset: matchedAsset,
          checksumAsset,
          releaseUrl
        }
      : null

    return {
      currentVersion: this.currentVersion,
      latestVersion,
      updateAvailable,
      releaseUrl,
      publishedAt: data.published_at ?? null,
      notes: typeof data.body === 'string' ? data.body.slice(0, 8000) : '',
      assetName: matchedAsset?.name ?? null,
      assetSize: matchedAsset?.size ?? null,
      installKind: this.installKind
    }
  }

  async downloadUpdate(): Promise<UpdateDownloadResult> {
    if (!this.lastRelease || !this.lastRelease.asset) {
      throw new AppError('NO_UPDATE', 'No downloadable update asset available; check for updates first')
    }
    if (!this.lastRelease.checksumAsset) {
      throw new AppError('CHECKSUM_MISMATCH', 'Release is missing SHA256SUMS.txt manifest')
    }

    const { asset, checksumAsset } = this.lastRelease
    assertAllowedGithubUrl(checksumAsset.browser_download_url)
    assertAllowedGithubUrl(asset.browser_download_url)

    const sumResp = await this.fetchWithAllowedRedirects(
      checksumAsset.browser_download_url,
      { 'User-Agent': `CardStep/${this.currentVersion}` },
      this.timeoutMs,
      'Failed to download SHA256SUMS.txt'
    )
    if (!sumResp.ok) {
      throw new AppError('NETWORK_ERROR', `Failed to fetch SHA256SUMS.txt (HTTP ${sumResp.status})`)
    }
    const sumText = await sumResp.text()
    if (Buffer.byteLength(sumText, 'utf8') > MAX_CHECKSUM_BYTES) {
      throw new AppError('INVALID_FILE', 'SHA256SUMS.txt exceeds maximum allowed size')
    }
    const sumsMap = parseSha256Sums(sumText)
    const expectedHash = sumsMap.get(asset.name)
    if (!expectedHash) {
      throw new AppError('CHECKSUM_MISMATCH', `SHA256SUMS.txt does not list ${asset.name}`)
    }

    const binResp = await this.fetchWithAllowedRedirects(
      asset.browser_download_url,
      { 'User-Agent': `CardStep/${this.currentVersion}` },
      this.downloadTimeoutMs,
      'Failed to download update package'
    )
    if (!binResp.ok) {
      throw new AppError('NETWORK_ERROR', `Failed to fetch update package (HTTP ${binResp.status})`)
    }

    const safeFileName = path.basename(asset.name)
    fs.mkdirSync(this.updatesDir, { recursive: true })
    const finalPath = path.join(this.updatesDir, safeFileName)
    const partPath = `${finalPath}.${process.pid}.${crypto.randomUUID()}.part`
    try {
      const actualHash = await this.streamToFileAndHash(binResp, partPath)
      if (actualHash !== expectedHash) {
        throw new AppError('CHECKSUM_MISMATCH', 'Downloaded update failed SHA-256 verification')
      }
      fs.renameSync(partPath, finalPath)
      this.downloadedFilePath = finalPath
      return {
        fileName: safeFileName,
        verified: true,
        sha256: actualHash
      }
    } catch (err) {
      try {
        fs.rmSync(partPath, { force: true })
      } catch {
        // best-effort temp cleanup
      }
      throw err
    }
  }

  async applyUpdate(): Promise<{ launched: boolean }> {
    if (!this.downloadedFilePath || !fs.existsSync(this.downloadedFilePath)) {
      throw new AppError('NO_UPDATE', 'No verified update downloaded yet')
    }
    if (this.installKind === 'installer') {
      await this.openPath(this.downloadedFilePath)
      return { launched: true }
    }
    this.showItemInFolder(this.downloadedFilePath)
    return { launched: false }
  }

  async openReleasePage(): Promise<{ opened: boolean }> {
    const target = this.lastRelease?.releaseUrl ?? RELEASES_PAGE_URL
    assertAllowedGithubUrl(target)
    await this.openExternal(target)
    return { opened: true }
  }
}
