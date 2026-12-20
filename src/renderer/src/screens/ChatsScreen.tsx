import { useCallback, useEffect, useState } from 'react'
import { MessageSquarePlus, MessagesSquare, PanelLeftClose, PanelLeftOpen, Trash2 } from 'lucide-react'
import type { ConversationSummary } from '@shared/types'
import { api, call } from '../api'
import { formatRelative } from '../format'
import { ChatView } from '../components/ChatView'
import { NewChatDialog } from '../components/NewChatDialog'
import { RecentlyDeletedDialog } from '../components/RecentlyDeletedDialog'
import type { Notify } from '../components/Toasts'

/** The Conversations section: a list of chats on the left, the open chat on the right. */
export function ChatsScreen({ notify, requestedChat }: { notify: Notify; requestedChat?: { id: string; seq: number } | null }) {
  const [chats, setChats] = useState<ConversationSummary[] | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [binOpen, setBinOpen] = useState(false)
  const [binCount, setBinCount] = useState(0)
  // Whether the Chats list is folded away. Saved in settings so it stays that way next time.
  const [collapsed, setCollapsed] = useState(false)

  useEffect(() => {
    void call(api.getSettings())
      .then((s) => setCollapsed(s.interface.chatListCollapsed))
      .catch(() => {})
  }, [])

  const toggleCollapsed = () => {
    const next = !collapsed
    setCollapsed(next)
    void call(api.saveSettings({ interface: { chatListCollapsed: next } })).catch((e: Error) => notify(e.message, 'error'))
  }

  const reload = useCallback(async () => {
    try {
      const [list, deleted] = await Promise.all([call(api.listConversations()), call(api.listDeletedConversations())])
      setChats(list)
      setBinCount(deleted.length)
      return list
    } catch (e) {
      notify((e as Error).message, 'error')
      return []
    }
  }, [notify])

  useEffect(() => {
    void reload().then((list) => setSelectedId((id) => id ?? requestedChat?.id ?? list[0]?.id ?? null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload])

  // The Ctrl+K box asked for a chat.
  useEffect(() => {
    if (requestedChat) setSelectedId(requestedChat.id)
  }, [requestedChat])

  return (
    <div className={`chat-layout${collapsed ? ' list-collapsed' : ''}`}>
      {collapsed ? (
        // Folded: a thin strip with just the buttons, so the chat gets almost the whole width.
        <aside className="chat-list chat-list-rail">
          <button className="icon-button" onClick={toggleCollapsed} title="Show the chats list">
            <PanelLeftOpen size={16} />
          </button>
          <button className="icon-button" onClick={() => setCreating(true)} title="New story">
            <MessageSquarePlus size={16} />
          </button>
          <span className="chat-list-rail-spacer" />
          <button className="icon-button chat-list-rail-bin" onClick={() => setBinOpen(true)} title="Recently deleted">
            <Trash2 size={15} />
            {binCount > 0 && <span className="nav-badge">{binCount}</span>}
          </button>
        </aside>
      ) : (
        <aside className="chat-list">
          <div className="chat-list-header">
            <h2>Chats</h2>
            <div className="chat-list-header-actions">
              <button className="button small primary" onClick={() => setCreating(true)}>
                <MessageSquarePlus size={14} /> New story
              </button>
              <button className="icon-button" onClick={toggleCollapsed} title="Hide the chats list for more room">
                <PanelLeftClose size={16} />
              </button>
            </div>
          </div>
          <div className="chat-list-items">
            {chats?.map((c) => (
              <button
                key={c.id}
                className={`chat-list-item${c.id === selectedId ? ' active' : ''}`}
                onClick={() => setSelectedId(c.id)}
              >
                <span className="chat-list-title">{c.title}</span>
                <span className="chat-list-sub">
                  {c.mode === 'narrator' ? 'Narrator' : (c.characterName ?? 'No character')} · {c.messageCount} msg · {formatRelative(c.updatedAt)}
                </span>
              </button>
            ))}
            {chats?.length === 0 && <p className="muted small chat-list-empty">No chats yet.</p>}
          </div>
          <button className="chat-list-bin" onClick={() => setBinOpen(true)}>
            <Trash2 size={14} /> Recently deleted
            {binCount > 0 && <span className="nav-badge">{binCount}</span>}
          </button>
        </aside>
      )}

      {selectedId ? (
        <ChatView
          key={selectedId}
          conversationId={selectedId}
          notify={notify}
          onChanged={() => void reload()}
          onDeleted={() => {
            setSelectedId(null)
            void reload().then((list) => setSelectedId(list[0]?.id ?? null))
          }}
        />
      ) : (
        <div className="chat-main chat-placeholder">
          <div className="empty-state">
            <MessagesSquare size={28} />
            <h2>Start a story</h2>
            <p>
              The narrator tells the story and plays everyone in this world except you. Chats are saved in this universe
              only.
            </p>
            <button className="button primary" onClick={() => setCreating(true)}>
              <MessageSquarePlus size={15} /> New story
            </button>
          </div>
        </div>
      )}

      {binOpen && (
        <RecentlyDeletedDialog
          notify={notify}
          onClose={() => setBinOpen(false)}
          onChanged={() => void reload()}
          onRestored={(id) => setSelectedId(id)}
        />
      )}
      {creating && (
        <NewChatDialog
          onCancel={() => setCreating(false)}
          onCreate={async (input) => {
            const view = await call(api.createConversation(input))
            setCreating(false)
            await reload()
            setSelectedId(view.id)
          }}
        />
      )}
    </div>
  )
}
