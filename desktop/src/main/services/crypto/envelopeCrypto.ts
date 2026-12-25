// Shared CSBACKUP / CSSYNC01 envelope codec (docs/CARDSTEP_V1_CONTRACT.md §4-§5).
//
// Layout: magic(8 ASCII) || uint32BE(headerLen) || headerBytes(UTF-8 JSON) || ciphertext || tag(16)
// masterKey = scrypt(UTF8(passphrase), salt, N=16384, r=8, p=1, dkLen=32)
// key       = HKDF-SHA256(masterKey, salt, info, 32)
// AAD       = magic || uint32BE(headerLen) || headerBytes
// plaintext = gzip(payload)
import { createCipheriv, createDecipheriv, hkdf, randomBytes, randomUUID, scrypt } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { open, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip, gunzip, gzip } from 'node:zlib'
import { promisify } from 'node:util'
import type { ErrorCode } from '../../../shared/ipc'
import { APP_ID } from '../../../shared/types'

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Error carrying an IPC `ErrorCode`, thrown by all backup/sync services. */
export class ServiceError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ServiceError'
    this.code = code
  }
}

export function isServiceError(err: unknown): err is ServiceError {
  return err instanceof ServiceError
}

function invalid(message: string, cause?: unknown): ServiceError {
  return new ServiceError('INVALID_FILE', message, cause === undefined ? undefined : { cause })
}

function badPassphrase(cause?: unknown): ServiceError {
  return new ServiceError(
    'BAD_PASSPHRASE',
    'Authentication failed: wrong passphrase or tampered data',
    cause === undefined ? undefined : { cause }
  )
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export type EnvelopeKind = 'backup' | 'sync'

export const ENVELOPE_MAGIC: Readonly<Record<EnvelopeKind, string>> = {
  backup: 'CSBACKUP',
  sync: 'CSSYNC01'
}

export const ENVELOPE_HKDF_INFO: Readonly<Record<EnvelopeKind, string>> = {
  backup: 'cardstep-v1-csbackup-file-key',
  sync: 'cardstep-v1-sync-key'
}

export const KDF_PARAMS = { alg: 'scrypt', N: 16384, r: 8, p: 1, dkLen: 32 } as const
export const CIPHER = 'aes-256-gcm'
export const COMPRESSION = 'gzip'
export const MAGIC_LEN = 8
export const SALT_LEN = 16
export const IV_LEN = 12
export const TAG_LEN = 16
export const MAX_HEADER_LEN = 64 * 1024
export const STREAM_CHUNK = 64 * 1024
/** Upper bound on gunzipped sync JSON payloads (zip-bomb guard). */
export const MAX_SYNC_PLAINTEXT = 256 * 1024 * 1024
/** Default upper bound on streaming `.csbackup` SQLite payloads (aligned across export & restore). */
export const MAX_BACKUP_PLAINTEXT = 512 * 1024 * 1024
/** Upper bound for explicitly requested controlled recovery of legacy oversized `.csbackup` files. */
export const MAX_LEGACY_BACKUP_RECOVERY_PLAINTEXT = 2 * 1024 * 1024 * 1024
const SCRYPT_MAXMEM = 64 * 1024 * 1024

export function defaultMaxPlaintextForKind(kind: EnvelopeKind): number {
  return kind === 'backup' ? MAX_BACKUP_PLAINTEXT : MAX_SYNC_PLAINTEXT
}

export interface EnvelopeHeaderV1 {
  v: 1
  appId: typeof APP_ID
  cipher: typeof CIPHER
  compression: typeof COMPRESSION
  kdf: { alg: 'scrypt'; N: 16384; r: 8; p: 1; dkLen: 32 }
  saltB64: string
  ivB64: string
  createdAt: string
}

/** Test-only deterministic overrides (never use in production code paths). */
export interface EncryptOverrides {
  salt?: Buffer
  iv?: Buffer
  createdAt?: string
}

export interface ParsedPrefix {
  header: EnvelopeHeaderV1
  headerLen: number
  /** magic || uint32BE(headerLen) || headerBytes */
  aad: Buffer
  salt: Buffer
  iv: Buffer
  /** Offset of the first ciphertext byte. */
  bodyOffset: number
}

// ---------------------------------------------------------------------------
// Key derivation
// ---------------------------------------------------------------------------

const scryptAsync = promisify(scrypt) as (
  password: Buffer,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number }
) => Promise<Buffer>
const hkdfAsync = promisify(hkdf)
const gzipAsync = promisify(gzip)
const gunzipAsync = promisify(gunzip)

export async function deriveMasterKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  return scryptAsync(Buffer.from(passphrase, 'utf8'), salt, KDF_PARAMS.dkLen, {
    N: KDF_PARAMS.N,
    r: KDF_PARAMS.r,
    p: KDF_PARAMS.p,
    maxmem: SCRYPT_MAXMEM
  })
}

export async function deriveEnvelopeKey(kind: EnvelopeKind, passphrase: string, salt: Buffer): Promise<Buffer> {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new ServiceError('VALIDATION_ERROR', 'Passphrase must be a non-empty string')
  }
  const master = await deriveMasterKey(passphrase, salt)
  const key = await hkdfAsync('sha256', master, salt, Buffer.from(ENVELOPE_HKDF_INFO[kind], 'utf8'), 32)
  return Buffer.from(key)
}

// ---------------------------------------------------------------------------
// Header encode / strict decode
// ---------------------------------------------------------------------------

function buildHeader(salt: Buffer, iv: Buffer, createdAt: string): EnvelopeHeaderV1 {
  return {
    v: 1,
    appId: APP_ID,
    cipher: CIPHER,
    compression: COMPRESSION,
    kdf: { alg: 'scrypt', N: 16384, r: 8, p: 1, dkLen: 32 },
    saltB64: salt.toString('base64'),
    ivB64: iv.toString('base64'),
    createdAt
  }
}

/** Builds magic || uint32BE(len) || headerBytes (also the AAD). */
export function encodePrefix(kind: EnvelopeKind, header: EnvelopeHeaderV1): Buffer {
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8')
  if (headerBytes.length > MAX_HEADER_LEN) throw invalid('Header too large')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(headerBytes.length, 0)
  return Buffer.concat([Buffer.from(ENVELOPE_MAGIC[kind], 'ascii'), len, headerBytes])
}

function decodeStrictB64(value: unknown, expectedLen: number, field: string): Buffer {
  if (typeof value !== 'string' || value.length === 0) throw invalid(`Header ${field} missing`)
  const buf = Buffer.from(value, 'base64')
  if (buf.length !== expectedLen || buf.toString('base64') !== value) {
    throw invalid(`Header ${field} must be ${expectedLen} bytes of canonical base64`)
  }
  return buf
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validates the 12-byte fixed prefix and returns headerLen. */
export function readFixedPrefix(kind: EnvelopeKind, fixed: Buffer): number {
  if (fixed.length < MAGIC_LEN + 4) throw invalid('File too short')
  if (fixed.subarray(0, MAGIC_LEN).toString('latin1') !== ENVELOPE_MAGIC[kind]) {
    throw invalid(`Bad magic (expected ${ENVELOPE_MAGIC[kind]})`)
  }
  const headerLen = fixed.readUInt32BE(MAGIC_LEN)
  if (headerLen === 0 || headerLen > MAX_HEADER_LEN) throw invalid('Header length out of range')
  return headerLen
}

/** Strictly decodes header bytes. Unknown extra top-level keys are ignored (they are AAD-authenticated). */
export function decodeHeader(headerBytes: Buffer): { header: EnvelopeHeaderV1; salt: Buffer; iv: Buffer } {
  let parsed: unknown
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(headerBytes)
    parsed = JSON.parse(text)
  } catch (err) {
    throw invalid('Header is not valid UTF-8 JSON', err)
  }
  if (!isPlainObject(parsed)) throw invalid('Header must be a JSON object')
  if (parsed.v !== 1) throw invalid('Unsupported header version')
  if (parsed.appId !== APP_ID) throw invalid('Header appId mismatch')
  if (parsed.cipher !== CIPHER) throw invalid('Unsupported cipher')
  if (parsed.compression !== COMPRESSION) throw invalid('Unsupported compression')
  const kdf = parsed.kdf
  if (!isPlainObject(kdf)) throw invalid('Header kdf missing')
  const kdfKeys = Object.keys(kdf).sort()
  const expectedKeys = Object.keys(KDF_PARAMS).sort()
  if (
    kdfKeys.length !== expectedKeys.length ||
    kdfKeys.some((k, i) => k !== expectedKeys[i]) ||
    kdf.alg !== KDF_PARAMS.alg ||
    kdf.N !== KDF_PARAMS.N ||
    kdf.r !== KDF_PARAMS.r ||
    kdf.p !== KDF_PARAMS.p ||
    kdf.dkLen !== KDF_PARAMS.dkLen
  ) {
    throw invalid('Header kdf parameters do not match scrypt N=16384 r=8 p=1 dkLen=32')
  }
  const salt = decodeStrictB64(parsed.saltB64, SALT_LEN, 'saltB64')
  const iv = decodeStrictB64(parsed.ivB64, IV_LEN, 'ivB64')
  const createdAt = parsed.createdAt
  if (typeof createdAt !== 'string' || createdAt.length === 0 || createdAt.length > 64 || Number.isNaN(Date.parse(createdAt))) {
    throw invalid('Header createdAt invalid')
  }
  const header: EnvelopeHeaderV1 = {
    v: 1,
    appId: APP_ID,
    cipher: CIPHER,
    compression: COMPRESSION,
    kdf: { alg: 'scrypt', N: 16384, r: 8, p: 1, dkLen: 32 },
    saltB64: parsed.saltB64 as string,
    ivB64: parsed.ivB64 as string,
    createdAt
  }
  return { header, salt, iv }
}

/** Parses and validates the full prefix of an in-memory blob. */
export function parsePrefix(kind: EnvelopeKind, blob: Buffer): ParsedPrefix {
  const headerLen = readFixedPrefix(kind, blob)
  const bodyOffset = MAGIC_LEN + 4 + headerLen
  if (blob.length < bodyOffset + TAG_LEN) throw invalid('File truncated')
  const { header, salt, iv } = decodeHeader(blob.subarray(MAGIC_LEN + 4, bodyOffset))
  return { header, headerLen, aad: Buffer.from(blob.subarray(0, bodyOffset)), salt, iv, bodyOffset }
}

function resolveParams(overrides?: EncryptOverrides): { salt: Buffer; iv: Buffer; createdAt: string } {
  const salt = overrides?.salt ?? randomBytes(SALT_LEN)
  const iv = overrides?.iv ?? randomBytes(IV_LEN)
  if (salt.length !== SALT_LEN) throw new ServiceError('VALIDATION_ERROR', 'salt must be 16 bytes')
  if (iv.length !== IV_LEN) throw new ServiceError('VALIDATION_ERROR', 'iv must be 12 bytes')
  return { salt, iv, createdAt: overrides?.createdAt ?? new Date().toISOString() }
}

// ---------------------------------------------------------------------------
// Buffer API (sync blobs)
// ---------------------------------------------------------------------------

/** Encrypts `payload` (gzip'd first) into a complete envelope blob. */
export async function encryptBuffer(
  kind: EnvelopeKind,
  payload: Buffer,
  passphrase: string,
  overrides?: EncryptOverrides
): Promise<Buffer> {
  const { salt, iv, createdAt } = resolveParams(overrides)
  const key = await deriveEnvelopeKey(kind, passphrase, salt)
  const prefix = encodePrefix(kind, buildHeader(salt, iv, createdAt))
  const compressed = await gzipAsync(payload)
  const cipher = createCipheriv(CIPHER, key, iv, { authTagLength: TAG_LEN })
  cipher.setAAD(prefix)
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()])
  return Buffer.concat([prefix, ciphertext, cipher.getAuthTag()])
}

/** Verifies + decrypts an envelope blob and returns the gunzipped payload. */
export async function decryptBuffer(
  kind: EnvelopeKind,
  blob: Buffer,
  passphrase: string,
  maxPlaintext: number = MAX_SYNC_PLAINTEXT
): Promise<Buffer> {
  const prefix = parsePrefix(kind, blob)
  const key = await deriveEnvelopeKey(kind, passphrase, prefix.salt)
  const ciphertext = blob.subarray(prefix.bodyOffset, blob.length - TAG_LEN)
  const tag = blob.subarray(blob.length - TAG_LEN)
  let compressed: Buffer
  try {
    const decipher = createDecipheriv(CIPHER, key, prefix.iv, { authTagLength: TAG_LEN })
    decipher.setAAD(prefix.aad)
    decipher.setAuthTag(tag)
    compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch (err) {
    throw badPassphrase(err)
  }
  try {
    return await gunzipAsync(compressed, { maxOutputLength: maxPlaintext })
  } catch (err) {
    throw invalid('Payload is not valid gzip', err)
  }
}

/** Convenience: encrypt a JSON value as a CSSYNC01 blob. */
export async function encryptSyncJson(value: unknown, passphrase: string, overrides?: EncryptOverrides): Promise<Buffer> {
  return encryptBuffer('sync', Buffer.from(JSON.stringify(value), 'utf8'), passphrase, overrides)
}

/** Convenience: decrypt a CSSYNC01 blob and JSON.parse it (INVALID_FILE on bad JSON/UTF-8). */
export async function decryptSyncJson(blob: Buffer, passphrase: string): Promise<unknown> {
  const plain = await decryptBuffer('sync', blob, passphrase)
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain))
  } catch (err) {
    throw invalid('Sync payload is not valid UTF-8 JSON', err)
  }
}

// ---------------------------------------------------------------------------
// Streaming file API (backups, 64 KiB chunks, O(1) RAM)
// ---------------------------------------------------------------------------

function tempSibling(target: string, tag: string): string {
  return join(dirname(target), `.${basename(target)}.${tag}-${randomUUID()}.tmp`)
}

async function safeRm(path: string): Promise<void> {
  await rm(path, { force: true }).catch(() => undefined)
}

/**
 * Streams `srcPath` → gzip → AES-256-GCM → `destPath` (atomic: temp sibling + rename).
 * Returns the number of bytes written.
 */
export async function encryptFile(
  kind: EnvelopeKind,
  srcPath: string,
  destPath: string,
  passphrase: string,
  overrides?: EncryptOverrides,
  maxPlaintext: number = defaultMaxPlaintextForKind(kind)
): Promise<{ bytes: number }> {
  const { size: srcSize } = await stat(srcPath)
  if (srcSize > maxPlaintext) {
    throw invalid(
      `Source payload (${srcSize} bytes) exceeds maximum allowed size (${maxPlaintext} bytes)`
    )
  }
  const { salt, iv, createdAt } = resolveParams(overrides)
  const key = await deriveEnvelopeKey(kind, passphrase, salt)
  const prefix = encodePrefix(kind, buildHeader(salt, iv, createdAt))
  const cipher = createCipheriv(CIPHER, key, iv, { authTagLength: TAG_LEN })
  cipher.setAAD(prefix)
  const tmp = tempSibling(destPath, 'enc')
  try {
    await pipeline(
      createReadStream(srcPath, { highWaterMark: STREAM_CHUNK }),
      createGzip({ chunkSize: STREAM_CHUNK }),
      cipher,
      async function* frame(source: AsyncIterable<Buffer>) {
        yield prefix
        for await (const chunk of source) yield chunk
        yield cipher.getAuthTag()
      },
      createWriteStream(tmp, { flags: 'wx', highWaterMark: STREAM_CHUNK })
    )
    const { size } = await stat(tmp)
    await rename(tmp, destPath)
    return { bytes: size }
  } catch (err) {
    await safeRm(tmp)
    throw err
  }
}

/** Reads and validates the prefix + trailing tag of an envelope file. */
export async function readFilePrefix(
  kind: EnvelopeKind,
  srcPath: string
): Promise<ParsedPrefix & { tag: Buffer; fileSize: number }> {
  let handle
  try {
    handle = await open(srcPath, 'r')
  } catch (err) {
    throw invalid('Cannot open file', err)
  }
  try {
    const { size } = await handle.stat()
    const fixed = Buffer.alloc(MAGIC_LEN + 4)
    const { bytesRead } = await handle.read(fixed, 0, fixed.length, 0)
    if (bytesRead < fixed.length) throw invalid('File too short')
    const headerLen = readFixedPrefix(kind, fixed)
    const bodyOffset = MAGIC_LEN + 4 + headerLen
    if (size < bodyOffset + TAG_LEN) throw invalid('File truncated')
    const headerBytes = Buffer.alloc(headerLen)
    await handle.read(headerBytes, 0, headerLen, MAGIC_LEN + 4)
    const { header, salt, iv } = decodeHeader(headerBytes)
    const tag = Buffer.alloc(TAG_LEN)
    await handle.read(tag, 0, TAG_LEN, size - TAG_LEN)
    return {
      header,
      headerLen,
      aad: Buffer.concat([fixed, headerBytes]),
      salt,
      iv,
      bodyOffset,
      tag,
      fileSize: size
    }
  } finally {
    await handle.close()
  }
}

/**
 * Streams `srcPath` → AES-256-GCM verify → temp (gzip) → gunzip → temp → rename to `destPath`.
 * `destPath` is only created after the GCM tag has verified AND gunzip succeeded.
 */
export async function decryptFile(
  kind: EnvelopeKind,
  srcPath: string,
  destPath: string,
  passphrase: string,
  maxPlaintext: number = defaultMaxPlaintextForKind(kind)
): Promise<{ bytes: number; header: EnvelopeHeaderV1 }> {
  const prefix = await readFilePrefix(kind, srcPath)
  const key = await deriveEnvelopeKey(kind, passphrase, prefix.salt)
  const tmpGz = tempSibling(destPath, 'gz')
  const tmpOut = tempSibling(destPath, 'dec')
  try {
    const decipher = createDecipheriv(CIPHER, key, prefix.iv, { authTagLength: TAG_LEN })
    decipher.setAAD(prefix.aad)
    decipher.setAuthTag(prefix.tag)
    const ctEnd = prefix.fileSize - TAG_LEN - 1
    const source =
      ctEnd >= prefix.bodyOffset
        ? createReadStream(srcPath, { start: prefix.bodyOffset, end: ctEnd, highWaterMark: STREAM_CHUNK })
        : (async function* empty() {})()
    try {
      await pipeline(source, decipher, createWriteStream(tmpGz, { flags: 'wx', highWaterMark: STREAM_CHUNK }))
    } catch (err) {
      if (isServiceError(err)) throw err
      const msg = err instanceof Error ? err.message : String(err)
      if (/auth|unable to authenticate/i.test(msg)) throw badPassphrase(err)
      throw err
    }
    try {
      let decompressedBytes = 0
      const byteLimiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          decompressedBytes += chunk.length
          if (decompressedBytes > maxPlaintext) {
            callback(invalid(`Decompressed payload exceeds ${maxPlaintext} byte limit`))
            return
          }
          callback(null, chunk)
        }
      })
      await pipeline(
        createReadStream(tmpGz, { highWaterMark: STREAM_CHUNK }),
        createGunzip({ chunkSize: STREAM_CHUNK }),
        byteLimiter,
        createWriteStream(tmpOut, { flags: 'wx', highWaterMark: STREAM_CHUNK })
      )
    } catch (err) {
      if (isServiceError(err)) throw err
      throw invalid('Payload is not valid gzip', err)
    }
    const { size } = await stat(tmpOut)
    await rename(tmpOut, destPath)
    return { bytes: size, header: prefix.header }
  } finally {
    await safeRm(tmpGz)
    await safeRm(tmpOut)
  }
}
