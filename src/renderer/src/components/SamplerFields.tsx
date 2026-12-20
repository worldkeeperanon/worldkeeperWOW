import type { ApiPreset } from '@shared/types'
import {
  PRESET_VALUES,
  SAMPLER_PRESET_INFO,
  SAMPLER_PRESETS,
  SAMPLER_RANGES,
  effectiveSamplers,
  type SamplerPreset,
  type SamplerSettings
} from '@shared/samplers'

interface Props {
  value: SamplerSettings
  server: ApiPreset
  /** temperature is given when picking a ready-made preset (it sets the slider too). */
  onChange: (value: SamplerSettings, temperature?: number) => void
}

type Dial = Exclude<keyof SamplerSettings, 'preset'>

const DIALS: Array<{ key: Dial; label: string; step: number; hint: string; koboldOnly?: boolean }> = [
  { key: 'minP', label: 'Min-p', step: 0.01, hint: 'Drops unlikely words. 0.05 to 0.1 is good; 0 is off.', koboldOnly: true },
  { key: 'topP', label: 'Top-p', step: 0.01, hint: '1 is off (use min-p instead).' },
  { key: 'topK', label: 'Top-k', step: 1, hint: '0 is off.', koboldOnly: true },
  { key: 'repPen', label: 'Repetition penalty', step: 0.01, hint: '1 is off. 1.03 to 1.1 is gentle.', koboldOnly: true },
  { key: 'repPenRange', label: 'Penalty range (tokens)', step: 256, hint: 'How far back it looks.', koboldOnly: true },
  { key: 'dryMultiplier', label: 'DRY strength', step: 0.05, hint: 'Stops repeated phrases. 0.8 is usual; 0 is off.', koboldOnly: true }
]

/** Settings → AI replies → Reply style: ready-made sampler presets, or your own dials. */
export function SamplerFields({ value, server, onChange }: Props) {
  const shown = effectiveSamplers(value)
  const pick = (preset: SamplerPreset) => {
    if (preset === 'balanced' || preset === 'creative' || preset === 'focused') {
      const { temperature, ...dials } = PRESET_VALUES[preset]
      onChange({ preset, ...dials }, temperature)
    } else if (preset === 'custom') {
      // Custom starts from whatever is in use now, so nothing jumps.
      onChange({ preset, ...shown })
    } else onChange({ ...value, preset })
  }
  return (
    <div className="sampler-fields">
      <span className="field-label">Reply style (samplers)</span>
      <div className="sampler-presets" role="radiogroup" aria-label="Reply style">
        {SAMPLER_PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={value.preset === p}
            className={`sampler-preset${value.preset === p ? ' active' : ''}`}
            onClick={() => pick(p)}
            title={SAMPLER_PRESET_INFO[p].description}
          >
            {SAMPLER_PRESET_INFO[p].name}
            {p === 'balanced' && <span className="sampler-badge">Try this</span>}
          </button>
        ))}
      </div>
      <p className="hint">
        {SAMPLER_PRESET_INFO[value.preset].description}
        {value.preset !== 'server' && value.preset !== 'custom' && ' Picking it also sets the creativity slider, which you can still change.'}
        {server !== 'koboldcpp' && value.preset !== 'server' && ' This server type only takes top-p, so the other dials are left out.'}
      </p>
      {value.preset !== 'server' && (
        <div className="sampler-dials">
          {DIALS.map((d) => {
            const [min, max] = SAMPLER_RANGES[d.key]
            const off = d.koboldOnly && server !== 'koboldcpp'
            return (
              <label key={d.key} className={`field sampler-dial${off ? ' off' : ''}`} title={d.hint}>
                <span className="field-label">{d.label}</span>
                <input
                  className="input"
                  type="number"
                  min={min}
                  max={max}
                  step={d.step}
                  disabled={value.preset !== 'custom' || off}
                  value={shown[d.key]}
                  onChange={(e) => onChange({ ...value, [d.key]: Number(e.target.value) })}
                />
                <span className="hint">{d.hint}</span>
              </label>
            )
          })}
        </div>
      )}
    </div>
  )
}
