import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { encryptSyncJson, isServiceError } from '../../src/main/services/crypto/envelopeCrypto'
import type { PreOverwriteBackupResult, SyncDataPort } from '../../src/main/services/ports'
import {
  buildLanPairingAuthHeader,
  exchangeWithLanPeer,
  LAN_MAX_BODY_BYTES,
  LAN_MODE_HEADER,
  LAN_PAIRING_AUTH_RE,
  LAN_PAIRING_HEADER,
  LAN_SYNC_PATH,
  LanSyncServer,
  pickLanIpv4
} from '../../src/main/services/sync/lanSync'
import { APP_ID, type CardStepSyncEnvelopeV1, type CreditCardRow, type LanSessionStatus } from '../../src/shared/types'

const activeServers: LanSyncServer[] = []

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()!.stop()
  }
})

function makeCard(id: string, name: string, updatedAt: string): CreditCardRow {
  return {
    id,
    name,
    issuer: 'Bank',
    last4: '8888',
    currency: 'CNY',
    credit_limit_minor: 2000000,
    billing_day: 10,
    due_day: 28,
    repay_mode: 'manual',
    remind_days_json: '[3,1,0]',
    reminder_enabled: 1,
    annual_fee_mode: 'none',
    annual_fee_minor: 0,
    annual_fee_target_count: 0,
    annual_fee_target_minor: 0,
    annual_fee_cycle_start: '',
    annual_fee_manual_swipes: 0,
    annual_fee_waived: 0,
    accent_color: '#D6B872',
    memo: '',
    sort_order: 0,
    archived_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: updatedAt
  }
}

function makeEnvelope(deviceId: string, cards: CreditCardRow[]): CardStepSyncEnvelopeV1 {
  return {
    schemaVersion: 1,
    appId: APP_ID,
    deviceId,
    exportedAt: '2026-01-10T00:00:00.000Z',
    cards,
    statements: [],
    transactions: [],
    installments: [],
    dismissals: []
  }
}

class MemorySyncPort implements SyncDataPort {
  private readonly id: string
  state: CardStepSyncEnvelopeV1
  replaceCalls = 0

  constructor(deviceId: string, initial: CardStepSyncEnvelopeV1) {
    this.id = deviceId
    this.state = initial
  }

  deviceId(): string {
    return this.id
  }

  exportEnvelope(): CardStepSyncEnvelopeV1 {
    return structuredClone(this.state)
  }

  replaceAllFromEnvelope(envelope: CardStepSyncEnvelopeV1): void {
    this.replaceCalls += 1
    this.state = structuredClone(envelope)
  }

  applyEnvelope(envelope: CardStepSyncEnvelopeV1): void {
    this.replaceAllFromEnvelope(envelope)
  }
}

describe('lanSync (Direct Overwrite Modes)', () => {
  it('picks private LAN IPv4 addresses by priority and falls back to 127.0.0.1', () => {
    expect(
      pickLanIpv4({
        lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '', internal: true, cidr: null }],
        eth: [
          { address: '169.254.1.5', netmask: '255.255.0.0', family: 'IPv4', mac: '', internal: false, cidr: null },
          { address: '10.0.0.15', netmask: '255.0.0.0', family: 'IPv4', mac: '', internal: false, cidr: null }
        ],
        wlan: [
          { address: '192.168.1.42', netmask: '255.255.255.0', family: 'IPv4', mac: '', internal: false, cidr: null }
        ]
      })
    ).toBe('192.168.1.42')

    expect(pickLanIpv4({})).toBe('127.0.0.1')
  })

  it('completes send_overwrite one-shot exchange without mutating Desktop DB and closes server', async () => {
    const desktopCard = makeCard('11111111-1111-4111-8111-111111111111', 'Desktop Card', '2026-01-10T00:00:00.000Z')
    const androidCard = makeCard('22222222-2222-4222-8222-222222222222', 'Android Card', '2026-01-11T00:00:00.000Z')

    const desktopPort = new MemorySyncPort('desktop-dev', makeEnvelope('desktop-dev', [desktopCard]))
    const statuses: LanSessionStatus[] = []

    const server = new LanSyncServer(desktopPort, {
      bindHost: '127.0.0.1',
      pickHost: () => '127.0.0.1',
      onStatus: (s) => statuses.push(s)
    })
    activeServers.push(server)

    const session = await server.start('send_overwrite')
    expect(session.host).toBe('127.0.0.1')
    expect(session.port).toBeGreaterThan(0)
    expect(session.mode).toBe('send_overwrite')
    expect(session.code).toMatch(/^\d{6}$/)
    expect(session.qrText).toBe(
      `cardstep://pair?host=127.0.0.1&port=${session.port}&code=${session.code}&mode=send_overwrite`
    )
    expect(session.qrModules.length).toBeGreaterThanOrEqual(21)
    expect(session.qrModules.length).toBe(session.qrModules[0].length)

    // Unknown routes return 404 while session stays alive
    const notFound = await fetch(`http://127.0.0.1:${session.port}/other`, { method: 'POST' })
    expect(notFound.status).toBe(404)
    const wrongMethod = await fetch(`http://127.0.0.1:${session.port}${LAN_SYNC_PATH}`, { method: 'GET' })
    expect(wrongMethod.status).toBe(404)

    // Mismatched X-CardStep-Mode (push_overwrite against Desktop send_overwrite) rejected with 409
    try {
      await exchangeWithLanPeer(
        `http://127.0.0.1:${session.port}`,
        session.code,
        makeEnvelope('android-dev', [androidCard]),
        { mode: 'push_overwrite' }
      )
      expect.unreachable('Expected mode mismatch rejection')
    } catch (err) {
      expect(isServiceError(err)).toBe(true)
      if (isServiceError(err)) expect(err.code).toBe('OVERWRITE_CONFIRMATION_REQUIRED')
    }

    // Valid pull_overwrite from Phone receives Desktop's authoritative snapshot; Desktop is NOT mutated
    const receivedByPhone = await exchangeWithLanPeer(
      `http://127.0.0.1:${session.port}`,
      session.code,
      makeEnvelope('android-dev', [androidCard]),
      { mode: 'pull_overwrite' }
    )

    expect(receivedByPhone.cards.map((c) => c.id)).toEqual([desktopCard.id])
    expect(desktopPort.replaceCalls).toBe(0)
    expect(desktopPort.state.cards.map((c) => c.id)).toEqual([desktopCard.id])

    expect(statuses.map((s) => s.state)).toEqual(['waiting', 'completed'])
    const completed = statuses[1]
    if (completed.state === 'completed') {
      expect(completed.report.cards).toBe(1)
      expect(completed.report.pulled).toBe(false)
      expect(completed.report.pushed).toBe(true)
      expect(completed.report.direction).toBe('push_overwrite')
    }

    // One-shot: server closed immediately, so a second request cannot succeed
    await expect(
      exchangeWithLanPeer(
        `http://127.0.0.1:${session.port}`,
        session.code,
        makeEnvelope('android-dev', [androidCard]),
        { mode: 'pull_overwrite' }
      )
    ).rejects.toThrow()
  })

  it('completes receive_overwrite taking automatic pre-overwrite backup BEFORE replacing Desktop DB', async () => {
    const desktopCard = makeCard('11111111-1111-4111-8111-111111111111', 'Old Desktop Card', '2026-01-10T00:00:00.000Z')
    const androidCard = makeCard('22222222-2222-4222-8222-222222222222', 'New Phone Card', '2026-01-11T00:00:00.000Z')

    const desktopPort = new MemorySyncPort('desktop-dev', makeEnvelope('desktop-dev', [desktopCard]))
    const events: string[] = []
    const trackedPort: SyncDataPort = {
      deviceId: () => desktopPort.deviceId(),
      exportEnvelope: () => desktopPort.exportEnvelope(),
      replaceAllFromEnvelope: (env) => {
        events.push('replace')
        desktopPort.replaceAllFromEnvelope(env)
      },
      applyEnvelope: (env) => desktopPort.applyEnvelope(env)
    }

    const statuses: LanSessionStatus[] = []
    const server = new LanSyncServer(trackedPort, {
      bindHost: '127.0.0.1',
      pickHost: () => '127.0.0.1',
      onStatus: (s) => statuses.push(s),
      createPreOverwriteBackup: (): PreOverwriteBackupResult => {
        events.push('backup')
        return { filePath: '/tmp/pre-overwrite-20260112-000000.sqlite', fileName: 'pre-overwrite-20260112-000000.sqlite' }
      }
    })
    activeServers.push(server)

    const session = await server.start('receive_overwrite')
    expect(session.mode).toBe('receive_overwrite')
    expect(session.qrText).toBe(
      `cardstep://pair?host=127.0.0.1&port=${session.port}&code=${session.code}&mode=receive_overwrite`
    )

    // Phone pushes its snapshot to overwrite Desktop
    const ackEnvelope = await exchangeWithLanPeer(
      `http://127.0.0.1:${session.port}`,
      session.code,
      makeEnvelope('android-dev', [androidCard]),
      { mode: 'push_overwrite' }
    )

    expect(events).toEqual(['backup', 'replace'])
    expect(ackEnvelope.cards.map((c) => c.id)).toEqual([androidCard.id])
    expect(desktopPort.replaceCalls).toBe(1)
    // Direct overwrite: desktopCard completely replaced by androidCard!
    expect(desktopPort.state.cards.map((c) => c.id)).toEqual([androidCard.id])

    const completed = statuses[1]
    expect(completed?.state).toBe('completed')
    if (completed?.state === 'completed') {
      expect(completed.report.pulled).toBe(true)
      expect(completed.report.pushed).toBe(false)
      expect(completed.report.direction).toBe('pull_overwrite')
      expect(completed.report.backupFileName).toBe('pre-overwrite-20260112-000000.sqlite')
    }
  })

  it('returns 401 on bad pairing code or bad GCM key, and closes the session after 5 failures', async () => {
    const port = new MemorySyncPort('desktop-dev', makeEnvelope('desktop-dev', []))
    const statuses: LanSessionStatus[] = []
    const server = new LanSyncServer(port, {
      bindHost: '127.0.0.1',
      pickHost: () => '127.0.0.1',
      generateCode: () => '654321',
      onStatus: (s) => statuses.push(s)
    })
    activeServers.push(server)

    const session = await server.start('send_overwrite')
    const url = `http://127.0.0.1:${session.port}${LAN_SYNC_PATH}`
    const wrongKeyBlob = await encryptSyncJson(makeEnvelope('android-dev', []), '000000')

    // 4 bad header attempts (including legacy plaintext raw pairing code!) -> 401 each
    for (let i = 0; i < 4; i += 1) {
      const badHeader = i === 0 ? '654321' : '111111'
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          [LAN_PAIRING_HEADER]: badHeader,
          [LAN_MODE_HEADER]: 'pull_overwrite',
          'Content-Type': 'application/octet-stream'
        },
        body: new Uint8Array(wrongKeyBlob)
      })
      expect(res.status).toBe(401)
    }
    expect(server.getStatus().state).toBe('waiting')

    // 5th failure via valid v2 header + wrong GCM encryption key -> 401 and session closes
    const validHeader = await buildLanPairingAuthHeader('654321', 'pull_overwrite', wrongKeyBlob)
    expect(validHeader).toMatch(LAN_PAIRING_AUTH_RE)
    expect(validHeader).not.toContain('654321')
    const fifth = await fetch(url, {
      method: 'POST',
      headers: {
        [LAN_PAIRING_HEADER]: validHeader,
        [LAN_MODE_HEADER]: 'pull_overwrite',
        'Content-Type': 'application/octet-stream'
      },
      body: new Uint8Array(wrongKeyBlob)
    })
    expect(fifth.status).toBe(401)
    expect(server.getStatus()).toEqual({ state: 'failed', errorCode: 'AUTH_FAILED' })
    expect(statuses.map((s) => s.state)).toEqual(['waiting', 'failed'])

    // Server is closed: a 6th attempt fails at socket level
    await expect(
      fetch(url, {
        method: 'POST',
        headers: { [LAN_PAIRING_HEADER]: validHeader }
      })
    ).rejects.toThrow()
  })

  it('P1-07: never sends raw pairing code in plaintext header, rejects raw code / body tamper, and matches deterministic vector', async () => {
    const fixedNonce = Buffer.from('00112233445566778899aabbccddeeff', 'hex')
    const goldenHeader = await buildLanPairingAuthHeader(
      '482910',
      'pull_overwrite',
      Buffer.from('cardstep-lan-golden-body', 'utf8'),
      fixedNonce
    )
    expect(goldenHeader).toMatch(LAN_PAIRING_AUTH_RE)
    expect(goldenHeader).not.toContain('482910')
    expect(goldenHeader).toBe(
      'v2.00112233445566778899aabbccddeeff.d472f122be43ff3155a48251953a87c4ddd8802732df5e42adaf4843436e3dd7'
    )

    const port = new MemorySyncPort('desktop-dev', makeEnvelope('desktop-dev', []))
    const server = new LanSyncServer(port, {
      bindHost: '127.0.0.1',
      pickHost: () => '127.0.0.1',
      generateCode: () => '482910'
    })
    activeServers.push(server)
    const session = await server.start('send_overwrite')
    const url = `http://127.0.0.1:${session.port}${LAN_SYNC_PATH}`
    const body = await encryptSyncJson(makeEnvelope('android-dev', []), session.code)

    // Raw pairing code rejected with 401
    const rawRes = await fetch(url, {
      method: 'POST',
      headers: {
        [LAN_PAIRING_HEADER]: session.code,
        [LAN_MODE_HEADER]: 'pull_overwrite',
        'Content-Type': 'application/octet-stream'
      },
      body: new Uint8Array(body)
    })
    expect(rawRes.status).toBe(401)

    // Header bound to pull_overwrite + original body rejected when body is tampered
    const validHdr = await buildLanPairingAuthHeader(session.code, 'pull_overwrite', body)
    const tamperedBody = Buffer.from(body)
    tamperedBody[tamperedBody.length - 1] ^= 0xff
    const tamperRes = await fetch(url, {
      method: 'POST',
      headers: {
        [LAN_PAIRING_HEADER]: validHdr,
        [LAN_MODE_HEADER]: 'pull_overwrite',
        'Content-Type': 'application/octet-stream'
      },
      body: new Uint8Array(tamperedBody)
    })
    expect(tamperRes.status).toBe(401)
  })

  it('returns 401 when session TTL has expired and transitions to expired state', async () => {
    let clock = 1_700_000_000_000
    const port = new MemorySyncPort('desktop-dev', makeEnvelope('desktop-dev', []))
    const server = new LanSyncServer(port, {
      bindHost: '127.0.0.1',
      pickHost: () => '127.0.0.1',
      generateCode: () => '246810',
      ttlMs: 300_000,
      now: () => clock
    })
    activeServers.push(server)

    const session = await server.start('send_overwrite')
    clock += 300_001

    try {
      await exchangeWithLanPeer(`http://127.0.0.1:${session.port}`, session.code, makeEnvelope('android-dev', []))
      expect.unreachable('Expected expired session to fail')
    } catch (err) {
      expect(isServiceError(err)).toBe(true)
      if (isServiceError(err)) expect(err.code).toBe('AUTH_FAILED')
    }
    expect(server.getStatus()).toEqual({ state: 'expired' })
  })

  it('returns 400 for invalid sync envelope JSON inside valid CSSYNC01', async () => {
    const port = new MemorySyncPort('desktop-dev', makeEnvelope('desktop-dev', []))
    const server = new LanSyncServer(port, {
      bindHost: '127.0.0.1',
      pickHost: () => '127.0.0.1',
      generateCode: () => '135790'
    })
    activeServers.push(server)

    const session = await server.start('send_overwrite')
    const badEnvelopeBlob = await encryptSyncJson({ schemaVersion: 999, appId: APP_ID }, session.code)
    const authHeader = await buildLanPairingAuthHeader(session.code, 'pull_overwrite', badEnvelopeBlob)

    const res = await fetch(`http://127.0.0.1:${session.port}${LAN_SYNC_PATH}`, {
      method: 'POST',
      headers: {
        [LAN_PAIRING_HEADER]: authHeader,
        [LAN_MODE_HEADER]: 'pull_overwrite',
        'Content-Type': 'application/octet-stream'
      },
      body: new Uint8Array(badEnvelopeBlob)
    })
    expect(res.status).toBe(400)
  })

  it('returns 413 when payload exceeds the 32 MiB limit (Content-Length and streamed body)', async () => {
    const port = new MemorySyncPort('desktop-dev', makeEnvelope('desktop-dev', []))

    const serverDefault = new LanSyncServer(port, {
      bindHost: '127.0.0.1',
      pickHost: () => '127.0.0.1',
      generateCode: () => '777777'
    })
    activeServers.push(serverDefault)
    const s1 = await serverDefault.start('send_overwrite')
    const hdr1 = await buildLanPairingAuthHeader(s1.code, 'pull_overwrite', Buffer.alloc(1))

    const status1 = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: s1.port,
          path: LAN_SYNC_PATH,
          method: 'POST',
          headers: {
            [LAN_PAIRING_HEADER]: hdr1,
            [LAN_MODE_HEADER]: 'pull_overwrite',
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(LAN_MAX_BODY_BYTES + 1)
          }
        },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        }
      )
      req.on('error', reject)
      req.write(Buffer.alloc(64))
    })
    expect(status1).toBe(413)

    const serverSmall = new LanSyncServer(port, {
      bindHost: '127.0.0.1',
      pickHost: () => '127.0.0.1',
      generateCode: () => '888888',
      maxBodyBytes: 1024
    })
    activeServers.push(serverSmall)
    const s2 = await serverSmall.start('send_overwrite')
    const hdr2 = await buildLanPairingAuthHeader(s2.code, 'pull_overwrite', Buffer.alloc(1))

    const status2 = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: s2.port,
          path: LAN_SYNC_PATH,
          method: 'POST',
          headers: {
            [LAN_PAIRING_HEADER]: hdr2,
            [LAN_MODE_HEADER]: 'pull_overwrite',
            'Content-Type': 'application/octet-stream',
            'Transfer-Encoding': 'chunked'
          }
        },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        }
      )
      req.on('error', reject)
      req.end(Buffer.alloc(2048, 0x41))
    })
    expect(status2).toBe(413)
  })

  it('emits failed(INTERNAL_ERROR) and closes server cleanly if overwrite fails internally (D-7)', async () => {
    const desktopPort = new MemorySyncPort('desktop-dev', makeEnvelope('desktop-dev', []))
    const failingPort: SyncDataPort = {
      deviceId: () => desktopPort.deviceId(),
      exportEnvelope: () => desktopPort.exportEnvelope(),
      replaceAllFromEnvelope: () => {
        throw new Error('Simulated disk write failure')
      },
      applyEnvelope: () => {
        throw new Error('Simulated disk write failure')
      }
    }

    const statuses: LanSessionStatus[] = []
    const server = new LanSyncServer(failingPort, {
      bindHost: '127.0.0.1',
      pickHost: () => '127.0.0.1',
      generateCode: () => '555666',
      onStatus: (s) => statuses.push(s)
    })
    activeServers.push(server)

    const session = await server.start('receive_overwrite')
    const blob = await encryptSyncJson(makeEnvelope('android-dev', []), session.code)
    const authHeader = await buildLanPairingAuthHeader(session.code, 'push_overwrite', blob)

    const res = await fetch(`http://127.0.0.1:${session.port}${LAN_SYNC_PATH}`, {
      method: 'POST',
      headers: {
        [LAN_PAIRING_HEADER]: authHeader,
        [LAN_MODE_HEADER]: 'push_overwrite',
        'Content-Type': 'application/octet-stream'
      },
      body: new Uint8Array(blob)
    })

    expect(res.status).toBe(500)
    expect(server.getStatus()).toEqual({ state: 'failed', errorCode: 'INTERNAL_ERROR' })
    expect(statuses.map((s) => s.state)).toEqual(['waiting', 'failed'])
  })
})
