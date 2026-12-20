import { createContext, useContext, useState, type CSSProperties, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { CharacterPortrait } from '@shared/types'
import { hasLabels, isNarratorLabel, parseNarration } from '@shared/narration'
import { matchCharacter } from '@shared/characterMatch'
import { withoutSpeech } from '@shared/expressions'
import { pictureFor } from '@shared/outfits'
import { monogramHue } from '../format'

/**
 * The open universe's characters who have a portrait. A chat provides this list, and
 * narrator replies use it to put each character's face beside their lines.
 */
import { QuickLookContext } from './QuickLook'
export const CharacterPortraitsContext = createContext<CharacterPortrait[]>([])

/**
 * What each character is wearing (character id -> outfit) at a message, or at the end
 * of the chat when no message is given. Provided by the chat; see shared/outfits.ts.
 */
export const WornOutfitsContext = createContext<(messageId?: string) => Map<string, string> | undefined>(() => undefined)

/**
 * Shows roleplay text with the usual conventions:
 *   *actions between asterisks* in italics, and "speech in quotes" highlighted.
 *
 * It builds React elements instead of HTML, so text from the AI can never inject
 * markup or scripts into the app.
 */
export function RoleplayText({ text }: { text: string }) {
  const parts: ReactNode[] = []
  // Match *action*, "speech" or “speech”.
  const pattern = /(\*[^*\n]+\*|"[^"\n]+"|“[^”\n]+”)/g
  let last = 0
  let key = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > last) parts.push(text.slice(last, index))
    const token = match[0]
    if (token.startsWith('*')) parts.push(<em key={key++}>{token.slice(1, -1)}</em>)
    else parts.push(<span key={key++} className="speech">{token}</span>)
    last = index + token.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}

/**
 * Shows a narrator reply as labelled blocks: (Narrator) in a neutral colour, and
 * each character's name in their own colour (the same name always gets the same
 * colour). Text without labels is shown as plain roleplay text.
 */
export function NarratedText({ text, messageId }: { text: string; messageId?: string }) {
  const portraits = useContext(CharacterPortraitsContext)
  const worn = useContext(WornOutfitsContext)(messageId)
  const quickLook = useContext(QuickLookContext)
  const [zoomed, setZoomed] = useState<{ url: string; name: string } | null>(null)
  const blocks = parseNarration(text)
  if (!hasLabels(blocks)) return <RoleplayText text={text} />
  return (
    <div className="narration">
      {blocks.map((block, i) => {
        const isNarrator = isNarratorLabel(block.speaker)
        // Which saved character this label means ("Mira" can mean "Mira Vale"), if any.
        const who = isNarrator ? null : matchCharacter(block.speaker, portraits)
        // Their expression picture for this block (the narrator's tag, or a guess from the action).
        // In the outfit they wear at this point of the story.
        const face = who
          ? pictureFor(
              who,
              worn?.get(who.characterId),
              block.expression,
              block.lines.map((l) => (l.kind === 'action' ? l.text : withoutSpeech(l.text))).join(' ')
            )
          : null
        const faceUrl = face?.url ?? who?.portraitUrl
        const faceName = who ? (face?.expression ? `${who.name} (${face.expression})` : who.name) : ''
        return (
          <div
            key={i}
            className={`narration-block${isNarrator ? ' narrator' : ' character'}${who ? ' has-portrait' : ''}`}
            style={isNarrator ? undefined : ({ '--hue': monogramHue(block.speaker!.toLowerCase()) } as CSSProperties)}
          >
            {who && (
              <button
                className="narration-portrait-button"
                onClick={() => setZoomed({ url: faceUrl!, name: faceName })}
                title={`${faceName}: click to enlarge`}
              >
                <img className="monogram portrait-img narration-portrait" src={faceUrl} alt={faceName} draggable={false} />
              </button>
            )}
            <div className="narration-content">
            {/* The message is already headed "Narrator", so a leading (Narrator) label is not repeated. */}
            {block.speaker && !(i === 0 && isNarrator) &&
              (quickLook && !isNarrator ? (
                <button
                  className="narration-speaker quicklook-name-button"
                  onClick={(e) => quickLook(block.speaker!, e.currentTarget.getBoundingClientRect())}
                  title={`Who is ${block.speaker}?`}
                >
                  {block.speaker}
                </button>
              ) : (
                <div className="narration-speaker">{block.speaker}</div>
              ))}
            {block.lines.map((line, j) =>
              line.kind === 'action' ? (
                <div key={j} className="narration-action">
                  {line.text}
                </div>
              ) : (
                <div key={j} className={line.text ? 'narration-line' : 'narration-gap'}>
                  <RoleplayText text={line.text} />
                </div>
              )
            )}
            </div>
          </div>
        )
      })}
      {zoomed && (
        <div className="lightbox" onMouseDown={() => setZoomed(null)}>
          <img src={zoomed.url} alt={zoomed.name} onMouseDown={(e) => e.stopPropagation()} />
          <div className="lightbox-bar" onMouseDown={(e) => e.stopPropagation()}>
            <span className="small portrait-zoom-name">{zoomed.name}</span>
            <button className="icon-button" onClick={() => setZoomed(null)} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
