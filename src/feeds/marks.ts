import { useMemo } from 'react'
import { isStamp, stampTime } from '../../shared/hlc.ts'
import type { SyncRecord } from '../../shared/records.ts'
import { getCollection, useCollection, writeMany } from '../sync/store.ts'
import type { Mark } from './articleSync.ts'

/** Read and saved marks. They are synced records, so they work offline like todos do. */

const COLLECTION = 'articleState'

function toMarks(records: SyncRecord[]): Map<number, Mark> {
  const marks = new Map<number, Mark>()
  for (const record of records) {
    const time = (stamp: unknown) => (isStamp(stamp) ? stampTime(stamp) : 0)
    marks.set(Number(record.id), {
      read: record.data.read === true,
      saved: record.data.saved === true,
      readAt: time(record.stamps.read),
      savedAt: time(record.stamps.saved),
    })
  }
  return marks
}

export function useMarks(): Map<number, Mark> {
  const records = useCollection(COLLECTION)
  return useMemo(() => toMarks(records), [records])
}

export const currentMarks = (): Map<number, Mark> => toMarks(getCollection(COLLECTION))

export function setRead(ids: number[], read: boolean): void {
  writeMany(ids.map((id) => ({ collection: COLLECTION, id: String(id), fields: { read } })))
}

export function setSaved(id: number, saved: boolean): void {
  writeMany([{ collection: COLLECTION, id: String(id), fields: { saved } }])
}
