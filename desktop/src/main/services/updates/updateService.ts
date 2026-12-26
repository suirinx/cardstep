// Software updates service querying GitHub Releases and verifying SHA256SUMS.txt digests.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { APP_VERSION, type UpdateCheckResult, type UpdateDownloadResult } from '../../../shared/types'
import { AppError } from '../../db/sqliteEngine'

export const RELEASES_API_URL = 'https://api.github.com/repos/suirinx/cardstep/releases/latest'
export const RELEASES_PAGE_URL = 'https://github.com/suirinx/cardstep/releases/latest'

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
    this.openPath = deps.openPath
    this.showItemInFolder = deps.showItemInFolder
    this.openExternal = deps.openExternal
  }

  async checkForUpdates(): Promise<UpdateCheckResult> {
    let resp: Response
    try {
      resp = await this.fetchFn(RELEASES_API_URL, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `CardStep/${this.currentVersion}`
        },
        signal: AbortSignal.timeout(60_000)
      })
    } catch {
      throw new AppError('NETWORK_ERROR', 'Unable to reach GitHub Releases')
    }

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
      typeof data.html_url === 'string' && data.html_url.startsWith('https://github.com/suirinx/cardstep')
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

    let sumResp: Response
    try {
      sumResp = await this.fetchFn(checksumAsset.browser_download_url, {
        headers: { 'User-Agent': `CardStep/${this.currentVersion}` },
        signal: AbortSignal.timeout(60_000)
      })
    } catch {
      throw new AppError('NETWORK_ERROR', 'Failed to download SHA256SUMS.txt')
    }
    if (!sumResp.ok) {
      throw new AppError('NETWORK_ERROR', `Failed to fetch SHA256SUMS.txt (HTTP ${sumResp.status})`)
    }
    const sumsMap = parseSha256Sums(await sumResp.text())
    const expectedHash = sumsMap.get(asset.name)
    if (!expectedHash) {
      throw new AppError('CHECKSUM_MISMATCH', `SHA256SUMS.txt does not list ${asset.name}`)
    }

    let binResp: Response
    try {
      binResp = await this.fetchFn(asset.browser_download_url, {
        headers: { 'User-Agent': `CardStep/${this.currentVersion}` },
        signal: AbortSignal.timeout(5 * 60_000)
      })
    } catch {
      throw new AppError('NETWORK_ERROR', 'Failed to download update package')
    }
    if (!binResp.ok) {
      throw new AppError('NETWORK_ERROR', `Failed to fetch update package (HTTP ${binResp.status})`)
    }

    const buf = Buffer.from(await binResp.arrayBuffer())
    const actualHash = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase()
    if (actualHash !== expectedHash) {
      throw new AppError('CHECKSUM_MISMATCH', 'Downloaded update failed SHA-256 verification')
    }

    const safeFileName = path.basename(asset.name)
    fs.mkdirSync(this.updatesDir, { recursive: true })
    const finalPath = path.join(this.updatesDir, safeFileName)
    const partPath = `${finalPath}.${process.pid}.part`
    fs.writeFileSync(partPath, buf)
    fs.renameSync(partPath, finalPath)
    this.downloadedFilePath = finalPath

    return {
      fileName: safeFileName,
      verified: true,
      sha256: actualHash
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
