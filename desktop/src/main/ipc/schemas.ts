// Strict Zod validation schemas for all main-process IPC payloads.
import { z } from 'zod'
import { isValidIsoDate, isValidYm } from '../../shared/engine/dates'
import {
  ANNUAL_FEE_MODES,
  CURRENCIES,
  MIN_PASSPHRASE_LENGTH,
  REPAY_MODES,
  TX_TYPES
} from '../../shared/types'

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isValidIsoDate, 'Invalid calendar date')
const isoYm = z
  .string()
  .regex(/^\d{4}-\d{2}$/)
  .refine(isValidYm, 'Invalid year-month')
const nonEmptyId = z.string().min(1).max(128)
const safeNonNegInt = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const safePosInt = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)

export const cardInputSchema = z.object({
  id: nonEmptyId.optional(),
  name: z.string().trim().min(1).max(80),
  issuer: z.string().max(80),
  last4: z.union([z.literal(''), z.string().regex(/^\d{4}$/)]),
  currency: z.enum(CURRENCIES),
  creditLimitMinor: safeNonNegInt,
  billingDay: z.number().int().min(1).max(31),
  dueDay: z.number().int().min(1).max(31),
  repayMode: z.enum(REPAY_MODES),
  remindDays: z.array(z.number().int().min(0).max(30)).max(15),
  reminderEnabled: z.boolean(),
  annualFeeMode: z.enum(ANNUAL_FEE_MODES),
  annualFeeMinor: safeNonNegInt,
  annualFeeTargetCount: z.number().int().min(0).max(10_000),
  annualFeeTargetMinor: safeNonNegInt,
  annualFeeCycleStart: z.union([z.literal(''), isoDate]),
  annualFeeManualSwipes: z.number().int().min(0).max(10_000),
  annualFeeWaived: z.boolean(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  memo: z.string().max(400)
})

export const idOnlySchema = z.object({ id: nonEmptyId })
export const archiveCardSchema = z.object({ id: nonEmptyId, archived: z.boolean() })
export const reorderCardsSchema = z.object({ ids: z.array(nonEmptyId).max(200) })

export const txFilterSchema = z
  .object({
    cardId: nonEmptyId.nullable().optional(),
    month: isoYm.nullable().optional(),
    txType: z.enum(TX_TYPES).nullable().optional(),
    search: z.string().max(120).nullable().optional(),
    includeReversed: z.boolean().optional(),
    limit: z.number().int().min(1).max(2000).optional()
  })
  .default({})

export const txInputSchema = z.object({
  cardId: nonEmptyId,
  txType: z.enum(TX_TYPES),
  txDate: isoDate,
  amountMinor: safePosInt,
  category: z.string().max(64),
  merchant: z.string().max(120),
  note: z.string().max(400),
  statementId: nonEmptyId.nullable().optional()
})

export const reverseTxSchema = z.object({
  id: nonEmptyId,
  note: z.string().max(400)
})

export const txMetaPatchSchema = z.object({
  id: nonEmptyId,
  note: z.string().max(400).optional(),
  category: z.string().max(64).optional(),
  merchant: z.string().max(120).optional()
})

export const statementInputSchema = z.object({
  id: nonEmptyId.optional(),
  cardId: nonEmptyId,
  cycleMonth: isoYm,
  statementDate: isoDate,
  dueDate: isoDate,
  statementTotalMinor: safeNonNegInt,
  minPaymentMinor: safeNonNegInt,
  note: z.string().max(400)
})

export const installmentInputSchema = z.object({
  id: nonEmptyId.optional(),
  cardId: nonEmptyId,
  title: z.string().trim().min(1).max(120),
  totalPrincipalMinor: safePosInt,
  totalTerms: z.number().int().min(1).max(120),
  paidTerms: z.number().int().min(0).max(120),
  monthlyFeeMinor: safeNonNegInt,
  startMonth: isoYm,
  note: z.string().max(400)
})

export const cancelInstallmentSchema = z.object({
  id: nonEmptyId,
  cancelled: z.boolean()
})

export const dismissReminderSchema = z.object({
  dedupeKey: z.string().trim().min(1).max(200)
})

export const settingsPatchSchema = z.object({
  theme: z.enum(['dark', 'light', 'system']).optional(),
  locale: z.enum(['zh-CN', 'en']).optional(),
  privacyMode: z.boolean().optional(),
  remindersEnabled: z.boolean().optional(),
  idleLockMinutes: z.number().int().min(0).max(120).optional(),
  defaultCurrency: z.enum(CURRENCIES).optional()
})

export const pinOnlySchema = z.object({
  pin: z.string().min(1).max(32)
})

export const changePinSchema = z.object({
  currentPin: z.string().min(1).max(32),
  nextPin: z.string().min(1).max(32)
})

export const passphraseSchema = z.object({
  passphrase: z.string().min(1).max(256)
})

export const exportPassphraseSchema = z.object({
  passphrase: z.string().min(MIN_PASSPHRASE_LENGTH).max(256)
})

export const webdavConfigSchema = z.object({
  url: z.string().trim().min(1).max(512),
  username: z.string().max(200),
  password: z.string().max(512).optional(),
  passphrase: z.string().min(MIN_PASSPHRASE_LENGTH).max(256).optional()
})

export const cloudFolderConfigSchema = z.object({
  provider: z.enum(['google_drive', 'onedrive', 'icloud_drive', 'custom']),
  rootPath: z.string().trim().min(1).max(1024),
  passphrase: z.string().min(MIN_PASSPHRASE_LENGTH).max(256).optional()
})

export const syncOverwriteDirectionSchema = z.object({
  direction: z.enum(['push_overwrite', 'pull_overwrite'])
})

export const syncOverwriteExecuteSchema = z.object({
  direction: z.enum(['push_overwrite', 'pull_overwrite']),
  previewToken: z.string().max(256).optional(),
  confirmedOverwrite: z.boolean().optional()
})

export const startLanSessionSchema = z.object({
  mode: z.enum(['send_overwrite', 'receive_overwrite']).default('send_overwrite'),
  confirmedOverwrite: z.boolean().optional()
})
