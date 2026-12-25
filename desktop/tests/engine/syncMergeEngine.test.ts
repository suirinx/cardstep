import { describe, expect, it } from 'vitest'
import {
  makeTombstoneKey,
  mergeEnvelopes,
  validateEnvelope
} from '../../src/shared/engine/syncMergeEngine'
import { APP_ID, type CardStepSyncEnvelopeV1 } from '../../src/shared/types'

function baseEnvelope(overrides: Partial<CardStepSyncEnvelopeV1> = {}): CardStepSyncEnvelopeV1 {
  return {
    schemaVersion: 1,
    appId: APP_ID,
    deviceId: 'dev-a',
    exportedAt: '2026-03-10T00:00:00.000Z',
    cards: [],
    statements: [],
    transactions: [],
    installments: [],
    dismissals: [],
    ...overrides
  }
}

function stripMeta(env: CardStepSyncEnvelopeV1) {
  const { deviceId: _d, exportedAt: _e, ...rest } = env
  return rest
}

const META = { deviceId: 'merged', exportedAt: '2026-03-10T12:00:00.000Z' }

describe('syncMergeEngine — deterministic convergent merge', () => {
  const cardA = {
    id: 'card-1',
    name: 'Card Alpha',
    issuer: 'Bank A',
    last4: '1111',
    currency: 'CNY',
    credit_limit_minor: 5_000_000,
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
    memo: 'old',
    sort_order: 0,
    archived_at: null,
    created_at: '2026-03-01T00:00:00.000Z',
    updated_at: '2026-03-05T00:00:00.000Z'
  }

  it('is commutative, associative, and idempotent including equal-timestamp tiebreaks', () => {
    const a = baseEnvelope({
      cards: [{ ...cardA, name: 'Alpha Same-Ts A', updated_at: '2026-03-06T00:00:00.000Z' }],
      dismissals: [{ dedupe_key: 'due:card-1:2026-03-28:3', dismissed_at: '2026-03-25T08:00:00.000Z' }]
    })
    const b = baseEnvelope({
      cards: [{ ...cardA, name: 'Alpha Same-Ts Z', updated_at: '2026-03-06T00:00:00.000Z' }],
      dismissals: [{ dedupe_key: 'due:card-1:2026-03-28:3', dismissed_at: '2026-03-25T07:00:00.000Z' }]
    })
    const c = baseEnvelope({
      cards: [{ ...cardA, id: 'card-2', name: 'Card Beta' }]
    })

    const ab = mergeEnvelopes(a, b, META)
    const ba = mergeEnvelopes(b, a, META)
    expect(stripMeta(ab)).toEqual(stripMeta(ba))
    expect(ab.cards[0].name).toBe('Alpha Same-Ts Z') // greater UTF-16 wins tiebreak
    expect(ab.dismissals[0].dismissed_at).toBe('2026-03-25T07:00:00.000Z') // smaller dismissed_at wins

    // Associativity: (a + b) + c == a + (b + c)
    const ab_c = mergeEnvelopes(ab, c, META)
    const a_bc = mergeEnvelopes(a, mergeEnvelopes(b, c, META), META)
    expect(stripMeta(ab_c)).toEqual(stripMeta(a_bc))

    // Idempotency: merge(ab_c, ab_c) == ab_c
    expect(stripMeta(mergeEnvelopes(ab_c, ab_c, META))).toEqual(stripMeta(ab_c))
  })

  it('deduplicates statements by (card_id, cycle_month) and remaps transaction.statement_id', () => {
    const a = baseEnvelope({
      cards: [cardA],
      statements: [
        {
          id: 'stmt-old',
          card_id: 'card-1',
          cycle_month: '2026-03',
          statement_date: '2026-03-10',
          due_date: '2026-03-28',
          statement_total_minor: 100_000,
          min_payment_minor: 10_000,
          paid_minor: 0,
          status: 'open',
          note: '',
          created_at: '2026-03-10T00:00:00.000Z',
          updated_at: '2026-03-10T01:00:00.000Z'
        }
      ],
      transactions: [
        {
          id: 'tx-repay',
          card_id: 'card-1',
          tx_type: 'repayment',
          tx_date: '2026-03-12',
          amount_minor: 50_000,
          currency: 'CNY',
          category: 'general',
          merchant: '',
          note: '',
          reverses_tx_id: null,
          statement_id: 'stmt-old',
          created_at: '2026-03-12T00:00:00.000Z',
          updated_at: '2026-03-12T00:00:00.000Z'
        }
      ]
    })
    const b = baseEnvelope({
      cards: [cardA],
      statements: [
        {
          id: 'stmt-new',
          card_id: 'card-1',
          cycle_month: '2026-03',
          statement_date: '2026-03-10',
          due_date: '2026-03-28',
          statement_total_minor: 120_000,
          min_payment_minor: 12_000,
          paid_minor: 50_000,
          status: 'partial',
          note: 'updated',
          created_at: '2026-03-10T00:00:00.000Z',
          updated_at: '2026-03-12T02:00:00.000Z'
        }
      ]
    })

    const merged = mergeEnvelopes(a, b, META)
    expect(merged.statements).toHaveLength(1)
    expect(merged.statements[0].id).toBe('stmt-new')
    expect(merged.transactions[0].statement_id).toBe('stmt-new')
  })

  it('applies card tombstones with full cascade and validates unknown-field tolerance', () => {
    const a = baseEnvelope({
      cards: [cardA],
      installments: [
        {
          id: 'inst-1',
          card_id: 'card-1',
          title: 'Phone',
          total_principal_minor: 600_000,
          total_terms: 6,
          paid_terms: 1,
          monthly_principal_minor: 100_000,
          monthly_fee_minor: 0,
          start_month: '2026-01',
          status: 'active',
          note: '',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z'
        }
      ]
    })
    const b = baseEnvelope({
      dismissals: [
        { dedupe_key: makeTombstoneKey('card', 'card-1'), dismissed_at: '2026-03-09T00:00:00.000Z' }
      ]
    })
    const merged = mergeEnvelopes(a, b, META)
    expect(merged.cards).toHaveLength(0)
    expect(merged.installments).toHaveLength(0)

    // Validation ignores extra unknown keys and rejects bad appId / schemaVersion
    const validated = validateEnvelope({ ...a, extraFutureField: true, cards: [{ ...cardA, futureCol: 42 }] })
    expect(validated.cards).toHaveLength(1)
    expect(() => validateEnvelope({ ...a, schemaVersion: 2 })).toThrow()
    expect(() => validateEnvelope({ ...a, appId: 'com.example.other' })).toThrow()
  })

  it('N04: rejects impossible calendar dates on cards, statements, transactions, and installments while accepting leap day', () => {
    // Leap day 2024-02-29 accepted
    expect(() =>
      validateEnvelope(
        baseEnvelope({
          cards: [{ ...cardA, annual_fee_cycle_start: '2024-02-29' }]
        })
      )
    ).not.toThrow()

    // Impossible dates rejected
    expect(() =>
      validateEnvelope(
        baseEnvelope({
          cards: [{ ...cardA, annual_fee_cycle_start: '2026-02-31' }]
        })
      )
    ).toThrow(/annual_fee_cycle_start/)

    expect(() =>
      validateEnvelope(
        baseEnvelope({
          cards: [cardA],
          transactions: [
            {
              id: 'tx-bad-date',
              card_id: 'card-1',
              tx_type: 'spend',
              tx_date: '2026-02-31',
              amount_minor: 1000,
              currency: 'CNY',
              category: 'general',
              merchant: '',
              note: '',
              reverses_tx_id: null,
              statement_id: null,
              created_at: '2026-03-01T00:00:00.000Z',
              updated_at: '2026-03-01T00:00:00.000Z'
            }
          ]
        })
      )
    ).toThrow(/tx_date/)

    expect(() =>
      validateEnvelope(
        baseEnvelope({
          cards: [cardA],
          statements: [
            {
              id: 'stmt-bad-ym',
              card_id: 'card-1',
              cycle_month: '2026-13',
              statement_date: '2026-03-10',
              due_date: '2026-03-28',
              statement_total_minor: 1000,
              min_payment_minor: 100,
              paid_minor: 0,
              status: 'open',
              note: '',
              created_at: '2026-03-01T00:00:00.000Z',
              updated_at: '2026-03-01T00:00:00.000Z'
            }
          ]
        })
      )
    ).toThrow(/cycle_month/)

    expect(() =>
      validateEnvelope(
        baseEnvelope({
          cards: [cardA],
          installments: [
            {
              id: 'inst-bad-ym',
              card_id: 'card-1',
              title: 'Laptop',
              total_principal_minor: 10000,
              total_terms: 6,
              paid_terms: 0,
              monthly_principal_minor: 1667,
              monthly_fee_minor: 0,
              start_month: '2026-00',
              status: 'active',
              note: '',
              created_at: '2026-03-01T00:00:00.000Z',
              updated_at: '2026-03-01T00:00:00.000Z'
            }
          ]
        })
      )
    ).toThrow(/start_month/)
  })
})
