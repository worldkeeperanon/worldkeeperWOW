import { useEffect, useState } from 'react'
import type { PersonaChoice, PersonaRef } from '@shared/types'
import { PERSONA_MAX, USER_NAME_MAX } from '@shared/validation'
import { api, call } from '../api'
import { Portrait } from './Portrait'

/** Who you play: a persona, or a name just for this chat. Used by New story and "You in this chat". */
export interface PlayerForm {
  persona: PersonaRef | null
  userName: string
  userPersona: string
}

const JUST_HERE = ''
const keyOf = (ref: PersonaRef | null): string =>
  ref?.worldId ? `w:${ref.worldId}` : ref?.libraryId ? `l:${ref.libraryId}` : ref?.characterId ? `c:${ref.characterId}` : JUST_HERE
const choiceKey = (c: PersonaChoice): string =>
  c.worldId ? `w:${c.worldId}` : c.characterId ? `c:${c.characterId}` : `l:${c.libraryId}`
const refOf = (c: PersonaChoice): PersonaRef =>
  c.worldId ? { worldId: c.worldId } : c.characterId ? { characterId: c.characterId } : { libraryId: c.libraryId! }

/**
 * The persona dropdown plus the name and description boxes. Picking a persona fills
 * the boxes with its details in this universe. Changing them then changes that
 * persona's copy in THIS universe only, never your library persona.
 */
export function PersonaFields({
  value,
  onChange,
  showDescription = true,
  autoFocus
}: {
  value: PlayerForm
  onChange: (next: PlayerForm) => void
  showDescription?: boolean
  autoFocus?: boolean
}) {
  const [choices, setChoices] = useState<PersonaChoice[] | null>(null)
  // Characters who already live in this universe and could be played instead.
  const [characters, setCharacters] = useState<PersonaChoice[]>([])

  useEffect(() => {
    void call(api.listPersonaChoices())
      .then(setChoices)
      .catch(() => setChoices([]))
    void call(api.listCharacterChoices())
      .then(setCharacters)
      .catch(() => setCharacters([]))
  }, [])

  const selectedKey = keyOf(value.persona)
  const everyone = [...(choices ?? []), ...characters]
  const selected = everyone.find((c) => choiceKey(c) === selectedKey) ?? null

  const pick = (key: string) => {
    if (key === JUST_HERE) {
      onChange({ persona: null, userName: value.persona ? '' : value.userName, userPersona: value.persona ? '' : value.userPersona })
      return
    }
    const c = everyone.find((x) => choiceKey(x) === key)
    if (!c) return
    onChange({
      persona: refOf(c),
      userName: c.name,
      userPersona: c.description
    })
  }

  const edited = selected && (selected.name !== value.userName.trim() || selected.description !== value.userPersona.trim())

  return (
    <div className="persona-fields">
      <label className="field">
        <span className="field-label">Play as</span>
        <span className="persona-pick">
          {selected && (
            <Portrait
              url={selected.portraitUrl}
              name={selected.name}
              seed={selected.libraryId ?? selected.worldId ?? selected.characterId ?? ''}
              className="persona-pick-portrait"
            />
          )}
          <select className="input" value={selectedKey} onChange={(e) => pick(e.target.value)} autoFocus={autoFocus}>
            <option value={JUST_HERE}>Someone just for this story…</option>
            {choices && choices.length > 0 && (
              <optgroup label="Your personas">
                {choices.map((c) => (
                  <option key={choiceKey(c)} value={choiceKey(c)}>
                    {c.name}
                    {c.linksTo ? ' (already in this world)' : c.worldId ? '' : ' (new in this universe)'}
                    {c.removed ? ' (removed from World memory)' : ''}
                  </option>
                ))}
              </optgroup>
            )}
            {characters.length > 0 && (
              <optgroup label="Characters in this world">
                {characters.map((c) => (
                  <option key={choiceKey(c)} value={choiceKey(c)}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </span>
        {choices && choices.length === 0 && characters.length === 0 && (
          <span className="hint">Tip: make personas on the Personas page to reuse them in every universe.</span>
        )}
      </label>
      <label className="field">
        <span className="field-label">{value.persona ? 'Name' : "Your character's name"}</span>
        <input
          className="input"
          maxLength={USER_NAME_MAX}
          value={value.userName}
          onChange={(e) => onChange({ ...value, userName: e.target.value })}
          placeholder="e.g. Ayame"
        />
      </label>
      {showDescription && (
        <label className="field">
          <span className="field-label">About your character (optional)</span>
          <textarea
            className="input textarea"
            rows={3}
            maxLength={PERSONA_MAX}
            value={value.userPersona}
            onChange={(e) => onChange({ ...value, userPersona: e.target.value })}
            placeholder="Looks, background, what the world knows about you. The narrator uses this but never speaks for you."
          />
        </label>
      )}
      {selected?.characterId && (
        <p className="hint">
          You'll play {selected.name} from now on, in every story in this universe that picks them. They keep their pictures,
          memories and relationships, and the narrator stops speaking for them.
        </p>
      )}
      {selected?.linksTo && (
        <p className="hint">
          {selected.linksTo} already lives in this universe. You'll play them from now on: they keep their pictures,
          memories and relationships, and the narrator stops speaking for them. Your library persona is not changed.
        </p>
      )}
      {selected && !selected.worldId && !selected.linksTo && !selected.characterId && (
        <p className="hint">
          {selected.name} will be copied into this universe. Changes made here stay in this universe; your library persona
          is not changed.
        </p>
      )}
      {selected?.worldId && edited && (
        <p className="hint">
          Saving changes {selected.name} in this universe, for every story here that uses them. Your library persona is not
          changed, and the old version is kept in the history.
        </p>
      )}
    </div>
  )
}
