// Narrow ports between the database layer (owned by db/) and backup/sync services.
import type { CardStepSyncEnvelopeV1, StorageState } from '../../shared/types'

export interface BackupDbPort {
  /** Writes a consistent standalone SQLite copy (`VACUUM INTO`) to `targetPath` (must not exist). */
  snapshotTo(targetPath: string): void
  /** Absolute path of the live database file. */
  livePath(): string
  /** Checkpoints (TRUNCATE) and closes the live DB so its files can be swapped. */
  closeForSwap(): void
  /** Reopens the live DB after a swap (or after an aborted swap), returning the opened storage state when available. */
  reopenAfterSwap(): StorageState | void
}

export interface PreOverwriteBackupResult {
  filePath: string
  fileName: string
}

export type PreOverwriteBackupFn = () => PreOverwriteBackupResult

export interface SyncDataPort {
  /** Stable per-install device id (lowercase UUID v4). */
  deviceId(): string
  /** Full current state as a sync envelope (exportedAt = now). */
  exportEnvelope(): CardStepSyncEnvelopeV1
  /** Atomically replaces ALL domain rows with `envelope` inside one FK-checked transaction. */
  replaceAllFromEnvelope(envelope: CardStepSyncEnvelopeV1): void
  /** Alias for `replaceAllFromEnvelope`. */
  applyEnvelope(envelope: CardStepSyncEnvelopeV1): void
}
