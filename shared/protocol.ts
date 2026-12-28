import type { Op, SyncRecord } from './records.ts'

export type SyncRequest = {
  /** The server database this device last synced with, or null on first contact. */
  epoch: string | null
  /** The device has everything up to this revision. */
  since: number
  ops: Op[]
}

export type SyncResponse = {
  epoch: string
  /** The device now has everything up to this revision. */
  rev: number
  /**
   * True when the server is not the database this device knew (replaced, or restored
   * from an older backup). Nothing was applied; the device must send all it has, from zero.
   */
  reset: boolean
  /** Records changed since the request's `since`, including by the request's own writes. */
  records: SyncRecord[]
}
