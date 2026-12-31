import { useSyncExternalStore } from 'react'
import { fileUrl } from './item.ts'

/**
 * What is playing on the wall. One thing plays at a time: starting a track or a video stops the
 * other. Tracks all play through one audio element kept here, so a card is only a face for it;
 * a video plays in its own card, which shows the video only while it is the one playing.
 */

export type Playing = {
  id: string
  kind: 'audio' | 'video'
  paused: boolean
  /** Where a track is and how long it is, in seconds. Zero for a video, which shows its own. */
  time: number
  length: number
  /** True when the track could not be played on this device, or not without the server. */
  failed: boolean
} | null

let playing: Playing = null
let audio: HTMLAudioElement | null = null
const listeners = new Set<() => void>()

function set(next: Playing) {
  playing = next
  for (const listener of listeners) listener()
}

export function usePlaying(): Playing {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => playing,
  )
}

function player(): HTMLAudioElement {
  if (audio) return audio
  const element = new Audio()
  element.preload = 'none'
  const update = () => {
    if (playing?.kind !== 'audio') return
    set({ ...playing, paused: element.paused, time: element.currentTime, length: Number.isFinite(element.duration) ? element.duration : playing.length })
  }
  for (const name of ['timeupdate', 'durationchange', 'play', 'pause', 'seeked']) element.addEventListener(name, update)
  element.addEventListener('ended', () => {
    if (playing?.kind === 'audio') set(null)
  })
  element.addEventListener('error', () => {
    if (playing?.kind === 'audio') set({ ...playing, paused: true, failed: true })
  })
  audio = element
  return element
}

/** Plays a track, or pauses it if it is the one playing. `length` is what its tags said, shown until the player knows better. */
export function toggleTrack(id: string, file: string, length: number): void {
  const element = player()
  if (playing?.id === id && playing.kind === 'audio' && !playing.failed) {
    if (element.paused) void element.play().catch(() => {})
    else element.pause()
    return
  }
  element.src = fileUrl(file)
  set({ id, kind: 'audio', paused: false, time: 0, length, failed: false })
  void element.play().catch(() => {
    if (playing?.id === id) set({ ...playing, paused: true })
  })
}

/** Moves the playing track to a place between 0 (its start) and 1 (its end). */
export function seekTrack(fraction: number): void {
  if (playing?.kind !== 'audio' || !audio || !(playing.length > 0)) return
  audio.currentTime = Math.min(1, Math.max(0, fraction)) * playing.length
}

/** A video card says it is about to play: whatever else was playing stops. */
export function playVideo(id: string): void {
  audio?.pause()
  set({ id, kind: 'video', paused: false, time: 0, length: 0, failed: false })
}

export function stopPlaying(): void {
  if (audio) {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
  if (playing) set(null)
}
