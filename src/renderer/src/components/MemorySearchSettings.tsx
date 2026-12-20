import { useEffect, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import type { AppSettings, MemorySearchMode, MemorySearchStatus } from '@shared/types'
import { api, call } from '../api'

interface Props {
  settings: AppSettings
  onChange: (memory: AppSettings['memory']) => void
}

const MODES: Array<{ id: MemorySearchMode; title: string; text: string }> = [
  {
    id: 'local',
    title: 'Built-in (recommended)',
    text: 'A small model inside Worldkeeper, downloaded once (about 34 MB). Runs on your CPU, works offline and with any AI.'
  },
  {
    id: 'server',
    title: 'My AI server',
    text: "Uses your AI server's embeddings. With KoboldCpp, load an embeddings model next to your main model first."
  },
  {
    id: 'keywords',
    title: 'Keywords only',
    text: 'No meaning search. Memories are found by the words they share with the scene.'
  }
]

/** The "Memory search" part of Settings: how the narrator finds memories that fit the scene. */
export function MemorySearchSettings({ settings, onChange }: Props) {
  const [status, setStatus] = useState<MemorySearchStatus | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void call(api.memorySearchStatus()).then(setStatus)
    return api.onSearchStatus(setStatus)
  }, [])

  const memory = settings.memory
  const download = async () => {
    setBusy(true)
    try {
      setStatus(await call(api.downloadSearchModel()))
    } catch {
      // The error is shown in the status below.
    } finally {
      setBusy(false)
    }
  }

  const model = status?.model
  const savedMode = status?.mode

  return (
    <section className="panel">
      <h2 className="panel-title">Memory search</h2>
      <p className="muted small">
        Before each reply, the narrator picks the saved memories that fit the scene. Things named in the scene always
        come first. Meaning search also finds memories that fit without being named, so &ldquo;the old blade&rdquo; brings
        up &ldquo;Kurogane, a cursed katana&rdquo;. Keyword search is always used too, and takes over if meaning search
        can&rsquo;t run.
      </p>

      <div className="search-modes" role="radiogroup" aria-label="Memory search">
        {MODES.map((m) => (
          <label key={m.id} className={`search-mode${memory.search === m.id ? ' selected' : ''}`}>
            <input
              type="radio"
              name="memory-search"
              checked={memory.search === m.id}
              onChange={() => onChange({ ...memory, search: m.id })}
            />
            <span className="search-mode-text">
              <span className="search-mode-title">{m.title}</span>
              <span className="hint">{m.text}</span>
            </span>
          </label>
        ))}
      </div>

      {memory.search === 'local' && model && (
        <div className="search-status">
          {model.status === 'ready' && <span className="status-dot ok">Built-in model ready</span>}
          {model.status === 'downloading' && (
            <>
              <span className="status-dot busy">Downloading the model… {Math.round(model.progress * 100)}%</span>
              <div className="search-progress" aria-hidden>
                <div style={{ width: `${Math.round(model.progress * 100)}%` }} />
              </div>
            </>
          )}
          {(model.status === 'missing' || model.status === 'error') && (
            <>
              <span className={`status-dot ${model.status === 'error' ? 'bad' : 'idle'}`}>
                {model.status === 'error' ? model.error : 'Not downloaded yet. Until it is, keyword search is used.'}
              </span>
              <button className="button small" onClick={download} disabled={busy}>
                {model.status === 'error' ? <RefreshCw size={14} /> : <Download size={14} />}
                {model.status === 'error' ? 'Try again' : 'Download (34 MB)'}
              </button>
            </>
          )}
        </div>
      )}

      {memory.search === 'server' && (
        <>
          <label className="field">
            <span className="field-label">Embeddings model (optional)</span>
            <input
              className="input"
              placeholder="Leave empty for the server's default"
              value={memory.embeddingModel}
              onChange={(e) => onChange({ ...memory, embeddingModel: e.target.value })}
            />
          </label>
          <p className="hint">
            KoboldCpp: in the launcher, pick a small embeddings model (a .gguf such as bge-small-en-v1.5 or
            nomic-embed-text) as the embeddings model, or start it with <code>--embeddingsmodel</code>. It uses a little
            extra video memory. For OpenAI, enter <code>text-embedding-3-small</code>.
          </p>
        </>
      )}

      {status && savedMode === memory.search && memory.search !== 'keywords' && (
        <>
          {status.problem && <p className="search-problem">{status.problem}</p>}
          {status.total > 0 && (
            <p className="hint">
              This universe: {status.indexed} of {status.total} memories ready for meaning search
              {status.indexing ? ' (preparing the rest…)' : ''}.
            </p>
          )}
        </>
      )}
      {savedMode !== undefined && savedMode !== memory.search && <p className="hint">Press Save changes to switch.</p>}
    </section>
  )
}
