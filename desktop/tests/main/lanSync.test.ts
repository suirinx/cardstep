import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { encryptSyncJson, isServiceError } from '../../src/main/services/crypto/envelopeCrypto'
import type { SyncDataPort } from '../../src/main/services/ports'
import {
  exchangeWithLanPeer,
  LAN_MAX_BODY_BYTES,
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
  applyCalls = 0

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

  applyEnvelope(envelope: CardStepSyncEnvelopeV1): void {
    this.applyCalls += 1
    this.state = structuredClone(envelope)
  }
}

describe('lanSync', () => {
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

  it('completes a valid one-shot exchange, merges both sides, emits status, and closes server', async () => {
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

    const session = await server.start()
    expect(session.host).toBe('127.0.0.1')
    expect(session.port).toBeGreaterThan(0)
    expect(session.code).toMatch(/^\d{6}$/)
    expect(session.qrText).toBe(`cardstep://pair?host=127.0.0.1&port=${session.port}&code=${session.code}`)
    expect(session.qrModules.length).toBeGreaterThanOrEqual(21)
    expect(session.qrModules.length).toBe(session.qrModules[0].length)

    // Unknown routes return 404 while session stays alive
    const notFound = await fetch(`http://127.0.0.1:${session.port}/other`, { method: 'POST' })
    expect(notFound.status).toBe(404)
    const wrongMethod = await fetch(`http://127.0.0.1:${session.port}${LAN_SYNC_PATH}`, { method: 'GET' })
    expect(wrongMethod.status).toBe(404)

    // Real peer exchange
    const peerMerged = await exchangeWithLanPeer(
      `http://127.0.0.1:${session.port}`,
      session.code,
      makeEnvelope('android-dev', [androidCard])
    )

    expect(peerMerged.cards.map((c) => c.id)).toEqual([desktopCard.id, androidCard.id])
    expect(desktopPort.applyCalls).toBe(1)
    expect(desktopPort.state.cards.map((c) => c.id)).toEqual([desktopCard.id, androidCard.id])

    expect(statuses.map((s) => s.state)).toEqual(['waiting', 'completed'])
    const completed = statuses[1]
    if (completed.state === 'completed') {
      expect(completed.report.cards).toBe(2)
      expect(completed.report.pulled).toBe(true)
      expect(completed.report.pushed).toBe(true)
    }

    // One-shot: server closed immediately, so a second request cannot succeed
    await expect(
      exchangeWithLanPeer(
        `http://127.0.0.1:${session.port}`,
        session.code,
        makeEnvelope('android-dev', [androidCard])
      )
    ).rejects.toThrow()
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

    const session = await server.start()
    const url = `http://127.0.0.1:${session.port}${LAN_SYNC_PATH}`
    const wrongKeyBlob = await encryptSyncJson(makeEnvelope('android-dev', []), '000000')

    // 4 bad header attempts -> 401 each
    for (let i = 0; i < 4; i += 1) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { [LAN_PAIRING_HEADER]: '111111', 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(wrongKeyBlob)
      })
      expect(res.status).toBe(401)
    }
    expect(server.getStatus().state).toBe('waiting')

    // 5th failure via right header + wrong GCM encryption key -> 401 and session closes
    const fifth = await fetch(url, {
      method: 'POST',
      headers: { [LAN_PAIRING_HEADER]: '654321', 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(wrongKeyBlob)
    })
    expect(fifth.status).toBe(401)
    expect(server.getStatus()).toEqual({ state: 'failed', errorCode: 'AUTH_FAILED' })
    expect(statuses.map((s) => s.state)).toEqual(['waiting', 'failed'])

    // Server is closed: a 6th attempt fails at socket level
    await expect(
      fetch(url, {
        method: 'POST',
        headers: { [LAN_PAIRING_HEADER]: '654321' }
      })
    ).rejects.toThrow()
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

    const session = await server.start()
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

    const session = await server.start()
    const badEnvelopeBlob = await encryptSyncJson({ schemaVersion: 999, appId: APP_ID }, session.code)

    const res = await fetch(`http://127.0.0.1:${session.port}${LAN_SYNC_PATH}`, {
      method: 'POST',
      headers: {
        [LAN_PAIRING_HEADER]: session.code,
        'Content-Type': 'application/octet-stream'
      },
      body: new Uint8Array(badEnvelopeBlob)
    })
    expect(res.status).toBe(400)
  })

  it('returns 413 when payload exceeds the 32 MiB limit (Content-Length and streamed body)', async () => {
    const port = new MemorySyncPort('desktop-dev', makeEnvelope('desktop-dev', []))

    // 1. Default 32 MiB limit enforced via Content-Length without allocating 32 MiB in memory
    const serverDefault = new LanSyncServer(port, {
      bindHost: '127.0.0.1',
      pickHost: () => '127.0.0.1',
      generateCode: () => '777777'
    })
    activeServers.push(serverDefault)
    const s1 = await serverDefault.start()

    const status1 = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: s1.port,
          path: LAN_SYNC_PATH,
          method: 'POST',
          headers: {
            [LAN_PAIRING_HEADER]: s1.code,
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

    // 2. Chunked body without Content-Length exceeding maxBodyBytes -> 413
    const serverSmall = new LanSyncServer(port, {
      bindHost: '127.0.0.1',
      pickHost: () => '127.0.0.1',
      generateCode: () => '888888',
      maxBodyBytes: 1024
    })
    activeServers.push(serverSmall)
    const s2 = await serverSmall.start()

    const status2 = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: s2.port,
          path: LAN_SYNC_PATH,
          method: 'POST',
          headers: {
            [LAN_PAIRING_HEADER]: s2.code,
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
})
