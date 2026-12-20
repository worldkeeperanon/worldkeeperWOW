import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  LayoutGrid,
  LibraryBig,
  BookOpenCheck,
  Hourglass,
  NotebookPen,
  History,
  BookDown,
  Ellipsis,
  Signpost,
  Clapperboard,
  BookMarked,
  Bookmark,
  Brain,
  FastForward,
  Keyboard,
  ScanEye,
  Search,
  UserPen,
  Check,
  Flag,
  ChevronLeft,
  HeartHandshake,
  Megaphone,
  ChevronRight,
  BookOpen,
  Layers,
  MessagesSquare,
  Pencil,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Trash2,
  UserRound,
  X
} from 'lucide-react'
import type { ChapterBreakView, RecapView, BookmarkView, CgView, BackgroundPin, ContextPhase, ContextStatus, CharacterPortrait, ScenePlace, ConversationView, MemoryPicksView, MemoryScanStatus, MessageView, PlayerUpdate } from '@shared/types'
import { MemoryPicksDialog } from './MemoryPicksDialog'
import { BondsDialog } from './BondsDialog'
import { SpotlightDialog } from './SpotlightDialog'
import { ClockChip } from './ClockChip'
import type { TimeOfDay } from '@shared/calendar'
import { contextSplit } from '../contextSplit'
import { CheckpointsDialog } from './CheckpointsDialog'
import { StoryDialog } from './StoryDialog'
import { PersonaFields, type PlayerForm } from './PersonaFields'
import { Portrait } from './Portrait'
import { api, call } from '../api'
import { CharacterDialog } from './CharacterDialog'
import { Modal } from './Modal'
import { NovelView } from './NovelView'
import { CgDialog } from './CgDialog'
import { CgGallery } from './CgGallery'
import { ChatFinder, type FinderTab } from './ChatFinder'
import { PromptPreviewDialog } from './PromptPreviewDialog'
import { ShortcutsDialog } from './ShortcutsDialog'
import { DirectorNoteDialog } from './DirectorNoteDialog'
import { ChoicesPanel, type ChoicesState } from './ChoicesPanel'
import { ExportStoryDialog } from './ExportStoryDialog'
import { VersionsDialog } from './VersionsDialog'
import { ReplyLengthButton } from './ReplyLengthButton'
import { ReadAloudButton } from './ReadAloudButton'
import { speechText } from '@shared/speech'
import type { ReplyLength } from '@shared/replyLength'
import { isWeatherChoice, type WeatherChoice } from '@shared/weather'
import { sessionBreaks } from '@shared/sessions'
import { chapterStarts, chapterWord, chaptersOf } from '@shared/chapters'
import { ChapterList } from './ChapterList'
import { ChapterDialog } from './ChapterDialog'
import { preview as messagePreview } from '@shared/messagePreview'
import { InterludeDialog } from './InterludeDialog'
import { DiaryDialog } from './DiaryDialog'
import { QuickLookCard, QuickLookContext, type QuickLookTarget } from './QuickLook'
import { BREAK_HOURS, RecapCard, WelcomeBackStrip, type RecapState } from './RecapCard'
import '../styles/comfort.css'
import '../styles/cg.css'
import '../styles/qol.css'
import '../styles/chapters.css'
import { CharacterPortraitsContext, NarratedText, RoleplayText, WornOutfitsContext } from './RoleplayText'
import { buildPages, outfitsByMessage } from '@shared/novelScene'
import { outfitsOf } from '@shared/outfits'
import { loadStageChoices } from './StageMenu'
import type { Notify } from './Toasts'

interface Streaming {
  requestId: string
  /** The message being answered; the visible chat is cut off after it while streaming. */
  parentId: string
  text: string
  /** Continue: the reply being written is a longer copy of an existing one. */
  continued?: boolean
  /** A "Meanwhile..." interlude is being written. */
  interlude?: boolean
}

/** Impersonate is writing your next message into the message box. */
interface Impersonating {
  requestId: string
  /** What was in the box before, given back if it fails. */
  before: string
}

/** Rough size of a text in tokens, like the app's own estimate (about 3.5 letters per token). */
function roughTokens(text: string): number {
  return Math.ceil(text.length / 3.5)
}

/** Where an unsent message is kept, so it is still there when you come back to the chat. */
const draftKey = (conversationId: string) => `worldkeeper:draft:${conversationId}`

/** A short, plain preview of a reply for the "reply finished" notification. */
function replyPreview(text: string): string {
  const plain = text
    .replace(/^\s*\(([^)\n]{1,60})\)\s*(\[[^\]\n]{1,30}\])?\s*$/gm, '')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > 140 ? `${plain.slice(0, 139)}…` : plain
}

/** True when a key was pressed inside a text field (so letters and arrows belong to it). */
function inTextField(target: EventTarget | null): boolean {
  return !!(target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')
}

interface ChatViewProps {
  conversationId: string
  notify: Notify
  /** Called when something the chat list shows (title, message count) changed. */
  onChanged: () => void
  /** Called after the chat was moved to Recently deleted. */
  onDeleted: () => void
}

export function ChatView({ conversationId, notify, onChanged, onDeleted }: ChatViewProps) {
  const [view, setView] = useState<ConversationView | null>(null)
  const [streaming, setStreaming] = useState<Streaming | null>(null)
  // Your unsent message survives switching chats and restarting the app.
  const [draft, setDraft] = useState(() => localStorage.getItem(draftKey(conversationId)) ?? '')
  useEffect(() => {
    if (draft) localStorage.setItem(draftKey(conversationId), draft)
    else localStorage.removeItem(draftKey(conversationId))
  }, [conversationId, draft])
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [dialog, setDialog] = useState<
    'character' | 'rename' | 'delete' | 'player' | 'story' | 'memories' | 'bonds' | 'spotlight' | 'checkpoints' | 'prompt' | 'shortcuts' | 'director' | 'export' | 'interlude' | null
  >(null)
  /** Character diaries window: open, and whose diary to show first. */
  const [diaries, setDiaries] = useState<{ characterId: string | null } | null>(null)
  /** Search and bookmarks panel. */
  const [finder, setFinder] = useState<FinderTab | null>(null)
  const [bookmarks, setBookmarks] = useState<BookmarkView[]>([])
  /** Chapter breaks of this chat (on every version), the chapter window, and the chapter to export. */
  const [chapterBreaks, setChapterBreaks] = useState<ChapterBreakView[]>([])
  const [chapterEdit, setChapterEdit] = useState<{ number: number; endMessageId: string; breakId: string | null; title: string; summary: string } | null>(null)
  const [exportChapter, setExportChapter] = useState<number | null>(null)
  const [impersonating, setImpersonating] = useState<Impersonating | null>(null)
  /** VN choices: ideas for what you could do next (not saved). */
  const [choices, setChoices] = useState<ChoicesState | null>(null)
  const choicesRef = useRef<ChoicesState | null>(null)
  choicesRef.current = choices
  /** "Previously on…": the recap card, and the welcome-back strip after a break. */
  const [recap, setRecap] = useState<RecapState | null>(null)
  const recapRef = useRef<RecapState | null>(null)
  recapRef.current = recap
  /** The versions picker: every version of this message side by side. */
  const [versionsOf, setVersionsOf] = useState<string | null>(null)
  /** The ⋯ menu in the header. */
  const [moreOpen, setMoreOpen] = useState(false)
  useEffect(() => {
    if (!moreOpen) return
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest?.('.header-more')) setMoreOpen(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [moreOpen])
  /** Character quick-look: the card for a name you clicked in the story. */
  const [quickLook, setQuickLook] = useState<QuickLookTarget | null>(null)
  const openQuickLook = useCallback((speaker: string, anchor: DOMRect) => setQuickLook({ speaker, anchor }), [])
  const [welcome, setWelcome] = useState<{ since: string; saved: RecapView | null } | null>(null)
  const welcomeChecked = useRef(false)
  const impersonatingRef = useRef<Impersonating | null>(null)
  /** A message to briefly light up after jumping to it (chat view). */
  const [flashId, setFlashId] = useState<string | null>(null)
  /** Tells visual novel mode to go to a message (the number makes each jump new). */
  const [novelJump, setNovelJump] = useState<{ messageId: string; seq: number } | null>(null)
  /** A jump that waits until the chat has switched to the version of the story with that message. */
  const pendingJump = useRef<string | null>(null)
  /** Which memories the narrator used for the newest reply (since the app started). */
  const [picks, setPicks] = useState<MemoryPicksView | null>(null)
  const [deleting, setDeleting] = useState<MessageView | null>(null)
  const [scan, setScan] = useState<MemoryScanStatus | null>(null)
  const [scanChars, setScanChars] = useState(0)
  const [ctx, setCtx] = useState<ContextStatus | null>(null)
  /** Progress of a context refresh of this chat, while one runs. */
  const [refresh, setRefresh] = useState<{ phase: ContextPhase; chars: number; replyWaiting: boolean } | null>(null)
  /** This universe's characters who have a portrait, shown beside their lines. */
  const [portraits, setPortraits] = useState<CharacterPortrait[]>([])
  /** Places with a scene background, and this chat's own choice (visual novel mode). */
  const [places, setPlaces] = useState<ScenePlace[]>([])
  const [backgroundPin, setBackgroundPin] = useState<BackgroundPin>(null)
  /** The CG shown over the visual novel stage, the CG window (with the message it is for), and the gallery. */
  const [cg, setCg] = useState<CgView | null>(null)
  const [makingCg, setMakingCg] = useState<{ messageId: string | null } | null>(null)
  const [cgGallery, setCgGallery] = useState(false)
  /** Visual novel mode on or off; remembered in settings for every chat. */
  const [novel, setNovel] = useState(false)
  /** Visual novel typewriter and Auto speeds (Settings → Interface). */
  const [playback, setPlayback] = useState({ text: 5, auto: 5, weather: true, readAloud: false })
  // A pinned weather is a small display choice, so it lives with the drafts in
  // this computer's local storage rather than in the world's database.
  const weatherKey = `worldkeeper:weather:${conversationId}`
  const [weatherChoice, setWeatherChoice] = useState<WeatherChoice>('auto')
  useEffect(() => {
    const saved = localStorage.getItem(weatherKey)
    setWeatherChoice(isWeatherChoice(saved) ? saved : 'auto')
  }, [weatherKey])
  const pinWeather = useCallback(
    (choice: WeatherChoice) => {
      setWeatherChoice(choice)
      if (choice === 'auto') localStorage.removeItem(weatherKey)
      else localStorage.setItem(weatherKey, choice)
    },
    [weatherKey]
  )
  const streamingRef = useRef<Streaming | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)

  const loadPicks = useCallback(() => {
    void call(api.memoryPicks(conversationId))
      .then(setPicks)
      .catch(() => setPicks(null))
  }, [conversationId])
  useEffect(loadPicks, [loadPicks])
  const closeDialog = useCallback(() => setDialog(null), [])
  // The story's time of day in this chat (from its clock), for visual novel mode.
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDay | null>(null)
  const bondsError = useCallback((message: string) => notify(message, 'error'), [notify])
  // How many characters the next spotlight note names (the number on the Spotlight button).
  const [spotlightDue, setSpotlightDue] = useState(0)
  const spotlightKey = view && view.mode === 'narrator' ? `${view.id}:${view.messages.length}:${view.messages.at(-1)?.id ?? ''}` : ''
  useEffect(() => {
    if (!spotlightKey) return setSpotlightDue(0)
    let live = true
    void call(api.getSpotlight(conversationId))
      .then((v) => live && setSpotlightDue(v.picks.length))
      .catch(() => live && setSpotlightDue(0))
    return () => {
      live = false
    }
  }, [spotlightKey, conversationId])
  // Outfits in the classic view: what each character wears at each message (see shared/outfits.ts).
  // Only worked out when someone has more than one outfit.
  const wornByMessage = useMemo(() => {
    if (!view || !portraits.some((p) => outfitsOf(p).length >= 2)) return null
    const pages = buildPages(
      view.messages.map((m) => ({ id: m.id, role: m.role, content: m.content, speakerName: m.speakerName, speakerPortrait: m.speakerPortrait })),
      view.userName
    )
    return outfitsByMessage(pages, portraits, loadStageChoices(conversationId))
    // A new layout (Who's here in visual novel mode) re-reads the manual choices.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, portraits, conversationId, novel])
  const wornAt = useCallback(
    (messageId?: string) => {
      if (!wornByMessage) return undefined
      if (messageId) return wornByMessage.get(messageId)
      const last = view?.messages.at(-1)?.id
      return last ? wornByMessage.get(last) : undefined
    },
    [wornByMessage, view]
  )
  /** After a rewind or route switch: the chat, the CG on screen and the world all changed. */
  const afterRewind = useCallback(
    (message: string) => {
      setEditing(null)
      stickToBottom.current = true
      void call(api.getConversation(conversationId))
        .then((next) => {
          setView(next)
          onChanged()
        })
        .catch((e: Error) => notify(e.message, 'error'))
      void call(api.getShownCg(conversationId))
        .then(setCg)
        .catch(() => {})
      notify(message, 'info')
    },
    [conversationId, notify, onChanged]
  )

  useEffect(() => {
    setView(null)
    setEditing(null)
    setFinder(null)
    setBookmarks([])
    setChapterBreaks([])
    void call(api.getConversation(conversationId))
      .then(setView)
      .catch((e: Error) => notify(e.message, 'error'))
  }, [conversationId, notify])

  // Loaded when the chat opens, and again when you come back to the window (for
  // example after adding a portrait on World memory).
  useEffect(() => {
    const load = () => {
      void call(api.listCharacterPortraits())
        .then(setPortraits)
        .catch(() => setPortraits([]))
      void call(api.listScenePlaces())
        .then(setPlaces)
        .catch(() => setPlaces([]))
    }
    setBackgroundPin(null)
    void call(api.getBackgroundPin(conversationId))
      .then(setBackgroundPin)
      .catch(() => {})
    setCg(null)
    setMakingCg(null)
    setCgGallery(false)
    void call(api.getShownCg(conversationId))
      .then(setCg)
      .catch(() => {})
    load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [conversationId])

  useEffect(() => {
    void call(api.getSettings())
      .then((s) => {
        setNovel(s.interface.chatLayout === 'novel')
        setPlayback({ text: s.interface.novelTextSpeed, auto: s.interface.novelAutoSpeed, weather: s.interface.novelWeather, readAloud: s.interface.readAloudAuto })
      })
      .catch(() => {})
  }, [])

  const toggleNovel = () => {
    const next = !novel
    setNovel(next)
    void call(api.saveSettings({ interface: { chatLayout: next ? 'novel' : 'classic' } })).catch((e: Error) =>
      notify(e.message, 'error')
    )
  }

  // Streamed text arrives as events from the main process.
  useEffect(
    () =>
      api.onChatStream((event) => {
        // Impersonate writes straight into your message box.
        if (impersonatingRef.current?.requestId === event.requestId) {
          setDraft(event.text)
          return
        }
        const current = streamingRef.current
        if (!current || current.requestId !== event.requestId) return
        const next = { ...current, text: event.text }
        streamingRef.current = next
        setStreaming(next)
      }),
    []
  )

  // Bookmarks, re-read when the chat changes (a bookmark can be on another version of the story).
  const loadBookmarks = useCallback(() => {
    void call(api.listBookmarks(conversationId))
      .then(setBookmarks)
      .catch(() => setBookmarks([]))
  }, [conversationId])
  useEffect(() => {
    if (view) loadBookmarks()
  }, [view, loadBookmarks])
  // Chapter breaks, re-read with the chat too (a break can be on another version of the story).
  const loadChapters = useCallback(() => {
    void call(api.listChapters(conversationId))
      .then(setChapterBreaks)
      .catch(() => setChapterBreaks([]))
  }, [conversationId])
  useEffect(() => {
    if (view) loadChapters()
  }, [view, loadChapters])

  // After switching to another version of the story for a bookmark, go to it.
  useEffect(() => {
    const id = pendingJump.current
    if (!id || !view?.messages.some((m) => m.id === id)) return
    pendingJump.current = null
    showMessage(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  // How many messages have not been read for memories yet. Re-checked whenever the chat changes.
  const refreshScan = useCallback(() => {
    void call(api.scanStatus(conversationId))
      .then(setScan)
      .catch(() => setScan(null))
  }, [conversationId])
  useEffect(() => {
    if (view) refreshScan()
  }, [view, refreshScan])

  // Progress of scans of this chat, including automatic ones started after a reply.
  useEffect(
    () =>
      api.onMemoryScan((event) => {
        if (event.conversationId !== conversationId) return
        if (event.state === 'running') {
          setScan((s) => (s ? { ...s, running: true } : s))
          setScanChars(event.progressChars ?? 0)
        } else {
          setScanChars(0)
          refreshScan()
        }
      }),
    [conversationId, refreshScan]
  )

  // How full the context is, and the summary in use for the branch on screen.
  const changeReplyLength = useCallback(
    async (next: ReplyLength) => {
      try {
        await call(api.setReplyLength(conversationId, next))
        setView((v) => (v && v.id === conversationId ? { ...v, replyLength: next } : v))
      } catch (err) {
        notify(String((err as Error).message ?? err), 'error')
      }
    },
    [conversationId, notify]
  )

  const refreshCtx = useCallback(() => {
    void call(api.contextStatus(conversationId))
      .then((status) => {
        setCtx(status)
        if (!status.running) setRefresh(null)
        else setRefresh((r) => r ?? { phase: status.phase ?? 'memories', chars: 0, replyWaiting: false })
      })
      .catch(() => setCtx(null))
  }, [conversationId])
  useEffect(() => {
    if (view) refreshCtx()
  }, [view, refreshCtx])

  // Context refresh progress, including automatic ones started after a reply.
  useEffect(
    () =>
      api.onContextEvent((event) => {
        if (event.conversationId !== conversationId) return
        if (event.state === 'running') {
          setRefresh((r) => ({
            phase: event.phase ?? r?.phase ?? 'memories',
            chars: event.phase === 'summary' ? (event.progressChars ?? r?.chars ?? 0) : 0,
            replyWaiting: (r?.replyWaiting ?? false) || !!event.replyWaiting
          }))
          return
        }
        setRefresh(null)
        if (event.state === 'done') {
          const pending = event.summary?.pendingProposals ?? 0
          notify(
            'Context refreshed: older messages are summed up in Story so far. Your chat is unchanged.' +
              (pending > 0 ? ` ${pending} memory suggestion${pending === 1 ? ' is' : 's are'} waiting in Memory review.` : '') +
              (event.warning ? ` ${event.warning}` : '')
          )
        } else if (event.state === 'failed') {
          notify(`The context refresh failed, so nothing was changed. ${event.error ?? ''}`, 'error')
        }
        refreshCtx()
        refreshScan()
      }),
    [conversationId, notify, refreshCtx, refreshScan]
  )

  const refreshContext = async () => {
    setRefresh({ phase: 'memories', chars: 0, replyWaiting: false })
    try {
      await call(api.refreshContext(conversationId))
    } catch (e) {
      // Cancelling is reported by the event; other problems are shown here once.
      const message = (e as Error).message
      if (!/cancelled/i.test(message)) notify(message, 'error')
    } finally {
      refreshCtx()
    }
  }

  const findMemories = async () => {
    setScan((s) => (s ? { ...s, running: true } : s))
    try {
      const r = await call(api.scanConversation(conversationId))
      if (r.cancelled) notify('Memory scan cancelled. Nothing was saved.')
      else {
        const found =
          r.proposalsCreated > 0
            ? `Found ${r.proposalsCreated} suggestion${r.proposalsCreated === 1 ? '' : 's'} in ${r.scannedMessages} message${r.scannedMessages === 1 ? '' : 's'}. Review them in Memory review.`
            : `No new facts found in ${r.scannedMessages} message${r.scannedMessages === 1 ? '' : 's'}.`
        const skipped = r.dropped > 0 ? ` ${r.dropped} unusable suggestion${r.dropped === 1 ? ' was' : 's were'} skipped.` : ''
        const more = r.remainingMessages > 0 ? ` ${r.remainingMessages} more messages to read: press Find memories again.` : ''
        notify(found + skipped + more)
      }
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      refreshScan()
    }
  }

  // Keep the newest message in view, unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [view, streaming])

  const busy = streaming !== null || impersonating !== null
  /** An interlude goes after a narrator reply (so the story is not left waiting for one). */
  const canInterlude = !busy && view?.mode === 'narrator' && view.messages.at(-1)?.role === 'assistant'

  const run = async (action: () => Promise<ConversationView>) => {
    try {
      const next = await action()
      setView(next)
      onChanged()
      return next
    } catch (e) {
      notify((e as Error).message, 'error')
      return null
    }
  }

  const generate = async (parentId: string) => {
    const s: Streaming = { requestId: crypto.randomUUID(), parentId, text: '' }
    stopChoices()
    streamingRef.current = s
    setStreaming(s)
    stickToBottom.current = true
    const next = await run(() => call(api.generateReply({ requestId: s.requestId, conversationId, parentId })))
    streamingRef.current = null
    setStreaming(null)
    loadPicks()
    if (next) tellReplyFinished(next)
  }

  /** If you are in another window, the taskbar blinks (or a notification shows; see Settings). */
  const tellReplyFinished = (next: ConversationView) => {
    const reply = next.messages.at(-1)
    if (!reply || reply.role !== 'assistant' || document.hasFocus()) return
    void call(api.replyFinished(next.title, replyPreview(reply.content))).catch(() => {})
  }

  /**
   * "Meanwhile...": the narrator writes a scene somewhere else after `parentId`. If that
   * message already has a reply, the interlude becomes another version beside it.
   */
  const writeInterlude = async (parentId: string, focus: string) => {
    const s: Streaming = { requestId: crypto.randomUUID(), parentId, text: '', interlude: true }
    stopChoices()
    streamingRef.current = s
    setStreaming(s)
    stickToBottom.current = true
    const next = await run(() => call(api.writeInterlude({ requestId: s.requestId, conversationId, parentId, focus })))
    streamingRef.current = null
    setStreaming(null)
    if (next) tellReplyFinished(next)
  }

  /** Reroll: another version of a reply (or of an interlude, about the same thing). */
  const reroll = (m: MessageView) => {
    if (!m.parentId) return
    if (m.generation?.interlude) void writeInterlude(m.parentId, m.generation.interlude.focus)
    else void generate(m.parentId)
  }

  /** Continue: the AI writes more of its newest reply. The longer text becomes a new version. */
  const continueReply = async () => {
    const target = view?.messages.at(-1)
    if (!view || busy || !target || target.role !== 'assistant' || target.generation?.interlude) return
    const s: Streaming = { requestId: crypto.randomUUID(), parentId: target.parentId ?? '', text: target.content, continued: true }
    streamingRef.current = s
    setStreaming(s)
    stickToBottom.current = true
    const next = await run(() => call(api.continueReply({ requestId: s.requestId, conversationId, messageId: target.id })))
    streamingRef.current = null
    setStreaming(null)
    loadPicks()
    if (next) tellReplyFinished(next)
  }

  /** Impersonate: the AI writes your next message into the box, building on what you typed. */
  const impersonate = async () => {
    if (!view || busy) return
    const job: Impersonating = { requestId: crypto.randomUUID(), before: draft }
    impersonatingRef.current = job
    setImpersonating(job)
    try {
      const text = await call(api.impersonate({ requestId: job.requestId, conversationId, hint: draft }))
      setDraft(text ?? job.before)
    } catch (e) {
      setDraft(job.before)
      notify((e as Error).message, 'error')
    } finally {
      impersonatingRef.current = null
      setImpersonating(null)
    }
    // Ready to edit: put the cursor at the end of the text.
    requestAnimationFrame(() => {
      const box = document.querySelector<HTMLTextAreaElement>('.composer-input')
      if (box) {
        box.focus()
        box.setSelectionRange(box.value.length, box.value.length)
      }
    })
  }

  // When the chat opens after a long break, offer a "Previously on…" recap (once).
  useEffect(() => {
    if (!view || welcomeChecked.current) return
    welcomeChecked.current = true
    const last = view.messages.at(-1)
    if (!last || view.messages.length < 3) return
    if (Date.now() - new Date(last.createdAt).getTime() < BREAK_HOURS * 3_600_000) return
    void call(api.savedRecap(conversationId))
      .then((saved) => setWelcome({ since: last.createdAt, saved }))
      .catch(() => setWelcome({ since: last.createdAt, saved: null }))
  }, [view, conversationId])

  /** Shows the saved recap if it is up to date; otherwise asks the AI for a new one. */
  const openRecap = async (fresh = false) => {
    if (!view || streamingRef.current || impersonatingRef.current) return
    if (recapRef.current && 'writing' in recapRef.current) return
    setWelcome(null)
    const lastId = view.messages.at(-1)?.id
    if (!fresh) {
      const saved = await call(api.savedRecap(conversationId)).catch(() => null)
      if (saved && saved.upToMessageId === lastId) return setRecap({ recap: saved, stale: false })
    }
    const requestId = crypto.randomUUID()
    setRecap({ writing: requestId })
    try {
      const written = await call(api.writeRecap({ requestId, conversationId }))
      setRecap((r) => (r && 'writing' in r && r.writing === requestId ? (written ? { recap: written, stale: false } : null) : r))
    } catch (e) {
      setRecap((r) => (r && 'writing' in r && r.writing === requestId ? null : r))
      notify((e as Error).message, 'error')
    }
  }
  const closeRecap = () => {
    const r = recapRef.current
    if (r && 'writing' in r) void call(api.stopGeneration(r.writing))
    setRecap(null)
  }

  /** VN choices: asks the AI for a few things you could do next. */
  const askChoices = async () => {
    if (!view || streamingRef.current || impersonatingRef.current) return
    if (choicesRef.current && !choicesRef.current.list) return // already thinking
    const job: ChoicesState = { requestId: crypto.randomUUID(), list: null }
    setChoices(job)
    try {
      const list = await call(api.suggestChoices({ requestId: job.requestId, conversationId }))
      setChoices((c) => (c?.requestId === job.requestId ? (list.length ? { ...job, list } : null) : c))
    } catch (e) {
      setChoices((c) => (c?.requestId === job.requestId ? null : c))
      notify((e as Error).message, 'error')
    }
  }
  const pickChoice = (choice: string, sendNow: boolean) => {
    setChoices(null)
    if (sendNow) {
      void send(choice)
      return
    }
    setDraft(choice)
    requestAnimationFrame(() => {
      const box = document.querySelector<HTMLTextAreaElement>('.composer-input')
      if (box) {
        box.focus()
        box.setSelectionRange(box.value.length, box.value.length)
      }
    })
  }
  const stopChoices = () => {
    const c = choicesRef.current
    if (c && !c.list) void call(api.stopGeneration(c.requestId))
    setChoices(null)
  }

  /** Stops whatever the AI is writing: a reply, a continuation or an impersonation. */
  const stopWriting = () => {
    if (streamingRef.current) void call(api.stopGeneration(streamingRef.current.requestId))
    if (impersonatingRef.current) void call(api.stopGeneration(impersonatingRef.current.requestId))
  }

  /**
   * Flips through the versions of the newest reply. Going right from the last version
   * writes a new one, like swiping.
   */
  const flipVersion = (direction: -1 | 1) => {
    const target = view?.messages.at(-1)
    if (!view || busy || !target || target.role !== 'assistant') return
    const to = target.siblingIndex - 1 + direction
    if (to < 0) return
    if (to >= target.siblingCount) {
      reroll(target)
      return
    }
    const id = target.siblingIds[to]
    if (novel) setNovelJump({ messageId: id, seq: Date.now() })
    void run(() => call(api.selectBranch(conversationId, id)))
  }

  /** Scrolls to a message and lights it up (or, in visual novel mode, goes to its page). */
  const showMessage = (messageId: string) => {
    if (novel) {
      // The panel would cover the stage, so it closes once you have picked.
      setFinder(null)
      setNovelJump({ messageId, seq: Date.now() })
      return
    }
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`)
    if (!el) return
    stickToBottom.current = false
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setFlashId(null)
    requestAnimationFrame(() => setFlashId(messageId))
  }

  /** Goes to a search result or bookmark, switching to its version of the story if needed. */
  const jumpTo = (messageId: string, onScreen: boolean) => {
    if (onScreen || view?.messages.some((m) => m.id === messageId)) {
      showMessage(messageId)
      return
    }
    if (busy) return notify('Wait for the reply to finish first.', 'error')
    pendingJump.current = messageId
    void run(() => call(api.selectBranch(conversationId, messageId))).then(() =>
      notify('Switched to the version of the story with that moment.')
    )
  }

  const bookmarkFor = (messageId: string) => bookmarks.find((b) => b.messageId === messageId) ?? null
  const toggleBookmark = (m: MessageView) => {
    const existing = bookmarkFor(m.id)
    void call(existing ? api.removeBookmark(conversationId, existing.id) : api.addBookmark(conversationId, m.id))
      .then((list) => {
        setBookmarks(list)
        if (!existing) notify('Bookmarked. Find it in Bookmarks (Ctrl+B), where you can give it a name.')
      })
      .catch((e: Error) => notify(e.message, 'error'))
  }

  /** Opens the chapter window to end the chapter at a message (or edit the break already there). */
  const endChapterAt = (messageId: string) => {
    if (!view) return
    const existing = chapterBreaks.find((b) => b.messageId === messageId)
    const index = view.messages.findIndex((m) => m.id === messageId)
    if (index < 0) return
    const upTo = view.messages.slice(0, index + 1)
    const { chapters } = chaptersOf(upTo, chapterBreaks.filter((b) => b.onScreen && b.messageId !== messageId))
    setChapterEdit({
      number: chapters.at(-1)?.number ?? 1,
      endMessageId: messageId,
      breakId: existing?.id ?? null,
      title: existing?.title ?? '',
      summary: existing?.summary ?? ''
    })
  }
  const saveChapter = async (title: string, summary: string) => {
    if (!chapterEdit) return
    const list = chapterEdit.breakId
      ? await call(api.updateChapter(conversationId, chapterEdit.breakId, { title, summary }))
      : await call(api.addChapter(conversationId, chapterEdit.endMessageId, title, summary))
    setChapterBreaks(list)
    const wasNew = !chapterEdit.breakId
    const number = chapterEdit.number
    const atEnd = chapterEdit.endMessageId === view?.messages.at(-1)?.id
    setChapterEdit(null)
    notify(
      wasNew
        ? atEnd
          ? `${chapterWord(number)} ends here. ${chapterWord(number + 1)} begins with your next message.`
          : `${chapterWord(number)} now ends at that message.`
        : 'Chapter saved.'
    )
    refreshCtx()
  }
  const joinChapter = (b: ChapterBreakView) => {
    void call(api.removeChapter(conversationId, b.id))
      .then((list) => {
        setChapterBreaks(list)
        notify('Chapter break removed. The two chapters are one again; no messages were deleted.')
      })
      .catch((e: Error) => notify(e.message, 'error'))
  }

  // Chat shortcuts (see ShortcutsDialog for the list). Visual novel mode adds its own
  // for paging; these use Alt or Ctrl, so the two never clash.
  const shortcuts = useRef<(e: KeyboardEvent) => void>(() => {})
  shortcuts.current = (e: KeyboardEvent) => {
    if (!view) return
    const dialogOpen = !!document.querySelector('.modal-backdrop')
    const key = e.key.toLowerCase()
    if (e.key === 'Escape' && (streamingRef.current || impersonatingRef.current) && !dialogOpen) {
      e.preventDefault()
      stopWriting()
      return
    }
    if (dialogOpen) return
    if (recapRef.current) {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeRecap()
      }
      return
    }
    if (choicesRef.current) {
      const c = choicesRef.current
      if (e.key === 'Escape') {
        e.preventDefault()
        stopChoices()
        return
      }
      const n = Number(e.key)
      if (c.list && n >= 1 && n <= c.list.length && !inTextField(e.target) && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault()
        pickChoice(c.list[n - 1], e.shiftKey)
        return
      }
    }
    if (e.key === 'Escape' && finder) {
      e.preventDefault()
      setFinder(null)
      return
    }
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && !e.shiftKey && !e.altKey && key === 'f') {
      e.preventDefault()
      setFinder('search')
    } else if (ctrl && !e.shiftKey && !e.altKey && key === 'b') {
      e.preventDefault()
      setFinder((f) => (f === 'bookmarks' ? null : 'bookmarks'))
    } else if (ctrl && !e.shiftKey && !e.altKey && key === 'j') {
      e.preventDefault()
      setFinder((f) => (f === 'chapters' ? null : 'chapters'))
    } else if (ctrl && e.shiftKey && key === 'p') {
      e.preventDefault()
      setDialog('prompt')
    } else if ((ctrl && key === '/') || (e.key === '?' && !inTextField(e.target))) {
      e.preventDefault()
      setDialog('shortcuts')
    } else if (e.altKey && !ctrl && !e.shiftKey) {
      if (key === 'c') {
        e.preventDefault()
        void continueReply()
      } else if (key === 'i') {
        e.preventDefault()
        void impersonate()
      } else if (key === 'v') {
        e.preventDefault()
        const target = view.messages.at(-1)
        if (target && target.siblingCount > 1) setVersionsOf(target.id)
      } else if (key === 'p') {
        e.preventDefault()
        void openRecap()
      } else if (key === 'o') {
        e.preventDefault()
        void askChoices()
      } else if (key === 'm') {
        e.preventDefault()
        if (view.mode === 'narrator' && !busy && view.messages.at(-1)?.role === 'assistant') setDialog('interlude')
      } else if (key === 'd') {
        e.preventDefault()
        if (view.messages.length > 0) setDiaries({ characterId: null })
      } else if (key === 'r') {
        e.preventDefault()
        const target = view.messages.at(-1)
        if (!busy && target?.role === 'assistant' && target.parentId) reroll(target)
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        flipVersion(e.key === 'ArrowLeft' ? -1 : 1)
      }
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => shortcuts.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const send = async (chosen?: string) => {
    const text = typeof chosen === 'string' ? chosen : draft
    if (!view || busy || !text.trim()) return
    setChoices(null)
    if (typeof chosen !== 'string') setDraft('')
    stickToBottom.current = true
    const next = await run(() => call(api.sendMessage(conversationId, view.messages.at(-1)?.id ?? null, text)))
    if (!next) return setDraft(text) // give the text back if sending failed (or the choice, to try again)
    await generate(next.messages.at(-1)!.id)
  }

  const saveEdit = async () => {
    if (!editing) return
    const original = view?.messages.find((m) => m.id === editing.id)
    const next = await run(() => call(api.editMessage(conversationId, editing.id, editing.text)))
    setEditing(null)
    // Editing your own message asks the character to answer the new version.
    if (next && original?.role === 'user') await generate(next.messages.at(-1)!.id)
  }

  if (!view) return <div className="chat-main" />

  // While a reply is streaming, show the chat only up to the message being answered.
  let messages = view.messages
  if (streaming) {
    const cut = messages.findIndex((m) => m.id === streaming.parentId)
    messages = messages.slice(0, cut + 1)
  }
  const last = view.messages.at(-1)
  const character = view.character
  const narrated = view.mode === 'narrator'
  const bookmarkedIds = new Set(bookmarks.map((b) => b.messageId))
  const sessions = sessionBreaks(view.messages)
  const visibleBreaks = chapterBreaks.filter((b) => b.onScreen)
  const chapterList = chaptersOf(view.messages, visibleBreaks).chapters
  const starts = chapterStarts(view.messages, visibleBreaks)
  const chapterEnds = new Map(visibleBreaks.map((b) => [b.messageId, b]))
  const endNumbers = new Map(chapterList.filter((c) => c.ended).map((c) => [c.lastMessageId, c.number]))
  const novelChapterStarts = new Map([...starts].map(([id, c]) => [id, { number: c.number, title: c.title }]))
  const aiName = narrated ? 'Narrator' : (character?.name ?? 'Narrator')
  const aiSeed = narrated ? 'narrator' : (character?.id ?? 'ai')
  const composerPlaceholder = narrated
    ? `What does ${view.userName} do or say?  (Enter to send, Shift+Enter for a new line)`
    : character
      ? `Message ${character.name}…  (Enter to send, Shift+Enter for a new line)`
      : 'Message…'

  return (
    <QuickLookContext.Provider value={openQuickLook}>
    <div className="chat-main">
      <header className="chat-header">
        <div className="chat-header-title">
          <h2 title={view.title}>{view.title}</h2>
          <span className="muted small">
            {narrated ? 'Told by the narrator' : character ? `with ${character.name}` : ''}
          </span>
        </div>
        <div className="header-actions">
          {scan?.running ? (
            <span className="scan-running">
              <span className="typing"><i /><i /><i /></span>
              <span className="small muted">
                Reading for memories{scanChars > 0 ? ` · ${scanChars.toLocaleString()} chars` : '…'}
              </span>
              <button className="icon-button tiny" onClick={() => void call(api.cancelScan(conversationId))} title="Cancel the scan">
                <X size={13} />
              </button>
            </span>
          ) : (
            <button
              className="button small"
              onClick={findMemories}
              disabled={busy || !scan || scan.unscannedMessages === 0}
              title={
                scan && scan.unscannedMessages === 0
                  ? 'Every message has been read for memories'
                  : 'Ask the AI to suggest facts from the new messages. Nothing is saved until you approve it.'
              }
            >
              <Brain size={14} /> Find memories
              {scan && scan.unscannedMessages > 0 && <span className="nav-badge">{scan.unscannedMessages} new</span>}
            </button>
          )}
          {ctx && (
            <button
              className="button small context-chip"
              onClick={() => setDialog('story')}
              title={`Context about ${ctx.percent}% full: ≈ ${ctx.usedTokens.toLocaleString()} of ${ctx.budgetTokens.toLocaleString()} tokens the narrator can read (the rest is kept for its reply).${contextSplit(ctx)} Click for Story so far and Refresh context.`}
            >
              <Layers size={14} /> {ctx.summary ? 'Story so far' : 'Context'}
              <span className="context-meter">
                <span
                  className={`context-meter-fill${ctx.percent >= ctx.thresholdPercent ? ' high' : ''}`}
                  style={{ width: `${Math.min(100, ctx.percent)}%` }}
                />
              </span>
              <span className="small muted">{Math.min(ctx.percent, 999)}%</span>
            </button>
          )}
          <ClockChip conversationId={conversationId} refreshKey={`${messages.length}:${scan?.running ? 1 : 0}`} notify={notify} onTime={setTimeOfDay} />
          {view.mode === 'narrator' && (
            <button
              className="button small"
              onClick={() => setDialog('spotlight')}
              title={
                spotlightDue
                  ? `Spotlight: ${spotlightDue} character${spotlightDue === 1 ? ' has' : 's have'} been away a while; the narrator will be nudged to bring them back`
                  : 'Spotlight: who has been away from the story the longest'
              }
            >
              <Megaphone size={14} /> Spotlight{spotlightDue > 0 && <span className="spotlight-count">{spotlightDue}</span>}
            </button>
          )}
          <button
            className="button small"
            onClick={() => setDialog('bonds')}
            title={`How the characters feel about ${view.userName} in this chat`}
          >
            <HeartHandshake size={14} /> Bonds
          </button>
          <button
            className="button small"
            onClick={() => setDialog('checkpoints')}
            title="Save this moment, or go back to an earlier one: the chat and the world together"
          >
            <Flag size={14} /> Checkpoints
          </button>
          <button
            className={`button small vn-toggle${novel ? ' active' : ''}`}
            onClick={toggleNovel}
            aria-pressed={novel}
            title={novel ? 'Back to the normal chat view' : 'Visual novel mode: portraits on a stage, one line at a time'}
          >
            {novel ? <MessagesSquare size={14} /> : <BookOpen size={14} />} {novel ? 'Chat view' : 'Visual novel'}
          </button>
          <button
            className="button small player-chip"
            onClick={() => setDialog('player')}
            disabled={busy}
            title="Change your name or character in this chat"
          >
            {view.personaPortrait ? (
              <img className="player-chip-portrait" src={view.personaPortrait} alt="" draggable={false} />
            ) : (
              <UserRound size={14} />
            )}{' '}
            {view.userName}
          </button>
          {!narrated && character && (
            <button className="button small" onClick={() => setDialog('character')} title="Edit the character card">
              <Pencil size={14} /> Character
            </button>
          )}
          <span className="header-tools">
            <button
              className={`icon-button${view.directorNote ? ' active' : ''}`}
              onClick={() => setDialog('director')}
              title={view.directorNote ? `Director's note: ${view.directorNote}` : "Director's note: steer the narrator without writing it into the story"}
            >
              <Clapperboard size={15} />
              {view.directorNote && <span className="icon-dot" />}
            </button>
            <button
              className={`icon-button${finder === 'search' ? ' active' : ''}`}
              onClick={() => setFinder((f) => (f === 'search' ? null : 'search'))}
              title="Search this chat (Ctrl+F)"
            >
              <Search size={15} />
            </button>
            <button
              className={`icon-button${finder === 'bookmarks' ? ' active' : ''}`}
              onClick={() => setFinder((f) => (f === 'bookmarks' ? null : 'bookmarks'))}
              title="Bookmarks: the big moments you saved (Ctrl+B)"
            >
              <Bookmark size={15} />
              {bookmarks.length > 0 && <span className="icon-count">{bookmarks.length}</span>}
            </button>
            <button
              className={`icon-button${finder === 'chapters' ? ' active' : ''}`}
              onClick={() => setFinder((f) => (f === 'chapters' ? null : 'chapters'))}
              title="Chapters: end a chapter, give it a title, jump between chapters (Ctrl+J)"
            >
              <LibraryBig size={15} />
              {chapterList.length > 1 && <span className="icon-count">{chapterList.length}</span>}
            </button>
            <button className="icon-button" onClick={() => setDialog('prompt')} title="Prompt preview: exactly what the narrator reads next (Ctrl+Shift+P)">
              <ScanEye size={15} />
            </button>
            <button className="icon-button" onClick={() => setDialog('shortcuts')} title="Keyboard shortcuts (?)">
              <Keyboard size={15} />
            </button>
          </span>
          <span className="header-more">
            <button
              className={`icon-button${moreOpen ? ' active' : ''}`}
              onClick={() => setMoreOpen((o) => !o)}
              title="More: rename, export or delete this chat"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
            >
              <Ellipsis size={16} />
            </button>
            {moreOpen && (
              <div className="menu header-menu" role="menu">
                <button role="menuitem" onClick={() => { setMoreOpen(false); setDialog('rename') }}>
                  <Pencil size={14} /> Rename chat
                </button>
                <button role="menuitem" onClick={() => { setMoreOpen(false); void openRecap() }} disabled={busy || view.messages.length < 2}>
                  <History size={14} /> Previously on… <kbd>Alt+P</kbd>
                </button>
                {narrated && (
                  <button role="menuitem" onClick={() => { setMoreOpen(false); setDialog('interlude') }} disabled={!canInterlude}>
                    <Hourglass size={14} /> Meanwhile… (a scene elsewhere) <kbd>Alt+M</kbd>
                  </button>
                )}
                <button role="menuitem" onClick={() => { setMoreOpen(false); setDiaries({ characterId: null }) }} disabled={view.messages.length === 0}>
                  <NotebookPen size={14} /> Character diaries <kbd>Alt+D</kbd>
                </button>
                <button
                  role="menuitem"
                  onClick={() => { setMoreOpen(false); if (last) endChapterAt(last.id) }}
                  disabled={busy || !last || chapterEnds.has(last.id)}
                >
                  <BookOpenCheck size={14} /> End this chapter…
                </button>
                <button role="menuitem" onClick={() => { setMoreOpen(false); setExportChapter(null); setDialog('export') }}>
                  <BookDown size={14} /> Export the story (PDF, ebook…)
                </button>
                <div className="menu-sep" />
                <button role="menuitem" className="danger" onClick={() => { setMoreOpen(false); setDialog('delete') }} disabled={busy}>
                  <Trash2 size={14} /> Delete chat
                </button>
              </div>
            )}
          </span>
        </div>
      </header>

      {welcome && !recap && (
        <WelcomeBackStrip
          since={welcome.since}
          hasSaved={!!welcome.saved}
          onRecap={() => void openRecap()}
          onDismiss={() => setWelcome(null)}
        />
      )}

      {view.directorNote && (
        <button className="director-strip" onClick={() => setDialog('director')} title="Edit the director's note">
          <Clapperboard size={13} />
          <span className="director-strip-label">Director's note</span>
          <span className="director-strip-text">{view.directorNote}</span>
        </button>
      )}

      {refresh && (
        <div className="context-banner" role="status">
          <span className="typing"><i /><i /><i /></span>
          <span className="small context-banner-text">
            <strong>Refreshing context</strong>
            {refresh.phase === 'memories'
              ? ': looking for memories in unread messages…'
              : `: writing the Story so far summary${refresh.chars > 0 ? ` · ${refresh.chars.toLocaleString()} chars` : '…'}`}
            {refresh.replyWaiting && ' · Your reply will start as soon as it is done.'}
          </span>
          <button
            className="button small"
            onClick={() => void call(api.cancelContextRefresh(conversationId))}
            title={refresh.replyWaiting ? 'Reply now with the old context; the refresh is tried again later' : 'Stop the refresh. Nothing is changed.'}
          >
            {refresh.replyWaiting ? 'Skip refresh' : 'Cancel'}
          </button>
        </div>
      )}

      {finder && (
        <ChatFinder
          tab={finder}
          onTab={setFinder}
          messages={view.messages}
          userName={view.userName}
          bookmarks={bookmarks}
          onJump={jumpTo}
          onRename={(b, label) =>
            void call(api.setBookmarkLabel(conversationId, b.id, label))
              .then(setBookmarks)
              .catch((e: Error) => notify(e.message, 'error'))
          }
          onRemove={(b) =>
            void call(api.removeBookmark(conversationId, b.id))
              .then(setBookmarks)
              .catch((e: Error) => notify(e.message, 'error'))
          }
          chapterCount={chapterList.length}
          chapters={
            <ChapterList
              messages={view.messages}
              breaks={chapterBreaks}
              busy={busy}
              onJump={jumpTo}
              onEndHere={() => last && endChapterAt(last.id)}
              onEdit={(c, b) => setChapterEdit({ number: c.number, endMessageId: b.messageId, breakId: b.id, title: b.title, summary: b.summary })}
              onJoin={joinChapter}
              onExport={(n) => {
                setExportChapter(n)
                setDialog('export')
              }}
            />
          }
          onClose={() => setFinder(null)}
        />
      )}

      {novel ? (
        <NovelView
          key={conversationId}
          replyLength={view.replyLength}
          weatherEnabled={playback.weather}
          readAloudAuto={playback.readAloud}
          weather={weatherChoice}
          onWeather={pinWeather}
          onReplyLength={(next) => void changeReplyLength(next)}
          choices={
            choices && (
              <ChoicesPanel layout="novel" state={choices} onPick={pickChoice} onAgain={() => void askChoices()} onStop={stopChoices} onClose={stopChoices} />
            )
          }
          choicesOpen={!!choices}
          onQuickLook={openQuickLook}
          onShowVersions={(m) => setVersionsOf(m.id)}
          textSpeed={playback.text}
          autoSpeed={playback.auto}
          onAskChoices={() => (choices ? stopChoices() : void askChoices())}
          messages={messages}
          userName={view.userName}
          streaming={streaming}
          waitingForRefresh={!!refresh}
          conversationId={conversationId}
          portraits={portraits}
          places={places}
          backgroundPin={backgroundPin}
          timeOfDay={timeOfDay}
          onBackgroundPin={(pin) =>
            void call(api.setBackgroundPin(conversationId, pin))
              .then(setBackgroundPin)
              .catch((e: Error) => notify(e.message, 'error'))
          }
          cg={cg}
          onMakeCg={(messageId) => setMakingCg({ messageId })}
          onDismissCg={() =>
            void call(api.setShownCg(conversationId, null))
              .then(setCg)
              .catch((e: Error) => notify(e.message, 'error'))
          }
          onOpenGallery={() => setCgGallery(true)}
          summaryCutId={ctx?.summary?.cutMessageId ?? null}
          busy={busy}
          draft={draft}
          placeholder={composerPlaceholder}
          onDraftChange={setDraft}
          onSend={() => void send()}
          onStop={stopWriting}
          onGenerate={(id) => void generate(id)}
          onReroll={reroll}
          onEdit={(m) => setEditing({ id: m.id, text: m.content })}
          onDelete={(m) => setDeleting(m)}
          onBranch={(id) => void run(() => call(api.selectBranch(conversationId, id)))}
          onOpenStory={() => setDialog('story')}
          canContinue={last?.role === 'assistant' && !last.generation?.interlude}
          onInterlude={narrated ? () => setDialog('interlude') : undefined}
          canInterlude={canInterlude}
          onContinue={() => void continueReply()}
          impersonating={impersonating !== null}
          onImpersonate={() => void impersonate()}
          bookmarkedIds={bookmarkedIds}
          onToggleBookmark={toggleBookmark}
          chapterStarts={novelChapterStarts}
          jump={novelJump}
        />
      ) : (
      <>
      <CharacterPortraitsContext.Provider value={portraits}>
      <WornOutfitsContext.Provider value={wornAt}>
      <div
        className="chat-scroll"
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
      >
        <div className="chat-messages">
          {messages.length === 0 && !streaming && (
            <p className="chat-empty muted">
              {narrated
                ? `Write what ${view.userName} does or says to begin. The narrator will set the scene around you.`
                : character
                  ? `Say something to ${character.name} to begin.`
                  : 'Say something to begin.'}
            </p>
          )}
          {messages.map((m) => (
            <div key={m.id} className={`message-slot${flashId === m.id ? ' flash' : ''}`} data-message-id={m.id}>
            {sessions.has(m.id) && (
              <div className="session-divider" role="separator">
                <span>{sessions.get(m.id)}</span>
              </div>
            )}
            {starts.has(m.id) && (
              <div className="chapter-heading" role="heading" aria-level={3}>
                <span className="chapter-heading-word">{chapterWord(starts.get(m.id)!.number)}</span>
                {starts.get(m.id)!.title && <span className="chapter-heading-title">{starts.get(m.id)!.title}</span>}
              </div>
            )}
            <MessageBubble
              message={m}
              name={m.role === 'user' ? (m.speakerName ?? view.userName) : aiName}
              hueSeed={m.role === 'user' ? userSeed(m.speakerName ?? view.userName, view.userName) : aiSeed}
              portraitUrl={m.role === 'user' ? m.speakerPortrait : null}
              narrated={narrated}
              disabled={busy}
              editing={editing?.id === m.id ? editing.text : null}
              onEditChange={(text) => setEditing({ id: m.id, text })}
              onStartEdit={() => setEditing({ id: m.id, text: m.content })}
              onCancelEdit={() => setEditing(null)}
              onSaveEdit={saveEdit}
              onReroll={m.role === 'assistant' && m.parentId ? () => reroll(m) : undefined}
              onShowMemories={
                narrated && picks && m.role === 'assistant' && m.id === messages.at(-1)?.id ? () => setDialog('memories') : undefined
              }
              onDelete={() => setDeleting(m)}
              onBranch={(id) => run(() => call(api.selectBranch(conversationId, id)))}
              onShowVersions={() => setVersionsOf(m.id)}
              bookmarked={bookmarkedIds.has(m.id)}
              onToggleBookmark={() => toggleBookmark(m)}
              endsChapter={chapterEnds.has(m.id)}
              onEndChapter={() => endChapterAt(m.id)}
            />
            {chapterEnds.has(m.id) && (
              <button
                className="chapter-end-mark"
                onClick={() => endChapterAt(m.id)}
                title="Edit this chapter's title and summary"
              >
                <span>
                  ❦ End of {chapterWord(endNumbers.get(m.id) ?? 1)}
                  {chapterEnds.get(m.id)!.title ? ` · ${chapterEnds.get(m.id)!.title}` : ''}
                </span>
              </button>
            )}
            {ctx?.summary?.cutMessageId === m.id && m.id !== messages.at(-1)?.id && (
              <button className="context-divider" onClick={() => setDialog('story')} title="Open Story so far">
                <span>Context refreshed here · the AI gets a summary of the messages above</span>
              </button>
            )}
            </div>
          ))}
          {streaming && (
            <div className={`message assistant streaming${narrated ? ' narrator-voice' : ''}${streaming.interlude ? ' interlude' : ''}`}>
              <Avatar name={aiName} seed={aiSeed} />
              <div className="message-body">
                <div className="message-meta">
                  {streaming.interlude ? <span className="interlude-tag"><Hourglass size={12} /> Meanwhile…</span> : <span className="message-name">{aiName}</span>}
                  <span className="muted small">
                    {refresh ? 'waiting for the context refresh…' : streaming.continued ? 'writing more…' : 'writing…'}
                  </span>
                </div>
                <div className="message-text">
                  {streaming.text ? <NarratedText text={streaming.text} /> : <span className="typing"><i /><i /><i /></span>}
                </div>
              </div>
            </div>
          )}
          {!streaming && last?.role === 'user' && (
            <div className="chat-continue">
              <button className="button small" onClick={() => generate(last.id)} disabled={busy}>
                <Sparkles size={14} /> Generate reply
              </button>
            </div>
          )}
        </div>
      </div>
      </WornOutfitsContext.Provider>
      </CharacterPortraitsContext.Provider>

      {choices && (
        <ChoicesPanel layout="classic" state={choices} onPick={pickChoice} onAgain={() => void askChoices()} onStop={stopChoices} onClose={stopChoices} />
      )}
      <footer className={`composer${impersonating ? ' impersonating' : ''}`}>
        <div className="composer-box">
          <textarea
            className="input textarea composer-input"
            rows={2}
            value={draft}
            readOnly={impersonating !== null}
            placeholder={impersonating ? `Writing as ${view.userName}…` : composerPlaceholder}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.altKey || e.ctrlKey || e.metaKey) return
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              } else if (!draft && e.key === 'ArrowUp') {
                // Like many chat apps: ↑ in an empty box edits your last message.
                const mine = [...view.messages].reverse().find((m) => m.role === 'user')
                if (mine && !busy) {
                  e.preventDefault()
                  setEditing({ id: mine.id, text: mine.content })
                  requestAnimationFrame(() => showMessage(mine.id))
                }
              } else if (!draft && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                e.preventDefault()
                flipVersion(e.key === 'ArrowLeft' ? -1 : 1)
              }
            }}
          />
          {draft.trim() && !impersonating && (
            <span className="composer-tokens" title="Rough size of your message in tokens">
              ≈ {roughTokens(draft).toLocaleString()} tokens
            </span>
          )}
        </div>
        <div className="composer-tools">
          <button
            className="button small"
            onClick={() => void impersonate()}
            disabled={busy}
            title={
              draft.trim()
                ? `Impersonate: the AI turns your idea into ${view.userName}'s next message, for you to edit (Alt+I)`
                : `Impersonate: the AI writes ${view.userName}'s next message, for you to edit (Alt+I)`
            }
          >
            <UserPen size={14} /> Impersonate
          </button>
          <button
            className="button small"
            onClick={() => void continueReply()}
            disabled={busy || last?.role !== 'assistant' || !!last.generation?.interlude}
            title={`Continue: the ${narrated ? 'narrator' : 'AI'} keeps going from where the reply stopped (Alt+C). The shorter version is kept.`}
          >
            <FastForward size={14} /> Continue
          </button>
          <button
            className={`button small${choices ? ' active' : ''}`}
            onClick={() => (choices ? stopChoices() : void askChoices())}
            disabled={busy}
            title={`What could I do? The AI suggests a few things ${view.userName} could do next (Alt+O). Nothing is saved.`}
          >
            <Signpost size={14} /> Ideas
          </button>
          {narrated && (
            <button
              className="button small"
              onClick={() => setDialog('interlude')}
              disabled={!canInterlude}
              title={
                canInterlude
                  ? 'Meanwhile…: the narrator shows a short scene somewhere else, that you are not part of (Alt+M)'
                  : 'Meanwhile… is ready once the narrator has replied'
              }
            >
              <Hourglass size={14} /> Meanwhile…
            </button>
          )}
          <ReplyLengthButton value={view.replyLength} onChange={(next) => void changeReplyLength(next)} />
        </div>
        {busy ? (
          <button className="button" onClick={stopWriting} title="Stop writing (Esc)">
            <Square size={14} /> Stop
          </button>
        ) : (
          <button className="button primary" onClick={() => void send()} disabled={!draft.trim()} title="Send (Enter)">
            <Send size={14} /> Send
          </button>
        )}
      </footer>
      </>
      )}

      {novel && editing && (
        <NovelEditDialog
          message={view.messages.find((m) => m.id === editing.id)}
          text={editing.text}
          onChange={(text) => setEditing({ id: editing.id, text })}
          onCancel={() => setEditing(null)}
          onSave={saveEdit}
        />
      )}

      {dialog === 'character' && character && (
        <CharacterDialog
          character={character}
          onCancel={() => setDialog(null)}
          onSave={async (card) => {
            await call(api.saveCharacter({ ...card, id: character.id }))
            setDialog(null)
            await run(() => call(api.getConversation(conversationId)))
            notify('Character saved.')
          }}
        />
      )}
      {dialog === 'player' && (
        <PlayerDialog
          initial={{
            persona: view.personaId ? { worldId: view.personaId } : null,
            userName: view.userName,
            userPersona: view.userPersona
          }}
          narrated={narrated}
          onCancel={() => setDialog(null)}
          onSave={async (update) => {
            await run(() => call(api.updatePlayer(conversationId, update)))
            setDialog(null)
          }}
        />
      )}
      {makingCg && (
        <CgDialog
          conversationId={conversationId}
          messageId={makingCg.messageId}
          notify={notify}
          onClose={() => setMakingCg(null)}
          onSaved={(made) => {
            setMakingCg(null)
            setCg(made)
          }}
        />
      )}
      {cgGallery && (
        <Modal
          title="CG gallery"
          wide
          onClose={() => setCgGallery(false)}
          footer={
            <>
              <span className="spacer" />
              <button className="button" onClick={() => setCgGallery(false)}>
                Close
              </button>
            </>
          }
        >
          <CgGallery
            notify={notify}
            shownId={cg?.id ?? null}
            onShow={(picked) =>
              void call(api.setShownCg(conversationId, picked.id))
                .then((shown) => {
                  setCg(shown)
                  setCgGallery(false)
                })
                .catch((e: Error) => notify(e.message, 'error'))
            }
            onChanged={() =>
              void call(api.getShownCg(conversationId))
                .then(setCg)
                .catch(() => {})
            }
          />
        </Modal>
      )}
      {dialog === 'interlude' && (
        <InterludeDialog
          conversationId={conversationId}
          userName={view.userName}
          onClose={closeDialog}
          onWrite={(focus) => {
            setDialog(null)
            const lastId = view.messages.at(-1)?.id
            if (lastId) void writeInterlude(lastId, focus)
          }}
        />
      )}
      {diaries && (
        <DiaryDialog
          conversationId={conversationId}
          userName={view.userName}
          initialCharacterId={diaries.characterId}
          notify={notify}
          onClose={() => setDiaries(null)}
        />
      )}
      {dialog === 'prompt' && <PromptPreviewDialog conversationId={conversationId} draft={draft} onClose={closeDialog} />}
      {dialog === 'shortcuts' && <ShortcutsDialog onClose={closeDialog} />}
      {quickLook && (
        <QuickLookCard
          conversationId={conversationId}
          target={quickLook}
          onClose={() => setQuickLook(null)}
          onOpenDiary={
            view.messages.length > 0
              ? (characterId) => {
                  setQuickLook(null)
                  setDiaries({ characterId })
                }
              : undefined
          }
        />
      )}
      {recap && (
        <RecapCard title={view.title} chapters={chapterList} state={recap} onAgain={() => void openRecap(true)} onStop={closeRecap} onClose={closeRecap} />
      )}
      {versionsOf && (
        <VersionsDialog
          conversationId={conversationId}
          messageId={versionsOf}
          narrated={narrated}
          busy={busy}
          onClose={() => setVersionsOf(null)}
          onPick={(id) => {
            setVersionsOf(null)
            if (novel) setNovelJump({ messageId: id, seq: Date.now() })
            void run(() => call(api.selectBranch(conversationId, id)))
          }}
        />
      )}
      {dialog === 'export' && (
        <ExportStoryDialog
          title={view.title}
          chapters={chapterList}
          initialChapter={exportChapter}
          bookmarkChapters={bookmarks.some((b) => b.onScreen && b.label.trim())}
          onClose={closeDialog}
          onExport={async (options) => {
            const path = await call(api.exportStory(conversationId, options))
            if (!path) return
            setDialog(null)
            notify(options.format === 'text' ? `Story saved: ${path}` : `Story saved and opened: ${path}`)
          }}
        />
      )}
      {chapterEdit && (
        <ChapterDialog
          conversationId={conversationId}
          number={chapterEdit.number}
          endMessageId={chapterEdit.endMessageId}
          endPreview={messagePreview(view.messages.find((m) => m.id === chapterEdit.endMessageId)?.content ?? '')}
          existing={!!chapterEdit.breakId}
          initialTitle={chapterEdit.title}
          initialSummary={chapterEdit.summary}
          onSave={saveChapter}
          onClose={() => setChapterEdit(null)}
        />
      )}
      {dialog === 'director' && (
        <DirectorNoteDialog
          initial={view.directorNote}
          userName={view.userName}
          onClose={closeDialog}
          onSave={async (note) => {
            const next = await call(api.setDirectorNote(conversationId, note))
            setView(next)
            setDialog(null)
            notify(note.trim() ? "Director's note saved. The narrator reads it with every reply." : "Director's note cleared.")
            refreshCtx()
          }}
        />
      )}
      {dialog === 'memories' && picks && <MemoryPicksDialog picks={picks} onClose={() => setDialog(null)} />}
      {dialog === 'spotlight' && (
        <SpotlightDialog conversationId={conversationId} portraits={portraits} onClose={closeDialog} onError={bondsError} onChanged={(v) => setSpotlightDue(v.picks.length)} />
      )}
      {dialog === 'bonds' && (
        <BondsDialog conversationId={conversationId} onClose={closeDialog} onError={bondsError} />
      )}
      {dialog === 'checkpoints' && (
        <CheckpointsDialog
          conversationId={conversationId}
          busy={busy}
          onClose={closeDialog}
          onError={bondsError}
          onRewound={afterRewind}
        />
      )}
      {dialog === 'story' && ctx && (
        <StoryDialog
          conversationId={conversationId}
          status={ctx}
          busy={busy}
          onClose={() => setDialog(null)}
          onRefresh={() => {
            setDialog(null)
            void refreshContext()
          }}
          onSaved={() => {
            notify('Summary saved as a new version. The old one is kept.')
            refreshCtx()
          }}
        />
      )}
      {dialog === 'rename' && (
        <RenameDialog
          initial={view.title}
          onCancel={() => setDialog(null)}
          onSave={async (title) => {
            await call(api.renameConversation(conversationId, title))
            setDialog(null)
            await run(() => call(api.getConversation(conversationId)))
          }}
        />
      )}
      {dialog === 'delete' && (
        <Modal
          title="Delete this chat?"
          onClose={() => setDialog(null)}
          footer={
            <>
              <button className="button" onClick={() => setDialog(null)}>
                Cancel
              </button>
              <button
                className="button danger"
                onClick={async () => {
                  try {
                    await call(api.deleteConversation(conversationId))
                    setDialog(null)
                    notify(`Moved "${view.title}" to Recently deleted.`)
                    onDeleted()
                  } catch (e) {
                    notify((e as Error).message, 'error')
                  }
                }}
              >
                Delete chat
              </button>
            </>
          }
        >
          <p>
            <strong>{view.title}</strong> moves to <strong>Recently deleted</strong> (at the bottom of the chat list).
            You can restore it from there, or delete it forever.
          </p>
        </Modal>
      )}
      {deleting && (
        <DeleteMessageDialog
          message={deleting}
          after={view.messages.length - 1 - view.messages.findIndex((m) => m.id === deleting.id)}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            setDeleting(null)
            await run(() => call(api.deleteMessage(conversationId, deleting.id)))
          }}
        />
      )}
    </div>
    </QuickLookContext.Provider>
  )
}

interface BubbleProps {
  message: MessageView
  name: string
  hueSeed: string
  /** Your persona's portrait for your own messages. */
  portraitUrl: string | null
  /** Narrator chat: AI replies are shown as labelled blocks. */
  narrated: boolean
  disabled: boolean
  editing: string | null
  onEditChange: (text: string) => void
  onStartEdit: () => void
  onCancelEdit: () => void
  onSaveEdit: () => void
  onReroll?: () => void
  /** Shows which memories the narrator used (only on the newest reply). */
  onShowMemories?: () => void
  onDelete: () => void
  onBranch: (messageId: string) => void
  /** Opens every version side by side. */
  onShowVersions: () => void
  bookmarked: boolean
  onToggleBookmark: () => void
  /** This message ends a chapter; End the chapter here. */
  endsChapter: boolean
  onEndChapter: () => void
}

function MessageBubble(props: BubbleProps) {
  const { message: m, editing, disabled } = props
  const g = m.generation
  const notes = [g?.stopped && 'stopped early', g?.continued && 'continued', g?.edited && 'edited', m.revisionOfId && m.role === 'user' && 'edited']
    .filter(Boolean)
    .filter((v, i, all) => all.indexOf(v) === i)

  return (
    <div className={`message ${m.role}${props.narrated && m.role === 'assistant' ? ' narrator-voice' : ''}${g?.interlude ? ' interlude' : ''}`}>
      <Avatar name={props.name} seed={props.hueSeed} url={props.portraitUrl} />
      <div className="message-body">
        <div className="message-meta">
          {g?.interlude ? (
            <span className="interlude-tag" title={g.interlude.focus ? `You asked for: ${g.interlude.focus}` : 'The narrator chose what this scene is about'}>
              <Hourglass size={12} /> Meanwhile…{g.interlude.title && <span className="interlude-title">{g.interlude.title}</span>}
            </span>
          ) : (
            <span className="message-name">{props.name}</span>
          )}
          {props.bookmarked && (
            <button className="message-bookmarked" onClick={props.onToggleBookmark} title="Bookmarked. Click to remove the bookmark">
              <Bookmark size={12} />
            </button>
          )}
          {notes.map((n) => (
            <span key={String(n)} className="pill subtle">
              {n}
            </span>
          ))}
          {m.siblingCount > 1 && (
            <span className="branch-switch" title="Other versions of this message">
              <button
                className="icon-button tiny"
                disabled={disabled || m.siblingIndex === 1}
                onClick={() => props.onBranch(m.siblingIds[m.siblingIndex - 2])}
                aria-label="Previous version"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="small muted">
                {m.siblingIndex}/{m.siblingCount}
              </span>
              <button
                className="icon-button tiny"
                disabled={disabled || m.siblingIndex === m.siblingCount}
                onClick={() => props.onBranch(m.siblingIds[m.siblingIndex])}
                aria-label="Next version"
              >
                <ChevronRight size={14} />
              </button>
              <button className="icon-button tiny" onClick={props.onShowVersions} title="See all versions side by side (Alt+V)">
                <LayoutGrid size={13} />
              </button>
            </span>
          )}
          {editing === null && (
            <span className="message-actions">
              <button className="icon-button tiny" disabled={disabled} onClick={props.onStartEdit} title="Edit (saved as a new version)">
                <Pencil size={13} />
              </button>
              {props.onReroll && (
                <button className="icon-button tiny" disabled={disabled} onClick={props.onReroll} title={g?.interlude ? 'Write another version of this interlude' : 'Reroll (write another version)'}>
                  <RefreshCw size={13} />
                </button>
              )}
              <ReadAloudButton speechKey={m.id} text={() => speechText(m.content, props.narrated && m.role === 'assistant')} />
              {!props.bookmarked && (
                <button className="icon-button tiny" onClick={props.onToggleBookmark} title="Bookmark this moment">
                  <Bookmark size={13} />
                </button>
              )}
              {!props.endsChapter && (
                <button className="icon-button tiny" disabled={disabled} onClick={props.onEndChapter} title="End the chapter here">
                  <BookOpenCheck size={13} />
                </button>
              )}
              {props.onShowMemories && (
                <button className="icon-button tiny" onClick={props.onShowMemories} title="Which memories the narrator used for this reply">
                  <BookMarked size={13} />
                </button>
              )}
              <button className="icon-button tiny danger-hover" disabled={disabled} onClick={props.onDelete} title="Delete this message">
                <Trash2 size={13} />
              </button>
            </span>
          )}
        </div>
        {editing !== null ? (
          <div className="message-edit">
            <textarea
              className="input textarea"
              autoFocus
              rows={Math.min(12, Math.max(3, editing.split('\n').length + 1))}
              value={editing}
              onChange={(e) => props.onEditChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') props.onCancelEdit()
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) props.onSaveEdit()
              }}
            />
            <div className="row">
              <button className="button small primary" onClick={props.onSaveEdit} disabled={!editing.trim() || editing === m.content}>
                <Check size={13} /> {m.role === 'user' ? 'Save and get a new reply' : 'Save as new version'}
              </button>
              <button className="button small" onClick={props.onCancelEdit}>
                <X size={13} /> Cancel
              </button>
              <span className="hint">The original is kept; use the ‹ › arrows to go back to it.</span>
            </div>
          </div>
        ) : (
          <div className="message-text">
            {m.role === 'assistant' ? <NarratedText text={m.content} messageId={m.id} /> : <RoleplayText text={m.content} />}
          </div>
        )}
      </div>
    </div>
  )
}

function DeleteMessageDialog({
  message,
  after,
  onCancel,
  onConfirm
}: {
  message: MessageView
  /** How many messages follow it on the branch on screen. */
  after: number
  onCancel: () => void
  onConfirm: () => void
}) {
  const preview = message.content.length > 140 ? message.content.slice(0, 140) + '…' : message.content
  return (
    <Modal
      title="Delete this message?"
      onClose={onCancel}
      footer={
        <>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="button danger" autoFocus onClick={onConfirm}>
            Delete
          </button>
        </>
      }
    >
      <p className="quote">{preview}</p>
      {after > 0 && (
        <p>
          The <strong>{after === 1 ? 'message' : `${after} messages`}</strong> after it will be deleted too, along with
          any other versions of them, because they answer it.
        </p>
      )}
      {message.siblingCount > 1 && <p className="hint">The other versions of this message are kept.</p>}
      <p className="hint">This can't be undone.</p>
    </Modal>
  )
}

function Avatar({ name, seed, url = null }: { name: string; seed: string; url?: string | null }) {
  return <Portrait url={url} name={name} seed={seed} className="avatar" />
}

function RenameDialog({
  initial,
  onCancel,
  onSave
}: {
  initial: string
  onCancel: () => void
  onSave: (title: string) => Promise<void>
}) {
  const [title, setTitle] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const save = () => onSave(title).catch((e: Error) => setError(e.message))
  return (
    <Modal
      title="Rename chat"
      onClose={onCancel}
      footer={
        <>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="button primary" onClick={save} disabled={!title.trim()}>
            Save
          </button>
        </>
      }
    >
      <input
        className="input"
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void save()}
      />
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}

/**
 * Your messages keep the colour they always had; a different persona you played
 * earlier in the same chat gets its own colour.
 */
function userSeed(speaker: string, current: string): string {
  return speaker === current ? 'user' : `user:${speaker}`
}

/** Who you play in this chat: a persona, or a name just for it. Earlier messages keep who wrote them. */
function PlayerDialog({
  initial,
  narrated,
  onCancel,
  onSave
}: {
  initial: PlayerUpdate
  narrated: boolean
  onCancel: () => void
  onSave: (update: PlayerUpdate) => Promise<void>
}) {
  const [form, setForm] = useState<PlayerForm>({ persona: initial.persona ?? null, userName: initial.userName, userPersona: initial.userPersona })
  const [error, setError] = useState<string | null>(null)
  const save = () => onSave(form).catch((e: Error) => setError(e.message))
  return (
    <Modal
      title="You in this chat"
      onClose={onCancel}
      footer={
        <>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="button primary" onClick={save} disabled={!form.userName.trim()}>
            Save
          </button>
        </>
      }
    >
      <PersonaFields value={form} onChange={setForm} showDescription={narrated} autoFocus />
      <p className="hint">
        Used from the next reply on. Messages you already wrote keep the name of whoever wrote them, and the change is
        kept in the history.
      </p>
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}

/** Editing a message in visual novel mode, where there is no message list to edit it in. */
function NovelEditDialog({
  message,
  text,
  onChange,
  onCancel,
  onSave
}: {
  message: MessageView | undefined
  text: string
  onChange: (text: string) => void
  onCancel: () => void
  onSave: () => void
}) {
  if (!message) return null
  return (
    <Modal
      title="Edit message"
      wide
      onClose={onCancel}
      footer={
        <>
          <button className="button" onClick={onCancel}>
            Cancel
          </button>
          <button className="button primary" onClick={onSave} disabled={!text.trim() || text === message.content}>
            <Check size={13} /> {message.role === 'user' ? 'Save and get a new reply' : 'Save as new version'}
          </button>
        </>
      }
    >
      <textarea
        className="input textarea"
        autoFocus
        rows={Math.min(16, Math.max(5, text.split('\n').length + 1))}
        value={text}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onSave()
        }}
      />
      <p className="hint">The original is kept; use the ‹ › arrows in the text box to go back to it.</p>
    </Modal>
  )
}

