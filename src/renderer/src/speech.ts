// Read aloud with the voices installed in Windows (Settings → Time & language →
// Speech adds more). Uses the browser's built-in speech, so nothing leaves the PC.

import { useEffect, useState } from 'react'

let voiceName = ''
let rate = 1
let speakingKey: string | null = null
const listeners = new Set<(key: string | null) => void>()

function setSpeaking(key: string | null) {
  speakingKey = key
  for (const l of listeners) l(key)
}

export function configureSpeech(options: { voice: string; rate: number }): void {
  voiceName = options.voice
  rate = options.rate
}

export function speechAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

/** The voices Windows offers (the list can arrive a moment after start-up). */
export function useVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => (speechAvailable() ? speechSynthesis.getVoices() : []))
  useEffect(() => {
    if (!speechAvailable()) return
    const load = () => setVoices(speechSynthesis.getVoices())
    load()
    speechSynthesis.addEventListener('voiceschanged', load)
    return () => speechSynthesis.removeEventListener('voiceschanged', load)
  }, [])
  return voices
}

/**
 * Reads the text. `key` names what is being read (a message id), so its button
 * can show a Stop state; speaking again with the same key stops instead.
 */
export function speak(text: string, key = 'selection'): void {
  if (!speechAvailable()) return
  if (speakingKey === key) {
    stopSpeaking()
    return
  }
  speechSynthesis.cancel()
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  if (lines.length === 0) return
  const voice = speechSynthesis.getVoices().find((v) => v.name === voiceName)
  setSpeaking(key)
  lines.forEach((line, i) => {
    // One utterance per line keeps long replies from being cut off, which
    // happens to very long utterances with some Windows voices.
    const u = new SpeechSynthesisUtterance(line)
    if (voice) u.voice = voice
    u.rate = rate
    if (i === lines.length - 1) {
      u.onend = () => speakingKey === key && setSpeaking(null)
      u.onerror = () => speakingKey === key && setSpeaking(null)
    }
    speechSynthesis.speak(u)
  })
}

export function stopSpeaking(): void {
  if (!speechAvailable()) return
  speechSynthesis.cancel()
  setSpeaking(null)
}

/** The key being read now, or null; re-renders when it changes. */
export function useSpeaking(): string | null {
  const [key, setKey] = useState(speakingKey)
  useEffect(() => {
    listeners.add(setKey)
    return () => {
      listeners.delete(setKey)
    }
  }, [])
  return key
}
