import { useCallback, useEffect, useState } from 'react'
import { RotateCcw, Trash2 } from 'lucide-react'
import type { DeletedPersonaItems } from '@shared/types'
import { api, call } from '../api'
import { formatRelative } from '../format'
import { Modal } from './Modal'
import { Portrait } from './Portrait'
import type { Notify } from './Toasts'

/**
 * The Personas page's bin. Deleted personas (with all their pictures) and deleted
 * pictures wait here until you restore them or delete them forever.
 * Pictures from a universe are only listed while that universe is open.
 */
export function PersonaBinDialog({
  universeName,
  notify,
  onClose,
  onChanged
}: {
  universeName: string | null
  notify: Notify
  onClose: () => void
  onChanged: () => void
}) {
  const [items, setItems] = useState<DeletedPersonaItems | null>(null)
  /** The item whose "Delete forever" was clicked once and now waits for a second click. */
  const [confirming, setConfirming] = useState<string | null>(null)

  const load = useCallback(
    () =>
      call(api.listDeletedPersonaItems())
        .then(setItems)
        .catch((e: Error) => notify(e.message, 'error')),
    [notify]
  )
  useEffect(() => void load(), [load])

  const act = async (action: () => Promise<unknown>, message: string) => {
    try {
      await action()
      notify(message)
      setConfirming(null)
      onChanged()
      await load()
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }

  const purgeButton = (key: string, onConfirm: () => void) =>
    confirming === key ? (
      <button className="button small danger" autoFocus onBlur={() => setConfirming(null)} onClick={onConfirm}>
        <Trash2 size={13} /> Click again to confirm
      </button>
    ) : (
      <button className="button small" onClick={() => setConfirming(key)}>
        <Trash2 size={13} /> Delete forever
      </button>
    )

  const empty = items && items.personas.length === 0 && items.images.length === 0

  return (
    <Modal
      title="Recently deleted"
      wide
      onClose={onClose}
      footer={
        <button className="button" onClick={onClose}>
          Close
        </button>
      }
    >
      {empty && <p className="muted">Nothing here. Deleted personas and pictures wait here until you remove them for good.</p>}

      {items && items.personas.length > 0 && (
        <>
          <h3 className="bin-heading">Personas</h3>
          <div className="bin-list">
            {items.personas.map((p) => (
              <div key={p.id} className="bin-item">
                <Portrait url={p.portraitUrl} name={p.name} seed={p.id} className="bin-thumb" />
                <div className="bin-item-text">
                  <span className="chat-list-title">{p.name}</span>
                  <span className="chat-list-sub">With all their pictures · deleted {formatRelative(p.deletedAt ?? null)}</span>
                </div>
                <button
                  className="button small"
                  onClick={() => act(() => call(api.restoreLibraryPersona(p.id)), `${p.name} is back in your personas.`)}
                >
                  <RotateCcw size={13} /> Restore
                </button>
                {purgeButton(`p:${p.id}`, () => act(() => call(api.purgeLibraryPersona(p.id)), `Deleted ${p.name} forever.`))}
              </div>
            ))}
          </div>
        </>
      )}

      {items && items.images.length > 0 && (
        <>
          <h3 className="bin-heading">Pictures</h3>
          <div className="bin-list">
            {items.images.map(({ owner, ownerName, image }) => (
              <div key={image.id} className="bin-item">
                <img className="bin-thumb picture" src={image.url} alt={image.fileName} />
                <div className="bin-item-text">
                  <span className="chat-list-title">{image.fileName}</span>
                  <span className="chat-list-sub">
                    {ownerName}
                    {owner.where === 'world' ? ` in ${universeName ?? 'this universe'}` : ' (library)'} · deleted{' '}
                    {formatRelative(image.deletedAt)}
                  </span>
                </div>
                <button className="button small" onClick={() => act(() => call(api.restoreImage(owner, image.id)), 'Picture restored.')}>
                  <RotateCcw size={13} /> Restore
                </button>
                {purgeButton(`i:${image.id}`, () => act(() => call(api.purgeImage(owner, image.id)), 'Picture deleted forever.'))}
              </div>
            ))}
          </div>
        </>
      )}

      {!empty && items && <p className="hint">Deleting forever removes the files from your computer. It can't be undone.</p>}
      {universeName === null && (
        <p className="hint">Pictures deleted inside a universe are listed here while that universe is open.</p>
      )}
    </Modal>
  )
}
