import { useEffect, useState } from 'react'
import { Layers } from 'lucide-react'
import { DEFAULT_LORA_STRENGTH, loraBaseName } from '@shared/lora'
import type { CharacterLora } from '@shared/types'

/**
 * The LoRA line in a pictures window. A LoRA teaches a local picture model one
 * character's look; once it's set here, every picture of this character made on
 * this PC (portraits, expression packs, CGs) uses it. NovelAI ignores it.
 */
export function LoraBox({
  name,
  lora,
  busy,
  onSave
}: {
  name: string
  lora: CharacterLora | null
  busy: boolean
  onSave: (lora: CharacterLora | null) => void
}) {
  const [open, setOpen] = useState(false)
  const [file, setFile] = useState(lora?.name ?? '')
  const [strength, setStrength] = useState(lora?.strength ?? DEFAULT_LORA_STRENGTH)
  const [trigger, setTrigger] = useState(lora?.trigger ?? '')
  useEffect(() => {
    setFile(lora?.name ?? '')
    setStrength(lora?.strength ?? DEFAULT_LORA_STRENGTH)
    setTrigger(lora?.trigger ?? '')
  }, [lora])

  const first = name.split(' ')[0]
  if (!open)
    return (
      <div className="gallery-lora">
        <Layers size={13} />
        <span className="small muted">
          LoRA:{' '}
          {lora ? (
            <b>
              {loraBaseName(lora.name)} ({lora.strength})
            </b>
          ) : (
            'none'
          )}
        </span>
        <button className="link-button small" disabled={busy} onClick={() => setOpen(true)}>
          {lora ? 'Change' : 'Add a LoRA'}
        </button>
      </div>
    )

  return (
    <div className="gallery-lora open">
      <p className="hint">
        A LoRA teaches your local picture model {first}'s look. Every picture of {first} made on this PC (portraits,
        expression packs, CGs) uses it. NovelAI ignores it.
      </p>
      <div className="field-grid">
        <label className="field">
          <span className="field-label">LoRA file</span>
          <input className="input" value={file} placeholder="e.g. mira_vale.safetensors" onChange={(e) => setFile(e.target.value)} />
          <span className="hint">The file's name in your picture program's loras folder.</span>
        </label>
        <label className="field">
          <span className="field-label">Strength: {strength}</span>
          <input type="range" min={0} max={1.5} step={0.05} value={strength} onChange={(e) => setStrength(Number(e.target.value))} />
          <span className="hint">0.6 to 1 usually works. Lower it if pictures look stiff or copied.</span>
        </label>
      </div>
      <label className="field">
        <span className="field-label">Trigger words</span>
        <input className="input" value={trigger} placeholder="e.g. mira_vale" onChange={(e) => setTrigger(e.target.value)} />
        <span className="hint">The words the LoRA was trained with. They're added to every prompt with it.</span>
      </label>
      <div className="row">
        <button
          className="button primary small"
          disabled={busy || !file.trim()}
          onClick={() => {
            onSave({ name: file.trim(), strength, trigger: trigger.trim() })
            setOpen(false)
          }}
        >
          Save LoRA
        </button>
        {lora && (
          <button
            className="button small"
            disabled={busy}
            onClick={() => {
              onSave(null)
              setOpen(false)
            }}
          >
            Remove
          </button>
        )}
        <button className="button small" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  )
}

