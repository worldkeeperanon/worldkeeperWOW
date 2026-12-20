import { useCallback, useEffect, useState } from 'react'
import { CalendarDays, Moon, Sun, Sunrise, Sunset, CloudSun, MoonStar, Sparkles } from 'lucide-react'
import type { CalendarView, ChatClockView } from '@shared/types'
import {
  dateOf,
  dayOf,
  formatDate,
  monthCount,
  monthName,
  parseTimeOfDay,
  TIME_LABELS,
  TIMES_OF_DAY,
  type CalendarConfig,
  type TimeOfDay
} from '@shared/calendar'
import { api, call } from '../api'
import { Modal } from './Modal'
import type { Notify } from './Toasts'
import '../styles/world.css'

/** The icon for a time of day. */
export function TimeIcon({ time, size = 14 }: { time: string; size?: number }) {
  const t = parseTimeOfDay(time) ?? 'morning'
  const Icon = { dawn: Sunrise, morning: Sun, midday: Sun, afternoon: CloudSun, evening: Sunset, night: Moon, 'late night': MoonStar }[t]
  return <Icon size={size} />
}

/**
 * The chat header's clock: the story's date and time of day in this chat. Click it
 * to move time on yourself, or to see how time has passed. Hidden until the universe
 * has a calendar (set up on the Calendar page).
 */
export function ClockChip({
  conversationId,
  refreshKey,
  notify,
  onTime
}: {
  conversationId: string
  /** Changes when the chat changes (new messages, approvals), so the clock is read again. */
  refreshKey: string | number
  notify: Notify
  /** Tells the chat the time of day (for visual novel mode), or null when there is no calendar. */
  onTime?: (time: TimeOfDay | null) => void
}) {
  const [clock, setClock] = useState<ChatClockView | null>(null)
  const [open, setOpen] = useState(false)

  const reload = useCallback(() => {
    void call(api.getClock(conversationId))
      .then((c) => {
        setClock(c)
        onTime?.(c.configured ? (parseTimeOfDay(c.timeOfDay) ?? 'morning') : null)
      })
      .catch(() => {})
  }, [conversationId, onTime])
  useEffect(reload, [reload, refreshKey])
  // Approving a time change in Memory review happens on another screen; read again when coming back.
  useEffect(() => {
    const onFocus = () => reload()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [reload])

  if (!clock?.configured) return null
  return (
    <>
      <button
        className="button small clock-chip"
        onClick={() => setOpen(true)}
        title={`Story time in this chat: ${clock.label}${clock.season ? ` (${clock.season})` : ''}. Click to move time on.`}
      >
        <TimeIcon time={clock.timeOfDay} /> <span className="clock-chip-text">{clock.label}</span>
        {clock.festivals.length > 0 && <Sparkles size={12} className="clock-chip-festival" />}
        {clock.pendingSuggestions > 0 && <span className="nav-badge accent">{clock.pendingSuggestions}</span>}
      </button>
      {open && (
        <ClockDialog
          clock={clock}
          notify={notify}
          onClose={() => setOpen(false)}
          onChanged={(c) => {
            setClock(c)
            onTime?.(parseTimeOfDay(c.timeOfDay) ?? 'morning')
          }}
        />
      )}
    </>
  )
}

function ClockDialog({
  clock,
  notify,
  onClose,
  onChanged
}: {
  clock: ChatClockView
  notify: Notify
  onClose: () => void
  onChanged: (c: ChatClockView) => void
}) {
  const [calendar, setCalendar] = useState<CalendarView | null>(null)
  const [skip, setSkip] = useState(1)
  const [skipTime, setSkipTime] = useState<TimeOfDay>('morning')
  const [setting, setSetting] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void call(api.getCalendar()).then(setCalendar).catch((e: Error) => notify(e.message, 'error'))
  }, [notify])

  const move = async (m: Parameters<typeof api.moveClock>[1]) => {
    setBusy(true)
    try {
      const c = await call(api.moveClock(clock.conversationId, m))
      onChanged(c)
      notify(`It is now ${c.label.toLowerCase()}.`)
      setSetting(false)
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const config = calendar?.config
  return (
    <Modal
      title="Story time"
      onClose={onClose}
      footer={
        <button className="button" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="clock-dialog">
        <div className="clock-now">
          <TimeIcon time={clock.timeOfDay} size={26} />
          <div>
            <div className="clock-now-label">{clock.label}</div>
            <div className="muted small">
              {clock.season && <span className="clock-season">{clock.season}</span>}
              {clock.festivals.map((f) => (
                <span key={f} className="pill clock-festival">
                  <Sparkles size={11} /> {f}
                </span>
              ))}
            </div>
          </div>
        </div>
        {clock.pendingSuggestions > 0 && (
          <p className="bond-pending small">
            {clock.pendingSuggestions} time change{clock.pendingSuggestions === 1 ? '' : 's'} from Find memories waiting in Memory review.
          </p>
        )}
        <p className="muted small">
          Time moves on when Find memories notices it (you approve it in Memory review), or when you move it here. The
          narrator is told the date, the time of day and any festival coming up.
        </p>

        <div className="clock-actions">
          <button className="button" disabled={busy} onClick={() => void move({ kind: 'later' })}>
            Later today
          </button>
          <button className="button" disabled={busy} onClick={() => void move({ kind: 'next-morning' })}>
            <Sunrise size={14} /> Next morning
          </button>
          <span className="clock-skip">
            Skip
            <input className="input" type="number" min={0} max={3650} value={skip} onChange={(e) => setSkip(Math.max(0, Number(e.target.value) || 0))} />
            days, to
            <select className="input" value={skipTime} onChange={(e) => setSkipTime(e.target.value as TimeOfDay)}>
              {TIMES_OF_DAY.map((t) => (
                <option key={t} value={t}>
                  {TIME_LABELS[t].toLowerCase()}
                </option>
              ))}
            </select>
            <button className="button" disabled={busy} onClick={() => void move({ kind: 'skip', days: skip, timeOfDay: skipTime })}>
              Go
            </button>
          </span>
          <button className="button subtle" disabled={busy || !config} onClick={() => setSetting((s) => !s)}>
            <CalendarDays size={14} /> Set the date…
          </button>
        </div>

        {setting && config && (
          <SetDate
            config={config}
            day={clock.day}
            time={parseTimeOfDay(clock.timeOfDay) ?? 'morning'}
            busy={busy}
            onSave={(day, timeOfDay) => void move({ kind: 'set', day, timeOfDay })}
          />
        )}

        {clock.history.length > 0 && config && (
          <>
            <h3 className="clock-history-title">How time has passed</h3>
            <ol className="clock-history">
              {clock.history.slice(0, 30).map((s) => (
                <li key={s.id}>
                  <TimeIcon time={s.timeOfDay} size={12} />{' '}
                  <strong>
                    {TIME_LABELS[parseTimeOfDay(s.timeOfDay) ?? 'morning']}, {formatDate(config, s.day)}
                  </strong>
                  {s.daysPassed > 0 && <span className="bond-chip pos small">+{s.daysPassed} day{s.daysPassed === 1 ? '' : 's'}</span>}
                  {s.changedBy === 'user' && <span className="bond-chip by-you small">by you</span>}
                  {s.changedBy === 'system' && <span className="bond-chip small">rewind</span>}
                  {s.why && <div className="muted small">{s.why}</div>}
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </Modal>
  )
}

/** Picks a date in this universe's calendar: day, month, year and time of day. */
export function DatePicker({
  config,
  day,
  onChange
}: {
  config: CalendarConfig
  day: number
  onChange: (day: number) => void
}) {
  const d = dateOf(config, day)
  const months = Array.from({ length: monthCount(config) }, (_, i) => i + 1)
  const set = (year: number, month: number, dom: number) => {
    const max = dateOf(config, dayOf(config, year, month, 1)).monthDays
    onChange(dayOf(config, year, month, Math.min(Math.max(1, dom), max)))
  }
  return (
    <span className="date-picker">
      <input
        className="input date-day"
        type="number"
        min={1}
        max={d.monthDays}
        value={d.day}
        onChange={(e) => set(d.year, d.month, Number(e.target.value) || 1)}
        aria-label="Day"
      />
      <select className="input" value={d.month} onChange={(e) => set(d.year, Number(e.target.value), d.day)} aria-label="Month">
        {months.map((m) => (
          <option key={m} value={m}>
            {monthName(config, m)}
          </option>
        ))}
      </select>
      <input
        className="input date-year"
        type="number"
        value={d.year}
        onChange={(e) => set(Number(e.target.value) || 0, d.month, d.day)}
        aria-label="Year"
      />
      {d.weekday && <span className="muted small">{d.weekday}</span>}
    </span>
  )
}

function SetDate({
  config,
  day: startDay,
  time: startTime,
  busy,
  onSave
}: {
  config: CalendarConfig
  day: number
  time: TimeOfDay
  busy: boolean
  onSave: (day: number, time: TimeOfDay) => void
}) {
  const [day, setDay] = useState(startDay)
  const [time, setTime] = useState<TimeOfDay>(startTime)
  return (
    <div className="clock-set">
      <DatePicker config={config} day={day} onChange={setDay} />
      <select className="input" value={time} onChange={(e) => setTime(e.target.value as TimeOfDay)} aria-label="Time of day">
        {TIMES_OF_DAY.map((t) => (
          <option key={t} value={t}>
            {TIME_LABELS[t]}
          </option>
        ))}
      </select>
      <button className="button primary" disabled={busy} onClick={() => onSave(day, time)}>
        Set
      </button>
    </div>
  )
}
