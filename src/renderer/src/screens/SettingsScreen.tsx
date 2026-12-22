import { useEffect, useState } from 'react'
import { FolderOpen, PlugZap } from 'lucide-react'
import type { ApiPreset, AppInfo, AppSettings, ConnectionTestResult, ReplyAlert, ThemeName } from '@shared/types'
import { api, call } from '../api'
import type { Notify } from '../components/Toasts'
import { THEMES } from '../theme'
import { MemorySearchSettings } from '../components/MemorySearchSettings'
import { UpdatesPanel } from '../components/UpdatesPanel'
import { BackupsPanel } from '../components/BackupsPanel'
import { SamplerFields } from '../components/SamplerFields'
import { NovelAiSettingsPanel } from '../components/NovelAiSettingsPanel'
import { ReadingSettingsPanel } from '../components/ReadingSettingsPanel'
import { AI_SERVER_ORDER, AI_SERVERS, aiServer } from '@shared/aiServers'


interface SettingsProps {
  onSaved: (settings: AppSettings) => void
  notify: Notify
}

export function SettingsScreen({ onSaved, notify }: SettingsProps) {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [stored, setStored] = useState<AppSettings | null>(null) // as last saved, to tell when something changed
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [apiKey, setApiKey] = useState('') // only sent when the user types a new one
  const [novelaiToken, setNovelaiToken] = useState('') // the same for the NovelAI token
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null)

  useEffect(() => {
    void call(api.getSettings()).then((s) => {
      setSettings(s)
      setStored(s)
    })
    void call(api.appInfo()).then(setInfo)
  }, [])

  if (!settings) return <div className="screen" />

  const update = (patch: (s: AppSettings) => AppSettings) => setSettings((s) => (s ? patch(s) : s))
  // For the few things that save themselves right away: updates the form and the saved copy together,
  // so other edits that are still waiting for Save changes are kept.
  const updateSaved = (patch: (s: AppSettings) => AppSettings) => {
    update(patch)
    setStored((s) => (s ? patch(s) : s))
  }
  const changed = apiKey !== '' || novelaiToken.trim() !== '' || JSON.stringify(settings) !== JSON.stringify(stored)

  const save = async () => {
    try {
      const saved = await call(
        api.saveSettings({
          ai: {
            preset: settings.ai.preset,
            baseUrl: settings.ai.baseUrl.trim(),
            model: settings.ai.model.trim(),
            temperature: settings.ai.temperature,
            maxTokens: settings.ai.maxTokens,
            contextTokens: settings.ai.contextTokens,
            helperTokens: settings.ai.helperTokens,
            sampler: settings.ai.sampler,
            guardUserLines: settings.ai.guardUserLines,
            trimUnfinished: settings.ai.trimUnfinished,
            ...(apiKey ? { apiKey } : {})
          },
          memory: settings.memory,
          context: settings.context,
          interface: settings.interface,
          novelai: {
            provider: settings.novelai.provider,
            localUrl: settings.novelai.localUrl,
            localModel: settings.novelai.localModel,
            localSampler: settings.novelai.localSampler,
            comfyUrl: settings.novelai.comfyUrl,
            comfyModel: settings.novelai.comfyModel,
            comfySampler: settings.novelai.comfySampler,
            comfyScheduler: settings.novelai.comfyScheduler,
            model: settings.novelai.model,
            width: settings.novelai.width,
            height: settings.novelai.height,
            steps: settings.novelai.steps,
            scale: settings.novelai.scale,
            sampler: settings.novelai.sampler,
            styleTags: settings.novelai.styleTags,
            qualityTags: settings.novelai.qualityTags,
            negativePrompt: settings.novelai.negativePrompt,
            ...(novelaiToken.trim() ? { token: novelaiToken.trim() } : {})
          }
        })
      )
      setSettings(saved)
      setStored(saved)
      setApiKey('')
      setNovelaiToken('')
      onSaved(saved)
      notify('Settings saved.')
    } catch (error) {
      notify((error as Error).message, 'error')
    }
  }

  // Picking a theme takes effect and is saved straight away, so you can click through them to compare.
  const chooseTheme = async (theme: ThemeName) => {
    update((s) => ({ ...s, interface: { ...s.interface, theme } }))
    try {
      const saved = await call(api.saveSettings({ interface: { theme } }))
      updateSaved((s) => ({ ...s, interface: { ...s.interface, theme } }))
      onSaved(saved)
    } catch (error) {
      notify((error as Error).message, 'error')
    }
  }

  const removeKey = async () => {
    const saved = await call(api.saveSettings({ ai: { apiKey: null } }))
    updateSaved((s) => ({ ...s, ai: { ...s.ai, hasApiKey: saved.ai.hasApiKey } }))
    notify('API key removed.')
  }

  const test = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      setTestResult(await call(api.testConnection(settings.ai.baseUrl.trim(), apiKey || undefined)))
    } catch (error) {
      setTestResult({ ok: false, message: (error as Error).message })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="screen narrow">
      <header className="screen-header">
        <div>
          <h1>Settings</h1>
          <p className="muted">App-wide preferences. Universe data is never stored here.</p>
        </div>
      </header>

      <section className="panel">
        <h2 className="panel-title">AI connection</h2>
        <p className="muted small">
          Works with KoboldCpp, Ollama, LM Studio, text-generation-webui, OpenRouter, or any other server that speaks the OpenAI chat API.
        </p>
        <label className="field">
          <span className="field-label">Server type</span>
          <select
            className="input"
            value={settings.ai.preset}
            onChange={(e) => {
              const preset = e.target.value as ApiPreset
              update((s) => ({ ...s, ai: { ...s.ai, preset, baseUrl: AI_SERVERS[preset].url } }))
            }}
          >
            {AI_SERVER_ORDER.map((p) => (
              <option key={p} value={p}>
                {AI_SERVERS[p].label}
              </option>
            ))}
          </select>
          {aiServer(settings.ai.preset).note && <span className="hint">{aiServer(settings.ai.preset).note}</span>}
        </label>
        <label className="field">
          <span className="field-label">Base URL</span>
          <input
            className="input mono"
            value={settings.ai.baseUrl}
            onChange={(e) => update((s) => ({ ...s, ai: { ...s.ai, baseUrl: e.target.value } }))}
          />
        </label>
        <label className="field">
          <span className="field-label">Model</span>
          <input
            className="input"
            value={settings.ai.model}
            placeholder={aiServer(settings.ai.preset).modelHint}
            onChange={(e) => update((s) => ({ ...s, ai: { ...s.ai, model: e.target.value } }))}
          />
        </label>
        <label className="field">
          <span className="field-label">API key</span>
          <div className="row">
            <input
              className="input"
              type="password"
              value={apiKey}
              placeholder={settings.ai.hasApiKey ? '•••••••• (saved, type to replace)' : aiServer(settings.ai.preset).keyHint}
              onChange={(e) => setApiKey(e.target.value)}
            />
            {settings.ai.hasApiKey && (
              <button className="button" onClick={removeKey}>
                Remove
              </button>
            )}
          </div>
          <span className="hint">Stored encrypted with your system's own protection, never in plain text.</span>
        </label>
        <div className="row">
          <button className="button" onClick={test} disabled={testing}>
            <PlugZap size={15} /> {testing ? 'Testing…' : 'Test connection'}
          </button>
          {testResult && (
            <span className={testResult.ok ? 'ok-text' : 'danger-text'}>{testResult.message}</span>
          )}
        </div>
        {testResult?.models && testResult.models.length > 0 && (
          <div className="model-list">
            {testResult.models.slice(0, 20).map((m) => (
              <button
                key={m}
                className="pill clickable"
                onClick={() => update((s) => ({ ...s, ai: { ...s.ai, model: m } }))}
                title="Use this model"
              >
                {m}
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <h2 className="panel-title">AI replies</h2>
        <p className="muted small">
          A token is roughly three quarters of a word. Set the context size to match your model (in KoboldCpp, the
          context size you chose when loading it).
        </p>
        <label className="field">
          <span className="field-label">Creativity (temperature): {settings.ai.temperature.toFixed(2)}</span>
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={settings.ai.temperature}
            onChange={(e) => update((s) => ({ ...s, ai: { ...s.ai, temperature: Number(e.target.value) } }))}
          />
          <span className="hint">Lower is more predictable, higher is more surprising. 0.7 to 1.0 suits most roleplay.</span>
        </label>
        <SamplerFields
          value={settings.ai.sampler}
          server={settings.ai.preset}
          onChange={(sampler, temperature) =>
            update((s) => ({ ...s, ai: { ...s.ai, sampler, ...(temperature !== undefined ? { temperature } : {}) } }))
          }
        />
        <label className="checkbox">
          <input
            type="checkbox"
            checked={settings.ai.guardUserLines}
            onChange={(e) => update((s) => ({ ...s, ai: { ...s.ai, guardUserLines: e.target.checked } }))}
          />
          Stop the narrator from writing my character's lines
        </label>
        <p className="hint">
          If the AI starts a block for your character, like (Alex), the reply ends right there and that part is left
          out. Your own messages and Impersonate are not affected.
        </p>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={settings.ai.trimUnfinished}
            onChange={(e) => update((s) => ({ ...s, ai: { ...s.ai, trimUnfinished: e.target.checked } }))}
          />
          Cut off an unfinished sentence when a reply runs out of room
        </label>
        <p className="hint">Off: the reply keeps its last words, and Continue (Alt+C) can finish the sentence.</p>
        <div className="field-row">
          <label className="field">
            <span className="field-label">Max reply length (tokens)</span>
            <input
              className="input"
              type="number"
              min={16}
              max={8192}
              value={settings.ai.maxTokens}
              onChange={(e) => update((s) => ({ ...s, ai: { ...s.ai, maxTokens: Number(e.target.value) } }))}
            />
          </label>
          <label className="field">
            <span className="field-label">Context size (tokens)</span>
            <input
              className="input"
              type="number"
              min={512}
              step={512}
              value={settings.ai.contextTokens}
              onChange={(e) => update((s) => ({ ...s, ai: { ...s.ai, contextTokens: Number(e.target.value) } }))}
            />
          </label>
        </div>
        <label className="field">
          <span className="field-label">AI helper length (tokens)</span>
          <input
            className="input"
            type="number"
            min={256}
            max={16384}
            step={256}
            value={settings.ai.helperTokens}
            onChange={(e) => update((s) => ({ ...s, ai: { ...s.ai, helperTokens: Number(e.target.value) } }))}
          />
          <span className="hint">
            The longest answer for the AI's helper jobs: Ask the AI (CGs), Write tags with AI, Fill in with AI, Find memories
            and Story so far. If your model or chat template thinks before answering, that thinking counts too, so give it room
            (2048 to 4096 suits a thinking model). Never more than part of the context size is used.
          </span>
        </label>
        <p className="hint">
          When a chat grows longer than the context size, older messages are summed up (see Context refresh below) and
          left out of what the AI reads. They stay saved and on screen.
        </p>
      </section>

      <section className="panel">
        <h2 className="panel-title">Context refresh</h2>
        <p className="muted small">
          When a chat gets close to the context size, Worldkeeper refreshes what the AI reads: it looks for memories,
          sums up the older messages in a <strong>Story so far</strong> summary, and from then on sends the
          instructions, memories, that summary and your newest messages. Your chat is never changed or shortened. You
          can also press <strong>Refresh context</strong> in a chat at any time.
        </p>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={settings.context.autoRollover}
            onChange={(e) => update((s) => ({ ...s, context: { ...s.context, autoRollover: e.target.checked } }))}
          />
          Refresh automatically when the context gets full
        </label>
        <div className="field-row context-fields">
          <label className="field">
            <span className="field-label">Refresh at (% full)</span>
            <input
              className="input"
              type="number"
              min={40}
              max={95}
              step={5}
              disabled={!settings.context.autoRollover}
              value={settings.context.thresholdPercent}
              onChange={(e) =>
                update((s) => ({ ...s, context: { ...s.context, thresholdPercent: Number(e.target.value) } }))
              }
            />
          </label>
          <label className="field">
            <span className="field-label">Safety margin (tokens)</span>
            <input
              className="input"
              type="number"
              min={0}
              max={8192}
              step={64}
              value={settings.context.safetyMarginTokens}
              onChange={(e) =>
                update((s) => ({ ...s, context: { ...s.context, safetyMarginTokens: Number(e.target.value) } }))
              }
            />
          </label>
          <label className="field">
            <span className="field-label">Recent messages to keep</span>
            <input
              className="input"
              type="number"
              min={2}
              max={100}
              value={settings.context.keepRecentMessages}
              onChange={(e) =>
                update((s) => ({ ...s, context: { ...s.context, keepRecentMessages: Number(e.target.value) } }))
              }
            />
          </label>
        </div>
        <p className="hint">
          Starting at 70 to 80% gives a slow model time to finish the refresh while you read and type. The safety margin
          is extra room left free, because token counts are estimates. Recent messages are always sent word for word.
        </p>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={settings.context.extractBeforeRollover}
            onChange={(e) =>
              update((s) => ({ ...s, context: { ...s.context, extractBeforeRollover: e.target.checked } }))
            }
          />
          Look for memories before each refresh
        </label>
        <p className="hint">
          New suggestions wait in Memory review. The refresh does not wait for you to approve them; until you do, the
          summary is what keeps those events in the story.
        </p>
      </section>

      <section className="panel">
        <h2 className="panel-title">Memory</h2>
        <p className="muted small">
          The AI can read your chats and suggest facts for the world: characters, places, events and more. Suggestions
          wait in Memory review until you approve them. You can always use the Find memories button in a chat.
        </p>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={settings.memory.autoScan}
            onChange={(e) => update((s) => ({ ...s, memory: { ...s.memory, autoScan: e.target.checked } }))}
          />
          Also look for memories automatically
        </label>
        <label className="field memory-every">
          <span className="field-label">After every … new messages</span>
          <input
            className="input"
            type="number"
            min={2}
            max={200}
            disabled={!settings.memory.autoScan}
            value={settings.memory.autoScanEvery}
            onChange={(e) => update((s) => ({ ...s, memory: { ...s.memory, autoScanEvery: Number(e.target.value) } }))}
          />
          <span className="hint">
            A scan is a second job for your AI, so with KoboldCpp the next reply may wait for it to finish. 10 to 20 works
            well.
          </span>
        </label>
      </section>

      <MemorySearchSettings settings={settings} onChange={(memory) => update((s) => ({ ...s, memory }))} />

      <section className="panel">
        <h2 className="panel-title">Interface</h2>
        <span className="field-label">Theme</span>
        <div className="theme-picker" role="radiogroup" aria-label="Theme">
          {THEMES.map((theme) => (
            <button
              key={theme.id}
              type="button"
              role="radio"
              aria-checked={settings.interface.theme === theme.id}
              className={`theme-option${settings.interface.theme === theme.id ? ' active' : ''}`}
              onClick={() => void chooseTheme(theme.id)}
            >
              <span className={`theme-swatch swatch-${theme.id}`} aria-hidden="true">
                <i />
                <b />
                <b />
                <b />
              </span>
              <span className="theme-option-name">{theme.name}</span>
              <span className="theme-option-sub">{theme.description}</span>
            </button>
          ))}
        </div>
        <label className="field">
          <span className="field-label">Text size: {settings.interface.fontSize}px</span>
          <input
            type="range"
            min={12}
            max={20}
            value={settings.interface.fontSize}
            onChange={(e) =>
              update((s) => ({ ...s, interface: { ...s.interface, fontSize: Number(e.target.value) } }))
            }
          />
        </label>
        <span className="field-label">Visual novel mode</span>
        <label className="field">
          <span className="field-label">Text size in the text box: {settings.interface.novelTextSize}%</span>
          <input
            type="range"
            min={80}
            max={200}
            step={5}
            value={settings.interface.novelTextSize}
            onChange={(e) =>
              update((s) => ({ ...s, interface: { ...s.interface, novelTextSize: Number(e.target.value) } }))
            }
          />
        </label>
        <label className="field">
          <span className="field-label">Text box width: {settings.interface.novelBoxWidth}% of the chat area</span>
          <input
            type="range"
            min={40}
            max={100}
            step={5}
            value={settings.interface.novelBoxWidth}
            onChange={(e) =>
              update((s) => ({ ...s, interface: { ...s.interface, novelBoxWidth: Number(e.target.value) } }))
            }
          />
        </label>
        <p className="hint">
          The box grows taller with the text, so longer lines still fit. On a big screen try 150% and 75%.
        </p>
        <div className="field-row">
          <label className="field">
            <span className="field-label">Text speed: {settings.interface.novelTextSpeed === 10 ? 'instant' : settings.interface.novelTextSpeed}</span>
            <input
              type="range"
              min={1}
              max={10}
              value={settings.interface.novelTextSpeed}
              onChange={(e) => update((s) => ({ ...s, interface: { ...s.interface, novelTextSpeed: Number(e.target.value) } }))}
            />
          </label>
          <label className="field">
            <span className="field-label">Auto speed: {settings.interface.novelAutoSpeed}</span>
            <input
              type="range"
              min={1}
              max={10}
              value={settings.interface.novelAutoSpeed}
              onChange={(e) => update((s) => ({ ...s, interface: { ...s.interface, novelAutoSpeed: Number(e.target.value) } }))}
            />
          </label>
        </div>
        <p className="hint">
          Auto (the ▶ button or A) turns the pages by itself, waiting longer on longer pages, and stops at the newest one.
          Hold Ctrl to skip quickly through pages.
        </p>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={settings.interface.novelWeather}
            onChange={(e) => update((s) => ({ ...s, interface: { ...s.interface, novelWeather: e.target.checked } }))}
          />
          Weather effects: rain, snow, petals, embers and fog follow the story. The cloud button in the text box pins one for a chat.
        </label>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={settings.interface.reopenLastUniverse}
            onChange={(e) =>
              update((s) => ({ ...s, interface: { ...s.interface, reopenLastUniverse: e.target.checked } }))
            }
          />
          Reopen the last universe when Worldkeeper starts
        </label>
        <label className="field">
          <span className="field-label">When a reply finishes while you are in another window</span>
          <select
            className="input"
            value={settings.interface.replyAlert}
            onChange={(e) =>
              update((s) => ({ ...s, interface: { ...s.interface, replyAlert: e.target.value as ReplyAlert } }))
            }
          >
            <option value="flash">Blink Worldkeeper on the taskbar</option>
            <option value="notification">Blink and show a quiet Windows notification</option>
            <option value="off">Do nothing</option>
          </select>
        </label>
        <p className="hint">
          Ctrl + and Ctrl − zoom the whole app (Ctrl 0 goes back to 100%). Worldkeeper remembers the zoom and where its
          window was. A message you haven't sent yet stays in its chat until you send it.
        </p>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={settings.interface.expressionTags}
            onChange={(e) =>
              update((s) => ({ ...s, interface: { ...s.interface, expressionTags: e.target.checked } }))
            }
          />
          Ask the narrator to tag expressions
        </label>
        <p className="hint">
          For characters with expression pictures, the narrator writes a small tag like (Mira) [angry] that picks the
          picture. The tag is hidden in the chat. Turn this off if it confuses your model: expressions are then guessed
          from the words.
        </p>
      </section>

      <ReadingSettingsPanel
        value={settings.interface}
        onChange={(patch) => update((s) => ({ ...s, interface: { ...s.interface, ...patch } }))}
      />

      <NovelAiSettingsPanel
        value={settings.novelai}
        token={novelaiToken}
        onToken={setNovelaiToken}
        onChange={(novelai) => update((s) => ({ ...s, novelai }))}
        onRemoveToken={async () => {
          try {
            const saved = await call(api.saveSettings({ novelai: { token: null } }))
            updateSaved((s) => ({ ...s, novelai: { ...s.novelai, hasToken: saved.novelai.hasToken } }))
            setNovelaiToken('')
            notify('NovelAI token removed.')
          } catch (error) {
            notify((error as Error).message, 'error')
          }
        }}
      />

      <BackupsPanel notify={notify} />

      <UpdatesPanel notify={notify} />

      <section className="panel">
        <h2 className="panel-title">Data</h2>
        <dl className="details">
          <dt>Universes folder</dt>
          <dd className="mono">{info?.universesFolder}</dd>
          <dt>Version</dt>
          <dd>{info?.version}</dd>
        </dl>
        <button className="button" onClick={() => void call(api.openDataFolder()).catch((e) => notify(e.message, 'error'))}>
          <FolderOpen size={15} /> Open in File Explorer
        </button>
      </section>

      <div className={`savebar ${changed ? 'changed' : ''}`}>
        <span className="muted small">{changed ? 'You have unsaved changes.' : 'All changes saved.'}</span>
        <button className="button primary" onClick={() => void save()} disabled={!changed}>
          Save changes
        </button>
      </div>
    </div>
  )
}
