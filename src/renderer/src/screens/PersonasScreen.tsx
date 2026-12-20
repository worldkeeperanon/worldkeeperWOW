import { useCallback, useEffect, useState } from 'react'
import { Archive, Images, Pencil, Plus, Trash2, Undo2, UserRound } from 'lucide-react'
import type { GalleryView, ImageOwner, LibraryPersona, OpenUniverseInfo, PersonaChoice } from '@shared/types'
import { PERSONA_MAX, USER_NAME_MAX } from '@shared/validation'
import { api, call } from '../api'
import { Modal } from '../components/Modal'
import { Portrait } from '../components/Portrait'
import { GalleryDialog } from '../components/GalleryDialog'
import { PersonaBinDialog } from '../components/PersonaBinDialog'
import type { Notify } from '../components/Toasts'

/** Which gallery is open, and how to describe it. */
interface OpenGallery {
  owner: ImageOwner
  name: string
  note: string
  canCopyFromLibrary: boolean
}

const ownerKey = (o: ImageOwner) => `${o.where}:${o.id}`

interface Editing {
  /** 'library' = your shared persona; 'world' = its copy in the open universe. */
  where: 'library' | 'world'
  id?: string
  name: string
  description: string
}

/**
 * Your personas: characters of your own that you play as. They are shared by every
 * universe. The first time you play one in a universe it is copied there, and that
 * copy can grow with the story without changing the persona here or anywhere else.
 */
export function PersonasScreen({ openUniverse, notify }: { openUniverse: OpenUniverseInfo | null; notify: Notify }) {
  const [library, setLibrary] = useState<LibraryPersona[] | null>(null)
  const [copies, setCopies] = useState<PersonaChoice[]>([])
  const [editing, setEditing] = useState<Editing | null>(null)
  const [deleting, setDeleting] = useState<LibraryPersona | null>(null)
  const [galleries, setGalleries] = useState<Record<string, GalleryView>>({})
  const [gallery, setGallery] = useState<OpenGallery | null>(null)
  const [showBin, setShowBin] = useState(false)

  const load = useCallback(async () => {
    try {
      const lib = await call(api.listLibraryPersonas())
      const worldCopies = openUniverse ? (await call(api.listPersonaChoices())).filter((c) => c.worldId) : []
      const owners: ImageOwner[] = [
        ...lib.map((p) => ({ where: 'library' as const, id: p.id })),
        ...worldCopies.map((c) => ({ where: 'world' as const, id: c.worldId! }))
      ]
      const views = await Promise.all(owners.map((o) => call(api.getGallery(o)).catch(() => null)))
      const next: Record<string, GalleryView> = {}
      owners.forEach((o, i) => {
        if (views[i]) next[ownerKey(o)] = views[i]!
      })
      setGalleries(next)
      setLibrary(lib)
      setCopies(worldCopies)
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }, [openUniverse, notify])

  useEffect(() => {
    void load()
  }, [load])

  // Back to the story: the narrator plays them again (they stay in World memory).
  const giveBack = async (c: PersonaChoice) => {
    try {
      await call(api.releasePersona(c.worldId!))
      notify(`${c.name} is a normal character in ${openUniverse?.name ?? 'this universe'} again. The narrator plays them now.`)
      await load()
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }

  const save = async (form: Editing) => {
    if (form.where === 'library') {
      await call(api.saveLibraryPersona({ id: form.id, name: form.name, description: form.description }))
      notify(form.id ? 'Persona saved.' : `${form.name.trim()} was added to your personas.`)
    } else {
      await call(api.updateWorldPersona(form.id!, form.name, form.description))
      notify(`Saved in ${openUniverse?.name ?? 'this universe'} only.`)
    }
    setEditing(null)
    await load()
  }

  if (!library) return <div className="screen narrow" />

  return (
    <div className="screen narrow">
      <header className="screen-header personas-header">
        <div>
          <p className="eyebrow">You</p>
          <h1>Personas</h1>
          <p className="muted">
            The characters you play as. Pick one when you start a story, or switch in a chat with the button showing your
            name. Personas are shared by every universe, but each universe gets its own copy, so nothing that happens in
            one world reaches another.
          </p>
        </div>
        <div className="screen-header-actions">
          <button className="button" onClick={() => setShowBin(true)} title="Deleted personas and pictures">
            <Archive size={14} /> Recently deleted
          </button>
          <button className="button primary" onClick={() => setEditing({ where: 'library', name: '', description: '' })}>
            <Plus size={14} /> New persona
          </button>
        </div>
      </header>

      {library.length === 0 ? (
        <div className="empty-state">
          <UserRound size={28} />
          <h2>No personas yet</h2>
          <p>Make a persona for each character you like to play. You can use them in any universe.</p>
        </div>
      ) : (
        <div className="record-list">
          {library.map((p) => (
            <PersonaCard
              key={p.id}
              id={p.id}
              name={p.name}
              description={p.description}
              note={null}
              portraitUrl={p.portraitUrl ?? null}
              gallery={galleries[ownerKey({ where: 'library', id: p.id })]}
              onPictures={() =>
                setGallery({
                  owner: { where: 'library', id: p.id },
                  name: p.name,
                  note: 'Library pictures. They are copied into a universe the first time you play this persona there.',
                  canCopyFromLibrary: false
                })
              }
              onEdit={() => setEditing({ where: 'library', id: p.id, name: p.name, description: p.description })}
              onDelete={() => setDeleting(p)}
            />
          ))}
        </div>
      )}

      {openUniverse && (
        <section className="persona-world">
          <h2 className="section-title">In {openUniverse.name}</h2>
          <p className="muted small">
            Who you play in this universe: copies of your personas, and world characters you picked under Play as. Editing
            one changes it in this universe only. Give back (↶) hands a character back to the narrator. They also appear under Characters
            in World memory, so relationships and facts about you can point at them.
          </p>
          {copies.length === 0 ? (
            <p className="hint">None yet. A persona is copied here the first time you play it in a story.</p>
          ) : (
            <div className="record-list">
              {copies.map((c) => (
                <PersonaCard
                  key={c.worldId}
                  id={c.libraryId ?? c.worldId!}
                  name={c.name}
                  description={c.description}
                  portraitUrl={c.portraitUrl}
                  gallery={galleries[ownerKey({ where: 'world', id: c.worldId! })]}
                  onPictures={() =>
                    setGallery({
                      owner: { where: 'world', id: c.worldId! },
                      name: c.name,
                      note: `Pictures in ${openUniverse.name} only. Changing them here doesn't change your library persona or other universes.`,
                      canCopyFromLibrary: c.libraryId !== null
                    })
                  }
                  note={
                    [c.libraryId ? null : 'Only in this universe', c.removed ? 'Removed from World memory' : null]
                      .filter(Boolean)
                      .join(' · ') || null
                  }
                  onEdit={
                    c.removed
                      ? undefined
                      : () => setEditing({ where: 'world', id: c.worldId!, name: c.name, description: c.description })
                  }
                  onGiveBack={() => void giveBack(c)}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {gallery && (
        <GalleryDialog
          key={ownerKey(gallery.owner)}
          owner={gallery.owner}
          name={gallery.name}
          note={gallery.note}
          canCopyFromLibrary={gallery.canCopyFromLibrary}
          notify={notify}
          onClose={() => setGallery(null)}
          onChanged={() => void load()}
        />
      )}
      {showBin && (
        <PersonaBinDialog
          universeName={openUniverse?.name ?? null}
          notify={notify}
          onClose={() => setShowBin(false)}
          onChanged={() => void load()}
        />
      )}
      {editing && <PersonaDialog form={editing} universeName={openUniverse?.name ?? null} onCancel={() => setEditing(null)} onSave={save} />}
      {deleting && (
        <Modal
          title={`Delete ${deleting.name}?`}
          onClose={() => setDeleting(null)}
          footer={
            <>
              <button className="button" onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button
                className="button danger"
                onClick={async () => {
                  try {
                    await call(api.deleteLibraryPersona(deleting.id))
                    notify(`${deleting.name} was moved to Recently deleted.`)
                    setDeleting(null)
                    await load()
                  } catch (e) {
                    notify((e as Error).message, 'error')
                  }
                }}
              >
                Delete
              </button>
            </>
          }
        >
          <p>
            {deleting.name} and their pictures will move to Recently deleted, where you can restore them or delete them
            forever. Universes where you already played {deleting.name} keep their own copy, and those stories are not
            changed.
          </p>
        </Modal>
      )}
    </div>
  )
}

function PersonaCard({
  id,
  name,
  description,
  note,
  portraitUrl,
  gallery,
  onPictures,
  onEdit,
  onDelete,
  onGiveBack
}: {
  id: string
  name: string
  description: string
  note: string | null
  portraitUrl: string | null
  gallery: GalleryView | undefined
  onPictures: () => void
  onEdit?: () => void
  onDelete?: () => void
  /** Personas in a universe: make them a normal character again, played by the narrator. */
  onGiveBack?: () => void
}) {
  const pictures = gallery?.images ?? []
  const STRIP = 6
  return (
    <article className="record persona-card">
      <div className="persona-card-main">
        <button className="persona-portrait-button" onClick={onPictures} title="Pictures">
          <Portrait url={portraitUrl} name={name} seed={id} className="persona-portrait" />
        </button>
        <div className="persona-card-text">
          <div className="record-head">
            <h3>{name}</h3>
            {note && <span className="muted small">{note}</span>}
            <span className="record-actions">
              <button className="icon-button tiny" onClick={onPictures} title="Pictures">
                <Images size={13} />
              </button>
              {onEdit && (
                <button className="icon-button tiny" onClick={onEdit} title="Edit">
                  <Pencil size={13} />
                </button>
              )}
              {onGiveBack && (
                <button className="icon-button tiny" onClick={onGiveBack} title="Give back to the story (the narrator plays them again)">
                  <Undo2 size={13} />
                </button>
              )}
              {onDelete && (
                <button className="icon-button tiny danger-hover" onClick={onDelete} title="Delete">
                  <Trash2 size={13} />
                </button>
              )}
            </span>
          </div>
          {description ? <p className="record-body">{description}</p> : <p className="muted small">No description yet.</p>}
          <div className="persona-strip">
            {pictures.slice(0, STRIP).map((img) => (
              <button key={img.id} className="persona-strip-thumb" onClick={onPictures} title={img.fileName}>
                <img src={img.url} alt={img.fileName} loading="lazy" draggable={false} />
              </button>
            ))}
            {pictures.length > STRIP && (
              <button className="persona-strip-more" onClick={onPictures}>
                +{pictures.length - STRIP}
              </button>
            )}
            <button className="button small ghost-dashed" onClick={onPictures}>
              <Images size={13} /> {pictures.length === 0 ? 'Add portrait and pictures' : `Pictures (${pictures.length})`}
            </button>
          </div>
        </div>
      </div>
    </article>
  )
}

function PersonaDialog({
  form: initial,
  universeName,
  onCancel,
  onSave
}: {
  form: Editing
  universeName: string | null
  onCancel: () => void
  onSave: (form: Editing) => Promise<void>
}) {
  const [form, setForm] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await onSave(form)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  const title =
    form.where === 'world' ? `${initial.name} in ${universeName ?? 'this universe'}` : form.id ? `Edit ${initial.name}` : 'New persona'
  return (
    <Modal
      title={title}
      wide
      onClose={onCancel}
      footer={
        <>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="button primary" onClick={save} disabled={busy || !form.name.trim()}>
            Save
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">Name</span>
        <input
          className="input"
          autoFocus
          maxLength={USER_NAME_MAX}
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          placeholder="e.g. Ayame"
        />
      </label>
      <label className="field">
        <span className="field-label">About this character</span>
        <textarea
          className="input textarea"
          rows={7}
          maxLength={PERSONA_MAX}
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
          placeholder="Looks, background, personality, what the world knows about them. The narrator uses this but never speaks for you."
        />
      </label>
      <p className="hint">
        {form.where === 'world'
          ? 'Only this universe changes. Your library persona and other universes stay as they are, and the old version is kept in the history.'
          : 'Changes here are used the next time you bring this persona into a new universe. Universes that already have a copy keep theirs.'}
      </p>
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}
