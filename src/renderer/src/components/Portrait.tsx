import { useState, type CSSProperties } from 'react'
import { monogramHue } from '../format'

/**
 * A character's portrait, or their coloured initial when they have none.
 * Used on persona cards, in chats, in pickers and in the chat header.
 */
export function Portrait({
  url,
  name,
  seed,
  className = ''
}: {
  url: string | null | undefined
  name: string
  /** Picks the initial's colour. */
  seed: string
  className?: string
}) {
  // If a picture file has gone missing, fall back to the initial instead of a broken image.
  const [failed, setFailed] = useState<string | null>(null)
  if (url && failed !== url)
    return <img className={`monogram portrait-img ${className}`} src={url} alt={name} draggable={false} onError={() => setFailed(url)} />
  return (
    <div className={`monogram ${className}`} style={{ '--hue': monogramHue(seed) } as CSSProperties}>
      {name.charAt(0).toUpperCase()}
    </div>
  )
}
