import { Volume2 } from 'lucide-react'
import type { AppSettings } from '@shared/types'
import { configureSpeech, speak, speechAvailable, useVoices } from '../speech'

type Iface = AppSettings['interface']

/** Settings → Typing and reading aloud. */
export function ReadingSettingsPanel(props: { value: Iface; onChange: (patch: Partial<Iface>) => void }) {
  const voices = useVoices()
  const v = props.value
  return (
    <section className="panel">
      <h2 className="panel-title">Typing and reading aloud</h2>
      <label className="checkbox">
        <input type="checkbox" checked={v.spellcheck} onChange={(e) => props.onChange({ spellcheck: e.target.checked })} />
        Check spelling as I type
      </label>
      <p className="hint">
        Misspelt words get a red underline. Right-click one for suggestions or to add it to the dictionary (handy for
        character names). Uses Windows' own spellchecker and its languages.
      </p>

      {speechAvailable() && (
        <>
          <div className="field-row">
            <label className="field">
              <span className="field-label">Voice</span>
              <select className="input" value={v.readAloudVoice} onChange={(e) => props.onChange({ readAloudVoice: e.target.value })}>
                <option value="">Windows default</option>
                {voices.map((voice) => (
                  <option key={voice.name} value={voice.name}>
                    {voice.name}
                    {voice.lang ? ` (${voice.lang})` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Speed: {v.readAloudRate.toFixed(2).replace(/0$/, '')}×</span>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={v.readAloudRate}
                onChange={(e) => props.onChange({ readAloudRate: Number(e.target.value) })}
              />
            </label>
          </div>
          <div className="row" style={{ margin: '0.2rem 0 0.6rem' }}>
            <button
              className="button small"
              onClick={() => {
                configureSpeech({ voice: v.readAloudVoice, rate: v.readAloudRate })
                speak('The tide turns, and somewhere below the harbour, a bell begins to ring.', 'settings-test')
              }}
            >
              <Volume2 size={14} /> Try this voice
            </button>
          </div>
          <label className="checkbox">
            <input type="checkbox" checked={v.readAloudAuto} onChange={(e) => props.onChange({ readAloudAuto: e.target.checked })} />
            In visual novel mode, read each page aloud as it appears
          </label>
          <p className="hint">
            The speaker button on a message (or in the visual novel text box) reads it aloud; click again or press Esc to
            stop. You can also select any text and right-click → Read aloud. With Auto on, pages wait for the voice to
            finish. More voices: Windows Settings → Time &amp; language → Speech.
          </p>
        </>
      )}
    </section>
  )
}
