import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ReplyLengthButton } from './ReplyLengthButton'
import { WeatherLayer } from './WeatherLayer'
import { ReadAloudButton } from './ReadAloudButton'
import { cleanForSpeech } from '@shared/speech'
import { speak, stopSpeaking, useSpeaking } from '../speech'
import { sessionBreaks } from '@shared/sessions'
import { chapterWord } from '@shared/chapters'
import { WEATHER_KINDS, WEATHER_LABELS, storyWeather, type WeatherChoice } from '@shared/weather'
import type { ReplyLength } from '@shared/replyLength'
import {
  LayoutGrid,
  CloudRain,
  Play,
  Pause,
  Signpost,
  Hourglass,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
  Clapperboard,
  Eye,
  EyeOff,
  FastForward,
  Image as ImageIcon,
  Images,
  Pencil,
  RefreshCw,
  ScrollText,
  Send,
  Sparkles,
  Square,
  Trash2,
  UserPen,
  X
} from 'lucide-react'
import type { BackgroundPin, CgView, CharacterPortrait, MessageView, ScenePlace } from '@shared/types'
import { sceneBackground, timedBackground } from '@shared/sceneBackground'
import { TIME_TINTS, type TimeOfDay } from '@shared/calendar'
import { autoDelay, revealStep } from '@shared/novelPlayback'
import type { NarrationLine } from '@shared/narration'
import { buildPages, castFor, startOfLatestReply, type CastMember, type NovelMessage, type NovelPage, type StageChoices } from '@shared/novelScene'
import { monogramHue } from '../format'
import { RoleplayText } from './RoleplayText'
import { StageMenu, loadStageChoices, saveStageChoices } from './StageMenu'

/**
 * Visual novel mode: the same chat as the normal view, shown as a game-like scene.
 *
 *   - The STAGE shows the characters in the current exchange as large portraits.
 *     Whoever is speaking is lit; the others dim.
 *   - The TEXT BOX at the bottom shows one page (one speaker's paragraph) at a time.
 *     Click, Space, Enter or → goes on; ← goes back. After the last page the box
 *     holds your input.
 *   - The BACKLOG (button, or scrolling up) lists everything said so far, like a
 *     visual novel's history screen. Nothing is ever hidden for good: every message
 *     is still in the chat, and the normal view shows them all.
 */

/** Pages of the reply being written use this id until it is saved. */
const STREAM_ID = '__streaming__'
/** How many characters the typewriter shows per frame. */

interface NovelViewProps {
  /** The chat on screen, for its "Who's here" choices. */
  conversationId: string
  /** The messages on screen (cut at the message being answered while a reply streams). */
  messages: MessageView[]
  userName: string
  /** Text of the reply being written, or null. */
  streaming: { requestId: string; text: string; continued?: boolean; interlude?: boolean } | null
  /** The reply is waiting for a context refresh to finish. */
  waitingForRefresh: boolean
  portraits: CharacterPortrait[]
  /** Places with a scene background. */
  places: ScenePlace[]
  /** This chat's own background choice: null = follow the story, 'none', or a background id. */
  backgroundPin: BackgroundPin
  onBackgroundPin: (pin: BackgroundPin) => void
  /** The story's time of day in this chat (the clock), or null when the universe has no calendar. */
  timeOfDay?: TimeOfDay | null
  /** The CG shown over the stage, until you dismiss it. */
  cg: CgView | null
  /** Opens the CG window, for the message on screen. */
  onMakeCg: (messageId: string | null) => void
  onDismissCg: () => void
  onOpenGallery: () => void
  /** Where the newest Story so far summary starts, for a marker in the backlog. */
  summaryCutId: string | null
  busy: boolean
  draft: string
  placeholder: string
  onDraftChange: (text: string) => void
  onSend: () => void
  onStop: () => void
  onGenerate: (afterMessageId: string) => void
  onReroll: (message: MessageView) => void
  onEdit: (message: MessageView) => void
  onDelete: (message: MessageView) => void
  onBranch: (messageId: string) => void
  onOpenStory: () => void
  /** Continue: the narrator keeps going (only when the newest message is its reply). */
  canContinue: boolean
  onContinue: () => void
  /** "Meanwhile...": opens the interlude window (narrator chats only). */
  onInterlude?: () => void
  canInterlude?: boolean
  /** Impersonate is writing your next message into the box. */
  impersonating: boolean
  onImpersonate: () => void
  bookmarkedIds: Set<string>
  onToggleBookmark: (message: MessageView) => void
  /** Chapters: the message each chapter starts with (a title card shows when you reach it). */
  chapterStarts: Map<string, { number: number; title: string }>
  /** Go to a message (from search, bookmarks or a version switch). */
  jump: { messageId: string; seq: number } | null
  /** VN choices shown over the stage ("What could I do?"), and the button that asks for them. */
  choices: ReactNode
  choicesOpen: boolean
  onAskChoices: () => void
  /** Click the name plate to see who that character is. */
  onQuickLook?: (speaker: string, anchor: DOMRect) => void
  /** Typewriter and Auto speeds, 1 to 10 (Settings → Interface). */
  textSpeed: number
  autoSpeed: number
  /** Opens every version of a message side by side. */
  onShowVersions: (message: MessageView) => void
  /** Short, Normal or Long replies for this chat. */
  replyLength: ReplyLength
  onReplyLength: (next: ReplyLength) => void
  /** Weather effects: off for everyone (Settings), or Auto / pinned for this chat. */
  weatherEnabled: boolean
  weather: WeatherChoice
  onWeather: (choice: WeatherChoice) => void
  /** Read each new page aloud as it appears (Settings → Read aloud). */
  readAloudAuto: boolean
}

export function NovelView(props: NovelViewProps) {
  const { messages, streaming, busy } = props

  const pages = useMemo(() => {
    const list: NovelMessage[] = messages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      speakerName: m.speakerName,
      speakerPortrait: m.speakerPortrait
    }))
    if (streaming) list.push({ id: STREAM_ID, role: 'assistant', content: streaming.text, speakerName: null, speakerPortrait: null })
    return buildPages(list, props.userName)
  }, [messages, streaming, props.userName])

  // Opening a chat starts at the newest reply, so you can read it again from the top.
  const [cursor, setCursor] = useState(() => startOfLatestReply(pages))
  const [backlog, setBacklog] = useState(false)
  const [pickingBackground, setPickingBackground] = useState(false)
  const [boxHidden, setBoxHidden] = useState(false)
  /** Auto mode: pages turn by themselves after a reading pause. */
  const [auto, setAuto] = useState(false)
  /** True while Ctrl is held down to skip through pages. */
  const [skipping, setSkipping] = useState(false)
  /** How much of the page the typewriter shows; null = all of it. */
  const [revealed, setRevealed] = useState<number | null>(null)
  /** Set before a change that should move the reader, applied once the pages update. */
  const goTo = useRef<{ messageId: string } | 'end' | null>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const textRef = useRef<HTMLDivElement>(null)

  const at = Math.min(cursor, Math.max(0, pages.length - 1))
  const page: NovelPage | undefined = pages[at]
  const atEnd = at >= pages.length - 1
  const message = page && page.messageId !== STREAM_ID ? messages.find((m) => m.id === page.messageId) : undefined
  // "Meanwhile..." interludes: which messages are scenes elsewhere, and their titles.
  const interludes = useMemo(() => {
    const map = new Map<string, string>()
    for (const m of messages) if (m.generation?.interlude) map.set(m.id, m.generation.interlude.title)
    if (streaming?.interlude) map.set(STREAM_ID, '')
    return map
  }, [messages, streaming])
  const interludeTitle = page ? interludes.get(page.messageId) : undefined
  const inInterlude = interludeTitle !== undefined
  const [stageChoices, setStageChoices] = useState<StageChoices>(() => loadStageChoices(props.conversationId))
  useEffect(() => setStageChoices(loadStageChoices(props.conversationId)), [props.conversationId])
  const changeStage = (choices: StageChoices) => {
    setStageChoices(choices)
    saveStageChoices(props.conversationId, choices)
  }
  const cast = useMemo(() => castFor(pages, at, props.portraits, stageChoices), [pages, at, props.portraits, stageChoices])
  // Who is in the scene for the "Who's here" menu: while the narrator talks the stage is
  // empty, so the menu uses the last character line before it.
  const sceneCast = useMemo(() => {
    let i = at
    while (i > 0 && pages[i] && pages[i].role !== 'user' && !pages[i].speaker) i--
    return castFor(pages, i, props.portraits, stageChoices)
  }, [pages, at, props.portraits, stageChoices])
  // The background follows the last place the story named, up to the page on screen.
  const pageTexts = useMemo(() => pages.map((p) => p.lines.map((l) => l.text).join(' ')), [pages])
  // An interlude's places only count while it is on screen: afterwards the story is back where you are.
  const sceneTexts = useMemo(() => {
    const current = pages[at]?.messageId
    return pageTexts.slice(0, at + 1).filter((_, i) => !interludes.has(pages[i].messageId) || pages[i].messageId === current)
  }, [pageTexts, pages, at, interludes])
  const background = useMemo(
    () => timedBackground(sceneBackground(sceneTexts, props.places, props.backgroundPin), props.timeOfDay ?? null),
    [sceneTexts, props.places, props.backgroundPin, props.timeOfDay]
  )
  // Weather follows the story up to the page on screen, unless you pinned one.
  const autoWeather = useMemo(
    () => storyWeather(pages.slice(0, at + 1).map((p, i) => ({ role: p.role, content: pageTexts[i] })), 30),
    [pages, pageTexts, at]
  )
  const weather = !props.weatherEnabled ? 'none' : props.weather === 'auto' ? autoWeather : props.weather
  const [weatherMenu, setWeatherMenu] = useState(false)
  const pageLength = page ? page.lines.reduce((n, l) => n + l.text.length, 0) : 0
  const revealing = revealed !== null && revealed < pageLength

  // A new reply starts: show its first page, and let its text fill in as it streams.
  const streamId = streaming?.requestId ?? null
  useEffect(() => {
    if (!streamId) return
    // Continue: stay on the last page already read; the new text follows it.
    const at = streaming?.continued
      ? pages.map((p) => p.messageId).lastIndexOf(STREAM_ID)
      : pages.findIndex((p) => p.messageId === STREAM_ID)
    setCursor(Math.max(0, at))
    setRevealed(null)
    setBoxHidden(false)
    // Only when a new reply starts, not on every streamed word.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamId])

  // Apply a requested move (after sending, or switching to another version).
  useEffect(() => {
    const target = goTo.current
    if (!target) return
    if (target === 'end') {
      goTo.current = null
      setCursor(pages.length - 1)
      return
    }
    const index = pages.findIndex((p) => p.messageId === target.messageId)
    if (index >= 0) {
      goTo.current = null
      setCursor(index)
      setRevealed(null)
    }
  }, [pages])

  // Search, bookmarks and version switches ask to go to a message: its first page.
  useEffect(() => {
    if (!props.jump) return
    const index = pages.findIndex((p) => p.messageId === props.jump!.messageId)
    if (index >= 0) {
      setCursor(index)
      setRevealed(null)
      setBacklog(false)
      setBoxHidden(false)
    } else goTo.current = { messageId: props.jump.messageId }
    // Only for a new jump.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.jump?.seq])

  // Keep the reader inside the chat when messages are deleted.
  useEffect(() => {
    if (cursor > pages.length - 1) setCursor(Math.max(0, pages.length - 1))
  }, [cursor, pages.length])

  // The typewriter: reveal a few characters per frame until the page is shown.
  useEffect(() => {
    if (revealed === null) return
    if (revealed >= pageLength) {
      setRevealed(null)
      return
    }
    const step = revealStep(props.textSpeed)
    const frame = requestAnimationFrame(() => setRevealed((r) => (r === null ? null : r + step)))
    return () => cancelAnimationFrame(frame)
  }, [revealed, pageLength, props.textSpeed])

  // Each new page starts at the top of the text box.
  useLayoutEffect(() => {
    if (textRef.current) textRef.current.scrollTop = 0
  }, [page?.key])

  // The page on screen, kept in a ref too so several quick key presses each move one page.
  const atRef = useRef(at)
  atRef.current = at
  const move = (to: number, typewriter: boolean) => {
    atRef.current = to
    setCursor(to)
    // Pages still being streamed fill in on their own; others can get the typewriter.
    setRevealed(typewriter && pages[to]?.messageId !== STREAM_ID ? 0 : null)
  }
  const next = () => {
    if (boxHidden) return setBoxHidden(false)
    if (revealing) return setRevealed(null)
    if (atRef.current < pages.length - 1) move(atRef.current + 1, true)
    else if (!busy) inputRef.current?.focus()
  }
  const back = () => {
    if (atRef.current > 0) move(atRef.current - 1, false)
  }
  const skipToEnd = () => {
    setCursor(pages.length - 1)
    setRevealed(null)
  }
  const send = () => {
    goTo.current = 'end'
    props.onSend()
  }

  // Auto mode: once a page is fully shown, wait a reading pause, then turn the page.
  // It waits at the newest page (for you to write) and while anything covers the box.
  const streamingPage = page?.messageId === STREAM_ID
  const speakingNow = useSpeaking()
  // With "read pages aloud" on, Auto also waits for the voice to finish the page.
  const reading = props.readAloudAuto && speakingNow !== null && speakingNow.startsWith('vn:')
  useEffect(() => {
    if (!auto || revealing || reading || atEnd || backlog || pickingBackground || boxHidden || props.choicesOpen) return
    const timer = setTimeout(() => move(atRef.current + 1, true), autoDelay(pageLength, props.autoSpeed))
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, revealing, reading, atEnd, at, backlog, pickingBackground, boxHidden, props.choicesOpen, pageLength, props.autoSpeed, streamingPage])

  // Read each page aloud as it comes up, when that is switched on. Pages of a
  // reply still being written wait until it is saved.
  const pageKey = page && !streamingPage ? page.key : null
  useEffect(() => {
    if (!props.readAloudAuto || !pageKey || !page) return
    speak(pageSpeech(page), `vn:${pageKey}`)
    // Only when the page changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.readAloudAuto, pageKey])
  useEffect(() => () => stopSpeaking(), [])

  // Skip: hold Ctrl to race through the pages (not while typing).
  useEffect(() => {
    let wait: ReturnType<typeof setTimeout> | null = null
    let tick: ReturnType<typeof setInterval> | null = null
    const stop = () => {
      if (wait) clearTimeout(wait)
      if (tick) clearInterval(tick)
      wait = tick = null
      setSkipping(false)
    }
    const onDown = (e: KeyboardEvent) => {
      if (e.key !== 'Control') return stop()
      if (e.repeat || wait || tick) return
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select') || document.querySelector('.modal-backdrop')) return
      wait = setTimeout(() => {
        setSkipping(true)
        tick = setInterval(() => skipStep.current(), 70)
      }, 350)
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.key === 'Control') stop()
    }
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', stop)
    return () => {
      stop()
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', stop)
    }
  }, [])
  const skipStep = useRef(() => {})
  skipStep.current = () => {
    if (revealing) setRevealed(null)
    else if (atRef.current < pages.length - 1) move(atRef.current + 1, false)
  }

  // Keyboard, like a visual novel. Keys typed into a text field or a dialog are left alone.
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {})
  keyHandler.current = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null
    // Alt and Ctrl shortcuts belong to the chat (see ChatView).
    if (e.altKey || e.ctrlKey || e.metaKey) return
    if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
    if (document.querySelector('.modal-backdrop')) return
    if (pickingBackground) {
      if (e.key === 'Escape') {
        e.preventDefault()
        setPickingBackground(false)
      }
      return
    }
    if (backlog) {
      if (e.key === 'Escape') {
        e.preventDefault()
        setBacklog(false)
      }
      return
    }
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight' || e.key === 'PageDown') {
      if (target?.closest('button') && e.key !== 'ArrowRight') return
      e.preventDefault()
      next()
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault()
      back()
    } else if (e.key === 'Escape' && boxHidden) {
      setBoxHidden(false)
    } else if (e.key.toLowerCase() === 'a' && !e.shiftKey) {
      e.preventDefault()
      setAuto((a) => !a)
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandler.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Scrolling up opens the backlog (unless the text box itself has more to scroll).
  const onWheel = (e: React.WheelEvent) => {
    if (backlog || pickingBackground || e.deltaY >= 0) return
    const text = (e.target as HTMLElement).closest('.vn-text, textarea')
    if (text && text.scrollTop > 0) return
    setBacklog(true)
  }

  const speakerHue = page?.speaker ? monogramHue(page.speaker.toLowerCase()) : 0
  const last = messages.at(-1)

  return (
    <div
      className={`vn${boxHidden ? ' box-hidden' : ''}${background.url ? ' has-bg' : ''}${props.cg ? ' has-cg' : ''}${inInterlude ? ' interlude' : ''}`}
      onWheel={onWheel}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest('textarea')) return
        e.preventDefault()
        if (pickingBackground) setPickingBackground(false)
        else if (backlog) setBacklog(false)
        else setBoxHidden((h) => !h)
      }}
    >
      <div className="vn-stage" onClick={next}>
        <div className="vn-backdrop" aria-hidden="true" />
        {background.url && (
          // A new key per picture, so a change of scene fades in.
          <img key={background.url} className="vn-bg" src={background.url} alt="" aria-hidden="true" draggable={false} />
        )}
        {background.url && !background.matched && props.timeOfDay && TIME_TINTS[props.timeOfDay] && (
          // The sky at this time of day, laid over a picture that doesn't already show it.
          <div
            className="vn-time-tint"
            aria-hidden="true"
            style={{ background: TIME_TINTS[props.timeOfDay]!.color, opacity: TIME_TINTS[props.timeOfDay]!.opacity }}
          />
        )}
        <div className={`vn-cast count-${cast.length}${page?.speaker ? '' : ' narrating'}`}>
          {cast.map((member) => (
            <Sprite key={member.key} member={member} />
          ))}
        </div>
        <WeatherLayer kind={weather} />
        {inInterlude && (
          // A new key per interlude, so the "Meanwhile..." card fades in again for each one.
          <div key={page?.messageId} className={`vn-meanwhile${page?.first ? ' opening' : ''}`} aria-live="polite">
            <span className="vn-meanwhile-word">Meanwhile…</span>
            {interludeTitle && <span className="vn-meanwhile-title">{interludeTitle}</span>}
          </div>
        )}
        {page?.first && props.chapterStarts.has(page.messageId) && !inInterlude && (
          // A new chapter: its title card fades in over the scene, then fades away.
          <div key={`chapter-${page.messageId}`} className="vn-chapter-card" aria-live="polite">
            <span className="vn-chapter-word">{chapterWord(props.chapterStarts.get(page.messageId)!.number)}</span>
            {props.chapterStarts.get(page.messageId)!.title && (
              <span className="vn-chapter-title">{props.chapterStarts.get(page.messageId)!.title}</span>
            )}
          </div>
        )}
        {props.cg && (
          // Like a visual novel's CG: the picture covers the scene until you dismiss it.
          <div key={props.cg.id} className="vn-cg" title={props.cg.description || undefined}>
            <img className="vn-cg-blur" src={props.cg.url} alt="" aria-hidden="true" draggable={false} />
            <img className="vn-cg-image" src={props.cg.url} alt={props.cg.description || 'CG'} draggable={false} />
          </div>
        )}
      </div>

      {props.choices && atEnd && !boxHidden && <div className="vn-choices-layer">{props.choices}</div>}

      {props.cg && (
        <button className="vn-cg-dismiss" onClick={props.onDismissCg} title="Take the CG off the screen (it stays in the CG gallery)">
          <X size={14} /> Dismiss CG
        </button>
      )}

      {boxHidden ? (
        <button className="vn-show-box" onClick={() => setBoxHidden(false)} title="Show the text box (Esc or right-click)">
          <Eye size={15} /> Show text
        </button>
      ) : (
        <div
          className={`vn-box${page?.role === 'user' ? ' you' : ''}${page && !page.speaker ? ' narrator' : ''}`}
          style={{ '--hue': speakerHue } as CSSProperties}
        >
          <div className="vn-box-top">
            {page?.speaker ? (
              props.onQuickLook && page.role !== 'user' ? (
                <button
                  className="vn-nameplate quicklook-name-button"
                  onClick={(e) => props.onQuickLook!(page.speaker!, e.currentTarget.getBoundingClientRect())}
                  title={`Who is ${page.speaker}?`}
                >
                  {page.speaker}
                </button>
              ) : (
                <div className="vn-nameplate">{page.speaker}</div>
              )
            ) : (
              <div className="vn-nameplate narrator">Narrator</div>
            )}
            <div className="vn-tools">
              {message && message.siblingCount > 1 && (
                <span className="branch-switch" title="Other versions of this message">
                  <button
                    className="icon-button tiny"
                    disabled={busy || message.siblingIndex === 1}
                    onClick={() => {
                      const id = message.siblingIds[message.siblingIndex - 2]
                      goTo.current = { messageId: id }
                      props.onBranch(id)
                    }}
                    aria-label="Previous version"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span className="small muted">
                    {message.siblingIndex}/{message.siblingCount}
                  </span>
                  <button
                    className="icon-button tiny"
                    disabled={busy || message.siblingIndex === message.siblingCount}
                    onClick={() => {
                      const id = message.siblingIds[message.siblingIndex]
                      goTo.current = { messageId: id }
                      props.onBranch(id)
                    }}
                    aria-label="Next version"
                  >
                    <ChevronRight size={14} />
                  </button>
                  <button className="icon-button tiny" onClick={() => props.onShowVersions(message)} title="See all versions side by side (Alt+V)">
                    <LayoutGrid size={14} />
                  </button>
                </span>
              )}
              {message && (
                <>
                  <button className="icon-button tiny" disabled={busy} onClick={() => props.onEdit(message)} title="Edit this message (saved as a new version)">
                    <Pencil size={14} />
                  </button>
                  {message.role === 'assistant' && message.parentId && (
                    <button className="icon-button tiny" disabled={busy} onClick={() => props.onReroll(message)} title="Reroll (write another version)">
                      <RefreshCw size={14} />
                    </button>
                  )}
                  <button
                    className={`icon-button tiny${props.bookmarkedIds.has(message.id) ? ' active' : ''}`}
                    onClick={() => props.onToggleBookmark(message)}
                    title={props.bookmarkedIds.has(message.id) ? 'Bookmarked. Click to remove the bookmark' : 'Bookmark this moment'}
                  >
                    <Bookmark size={14} />
                  </button>
                  <button className="icon-button tiny danger-hover" disabled={busy} onClick={() => props.onDelete(message)} title="Delete this message">
                    <Trash2 size={14} />
                  </button>
                  <span className="vn-tools-gap" />
                </>
              )}
              {page && page.messageId !== STREAM_ID && (
                <ReadAloudButton speechKey={`vn:${page.key}`} text={() => pageSpeech(page)} size={15} />
              )}
              <button
                className={`icon-button tiny${props.cg ? ' active' : ''}`}
                onClick={() => props.onMakeCg(page && page.messageId !== STREAM_ID ? page.messageId : (last?.id ?? null))}
                disabled={busy}
                title="Make a CG of this moment"
              >
                <Clapperboard size={15} />
              </button>
              <button className="icon-button tiny" onClick={props.onOpenGallery} title="CG gallery: every CG of this universe">
                <Images size={15} />
              </button>
              <button
                className={`icon-button tiny${props.backgroundPin ? ' active' : ''}`}
                onClick={() => setPickingBackground(true)}
                title={
                  background.place
                    ? `Background: ${background.place.name}${background.pinned ? ' (your choice)' : ''}. Click to change`
                    : 'Choose a background'
                }
              >
                <ImageIcon size={15} />
              </button>
              {props.weatherEnabled && (
                <span className="vn-weather-pick">
                  <button
                    className={`icon-button tiny${props.weather !== 'auto' ? ' active' : ''}`}
                    onClick={() => setWeatherMenu((m) => !m)}
                    title={`Weather: ${WEATHER_LABELS[weather]}${props.weather === 'auto' ? ' (follows the story)' : ' (your choice)'}. Click to change`}
                    aria-expanded={weatherMenu}
                  >
                    <CloudRain size={15} />
                  </button>
                  {weatherMenu && (
                    <div className="vn-weather-menu" role="menu" onMouseLeave={() => setWeatherMenu(false)}>
                      {(['auto', ...WEATHER_KINDS] as WeatherChoice[]).map((choice) => (
                        <button
                          key={choice}
                          role="menuitemradio"
                          aria-checked={props.weather === choice}
                          className={props.weather === choice ? 'active' : ''}
                          onClick={() => {
                            props.onWeather(choice)
                            setWeatherMenu(false)
                          }}
                        >
                          {choice === 'auto' ? `Follow the story (${WEATHER_LABELS[autoWeather]})` : WEATHER_LABELS[choice]}
                        </button>
                      ))}
                    </div>
                  )}
                </span>
              )}
              <StageMenu
                scene={sceneCast}
                portraits={props.portraits}
                choices={stageChoices}
                messageId={page && page.messageId !== STREAM_ID ? page.messageId : (last?.id ?? null)}
                onChange={changeStage}
              />
              <button className="icon-button tiny" onClick={() => setBacklog(true)} title="Backlog: read earlier messages (or scroll up)">
                <ScrollText size={15} />
              </button>
              <button
                className={`icon-button tiny${auto ? ' active' : ''}`}
                onClick={() => setAuto((a) => !a)}
                title={auto ? 'Auto is on: pages turn by themselves. Click to stop (A)' : 'Auto: pages turn by themselves (A). Hold Ctrl to skip'}
                aria-pressed={auto}
              >
                {auto ? <Pause size={15} /> : <Play size={15} />}
              </button>
              <button className="icon-button tiny" onClick={skipToEnd} disabled={atEnd} title="Skip to the newest page">
                <ChevronsRight size={15} />
              </button>
              <button className="icon-button tiny" onClick={() => setBoxHidden(true)} title="Hide the text box to see the scene (right-click)">
                <EyeOff size={15} />
              </button>
            </div>
          </div>

          <div className="vn-text" ref={textRef} onClick={next}>
            {!page ? (
              <p className="vn-empty">{props.placeholder.replace(/\s+\(Enter.*$/, '')}</p>
            ) : page.lines.length === 0 ? (
              <span className="typing"><i /><i /><i /></span>
            ) : (
              <PageText lines={page.lines} limit={revealed} />
            )}
            {page?.messageId === STREAM_ID && atEnd && (
              <span className="vn-writing small muted">{props.waitingForRefresh ? 'waiting for the context refresh…' : 'writing…'}</span>
            )}
            {!atEnd && !revealing && <span className="vn-next" aria-hidden="true" />}
            {(auto || skipping) && <span className="vn-playback-badge">{skipping ? 'SKIP ▸▸' : 'AUTO ▸'}</span>}
          </div>

          {atEnd && (
            <div className="vn-input">
              {busy && !props.impersonating ? (
                <div className="vn-input-row">
                  <span className="muted small vn-input-wait">The narrator is writing…</span>
                  <button className="button small" onClick={props.onStop} title="Stop writing (Esc)">
                    <Square size={13} /> Stop
                  </button>
                </div>
              ) : (
                <div className={`vn-input-row${props.impersonating ? ' impersonating' : ''}`}>
                  <textarea
                    ref={inputRef}
                    className="input textarea composer-input"
                    rows={2}
                    value={props.draft}
                    readOnly={props.impersonating}
                    placeholder={props.impersonating ? `Writing as ${props.userName}…` : props.placeholder}
                    onChange={(e) => props.onDraftChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.altKey || e.ctrlKey || e.metaKey) return
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        send()
                      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') && !props.draft) {
                        // Nothing typed yet: the arrows still page back through the story.
                        e.preventDefault()
                        e.currentTarget.blur()
                        back()
                      }
                    }}
                  />
                  <div className="vn-input-tools">
                    <button
                      className="icon-button tiny"
                      onClick={props.onImpersonate}
                      disabled={busy}
                      title={`Impersonate: the AI writes ${props.userName}'s next message, for you to edit (Alt+I)`}
                    >
                      <UserPen size={15} />
                    </button>
                    <button
                      className="icon-button tiny"
                      onClick={props.onContinue}
                      disabled={busy || !props.canContinue}
                      title="Continue: the narrator keeps going (Alt+C)"
                    >
                      <FastForward size={15} />
                    </button>
                    <button
                      className={`icon-button tiny${props.choicesOpen ? ' active' : ''}`}
                      onClick={props.onAskChoices}
                      disabled={busy}
                      title={`What could I do? Choices for ${props.userName}'s next move (Alt+O)`}
                    >
                      <Signpost size={15} />
                    </button>
                    {props.onInterlude && (
                      <button
                        className="icon-button tiny"
                        onClick={props.onInterlude}
                        disabled={busy || !props.canInterlude}
                        title="Meanwhile…: a short scene somewhere else, that you are not part of (Alt+M)"
                      >
                        <Hourglass size={15} />
                      </button>
                    )}
                    <ReplyLengthButton compact value={props.replyLength} onChange={props.onReplyLength} />
                  </div>
                  {props.impersonating ? (
                    <button className="button small" onClick={props.onStop} title="Stop writing (Esc)">
                      <Square size={13} /> Stop
                    </button>
                  ) : last?.role === 'user' && !props.draft.trim() ? (
                    <button className="button primary" onClick={() => props.onGenerate(last.id)}>
                      <Sparkles size={14} /> Generate reply
                    </button>
                  ) : (
                    <button className="button primary" onClick={send} disabled={!props.draft.trim()} title="Send">
                      <Send size={14} /> Send
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {pickingBackground && (
        <BackgroundPicker
          places={props.places}
          pin={props.backgroundPin}
          autoPlace={sceneBackground(sceneTexts, props.places, null).place}
          onPick={(pin) => {
            props.onBackgroundPin(pin)
            setPickingBackground(false)
          }}
          onClose={() => setPickingBackground(false)}
        />
      )}

      {backlog && (
        <Backlog
          pages={pages}
          current={at}
          bookmarkedIds={props.bookmarkedIds}
          summaryCutId={props.summaryCutId}
          sessions={sessionBreaks(messages)}
          chapterStarts={props.chapterStarts}
          onClose={() => setBacklog(false)}
          onJump={(index) => {
            setCursor(index)
            setRevealed(null)
            setBacklog(false)
          }}
          onOpenStory={props.onOpenStory}
        />
      )}
    </div>
  )
}

/** A page's lines, cut off after `limit` characters while the typewriter runs. */
function PageText({ lines, limit }: { lines: NarrationLine[]; limit: number | null }) {
  let left = limit ?? Infinity
  const shown: NarrationLine[] = []
  for (const line of lines) {
    if (left <= 0) break
    shown.push(left >= line.text.length ? line : { ...line, text: line.text.slice(0, left) })
    left -= line.text.length
  }
  return (
    <>
      {shown.map((line, i) =>
        line.kind === 'action' ? (
          <div key={i} className="vn-action">
            {line.text}
          </div>
        ) : (
          <div key={i} className="vn-line">
            <RoleplayText text={line.text} />
          </div>
        )
      )}
    </>
  )
}

/** One character on the stage: their portrait, or a silhouette with their initial. */
function Sprite({ member }: { member: CastMember }) {
  // Remembers which picture failed to load, so a new expression gets its own chance.
  const [failed, setFailed] = useState<string | null>(null)
  const hue = monogramHue(member.name.toLowerCase())
  const label = member.expression ? `${member.name} (${member.expression})` : member.name
  return (
    <div
      className={`vn-sprite${member.speaking ? ' speaking' : ''}${member.isPlayer ? ' player' : ''}`}
      style={{ '--hue': hue } as CSSProperties}
      title={label}
    >
      {member.portraitUrl && failed !== member.portraitUrl ? (
        // A new key per picture, so a change of expression fades in.
        <img
          key={member.portraitUrl}
          className="vn-face"
          src={member.portraitUrl}
          alt={label}
          draggable={false}
          onError={() => setFailed(member.portraitUrl)}
        />
      ) : (
        <div className="vn-silhouette" aria-label={member.name}>
          <span>{member.name.charAt(0).toUpperCase()}</span>
        </div>
      )}
      <div className="vn-sprite-name">{member.name}</div>
    </div>
  )
}

/** Choose what this chat shows behind the stage: follow the story, nothing, or one background. */
function BackgroundPicker({
  places,
  pin,
  autoPlace,
  onPick,
  onClose
}: {
  places: ScenePlace[]
  pin: BackgroundPin
  /** The place the story itself points at right now. */
  autoPlace: ScenePlace | null
  onPick: (pin: BackgroundPin) => void
  onClose: () => void
}) {
  return (
    <div className="vn-backlog vn-bg-picker" role="dialog" aria-label="Background" onClick={onClose}>
      <div className="vn-backlog-panel" onClick={(e) => e.stopPropagation()}>
        <div className="vn-backlog-head">
          <h3>
            <ImageIcon size={16} /> Background
          </h3>
          <span className="muted small">Your choice is kept for this chat.</span>
          <button className="icon-button" onClick={onClose} title="Close (Esc)">
            <X size={16} />
          </button>
        </div>
        <div className="vn-backlog-list">
          <div className="vn-bg-options">
            <button className={`vn-bg-option${pin === null ? ' current' : ''}`} onClick={() => onPick(null)}>
              <div className="vn-bg-thumb auto">{autoPlace ? <img src={autoPlace.url} alt="" draggable={false} /> : <Sparkles size={20} />}</div>
              <span>
                <b>Follow the story</b>
                <span className="small muted">{autoPlace ? `Now: ${autoPlace.name}` : 'No place with a background named yet'}</span>
              </span>
            </button>
            <button className={`vn-bg-option${pin === 'none' ? ' current' : ''}`} onClick={() => onPick('none')}>
              <div className="vn-bg-thumb none">
                <EyeOff size={20} />
              </div>
              <span>
                <b>No background</b>
              </span>
            </button>
          </div>
          {places.length === 0 ? (
            <p className="muted small vn-bg-empty">
              No backgrounds yet. Open World memory → Locations and use the picture button on a place to add or generate one.
            </p>
          ) : (
            places.map((place) => (
              <section key={place.locationId} className="vn-bg-place">
                <h4>{place.name}</h4>
                <div className="vn-bg-options">
                  {place.backgrounds.map((bg) => (
                    <button key={bg.id} className={`vn-bg-option${pin === bg.id ? ' current' : ''}`} onClick={() => onPick(bg.id)} title={bg.label || place.name}>
                      <div className="vn-bg-thumb">
                        <img src={bg.url} alt="" loading="lazy" draggable={false} />
                      </div>
                      {bg.label && <span className="small">{bg.label}</span>}
                    </button>
                  ))}
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

/** The history screen: every page read so far, newest at the bottom. */
function Backlog({
  pages,
  current,
  bookmarkedIds,
  summaryCutId,
  sessions,
  chapterStarts,
  onClose,
  onJump,
  onOpenStory
}: {
  pages: NovelPage[]
  /** The page on screen: marked in the list, and scrolled into view when it opens. */
  current: number
  bookmarkedIds: Set<string>
  summaryCutId: string | null
  /** Dated dividers where you came back after a break (message id → text). */
  sessions: Map<string, string>
  chapterStarts: Map<string, { number: number; title: string }>
  onClose: () => void
  onJump: (index: number) => void
  onOpenStory: () => void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  // Open at the page on screen (at the bottom of the list when you are at the newest page).
  // The whole chat is listed, so you can still scroll down to pages you have not reached.
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const entry = list.querySelector<HTMLElement>('.vn-log-entry.current')
    if (!entry || current >= pages.length - 1) list.scrollTop = list.scrollHeight
    else {
      const box = list.getBoundingClientRect()
      const at = entry.getBoundingClientRect()
      list.scrollTop += at.top - box.top - (box.height - at.height) / 2
    }
    // Only when the backlog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <div className="vn-backlog" role="dialog" aria-label="Backlog" onClick={onClose}>
      <div className="vn-backlog-panel" onClick={(e) => e.stopPropagation()}>
        <div className="vn-backlog-head">
          <h3>
            <ScrollText size={16} /> Backlog
          </h3>
          <span className="muted small">Click a line to go back to it. Esc or right-click closes.</span>
          <button className="icon-button" onClick={onClose} title="Close (Esc)">
            <X size={16} />
          </button>
        </div>
        <div className="vn-backlog-list" ref={listRef}>
          {pages.length === 0 && <p className="muted">Nothing has been said yet.</p>}
          {pages.map((p, i) => {
            const endOfMessage = pages[i + 1]?.messageId !== p.messageId
            return (
              <div key={p.key}>
                {p.first && sessions.has(p.messageId) && (
                  <div className="session-divider" role="separator">
                    <span>{sessions.get(p.messageId)}</span>
                  </div>
                )}
                {p.first && chapterStarts.has(p.messageId) && (
                  <div className="chapter-heading in-log" role="heading" aria-level={3}>
                    <span className="chapter-heading-word">{chapterWord(chapterStarts.get(p.messageId)!.number)}</span>
                    {chapterStarts.get(p.messageId)!.title && <span className="chapter-heading-title">{chapterStarts.get(p.messageId)!.title}</span>}
                  </div>
                )}
                <button
                  className={`vn-log-entry${p.role === 'user' ? ' you' : ''}${p.speaker ? '' : ' narrator'}${p.first && i > 0 ? ' new-message' : ''}${i === current ? ' current' : i > current ? ' later' : ''}`}
                  style={{ '--hue': p.speaker ? monogramHue(p.speaker.toLowerCase()) : 0 } as CSSProperties}
                  onClick={() => onJump(i)}
                >
                  <span className="vn-log-name">
                    {p.first && bookmarkedIds.has(p.messageId) && <Bookmark size={12} className="vn-log-bookmark" aria-label="Bookmarked" />}
                    {p.speaker ?? ''}
                  </span>
                  <span className="vn-log-text">
                    <PageText lines={p.lines} limit={null} />
                  </span>
                </button>
                {endOfMessage && summaryCutId === p.messageId && i < pages.length - 1 && (
                  <button className="context-divider" onClick={onOpenStory} title="Open Story so far">
                    <span>Context refreshed here · the AI gets a summary of the messages above</span>
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

/** What a voice reads for one page: the speaker's name, then the words. */
function pageSpeech(page: NovelPage): string {
  const text = cleanForSpeech(page.lines.map((l) => l.text).join(' '))
  return page.speaker ? `${page.speaker}: ${text}` : text
}
