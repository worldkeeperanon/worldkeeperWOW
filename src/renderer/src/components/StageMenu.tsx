import { useState } from 'react'
import { Pin, PinOff, UserMinus, Users } from 'lucide-react'
import type { CharacterPortrait } from '@shared/types'
import type { CastMember, StageChoices } from '@shared/novelScene'
import { outfitsOf } from '@shared/outfits'

/**
 * The "Who's here" button in visual novel mode: set who stands on the stage by hand.
 *
 * The stage normally guesses from the story (who spoke or was named lately). When the
 * guess is wrong you can take someone off (they come back only when a later message
 * names them), or keep someone on stage even while nobody mentions them.
 * Your choices are saved per chat on this computer and never change the chat itself.
 */

const storageKey = (conversationId: string) => `worldkeeper.stage.${conversationId}`

export function loadStageChoices(conversationId: string): StageChoices {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(conversationId)) ?? 'null') as Partial<StageChoices> | null
    return {
      pinned: Array.isArray(raw?.pinned) ? raw.pinned.filter((x): x is string => typeof x === 'string') : [],
      hidden: raw?.hidden && typeof raw.hidden === 'object' ? (raw.hidden as Record<string, string>) : {},
      ...(raw?.outfits && typeof raw.outfits === 'object' ? { outfits: raw.outfits as Record<string, string> } : {})
    }
  } catch {
    return { pinned: [], hidden: {} }
  }
}

export function saveStageChoices(conversationId: string, choices: StageChoices): void {
  localStorage.setItem(storageKey(conversationId), JSON.stringify(choices))
}

interface StageMenuProps {
  /** Who is in the scene right now (also while the narrator talks). */
  scene: CastMember[]
  portraits: CharacterPortrait[]
  choices: StageChoices
  /** The message on screen: someone you take off stays off until after it. */
  messageId: string | null
  onChange: (choices: StageChoices) => void
}

export function StageMenu({ scene, portraits, choices, messageId, onChange }: StageMenuProps) {
  const [open, setOpen] = useState(false)
  const idOf = (key: string) => (key.startsWith('c:') ? key.slice(2) : null)
  const onStage = scene.filter((m) => idOf(m.key))
  const onStageIds = new Set(onStage.map((m) => idOf(m.key)!))
  const others = portraits.filter((p) => !onStageIds.has(p.characterId))
  const outfits = choices.outfits ?? {}
  const changed = choices.pinned.length > 0 || Object.keys(choices.hidden).length > 0 || Object.keys(outfits).length > 0
  const setOutfit = (id: string, outfit: string) => {
    const next = { ...outfits }
    if (outfit) next[id] = outfit
    else delete next[id]
    onChange({ ...choices, outfits: next })
  }

  const takeOff = (id: string) => {
    if (!messageId) return
    onChange({ ...choices, pinned: choices.pinned.filter((x) => x !== id), hidden: { ...choices.hidden, [id]: messageId } })
  }
  const pin = (id: string, on: boolean) => {
    const hidden = { ...choices.hidden }
    delete hidden[id]
    onChange({ ...choices, pinned: on ? [...choices.pinned.filter((x) => x !== id), id] : choices.pinned.filter((x) => x !== id), hidden })
  }

  return (
    <span className="vn-weather-pick">
      <button
        className={`icon-button tiny${changed ? ' active' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title="Who's here: choose who stands on the stage"
        aria-expanded={open}
      >
        <Users size={15} />
      </button>
      {open && (
        <div className="vn-weather-menu vn-stage-menu" role="menu" onMouseLeave={() => setOpen(false)}>
          <div className="vn-stage-heading">On stage</div>
          {onStage.length === 0 && <div className="vn-stage-empty">Nobody right now</div>}
          {onStage.map((m) => {
            const id = idOf(m.key)!
            const pinned = choices.pinned.includes(id)
            const who = portraits.find((p) => p.characterId === id)
            const looks = who ? outfitsOf(who) : []
            return (
              <div key={m.key} className="vn-stage-row">
                <span className="vn-stage-name">{m.name}</span>
                {looks.length >= 2 && (
                  <select
                    className="vn-stage-outfit"
                    value={outfits[id] ?? ''}
                    onChange={(e) => setOutfit(id, e.target.value)}
                    title={`Outfit: ${m.outfit ?? looks[0]}${outfits[id] ? ' (chosen by you)' : ' (from the story)'}`}
                    aria-label={`Outfit for ${m.name}`}
                  >
                    <option value="">Auto ({m.outfit ?? looks[0]})</option>
                    {looks.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  className={pinned ? 'active' : ''}
                  onClick={() => pin(id, !pinned)}
                  title={pinned ? 'Stop keeping them here: the story decides again' : 'Keep them on stage even when nobody mentions them'}
                >
                  {pinned ? <PinOff size={13} /> : <Pin size={13} />}
                </button>
                <button onClick={() => takeOff(id)} disabled={!messageId} title="Take them off the stage until a later message names them">
                  <UserMinus size={13} />
                </button>
              </div>
            )
          })}
          {others.length > 0 && (
            <>
              <div className="vn-stage-heading">Bring someone in</div>
              <select
                className="vn-stage-add"
                value=""
                onChange={(e) => {
                  if (e.target.value) pin(e.target.value, true)
                }}
              >
                <option value="">Choose a character…</option>
                {others.map((p) => (
                  <option key={p.characterId} value={p.characterId}>
                    {p.name}
                  </option>
                ))}
              </select>
            </>
          )}
          {changed && (
            <button className="vn-stage-reset" onClick={() => onChange({ pinned: [], hidden: {} })}>
              Let the story decide again
            </button>
          )}
        </div>
      )}
    </span>
  )
}
