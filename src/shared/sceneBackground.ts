// Picks the background behind visual novel mode.
//
// The story doesn't say "we are now at the Rusty Anchor" in a fixed format, so the
// background follows the places the story NAMES: going back from the page on screen,
// the first page that names a place with a background decides it. That background
// then stays until another place is named, the way a visual novel keeps its scene
// until it cuts to a new one.
//
// Names are compared ignoring capitals, accents, punctuation and a leading "the",
// and only as whole words ("Harbor" does not match inside "Harborview"). When one
// page names several places, the one named LAST wins: "She left the inn and walked
// to the docks" ends at the docks.
//
// A chat can also pin a background of your choice, or no background at all.

import type { BackgroundPin, ScenePlace } from './types'
import { backgroundTime, nightLike, type TimeOfDay } from './calendar'

/** Lower case, no accents, and every run of non-letters turned into one space. */
function words(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** The names a place is found by: its name, and its name without a leading "the". */
function namesOf(place: ScenePlace): string[] {
  const full = words(place.name)
  const short = full.replace(/^the /, '')
  return [...new Set([full, short])].filter((n) => n.length >= 3)
}

/** The place named last in a piece of text, or null. Longer names win a tie ("Old Harbor" over "Harbor"). */
export function lastPlaceNamed(text: string, places: ScenePlace[]): ScenePlace | null {
  const padded = ` ${words(text)} `
  let best: { place: ScenePlace; at: number; length: number } | null = null
  for (const place of places) {
    for (const name of namesOf(place)) {
      const found = padded.lastIndexOf(` ${name} `)
      if (found < 0) continue
      // Compare where each name ENDS, so "Old Harbor" and "Harbor" at the same spot pick the longer.
      const end = found + name.length
      if (!best || end > best.at || (end === best.at && name.length > best.length)) best = { place, at: end, length: name.length }
    }
  }
  return best?.place ?? null
}

export interface SceneBackground {
  /** The picture to show, or null for none. */
  url: string | null
  /** The place it shows, when known. */
  place: ScenePlace | null
  /** True when the chat's pinned choice decided it. */
  pinned: boolean
}

/**
 * The background for the page on screen.
 * @param texts every page's text up to and including the one on screen, oldest first
 */
export function sceneBackground(texts: string[], places: ScenePlace[], pin: BackgroundPin): SceneBackground {
  if (pin === 'none') return { url: null, place: null, pinned: true }
  if (pin) {
    for (const place of places) {
      const picked = place.backgrounds.find((b) => b.id === pin)
      if (picked) return { url: picked.url, place, pinned: true }
    }
    // The pinned background was deleted: fall back to picking automatically.
  }
  if (places.length === 0) return { url: null, place: null, pinned: false }
  for (let i = texts.length - 1; i >= 0; i--) {
    const place = lastPlaceNamed(texts[i], places)
    if (place) return { url: place.url, place, pinned: false }
  }
  return { url: null, place: null, pinned: false }
}

/**
 * Follows the story's time of day (from the chat's clock): when the place has a
 * background whose note names that time ("night", "at dusk"...), that one is shown
 * instead of the main one. Night and late night count as one. A background you
 * pinned is left alone. `matched` says the picture already shows the time, so no
 * colour needs to be laid over it.
 */
export function timedBackground(bg: SceneBackground, time: TimeOfDay | null): SceneBackground & { matched: boolean } {
  if (!time || !bg.place) return { ...bg, matched: false }
  const current = bg.place.backgrounds.find((b) => b.url === bg.url)
  const currentTime = current ? backgroundTime(current.label) : null
  if (bg.pinned) return { ...bg, matched: currentTime !== null && (currentTime === time || (nightLike(currentTime) && nightLike(time))) }
  const exact = bg.place.backgrounds.find((b) => backgroundTime(b.label) === time)
  const alike = nightLike(time) ? bg.place.backgrounds.find((b) => nightLike(backgroundTime(b.label) ?? 'morning')) : undefined
  const pick = exact ?? alike
  if (pick) return { ...bg, url: pick.url, matched: true }
  // Daytime, but the main picture is a night one: use any picture not marked as night.
  if (!nightLike(time) && currentTime && nightLike(currentTime)) {
    const day = bg.place.backgrounds.find((b) => !nightLike(backgroundTime(b.label) ?? 'morning'))
    if (day) return { ...bg, url: day.url, matched: false }
  }
  return { ...bg, matched: currentTime !== null && (currentTime === time || (nightLike(currentTime) && nightLike(time))) }
}
