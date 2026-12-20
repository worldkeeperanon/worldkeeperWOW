import { useCallback, useEffect, useState } from 'react'
import { RotateCcw, Trash2 } from 'lucide-react'
import type { ConversationSummary } from '@shared/types'
import { api, call } from '../api'
import { formatRelative } from '../format'
import { Modal } from './Modal'
import type { Notify } from './Toasts'

/**
 * The chat bin. Deleted chats wait here until you restore them or delete them forever.
 * They stay inside this universe's own database the whole time.
 */
export function RecentlyDeletedDialog({
  notify,
  onClose,
  onChanged,
  onRestored
}: {
  notify: Notify
  onClose: () => void
  onChanged: () => void
  onRestored: (id: string) => void
}) {
  const [chats, setChats] = useState<ConversationSummary[] | null>(null)
  /** The chat whose "Delete forever" was clicked once and now waits for a second click. */
  const [confirming, setConfirming] = useState<string | null>(null)

  const load = useCallback(
    () =>
      call(api.listDeletedConversations())
        .then(setChats)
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
      title="Recently deleted"
      wide
      onClose={onClose}
      footer={
        <button className="button" onClick={onClose}>
          Close
        </button>
      }
    >
      {chats?.length === 0 && <p className="muted">Nothing here. Deleted chats appear here until you remove them for good.</p>}
      <div className="bin-list">
        {chats?.map((c) => (
          <div key={c.id} className="bin-item">
            <div className="bin-item-text">
              <span className="chat-list-title">{c.title}</span>
              <span className="chat-list-sub">
                {c.characterName ?? 'No character'} · {c.messageCount} msg · deleted {formatRelative(c.deletedAt)}
              </span>
            </div>
            <button
              className="button small"
              onClick={() =>
                act(async () => {
                  await call(api.restoreConversation(c.id))
                  onRestored(c.id)
                }, `Restored "${c.title}".`)
              }
            >
              <RotateCcw size={13} /> Restore
            </button>
            {confirming === c.id ? (
              <button
                className="button small danger"
                autoFocus
                onBlur={() => setConfirming(null)}
                onClick={() => act(() => call(api.purgeConversation(c.id)), `Deleted "${c.title}" forever.`)}
              >
                <Trash2 size={13} /> Click again to confirm
              </button>
            ) : (
              <button className="button small" onClick={() => setConfirming(c.id)}>
                <Trash2 size={13} /> Delete forever
              </button>
            )}
          </div>
        ))}
      </div>
      {chats && chats.length > 0 && (
        <p className="hint">Deleting forever removes the chat and all its messages from this universe. It can't be undone.</p>
      )}
    </Modal>
  )
}
