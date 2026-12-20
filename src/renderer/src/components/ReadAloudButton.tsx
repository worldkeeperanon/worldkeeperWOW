import { Volume2, VolumeX } from 'lucide-react'
import { speak, speechAvailable, useSpeaking } from '../speech'

/** Reads a message or page aloud; click again (or Esc) to stop. */
export function ReadAloudButton(props: { speechKey: string; text: () => string; size?: number }) {
  const speaking = useSpeaking() === props.speechKey
  if (!speechAvailable()) return null
  const Icon = speaking ? VolumeX : Volume2
  return (
    <button
      className={`icon-button tiny${speaking ? ' active' : ''}`}
      onClick={(e) => {
        e.stopPropagation()
        speak(props.text(), props.speechKey)
      }}
      title={speaking ? 'Stop reading (Esc)' : 'Read aloud'}
      aria-pressed={speaking}
    >
      <Icon size={props.size ?? 13} />
    </button>
  )
}
