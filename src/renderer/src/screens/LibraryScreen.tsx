import { useEffect, useMemo, useState } from 'react'
import { MoreHorizontal, Plus, Search, Pencil, Trash2, FolderOpen, Globe2 } from 'lucide-react'
import type { CSSProperties } from 'react'
import type { UniverseSummary } from '@shared/types'
import { api, call } from '../api'
import { formatBytes, formatRelative, monogramHue } from '../format'
import { DeleteUniverseDialog, UniverseDetailsDialog } from '../components/UniverseDialogs'
import type { Notify } from '../components/Toasts'

interface LibraryProps {
  openUniverseId: string | null
  onOpen: (id: string) => void
  onDeleted: (id: string) => void
  notify: Notify
}

type Dialog =
  | { kind: 'create' }
  | { kind: 'edit'; universe: UniverseSummary }
  | { kind: 'delete'; universe: UniverseSummary }
  | null

export function LibraryScreen({ openUniverseId, onOpen, onDeleted, notify }: LibraryProps) {
  const [universes, setUniverses] = useState<UniverseSummary[] | null>(null)
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<Dialog>(null)

  const refresh = async () => {
    try {
      setUniverses(await call(api.listUniverses()))
    } catch (error) {
      notify((error as Error).message, 'error')
      setUniverses([])
    }
  }

  useEffect(() => {
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!universes || !q) return universes ?? []
    return universes.filter(
      (u) => u.name.toLowerCase().includes(q) || u.description.toLowerCase().includes(q)
    )
  }, [universes, query])

  return (
    <div className="screen">
      <header className="screen-header">
        <div>
          <h1>Library</h1>
          <p className="muted">
            {universes === null
              ? 'Loading…'
              : `${universes.length} ${universes.length === 1 ? 'universe' : 'universes'}`}
          </p>
        </div>
        <div className="header-actions">
          <div className="search">
            <Search size={14} />
            <input placeholder="Search universes" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <button className="button primary" onClick={() => setDialog({ kind: 'create' })}>
            <Plus size={15} /> New universe
          </button>
        </div>
      </header>

      {universes !== null && universes.length === 0 && (
        <div className="empty-state">
          <Globe2 size={36} strokeWidth={1.25} />
          <h2>No universes yet</h2>
          <p className="muted">
            A universe holds one fictional world: its characters, places, history and conversations.
          </p>
          <button className="button primary" onClick={() => setDialog({ kind: 'create' })}>
            <Plus size={15} /> Create your first universe
          </button>
        </div>
      )}

      {universes !== null && universes.length > 0 && filtered.length === 0 && (
        <p className="muted">No universes match “{query}”.</p>
      )}

      <div className="universe-grid">
        {filtered.map((universe) => (
          <UniverseCard
            key={universe.id}
            universe={universe}
            isOpen={universe.id === openUniverseId}
            onOpen={() => onOpen(universe.id)}
            onEdit={() => setDialog({ kind: 'edit', universe })}
            onDelete={() => setDialog({ kind: 'delete', universe })}
          />
        ))}
      </div>

      {dialog?.kind === 'create' && (
        <UniverseDetailsDialog
          mode="create"
          onCancel={() => setDialog(null)}
          onSubmit={async (name, description) => {
            const created = await call(api.createUniverse({ name, description }))
            setDialog(null)
            notify(`Created “${created.name}”.`)
            await refresh()
          }}
        />
      )}
      {dialog?.kind === 'edit' && (
        <UniverseDetailsDialog
          mode="edit"
          initial={dialog.universe}
          onCancel={() => setDialog(null)}
          onSubmit={async (name, description) => {
            await call(api.updateUniverse({ id: dialog.universe.id, name, description }))
            setDialog(null)
            await refresh()
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteUniverseDialog
          universe={dialog.universe}
          onCancel={() => setDialog(null)}
          onConfirm={async () => {
            await call(api.deleteUniverse(dialog.universe.id))
            onDeleted(dialog.universe.id)
            notify(`Moved “${dialog.universe.name}” to the Recycle Bin.`)
            setDialog(null)
            await refresh()
          }}
        />
      )}
    </div>
  )
}

interface CardProps {
  universe: UniverseSummary
  isOpen: boolean
  onOpen: () => void
  onEdit: () => void
  onDelete: () => void
}

function UniverseCard({ universe, isOpen, onOpen, onEdit, onDelete }: CardProps) {
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    if (!menuOpen) return
    const close = () => setMenuOpen(false)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [menuOpen])

  return (
    <article
      className={`universe-card${isOpen ? ' is-open' : ''}`}
      onDoubleClick={onOpen}
      onKeyDown={(e) => e.key === 'Enter' && onOpen()}
      tabIndex={0}
    >
      <div className="universe-card-top">
        <div className="monogram" style={{ '--hue': monogramHue(universe.id) } as CSSProperties}>
          {universe.name.charAt(0).toUpperCase()}
        </div>
        <div className="universe-card-title">
          <h3 title={universe.name}>{universe.name}</h3>
          {isOpen && <span className="pill">Open</span>}
        </div>
        <div className="menu-anchor">
          <button
            className="icon-button"
            aria-label="More actions"
            onClick={(e) => {
              e.stopPropagation()
              setMenuOpen((v) => !v)
            }}
          >
            <MoreHorizontal size={16} />
          </button>
          {menuOpen && (
            <div className="menu" onClick={(e) => e.stopPropagation()}>
              <button onClick={() => { setMenuOpen(false); onEdit() }}>
                <Pencil size={14} /> Edit details
              </button>
              <button className="danger-text" onClick={() => { setMenuOpen(false); onDelete() }}>
                <Trash2 size={14} /> Delete…
              </button>
            </div>
          )}
        </div>
      </div>
      <p className={`universe-card-description${universe.description ? '' : ' placeholder'}`}>
        {universe.description || 'No description'}
      </p>
      <div className="universe-card-footer">
        <span className="muted small">
          Opened {formatRelative(universe.lastOpenedAt)} · {formatBytes(universe.sizeBytes)}
        </span>
        <button className="button small" onClick={onOpen}>
          <FolderOpen size={13} /> Open
        </button>
      </div>
    </article>
  )
}
