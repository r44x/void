import { useMemo } from 'react'
import { byPosition, planMove, positionAtEnd } from './order.ts'
import { getCollection, newId, useCollection, write, writeMany, type Change } from './sync/store.ts'
import type { SyncRecord } from '../shared/records.ts'

/**
 * Hardware, a sub view of Lists: machines, each with rows that say which part is which model.
 * A machine's name carries whatever else is to be said of it (where it stands, since when).
 */
export type Machine = { id: string; name: string; note: string; position: string }
/** One row of a machine. Either side may be empty, never both. */
export type Part = { id: string; machineId: string; label: string; model: string; position: string }
export type Row = { label: string; model: string }

export const MAX_MACHINE_NAME = 120
export const MAX_LABEL = 80

// As with lists, a record can arrive half-formed, and is then skipped rather than shown broken.

function toMachines(records: SyncRecord[]): Machine[] {
  const machines: Machine[] = []
  for (const { id, data } of records) {
    if (typeof data.name === 'string' && typeof data.position === 'string') {
      machines.push({ id, name: data.name, note: typeof data.note === 'string' ? data.note : '', position: data.position })
    }
  }
  return machines.sort(byPosition)
}

function toParts(records: SyncRecord[]): Part[] {
  const parts: Part[] = []
  for (const { id, data } of records) {
    if (typeof data.hardwareId === 'string' && typeof data.position === 'string') {
      const label = typeof data.label === 'string' ? data.label : ''
      const model = typeof data.model === 'string' ? data.model : ''
      if (label || model) parts.push({ id, machineId: data.hardwareId, label, model, position: data.position })
    }
  }
  return parts.sort(byPosition)
}

const currentMachines = () => toMachines(getCollection('hardware'))
const currentParts = (machineId: string) => toParts(getCollection('hardwareParts')).filter((part) => part.machineId === machineId)

/** All machines, in the user's order. */
export function useMachines(): Machine[] {
  const records = useCollection('hardware')
  return useMemo(() => toMachines(records), [records])
}

/** Every machine's rows, in order, keyed by machine id. */
export function usePartsByMachine(): Map<string, Part[]> {
  const records = useCollection('hardwareParts')
  return useMemo(() => {
    const byMachine = new Map<string, Part[]>()
    for (const part of toParts(records)) {
      const parts = byMachine.get(part.machineId)
      if (parts) parts.push(part)
      else byMachine.set(part.machineId, [part])
    }
    return byMachine
  }, [records])
}

/** The labels in use, the most used first: what to offer while a new one is typed. */
export function knownLabels(partsByMachine: Map<string, Part[]>): string[] {
  const counts = new Map<string, number>()
  for (const parts of partsByMachine.values()) {
    for (const { label } of parts) if (label) counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([label]) => label)
}

function rowChanges(machineId: string, rows: Row[], after: { id: string; position: string }[]): Change[] {
  return rows.map(({ label, model }) => {
    const id = newId()
    const position = positionAtEnd(after)
    after.push({ id, position })
    return { collection: 'hardwareParts', id, fields: { hardwareId: machineId, label, model, position } }
  })
}

/** A new machine at the end of the list, with rows if it comes with some. Gives back its id. */
export function createMachine(name: string, rows: Row[] = []): string {
  const id = newId()
  writeMany([{ collection: 'hardware', id, fields: { name, position: positionAtEnd(currentMachines()) } }, ...rowChanges(id, rows, [])])
  return id
}

export function renameMachine(id: string, name: string): void {
  write('hardware', id, { fields: { name } })
}

/** An empty note takes the note away. */
export function setMachineNote(id: string, note: string): void {
  write('hardware', id, { fields: { note } })
}

export function deleteMachine(id: string): void {
  writeMany([...currentParts(id).map((part): Change => ({ collection: 'hardwareParts', id: part.id, deleted: true })), { collection: 'hardware', id, deleted: true }])
}

export function moveMachine(id: string, toIndex: number): void {
  for (const change of planMove(currentMachines(), id, toIndex)) write('hardware', change.id, { fields: { position: change.position } })
}

/** Adds rows at the end of a machine, in the order given. Gives back their ids. */
export function addParts(machineId: string, rows: Row[]): string[] {
  const changes = rowChanges(machineId, rows, currentParts(machineId).map(({ id, position }) => ({ id, position })))
  writeMany(changes)
  return changes.map((change) => change.id)
}

export function setPart(id: string, row: Row): void {
  write('hardwareParts', id, { fields: { label: row.label, model: row.model } })
}

export function deletePart(id: string): void {
  write('hardwareParts', id, { deleted: true })
}

export function movePart(machineId: string, id: string, toIndex: number): void {
  for (const change of planMove(currentParts(machineId), id, toIndex)) write('hardwareParts', change.id, { fields: { position: change.position } })
}
