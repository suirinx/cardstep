import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  decryptBuffer,
  decryptFile,
  decryptSyncJson,
  deriveEnvelopeKey,
  deriveMasterKey,
  encryptBuffer,
  encryptFile,
  encryptSyncJson,
  ENVELOPE_MAGIC,
  isServiceError,
  MAX_HEADER_LEN,
  parsePrefix,
  TAG_LEN
} from '../../src/main/services/crypto/envelopeCrypto'
import { validateEnvelope } from '../../src/shared/engine/syncMergeEngine'

const THIS_DIR = dirname(fileURLToPath(import.meta.url))
const VECTORS_DIR = resolve(THIS_DIR, '../../../docs/test-vectors')

const tempDirs: string[] = []
async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cardstep-crypto-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

async function expectErrorCode(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  try {
    await promise
    expect.unreachable(`Expected rejection with ${expectedCode}`)
  } catch (err) {
    expect(isServiceError(err), `Expected ServiceError, got ${String(err)}`).toBe(true)
    if (isServiceError(err)) {
      expect(err.code).toBe(expectedCode)
    }
  }
}

function rebuildBlobWithHeader(blob: Buffer, mutateHeader: (hdr: Record<string, unknown>) => void): Buffer {
  const magic = blob.subarray(0, 8)
  const oldLen = blob.readUInt32BE(8)
  const hdr = JSON.parse(blob.subarray(12, 12 + oldLen).toString('utf8')) as Record<string, unknown>
  mutateHeader(hdr)
  const newHeaderBytes = Buffer.from(JSON.stringify(hdr), 'utf8')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(newHeaderBytes.length, 0)
  return Buffer.concat([magic, lenBuf, newHeaderBytes, blob.subarray(12 + oldLen)])
}

describe('envelopeCrypto', () => {
  it('round-trips both CSBACKUP and CSSYNC01 magics via Buffer API', async () => {
    const payload = Buffer.from('CardStep envelope round-trip payload — 你好卡阶', 'utf8')
    for (const kind of ['backup', 'sync'] as const) {
      const blob = await encryptBuffer(kind, payload, 'my-strong-passphrase')
      expect(blob.subarray(0, 8).toString('ascii')).toBe(ENVELOPE_MAGIC[kind])
      const decrypted = await decryptBuffer(kind, blob, 'my-strong-passphrase')
      expect(decrypted.equals(payload)).toBe(true)
    }
  })

  it('rejects wrong passphrase with BAD_PASSPHRASE', async () => {
    const blob = await encryptBuffer('sync', Buffer.from('{"ok":true}'), 'correct-pass')
    await expectErrorCode(decryptBuffer('sync', blob, 'wrong-pass'), 'BAD_PASSPHRASE')
  })

  it('rejects wrong magic with INVALID_FILE', async () => {
    const backupBlob = await encryptBuffer('backup', Buffer.from('hello'), 'pass')
    await expectErrorCode(decryptBuffer('sync', backupBlob, 'pass'), 'INVALID_FILE')

    const syncBlob = await encryptBuffer('sync', Buffer.from('hello'), 'pass')
    await expectErrorCode(decryptBuffer('backup', syncBlob, 'pass'), 'INVALID_FILE')

    const badMagic = Buffer.from(syncBlob)
    badMagic.write('BADMAGIC', 0, 'ascii')
    await expectErrorCode(decryptBuffer('sync', badMagic, 'pass'), 'INVALID_FILE')
  })

  it('rejects header, ciphertext, and auth tag tampering', async () => {
    const blob = await encryptBuffer('sync', Buffer.from('sensitive ledger payload'), 'pass')
    const prefix = parsePrefix('sync', blob)

    // 1. Tamper valid header field (AAD mismatch -> GCM auth fail -> BAD_PASSPHRASE)
    const aadTampered = rebuildBlobWithHeader(blob, (hdr) => {
      hdr.createdAt = '2099-01-01T00:00:00.000Z'
    })
    await expectErrorCode(decryptBuffer('sync', aadTampered, 'pass'), 'BAD_PASSPHRASE')

    // 2. Corrupt header JSON syntax -> INVALID_FILE
    const corruptHdr = Buffer.from(blob)
    corruptHdr[12] = 0x58 // 'X' instead of '{'
    await expectErrorCode(decryptBuffer('sync', corruptHdr, 'pass'), 'INVALID_FILE')

    // 3. Flip a byte in ciphertext -> BAD_PASSPHRASE
    const ctTampered = Buffer.from(blob)
    ctTampered[prefix.bodyOffset] ^= 0xff
    await expectErrorCode(decryptBuffer('sync', ctTampered, 'pass'), 'BAD_PASSPHRASE')

    // 4. Flip a byte in 16-byte GCM tag -> BAD_PASSPHRASE
    const tagTampered = Buffer.from(blob)
    tagTampered[tagTampered.length - 1] ^= 0x01
    await expectErrorCode(decryptBuffer('sync', tagTampered, 'pass'), 'BAD_PASSPHRASE')

    // 5. Truncated below tag -> INVALID_FILE
    const truncated = blob.subarray(0, prefix.bodyOffset + TAG_LEN - 1)
    await expectErrorCode(decryptBuffer('sync', truncated, 'pass'), 'INVALID_FILE')
  })

  it('strictly rejects tampered KDF, unknown fields in KDF, bad version/appId/cipher/compression/salt/iv/headerLen', async () => {
    const blob = await encryptBuffer('backup', Buffer.from('data'), 'pass')

    const mutations: Array<(h: Record<string, unknown>) => void> = [
      (h) => {
        h.v = 2
      },
      (h) => {
        h.appId = 'io.example.other'
      },
      (h) => {
        h.cipher = 'chacha20-poly1305'
      },
      (h) => {
        h.compression = 'none'
      },
      (h) => {
        ;(h.kdf as Record<string, unknown>).N = 32768
      },
      (h) => {
        ;(h.kdf as Record<string, unknown>).r = 16
      },
      (h) => {
        ;(h.kdf as Record<string, unknown>).p = 2
      },
      (h) => {
        ;(h.kdf as Record<string, unknown>).dkLen = 64
      },
      (h) => {
        ;(h.kdf as Record<string, unknown>).alg = 'pbkdf2'
      },
      (h) => {
        ;(h.kdf as Record<string, unknown>).extra = 1
      },
      (h) => {
        h.saltB64 = Buffer.alloc(15, 1).toString('base64')
      },
      (h) => {
        h.ivB64 = Buffer.alloc(16, 2).toString('base64')
      }
    ]

    for (const mutate of mutations) {
      const bad = rebuildBlobWithHeader(blob, mutate)
      await expectErrorCode(decryptBuffer('backup', bad, 'pass'), 'INVALID_FILE')
    }

    // Header length > 64 KiB rejected before parsing
    const hugeLen = Buffer.alloc(12 + TAG_LEN)
    hugeLen.write('CSBACKUP', 0, 'ascii')
    hugeLen.writeUInt32BE(MAX_HEADER_LEN + 1, 8)
    await expectErrorCode(decryptBuffer('backup', hugeLen, 'pass'), 'INVALID_FILE')
  })

  it('streams 1.5 MiB+ files in 64 KiB chunks and cleans up on auth failure', async () => {
    const dir = await makeTmpDir()
    const src = join(dir, 'large.bin')
    const enc = join(dir, 'large.csbackup')
    const dec = join(dir, 'large.restored.bin')
    const decFail = join(dir, 'large.should-not-exist.bin')

    // 1.5 MiB random data guarantees compressed payload exceeds multiple 64 KiB chunks.
    const original = randomBytes(1536 * 1024)
    await writeFile(src, original)

    const { bytes } = await encryptFile('backup', src, enc, 'stream-passphrase')
    expect(bytes).toBeGreaterThan(1024 * 1024)

    const res = await decryptFile('backup', enc, dec, 'stream-passphrase')
    expect(res.bytes).toBe(original.length)
    expect(res.header.v).toBe(1)
    const restored = await readFile(dec)
    expect(restored.equals(original)).toBe(true)

    // Wrong passphrase must fail with BAD_PASSPHRASE and never create decFail.
    await expectErrorCode(decryptFile('backup', enc, decFail, 'wrong-passphrase'), 'BAD_PASSPHRASE')
    await expect(stat(decFail)).rejects.toThrow()

    // Zip-bomb / decompressed size guard rejects payloads exceeding maxPlaintext and leaves no output.
    const decBomb = join(dir, 'large.bomb-blocked.bin')
    await expectErrorCode(
      decryptFile('backup', enc, decBomb, 'stream-passphrase', 64 * 1024),
      'INVALID_FILE'
    )
    await expect(stat(decBomb)).rejects.toThrow()
  })

  it('encryptSyncJson / decryptSyncJson round-trip JSON cleanly', async () => {
    const payload = { hello: 'world', n: 42 }
    const blob = await encryptSyncJson(payload, '123456')
    const decoded = await decryptSyncJson(blob, '123456')
    expect(decoded).toEqual(payload)
  })

  it('matches and decrypts deterministic cross-platform test vectors (CSBACKUP & CSSYNC01)', async () => {
    interface CryptoVector {
      magic: string
      passphrase: string
      createdAt: string
      saltHex: string
      saltB64: string
      ivHex: string
      ivB64: string
      derivedMasterKeyHex: string
      derivedKeyHex: string
      headerJson: string
      aadHex: string
      plaintextUtf8: string
      plaintextHex: string
      plaintextB64: string
      blobHex: string
      blobB64: string
      plaintextEnvelope?: unknown
    }

    const cases: Array<{ kind: 'backup' | 'sync'; file: string }> = [
      { kind: 'backup', file: 'csbackup-v1.json' },
      { kind: 'sync', file: 'cssync01-v1.json' }
    ]

    for (const { kind, file } of cases) {
      const vec = JSON.parse(await readFile(join(VECTORS_DIR, file), 'utf8')) as CryptoVector
      const salt = Buffer.from(vec.saltHex, 'hex')
      const iv = Buffer.from(vec.ivHex, 'hex')
      const blob = Buffer.from(vec.blobHex, 'hex')

      expect(salt.toString('base64')).toBe(vec.saltB64)
      expect(iv.toString('base64')).toBe(vec.ivB64)
      expect(blob.toString('base64')).toBe(vec.blobB64)

      const master = await deriveMasterKey(vec.passphrase, salt)
      expect(master.toString('hex')).toBe(vec.derivedMasterKeyHex)

      const key = await deriveEnvelopeKey(kind, vec.passphrase, salt)
      expect(key.toString('hex')).toBe(vec.derivedKeyHex)

      const prefix = parsePrefix(kind, blob)
      expect(prefix.aad.toString('hex')).toBe(vec.aadHex)
      expect(blob.subarray(12, prefix.bodyOffset).toString('utf8')).toBe(vec.headerJson)

      const plain = await decryptBuffer(kind, blob, vec.passphrase)
      expect(plain.toString('hex')).toBe(vec.plaintextHex)
      expect(plain.toString('base64')).toBe(vec.plaintextB64)
      expect(plain.toString('utf8')).toBe(vec.plaintextUtf8)

      // Deterministic overrides produce identical AAD and decrypt to identical plaintext.
      const reEncrypted = await encryptBuffer(kind, plain, vec.passphrase, {
        salt,
        iv,
        createdAt: vec.createdAt
      })
      const rePrefix = parsePrefix(kind, reEncrypted)
      expect(rePrefix.aad.toString('hex')).toBe(vec.aadHex)
      const roundTripped = await decryptBuffer(kind, reEncrypted, vec.passphrase)
      expect(roundTripped.equals(plain)).toBe(true)

      if (kind === 'sync') {
        const parsed = validateEnvelope(JSON.parse(plain.toString('utf8')))
        expect(parsed).toEqual(vec.plaintextEnvelope)
      }
    }
  })
})
