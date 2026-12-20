import { useCallback, useEffect, useState } from 'react'
import { RotateCcw, Trash2 } from 'lucide-react'
import type { DeletedWorldImage } from '@shared/types'
import { api, call } from '../api'
import { formatRelative } from '../format'
import { Modal } from './Modal'
import type { Notify } from './Toasts'

/**
 * World memory's Recently deleted pictures: pictures of this universe's characters
 * wait here until you restore them or delete them forever. (Pictures of your persona
 * copies are listed here and on the Personas page; both lists show the same pictures.)
 */
export function WorldPictureBinDialog({ notify, onClose, onChanged }: { notify: Notify; onClose: () => void; onChanged: () => void }) {
  const [items, setItems] = useState<DeletedWorldImage[] | null>(null)
  /** The picture whose "Delete forever" was clicked once and now waits for a second click. */
  const [confirming, setConfirming] = useState<string | null>(null)

  const load = useCallback(
    () =>
      call(api.listDeletedWorldImages())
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

  return (
    <Modal
      title="Recently deleted pictures"
      wide
      onClose={onClose}
      footer={
        <button className="button" onClick={onClose}>
          Close
        </button>
      }
    >
      {items && items.length === 0 && (
        <p className="muted">Nothing here. Deleted character pictures wait here until you remove them for good.</p>
      )}
      {items && items.length > 0 && (
        <>
          <div className="bin-list">
            {items.map(({ characterId, characterName, image }) => {
              const owner = { where: 'world' as const, id: characterId }
              return (
                <div key={image.id} className="bin-item">
                  <img className="bin-thumb picture" src={image.url} alt={image.fileName} />
                  <div className="bin-item-text">
                    <span className="chat-list-title">{image.fileName}</span>
                    <span className="chat-list-sub">
                      {characterName} · deleted {formatRelative(image.deletedAt)}
                    </span>
                  </div>
                  <button className="button small" onClick={() => act(() => call(api.restoreImage(owner, image.id)), 'Picture restored.')}>
                    <RotateCcw size={13} /> Restore
                  </button>
                  {confirming === image.id ? (
                    <button
                      className="button small danger"
                      autoFocus
                      onBlur={() => setConfirming(null)}
                      onClick={() => act(() => call(api.purgeImage(owner, image.id)), 'Picture deleted forever.')}
                    >
                      <Trash2 size={13} /> Click again to confirm
                    </button>
                  ) : (
                    <button className="button small" onClick={() => setConfirming(image.id)}>
                      <Trash2 size={13} /> Delete forever
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <p className="hint">Deleting forever removes the file from your computer. It can't be undone.</p>
        </>
      )}
    </Modal>
  )
}
