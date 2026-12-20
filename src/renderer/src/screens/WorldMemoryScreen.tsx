import { useCallback, useEffect, useState } from 'react'
import {
  ArchiveRestore,
  ArchiveX,
  Brain,
  CircleCheck,
  History,
  Image as ImageIcon,
  Images,
  MessageSquareQuote,
  Network,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Spline,
  Trash2,
  X
} from 'lucide-react'
import type { DeleteForeverResult, KeptReason, MemoryFields, MemoryKind, MemoryRecordView, WorldMemoryView } from '@shared/types'
import { MEMORY_KIND_LABELS } from '@shared/memoryFields'
import { api, call } from '../api'
import { formatRelative } from '../format'
import type { Notify } from '../components/Toasts'
import { Modal } from '../components/Modal'
import { MemoryEditorDialog, type NameLists } from '../components/MemoryEditorDialog'
import { MemoryHistoryDialog } from '../components/MemoryHistoryDialog'
import { GalleryDialog } from '../components/GalleryDialog'
import { BackgroundsDialog } from '../components/BackgroundsDialog'
import { Portrait } from '../components/Portrait'
import { WorldPictureBinDialog } from '../components/WorldPictureBinDialog'
import '../styles/worldEditor.css'
import '../styles/bulk.css'

const SECTIONS: Array<{ key: keyof WorldMemoryView; label: string; kind: MemoryKind }> = [
  { key: 'characters', label: 'Characters', kind: 'character' },
  { key: 'locations', label: 'Locations', kind: 'location' },
  { key: 'factions', label: 'Factions', kind: 'faction' },
  { key: 'relationships', label: 'Relationships', kind: 'relationship' },
  { key: 'events', label: 'Events', kind: 'event' },
  { key: 'threads', label: 'Story threads', kind: 'thread' },
  { key: 'worldState', label: 'World state', kind: 'world_state' },
  { key: 'knowledge', label: 'Character knowledge', kind: 'knowledge' },
  { key: 'lore', label: 'Lore', kind: 'lore' }
]

const ENTITY_KINDS: MemoryKind[] = ['character', 'location', 'faction']

/** Why Delete forever kept a memory, as shown to you. */
const KEPT_REASONS: Record<KeptReason, string> = {
  pictures: 'it has pictures, which are never thrown away by this (open its pictures to delete them first)',
  persona: 'it is one of your personas',
  chat: 'a chat still uses it',
  source: 'another memory came from it',
  'not-removed': 'it is not removed'
}

/** One short line about what Delete forever kept, for the message afterwards. */
function keptSummary(result: DeleteForeverResult, titles: Map<string, string>): string {
  if (result.kept.length === 0) return ''
  const groups = new Map<KeptReason, string[]>()
  for (const k of result.kept) groups.set(k.reason, [...(groups.get(k.reason) ?? []), titles.get(k.id) ?? 'one memory'])
  return [...groups]
    .map(([reason, names]) => {
      const shown = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')
      return `Kept ${shown}, because ${KEPT_REASONS[reason]}.`
    })
    .join(' ')
}

/** Does this memory mention the search text anywhere? */
function matches(r: MemoryRecordView, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [r.title, r.subtitle, r.body, ...r.notes, ...(r.related ?? []), ...(r.keywords ?? []), r.isOriginal ? 'OC original character' : ''].some((t) =>
    t.toLowerCase().includes(q)
  )
}

/** Everything saved in this universe's memory, each with where it came from. */
export function WorldMemoryScreen({
  notify,
  section: sectionName,
  onSectionChange
}: {
  notify: Notify
  /** The tab to show: a section key or 'removed'. */
  section: string
  onSectionChange: (section: string) => void
}) {
  const [world, setWorld] = useState<WorldMemoryView | null>(null)
  const [removed, setRemoved] = useState<WorldMemoryView | null>(null)
  const section: keyof WorldMemoryView | 'removed' =
    sectionName === 'removed' || SECTIONS.some((s) => s.key === sectionName)
      ? (sectionName as keyof WorldMemoryView | 'removed')
      : 'characters'
  const setSection = onSectionChange
  const [confirming, setConfirming] = useState<MemoryRecordView | null>(null)
  const [query, setQuery] = useState('')
  /** Only show memories from one imported file ('all' shows everything). */
  const [from, setFrom] = useState('all')
  /** Remove all / Restore all, waiting for "are you sure?". */
  const [bulk, setBulk] = useState<'remove' | 'restore' | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  /** Removed memories waiting for "delete forever?". */
  const [purging, setPurging] = useState<MemoryRecordView[] | null>(null)
  const [purgeBusy, setPurgeBusy] = useState(false)
  const [editor, setEditor] = useState<{ kind: MemoryKind; record?: MemoryRecordView; initial?: MemoryFields } | null>(null)
  const [historyOf, setHistoryOf] = useState<MemoryRecordView | null>(null)
  /** The character whose pictures are open. */
  const [picturesOf, setPicturesOf] = useState<MemoryRecordView | null>(null)
  const [backgroundsOf, setBackgroundsOf] = useState<MemoryRecordView | null>(null)
  const [binOpen, setBinOpen] = useState(false)
  const [deletedPictures, setDeletedPictures] = useState(0)
  /** Story threads tab: which ones to show. */
  const [threadFilter, setThreadFilter] = useState<'open' | 'resolved' | 'all'>('open')
  /** Characters tab: everyone, only original characters (OCs), or only the others. */
  const [castFilter, setCastFilter] = useState<'all' | 'oc' | 'canon'>('all')
  /** The thread being resolved, waiting for "how did it end?". */
  const [resolving, setResolving] = useState<MemoryRecordView | null>(null)
  const [resolution, setResolution] = useState('')
  const [resolveBusy, setResolveBusy] = useState(false)

  const reload = useCallback(() => {
    void Promise.all([call(api.getWorldMemory()), call(api.getRemovedMemory()), call(api.listDeletedWorldImages())])
      .then(([w, r, d]) => {
        setWorld(w)
        setRemoved(r)
        setDeletedPictures(d.length)
      })
      .catch((e: Error) => notify(e.message, 'error'))
  }, [notify])
  useEffect(reload, [reload])

  if (!world || !removed) return <div className="screen" />
  const total = SECTIONS.reduce((n, s) => n + world[s.key].length, 0)
  const removedList = SECTIONS.flatMap((s) => removed[s.key])
  // The imported files that memories came from, for the "From" picker.
  const imports = new Map<string, string>()
  for (const r of [...SECTIONS.flatMap((s) => world[s.key]), ...removedList])
    for (const src of r.sources) if (src.importId) imports.set(src.importId, src.importName ?? 'an imported file')
  const fromImport = from !== 'all' && imports.has(from) ? from : null
  const searching = query.trim() !== ''
  // Searching or picking a file looks across every tab (or across everything removed).
  const acrossTabs = searching || fromImport !== null
  const records = (
    acrossTabs ? (section === 'removed' ? removedList : SECTIONS.flatMap((s) => world[s.key])) : section === 'removed' ? removedList : world[section]
  )
    .filter((r) => matches(r, query))
    .filter((r) => !fromImport || r.sources.some((src) => src.importId === fromImport))
    .filter((r) => acrossTabs || section !== 'threads' || threadFilter === 'all' || r.thread?.status === threadFilter)
    .filter((r) => acrossTabs || section !== 'characters' || castFilter === 'all' || (castFilter === 'oc') === !!r.isOriginal)
  // Remove all leaves your personas alone: they are removed from the Personas page.
  const bulkTargets = section === 'removed' ? records : records.filter((r) => !r.isPersona)
  const bulkWhere = [
    fromImport ? `imported from ${imports.get(fromImport)}` : null,
    searching ? `matching “${query.trim()}”` : null,
    !acrossTabs && section !== 'removed' ? `on the ${SECTIONS.find((s) => s.key === section)?.label} tab` : null
  ]
    .filter(Boolean)
    .join(', ')
  const currentKind = SECTIONS.find((s) => s.key === section)?.kind ?? 'character'
  const names: NameLists = {
    characters: world.characters.map((r) => r.title),
    places: world.locations.map((r) => r.title),
    factions: world.factions.map((r) => r.title)
  }

  const startEdit = async (r: MemoryRecordView) => {
    try {
      const initial = await call(api.getMemoryFields(r.kind, r.id))
      setEditor({ kind: r.kind, record: r, initial })
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }
  // Errors are shown inside the dialog, so they are not caught here.
  const save = async (fields: MemoryFields) => {
    if (!editor) return
    if (editor.record) {
      await call(api.editMemory(editor.kind, editor.record.id, fields))
      notify('Saved. The old version is kept in History.')
    } else {
      await call(api.addMemory(editor.kind, fields))
      notify(`Added to the world.`)
      const target = SECTIONS.find((s) => s.kind === editor.kind)
      if (target) setSection(target.key)
    }
    setEditor(null)
    reload()
  }
  const restoreVersion = async (r: MemoryRecordView, fields: MemoryFields) => {
    await call(api.editMemory(r.kind, r.id, fields))
    setHistoryOf(null)
    notify('That version is now the current one. Nothing was erased.')
    reload()
  }

  const remove = async (r: MemoryRecordView) => {
    try {
      await call(api.removeMemory(r.kind, r.id))
      setConfirming(null)
      notify(`Removed "${r.title}". You can restore it from the Removed tab.`)
      reload()
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }
  const runBulk = async (action: 'remove' | 'restore') => {
    setBulkBusy(true)
    try {
      const items = bulkTargets.map((r) => ({ kind: r.kind, id: r.id }))
      const result = await call(action === 'remove' ? api.removeMemories(items) : api.restoreMemories(items))
      const n = `${result.done} ${result.done === 1 ? 'memory' : 'memories'}`
      notify(action === 'remove' ? `Removed ${n}. You can restore them from the Removed tab.` : `Restored ${n}.`)
      setBulk(null)
      if (action === 'restore' && result.done === removedList.length) setSection('characters')
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBulkBusy(false)
      reload()
    }
  }

  // Resolving and reopening a thread are ordinary edits, so History keeps every step.
  const setThreadStatus = async (r: MemoryRecordView, status: 'open' | 'resolved', how = '') => {
    const fields = await call(api.getMemoryFields('thread', r.id))
    await call(api.editMemory('thread', r.id, { ...fields, status, resolution: status === 'resolved' ? how.trim() : '' }))
    notify(
      status === 'resolved'
        ? `Resolved "${r.title}". The narrator now treats it as finished.`
        : `Reopened "${r.title}". The narrator will keep it alive again.`
    )
    reload()
  }
  const resolve = async () => {
    if (!resolving) return
    setResolveBusy(true)
    try {
      await setThreadStatus(resolving, 'resolved', resolution)
      setResolving(null)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setResolveBusy(false)
    }
  }
  const reopen = async (r: MemoryRecordView) => {
    try {
      await setThreadStatus(r, 'open')
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }

  const deleteForever = async (list: MemoryRecordView[]) => {
    setPurgeBusy(true)
    try {
      const result = await call(api.deleteMemoriesForever(list.map((r) => ({ kind: r.kind, id: r.id }))))
      const titles = new Map(list.map((r) => [r.id, r.title]))
      const what =
        result.done === 0
          ? 'Nothing was deleted.'
          : list.length === 1
            ? `Deleted "${list[0].title}" forever.`
            : `Deleted ${result.done} ${result.done === 1 ? 'memory' : 'memories'} forever.`
      notify([what, keptSummary(result, titles)].filter(Boolean).join(' '), result.done === 0 ? 'error' : undefined)
      setPurging(null)
      if (result.kept.length === 0 && result.done === removedList.length) setSection('characters')
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setPurgeBusy(false)
      reload()
    }
  }

  const restore = async (r: MemoryRecordView) => {
    try {
      await call(api.restoreMemory(r.kind, r.id))
      notify(`Restored "${r.title}".`)
      reload()
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }

  return (
    <div className="screen">
      <header className="screen-header">
        <div>
          <p className="eyebrow">Memory</p>
          <h1>World memory</h1>
          <p className="muted">
            What this universe remembers. Add and edit entries yourself, or approve what the AI finds. Every entry shows
            where it came from.
          </p>
        </div>
        <div className="screen-header-actions">
          <div className="search">
            <Search size={14} />
            <input placeholder="Search all memories" value={query} onChange={(e) => setQuery(e.target.value)} />
            {searching && (
              <button className="icon-button tiny" title="Clear search" onClick={() => setQuery('')}>
                <X size={12} />
              </button>
            )}
          </div>
          {imports.size > 0 && (
            <select
              className="input bulk-from"
              value={fromImport ?? 'all'}
              onChange={(e) => setFrom(e.target.value)}
              title="Only show memories from one imported card or lorebook"
            >
              <option value="all">From anywhere</option>
              {[...imports].map(([id, name]) => (
                <option key={id} value={id}>
                  Imported from {name}
                </option>
              ))}
            </select>
          )}
          {(section === 'characters' || section === 'removed') && deletedPictures > 0 && (
            <button className="button" onClick={() => setBinOpen(true)} title="Deleted character pictures, waiting to be restored">
              <Trash2 size={14} /> Recently deleted pictures <span className="tab-count">{deletedPictures}</span>
            </button>
          )}
          {section !== 'removed' && (
            <button className="button primary" onClick={() => setEditor({ kind: currentKind })}>
              <Plus size={14} /> Add {MEMORY_KIND_LABELS[currentKind].toLowerCase()}
            </button>
          )}
        </div>
      </header>

      <div className="tabs">
        {SECTIONS.map((s) => (
          <button
            key={s.key}
            className={`tab${section === s.key && !acrossTabs ? ' active' : ''}`}
            onClick={() => {
              setSection(s.key)
              setQuery('')
            }}
          >
            {s.label} <span className="tab-count">{world[s.key].length}</span>
          </button>
        ))}
        {removedList.length > 0 && (
          <button
            className={`tab tab-removed${section === 'removed' ? ' active' : ''}`}
            onClick={() => {
              setSection('removed')
              setQuery('')
            }}
          >
            Removed <span className="tab-count">{removedList.length}</span>
          </button>
        )}
      </div>

      {section === 'characters' && !acrossTabs && world.characters.some((c) => c.isOriginal) && (
        <div className="thread-bar">
          <div className="segmented thread-filter">
            {(
              [
                ['all', 'Everyone'],
                ['oc', 'OCs'],
                ['canon', 'Not OCs']
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                className={`button small${castFilter === key ? ' primary' : ''}`}
                onClick={() => setCastFilter(key)}
              >
                {label}{' '}
                <span className="tab-count">
                  {key === 'all'
                    ? world.characters.length
                    : world.characters.filter((c) => (key === 'oc') === !!c.isOriginal).length}
                </span>
              </button>
            ))}
          </div>
          <p className="hint">
            Original characters (OCs) are tagged in their Edit box. The narrator is reminded of every OC on each reply, so
            they get as much of the story as the canon cast.
          </p>
        </div>
      )}

      {section === 'threads' && !acrossTabs && (
        <div className="thread-bar">
          <div className="segmented thread-filter">
            {(
              [
                ['open', 'Open'],
                ['resolved', 'Resolved'],
                ['all', 'All']
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                className={`button small${threadFilter === key ? ' primary' : ''}`}
                onClick={() => setThreadFilter(key)}
              >
                {label}{' '}
                <span className="tab-count">
                  {key === 'all' ? world.threads.length : world.threads.filter((t) => t.thread?.status === key).length}
                </span>
              </button>
            ))}
          </div>
          <p className="hint">
            Loose ends the story should come back to. The narrator is given every open thread on each reply, and brings
            back quiet ones when it fits. Find memories suggests new ones and notices when one is resolved.
          </p>
        </div>
      )}

      {total === 0 && section !== 'removed' && (
        <div className="empty-state">
          <Brain size={28} />
          <h2>No memories yet</h2>
          <p>
            Add characters, places, lore and more with the Add button, or approve suggestions in Memory review. Either
            way they appear here.
          </p>
        </div>
      )}
      {searching && (
        <p className="muted small">
          {records.length === 0 ? 'Nothing matches' : `${records.length} found for`} “{query.trim()}”
          {section === 'removed' ? ' in Removed' : ' in every tab'}.
        </p>
      )}
      {fromImport && !searching && (
        <p className="muted small bulk-note">
          {records.length === 0 ? 'Nothing' : records.length} {records.length === 1 ? 'memory' : 'memories'} imported from{' '}
          {imports.get(fromImport)}
          {section === 'removed' ? ' in Removed' : ', across every tab'}.{' '}
          <button className="link-button" onClick={() => setFrom('all')}>
            Show everything
          </button>
        </p>
      )}
      {bulkTargets.length > 1 && (
        <div className="bulk-bar">
          <span className="muted small">
            {section === 'removed'
              ? 'Bring everything shown here back at once, or clear it out for good.'
              : 'Clear out everything shown here at once.'}
          </span>
          <span className="bulk-actions">
            {section === 'removed' ? (
              <>
                <button className="button small" disabled={bulkBusy} onClick={() => setBulk('restore')}>
                  <ArchiveRestore size={13} /> Restore all {bulkTargets.length}
                </button>
                <button className="button small danger-outline" disabled={bulkBusy || purgeBusy} onClick={() => setPurging(bulkTargets)}>
                  <Trash2 size={13} /> Delete all {bulkTargets.length} forever
                </button>
              </>
            ) : (
              <button className="button small" disabled={bulkBusy} onClick={() => setBulk('remove')}>
                <ArchiveX size={13} /> Remove all {bulkTargets.length}
              </button>
            )}
          </span>
        </div>
      )}
      {!searching && total > 0 && records.length === 0 && section === 'threads' && !acrossTabs ? (
        <div className="empty-state small">
          <Spline size={24} />
          <p>
            {threadFilter === 'resolved'
              ? 'No resolved threads yet.'
              : world.threads.length === 0
                ? 'No story threads yet. Add one, like "Who sent the black letter?", or press Find memories in a chat.'
                : 'No open threads right now.'}
          </p>
        </div>
      ) : (
        !searching && total > 0 && records.length === 0 && <p className="muted">Nothing saved here yet.</p>
      )}
      {section === 'removed' && (
        <p className="hint">
          Removed memories are not shown elsewhere and the narrator does not see them. Restore one to bring it back, or
          delete it forever to clear it out of this tab for good.
        </p>
      )}

      <div className="record-list">
        {records.map((r) => (
          <RecordCard
            key={r.id}
            record={r}
            showKind={acrossTabs}
            onRemove={section === 'removed' ? undefined : () => setConfirming(r)}
            onRestore={section === 'removed' ? () => void restore(r) : undefined}
            onDeleteForever={section === 'removed' ? () => setPurging([r]) : undefined}
            onEdit={section === 'removed' ? undefined : () => void startEdit(r)}
            onHistory={() => setHistoryOf(r)}
            onPictures={r.kind === 'character' ? () => setPicturesOf(r) : undefined}
            onBackgrounds={r.kind === 'location' ? () => setBackgroundsOf(r) : undefined}
            onResolve={
              r.kind === 'thread' && section !== 'removed' && r.thread?.status === 'open'
                ? () => {
                    setResolution('')
                    setResolving(r)
                  }
                : undefined
            }
            onReopen={r.kind === 'thread' && section !== 'removed' && r.thread?.status === 'resolved' ? () => void reopen(r) : undefined}
            onFind={setQuery}
          />
        ))}
      </div>

      {confirming && (
        <Modal
          title="Remove this memory?"
          onClose={() => setConfirming(null)}
          footer={
            <>
              <button className="button" onClick={() => setConfirming(null)}>
                Cancel
              </button>
              <button className="button danger" autoFocus onClick={() => void remove(confirming)}>
                Remove
              </button>
            </>
          }
        >
          <p>
            <strong>{confirming.title}</strong> will be hidden from World memory and the narrator will stop using it.
          </p>
          {['character', 'location', 'faction'].includes(confirming.kind) && (
            <p className="hint">Relationships, beliefs and facts about it are hidden too, and come back if you restore it.</p>
          )}
          <p className="hint">Nothing is erased: you can restore it from the Removed tab.</p>
        </Modal>
      )}

      {purging && (
        <PurgeDialog
          list={purging}
          where={purging.length > 1 ? bulkWhere : ''}
          busy={purgeBusy}
          onConfirm={() => void deleteForever(purging)}
          onClose={() => !purgeBusy && setPurging(null)}
        />
      )}

      {resolving && (
        <Modal
          title="Resolve this thread?"
          onClose={() => !resolveBusy && setResolving(null)}
          footer={
            <>
              <button className="button" disabled={resolveBusy} onClick={() => setResolving(null)}>
                Cancel
              </button>
              <button className="button primary" disabled={resolveBusy} onClick={() => void resolve()}>
                <CircleCheck size={14} /> Resolve
              </button>
            </>
          }
        >
          <p>
            <strong>{resolving.title}</strong> will be marked as resolved. The narrator stops trying to bring it back, and
            remembers how it ended instead.
          </p>
          <label className="field">
            <span className="field-label">How was it resolved?</span>
            <textarea
              className="input textarea"
              rows={3}
              autoFocus
              placeholder="For example: Mira admitted she wrote the letter herself."
              value={resolution}
              onChange={(e) => setResolution(e.target.value)}
            />
            <span className="hint">Optional, but it helps the narrator stay consistent later.</span>
          </label>
          <p className="hint">You can reopen it at any time. The change is kept in its History.</p>
        </Modal>
      )}

      {bulk && (
        <Modal
          title={bulk === 'remove' ? `Remove ${bulkTargets.length} memories?` : `Restore ${bulkTargets.length} memories?`}
          onClose={() => !bulkBusy && setBulk(null)}
          footer={
            <>
              <button className="button" disabled={bulkBusy} onClick={() => setBulk(null)}>
                Cancel
              </button>
              <button
                className={`button ${bulk === 'remove' ? 'danger' : 'primary'}`}
                autoFocus
                disabled={bulkBusy}
                onClick={() => void runBulk(bulk)}
              >
                {bulkBusy ? 'Working…' : bulk === 'remove' ? `Remove all ${bulkTargets.length}` : `Restore all ${bulkTargets.length}`}
              </button>
            </>
          }
        >
          {bulk === 'remove' ? (
            <>
              <p>
                Every memory shown{bulkWhere ? ` (${bulkWhere})` : ''} will be hidden from World memory and the narrator
                will stop using it.
              </p>
              {records.length !== bulkTargets.length && <p className="hint">Your personas are left alone.</p>}
              <p className="hint">Nothing is erased: they all go to the Removed tab, where Restore all brings them back.</p>
            </>
          ) : (
            <p>
              Every removed memory shown{bulkWhere ? ` (${bulkWhere})` : ''} comes back to World memory, and the narrator
              can use it again.
            </p>
          )}
        </Modal>
      )}

      {editor && (
        <MemoryEditorDialog
          kind={editor.kind}
          initial={editor.initial}
          names={names}
          onSave={save}
          onClose={() => setEditor(null)}
        />
      )}
      {picturesOf && (
        <GalleryDialog
          owner={{ where: 'world', id: picturesOf.id }}
          name={picturesOf.title}
          note={
            picturesOf.isPersona
              ? 'Pictures of your persona in this universe only. Your library persona keeps its own pictures.'
              : 'Saved in this universe only. The portrait is shown beside their lines in chats.'
          }
          deletedHint="Deleted pictures go to Recently deleted pictures on the Characters tab, where you can restore them."
          notify={notify}
          onClose={() => setPicturesOf(null)}
          onChanged={reload}
        />
      )}
      {backgroundsOf && (
        <BackgroundsDialog
          locationId={backgroundsOf.id}
          name={backgroundsOf.title}
          notify={notify}
          onClose={() => setBackgroundsOf(null)}
          onChanged={reload}
        />
      )}
      {binOpen && <WorldPictureBinDialog notify={notify} onClose={() => setBinOpen(false)} onChanged={reload} />}
      {historyOf && (
        <MemoryHistoryDialog
          kind={historyOf.kind}
          id={historyOf.id}
          title={historyOf.title}
          onUseVersion={section === 'removed' ? undefined : (fields) => restoreVersion(historyOf, fields)}
          onClose={() => setHistoryOf(null)}
        />
      )}
    </div>
  )
}

function RecordCard({
  record: r,
  showKind,
  onRemove,
  onRestore,
  onDeleteForever,
  onEdit,
  onHistory,
  onPictures,
  onBackgrounds,
  onResolve,
  onReopen,
  onFind
}: {
  record: MemoryRecordView
  showKind: boolean
  onRemove?: () => void
  onRestore?: () => void
  /** Removed tab only: erase it for good. */
  onDeleteForever?: () => void
  onEdit?: () => void
  onHistory: () => void
  /** Characters only: open their pictures. */
  onPictures?: () => void
  /** Locations only: open their scene backgrounds. */
  onBackgrounds?: () => void
  /** Open story threads only: mark it resolved. */
  onResolve?: () => void
  /** Resolved story threads only: open it again. */
  onReopen?: () => void
  onFind: (name: string) => void
}) {
  const isCharacter = r.kind === 'character'
  const isEntity = ENTITY_KINDS.includes(r.kind)
  const related = [...new Set((r.related ?? []).filter((n) => n && n !== '?' && n !== 'World' && n !== r.title))]
  return (
    <article
      className={`record${isCharacter ? ' has-portrait' : ''}${r.backgroundUrl ? ' has-background' : ''}${
        r.thread ? ` thread thread-${r.thread.status}` : ''
      }`}
    >
      {isCharacter &&
        (onPictures ? (
          <button
            className="record-portrait-button"
            onClick={onPictures}
            title={r.portraitUrl ? `${r.title}'s pictures` : `Add pictures of ${r.title}`}
          >
            <Portrait url={r.portraitUrl} name={r.title} seed={r.title.toLowerCase()} className="record-portrait" />
            {!r.portraitUrl && (
              <span className="record-portrait-add">
                <Plus size={12} />
              </span>
            )}
          </button>
        ) : (
          <Portrait url={r.portraitUrl} name={r.title} seed={r.title.toLowerCase()} className="record-portrait" />
        ))}
      {r.backgroundUrl && (
        <button className="record-background" onClick={onBackgrounds} disabled={!onBackgrounds} title={`Backgrounds for ${r.title}`}>
          <img src={r.backgroundUrl} alt="" draggable={false} />
        </button>
      )}
      <div className="record-main">
      <div className="record-head">
        {showKind && <span className={`pill kind kind-${r.kind}`}>{MEMORY_KIND_LABELS[r.kind]}</span>}
        <h3>{r.title}</h3>
        {r.isOriginal && (
          <span className="pill oc-badge" title="Original character">
            OC
          </span>
        )}
        {r.thread && (
          <span className={`pill thread-status ${r.thread.status}`}>{r.thread.status === 'resolved' ? 'Resolved' : 'Open'}</span>
        )}
        <span className="muted small">{r.thread ? r.subtitle.replace(/ · (open|resolved)(?= ·|$)/, '').replace(showKind ? /^$/ : /^Story thread · ?/, '') : r.subtitle}</span>
        <span className="record-actions">
          {onResolve && (
            <button className="button small" onClick={onResolve} title="This thread has been paid off">
              <CircleCheck size={13} /> Resolve
            </button>
          )}
          {onReopen && (
            <button className="button small" onClick={onReopen} title="Bring this thread back into the story">
              <RotateCcw size={13} /> Reopen
            </button>
          )}
          {onPictures && (
            <button className="icon-button tiny" onClick={onPictures} title="Pictures and portrait">
              <Images size={13} />
            </button>
          )}
          {onBackgrounds && (
            <button className="icon-button tiny" onClick={onBackgrounds} title="Scene backgrounds for visual novel mode">
              <ImageIcon size={13} />
            </button>
          )}
          {isEntity && (
            <button className="icon-button tiny" onClick={() => onFind(r.title)} title="Show everything connected to this">
              <Network size={13} />
            </button>
          )}
          <button className="icon-button tiny" onClick={onHistory} title="See earlier versions">
            <History size={13} />
          </button>
          {onEdit && (
            <button className="icon-button tiny" onClick={onEdit} title="Edit this memory">
              <Pencil size={13} />
            </button>
          )}
          {onRemove && (
            <button className="icon-button tiny danger-hover" onClick={onRemove} title="Remove this memory">
              <Trash2 size={13} />
            </button>
          )}
          {onDeleteForever && (
            <button
              className="icon-button tiny danger-hover"
              onClick={onDeleteForever}
              disabled={r.hasPictures}
              title={
                r.hasPictures
                  ? 'Kept because it has pictures. Open its pictures and delete them (and empty them from Recently deleted pictures) to delete it forever.'
                  : 'Delete forever'
              }
            >
              <Trash2 size={13} />
            </button>
          )}
          {onRestore && (
            <button className="button small" onClick={onRestore} title="Bring this memory back">
              <ArchiveRestore size={13} /> Restore
            </button>
          )}
        </span>
      </div>
      {r.body && <p className="record-body">{r.body}</p>}
      {r.thread?.status === 'resolved' && (
        <p className="thread-resolution">
          <CircleCheck size={13} />
          <span>
            {r.thread.resolution || 'Resolved.'}
            {r.thread.resolvedAt && <span className="muted small"> · {formatRelative(r.thread.resolvedAt)}</span>}
          </span>
        </p>
      )}
      {r.notes.length > 0 && (
        <ul className="record-notes">
          {r.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
      {related.length > 0 && (
        <div className="record-related">
          {related.map((n) => (
            <button key={n} className="pill clickable" onClick={() => onFind(n)} title={`Show everything about ${n}`}>
              {n}
            </button>
          ))}
        </div>
      )}
      {r.history && r.history.length > 0 && (
        <p className="hint">
          Earlier: {r.history.map((h) => `${h.value} (${formatRelative(h.createdAt)})`).join(' → ')}
        </p>
      )}
      {r.sources.length > 0 ? (
        <div className="record-sources">
          {r.sources.map((s, i) =>
            s.byYou ? (
              <div key={i} className="proposal-source">
                <Pencil size={13} />
                <span className="muted small">{s.excerpt || 'Added by you'}</span>
              </div>
            ) : (
            <div key={i} className="proposal-source">
              <MessageSquareQuote size={14} />
              <span className="proposal-quote">“{s.excerpt}”</span>
              <span className="muted small">
                {s.conversationTitle
                  ? `in “${s.conversationTitle}”`
                  : s.importName
                    ? `imported from ${s.importName}`
                    : s.messageId
                      ? ''
                      : 'added by you'}
              </span>
            </div>
            )
          )}
        </div>
      ) : (
        <p className="hint">Added by you (character card).</p>
      )}
      </div>
    </article>
  )
}

/** "Delete forever?" for one removed memory or many. */
function PurgeDialog({
  list,
  where,
  busy,
  onConfirm,
  onClose
}: {
  list: MemoryRecordView[]
  where: string
  busy: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  const one = list.length === 1 ? list[0] : null
  const withPictures = list.filter((r) => r.hasPictures).length
  const entities = list.some((r) => ENTITY_KINDS.includes(r.kind))
  return (
    <Modal
      title={one ? 'Delete this memory forever?' : `Delete ${list.length} memories forever?`}
      onClose={onClose}
      footer={
        <>
          <button className="button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="button danger" autoFocus disabled={busy} onClick={onConfirm}>
            <Trash2 size={14} /> {busy ? 'Deleting…' : one ? 'Delete forever' : `Delete all ${list.length} forever`}
          </button>
        </>
      }
    >
      <p>
        {one ? (
          <>
            <strong>{one.title}</strong> will be erased from this world for good.
          </>
        ) : (
          <>Every removed memory shown{where ? ` (${where})` : ''} will be erased from this world for good.</>
        )}{' '}
        This cannot be undone: it can no longer be restored.
      </p>
      {entities && (
        <p className="hint">
          Relationships, what they know and world state about a deleted character, place or group go with it. Events they
          were part of stay.
        </p>
      )}
      {withPictures > 0 && (
        <p className="hint purge-pictures">
          {withPictures === 1 ? '1 of these has' : `${withPictures} of these have`} pictures, so{' '}
          {withPictures === 1 ? 'it stays' : 'they stay'} in Removed and no picture is lost.
        </p>
      )}
      <p className="hint">Your personas and anything a chat still uses are kept too.</p>
    </Modal>
  )
}
