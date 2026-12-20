import { useCallback, useEffect, useMemo, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Hourglass, Megaphone, Plus, Settings2, Sparkles, Star, Trash2 } from 'lucide-react'
import type { CalendarView, DayEntry } from '@shared/types'
import {
  cleanCalendar,
  dateOf,
  dayOf,
  FANTASY_MONTHS,
  FANTASY_WEEKDAYS,
  festivalsOn,
  formatDate,
  monthCount,
  monthName,
  parseTimeOfDay,
  TIME_LABELS,
  weekdayIndex,
  weekdayNames,
  yearText,
  type CalendarConfig,
  type Festival
} from '@shared/calendar'
import { api, call } from '../api'
import { DatePicker, TimeIcon } from '../components/ClockChip'
import type { Notify } from '../components/Toasts'
import '../styles/world.css'

const KIND_ICONS = { event: Star, clock: Hourglass, rumour: Megaphone }

/**
 * The world calendar: how days are named in this universe, its festivals, and a
 * month view of what happened on which story day, in each chat.
 */
export function CalendarScreen({ notify }: { notify: Notify }) {
  const [view, setView] = useState<CalendarView | null>(null)
  const [setup, setSetup] = useState(false)
  const [chatId, setChatId] = useState('')
  const [shown, setShown] = useState<{ year: number; month: number } | null>(null)
  const [picked, setPicked] = useState<number | null>(null)

  const reload = useCallback(() => {
    void call(api.getCalendar())
      .then((v) => {
        setView(v)
        if (!v.config.configured) setSetup(true)
        setChatId((id) => id || v.chats[0]?.id || '')
      })
      .catch((e: Error) => notify(e.message, 'error'))
  }, [notify])
  useEffect(reload, [reload])

  const config = view?.config
  const chat = view?.chats.find((c) => c.id === chatId) ?? null
  const today = chat ? chat.day : (config?.startDay ?? 0)

  // Show the month of the chat's "today" when the chat changes.
  useEffect(() => {
    if (!config) return
    const d = dateOf(config, today)
    setShown({ year: d.year, month: d.month })
    setPicked(null)
  }, [config, today])

  const entriesOn = useCallback(
    (day: number): DayEntry[] => (view?.days[day] ?? []).filter((e) => !chatId || e.conversationId === chatId || e.conversationId === null),
    [view, chatId]
  )

  const grid = useMemo(() => {
    if (!config || !shown) return null
    const first = dayOf(config, shown.year, shown.month, 1)
    const info = dateOf(config, first)
    const cols = weekdayNames(config).length || 7
    const lead = weekdayNames(config).length ? weekdayIndex(config, first) : 0
    const cells: Array<number | null> = [...Array(lead).fill(null), ...Array.from({ length: info.monthDays }, (_, i) => first + i)]
    return { cols, cells, info }
  }, [config, shown])

  if (!view || !config) return <div className="screen" />

  const step = (by: number) => {
    if (!shown) return
    const count = monthCount(config)
    let month = shown.month + by
    let year = shown.year
    if (month < 1) {
      month = count
      year--
    } else if (month > count) {
      month = 1
      year++
    }
    setShown({ year, month })
    setPicked(null)
  }

  const pickedEntries = picked !== null ? entriesOn(picked) : []
  const pickedFestivals = picked !== null ? festivalsOn(config, picked) : []

  return (
    <div className="screen calendar-screen">
      <header className="screen-header">
        <div>
          <p className="eyebrow">World</p>
          <h1>Calendar</h1>
          <p className="muted">
            How days are named in this world, its festivals, and what happened on which story day. Each chat keeps its own
            date and time; the narrator is told it, and any festival coming up.
          </p>
        </div>
        <div className="screen-header-actions">
          <button className={`button${setup ? ' active' : ''}`} onClick={() => setSetup((s) => !s)}>
            <Settings2 size={14} /> Calendar settings
          </button>
        </div>
      </header>

      {setup && (
        <CalendarSetup
          config={config}
          notify={notify}
          onSaved={() => {
            setSetup(false)
            reload()
          }}
        />
      )}

      {config.configured && grid && shown && (
        <>
          <div className="cal-bar">
            <button className="icon-button" onClick={() => step(-1)} title="Month before">
              <ChevronLeft size={16} />
            </button>
            <h2 className="cal-month">
              {monthName(config, shown.month)} <span className="muted">{yearText(config, shown.year)}</span>
            </h2>
            <button className="icon-button" onClick={() => step(1)} title="Month after">
              <ChevronRight size={16} />
            </button>
            <span className="pill">{grid.info.season}</span>
            <span className="spacer" />
            {view.chats.length > 0 && (
              <label className="map-story-pick small">
                Chat:
                <select className="input" value={chatId} onChange={(e) => setChatId(e.target.value)}>
                  <option value="">All chats</option>
                  {view.chats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {chat && (
              <button
                className="button small"
                onClick={() => {
                  const d = dateOf(config, chat.day)
                  setShown({ year: d.year, month: d.month })
                  setPicked(chat.day)
                }}
                title="Go to the chat's story date"
              >
                <TimeIcon time={chat.timeOfDay} /> {chat.started ? TIME_LABELS[parseTimeOfDay(chat.timeOfDay) ?? 'morning'] : 'Starts'},{' '}
                {formatDate(config, chat.day, { year: false })}
              </button>
            )}
          </div>

          <div className="cal-layout">
            <div className="cal-grid" style={{ gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))` }}>
              {weekdayNames(config).map((w) => (
                <div key={w} className="cal-weekday">
                  {w.slice(0, 3)}
                </div>
              ))}
              {grid.cells.map((day, i) => {
                if (day === null) return <div key={`blank-${i}`} className="cal-cell blank" />
                const entries = entriesOn(day)
                const fests = festivalsOn(config, day)
                const isToday = chat && day === chat.day
                return (
                  <button
                    key={day}
                    className={`cal-cell${isToday ? ' today' : ''}${picked === day ? ' picked' : ''}${fests.length ? ' festival' : ''}${entries.length ? ' busy' : ''}`}
                    onClick={() => setPicked(picked === day ? null : day)}
                  >
                    <span className="cal-num">{dateOf(config, day).day}</span>
                    {fests.slice(0, 2).map((f) => (
                      <span key={f.id} className="cal-fest">
                        <Sparkles size={10} /> {f.name}
                      </span>
                    ))}
                    {entries.slice(0, 3).map((e) => {
                      const Icon = KIND_ICONS[e.kind]
                      return (
                        <span key={e.kind + e.id} className={`cal-entry ${e.kind}`}>
                          <Icon size={10} /> {e.title}
                        </span>
                      )
                    })}
                    {entries.length > 3 && <span className="cal-more">+{entries.length - 3} more</span>}
                    {isToday && <span className="cal-today-tag">now</span>}
                  </button>
                )
              })}
            </div>

            <aside className="cal-side">
              {picked === null ? (
                <p className="muted small">
                  Click a day to see what happened on it. Events saved from a chat are dated by that chat's clock at the
                  message they came from.
                </p>
              ) : (
                <>
                  <h3>{formatDate(config, picked)}</h3>
                  {pickedFestivals.map((f) => (
                    <div key={f.id} className="cal-side-fest">
                      <Sparkles size={13} /> <b>{f.name}</b>
                      {f.about && <p className="small muted">{f.about}</p>}
                    </div>
                  ))}
                  {pickedEntries.length === 0 && pickedFestivals.length === 0 && <p className="muted small">Nothing saved on this day.</p>}
                  <ul className="cal-side-list">
                    {pickedEntries.map((e) => {
                      const Icon = KIND_ICONS[e.kind]
                      return (
                        <li key={e.kind + e.id} className={`cal-side-entry ${e.kind}`}>
                          <Icon size={13} />
                          <div>
                            <div className="cal-side-title">{e.title}</div>
                            {e.detail && <div className="small muted">{e.detail}</div>}
                            {!chatId && e.conversationTitle && <div className="small muted">in {e.conversationTitle}</div>}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </>
              )}
            </aside>
          </div>
        </>
      )}

      {!config.configured && !setup && (
        <div className="empty-state">
          <CalendarDays size={28} />
          <h2>No calendar yet</h2>
          <p>Set up how days are named in this world, and the chats start keeping track of time.</p>
          <button className="button primary" onClick={() => setSetup(true)}>
            Set up the calendar
          </button>
        </div>
      )}
    </div>
  )
}

/** Calendar settings: real or custom months, weekdays, the start date and festivals. */
function CalendarSetup({ config: saved, notify, onSaved }: { config: CalendarConfig; notify: Notify; onSaved: () => void }) {
  const [c, setC] = useState<CalendarConfig>(saved)
  const [weekdays, setWeekdays] = useState(saved.weekdays.join(', '))
  const [saving, setSaving] = useState(false)
  // Raw edits while typing (spaces and empty boxes allowed); cleaned when saved.
  const set = (patch: Partial<CalendarConfig>) => setC((old) => ({ ...old, ...patch }))
  // Keep the start date's day/month/year when switching style, as far as possible.
  const switchStyle = (style: CalendarConfig['style']) => {
    if (style === c.style) return
    const d = dateOf(c, c.startDay)
    const next = cleanCalendar({ ...c, style })
    set({ style, startDay: dayOf(next, style === 'real' ? 2018 : Math.max(0, d.year < 1000 ? d.year : 1), 1, 1) })
  }

  const save = async () => {
    setSaving(true)
    try {
      await call(api.saveCalendar({ ...c, weekdays: weekdays.split(',').map((w) => w.trim()).filter(Boolean) }))
      notify(saved.configured ? 'Calendar saved.' : 'Calendar saved. Your chats now keep track of story time.')
      onSaved()
    } catch (e) {
      notify((e as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const festival = (i: number, patch: Partial<Festival>) =>
    set({ festivals: c.festivals.map((f, j) => (j === i ? { ...f, ...patch } : f)) })

  return (
    <section className="cal-setup card">
      {!saved.configured && (
        <p className="callout">
          Pick a calendar for this world. A real-world story (a school in Tokyo in 2018, a neon city in 2077) uses the real
          calendar; a made-up world can have its own months.
        </p>
      )}
      <div className="segmented" role="group" aria-label="Calendar">
        <button className={`segment${c.style === 'real' ? ' active' : ''}`} onClick={() => switchStyle('real')}>
          Real calendar
        </button>
        <button className={`segment${c.style === 'custom' ? ' active' : ''}`} onClick={() => switchStyle('custom')}>
          Made-up months
        </button>
      </div>

      {c.style === 'custom' && (
        <div className="cal-months">
          <div className="row-between">
            <h3>Months</h3>
            <button
              className="button small"
              onClick={() => {
                set({ months: FANTASY_MONTHS.map((m) => ({ ...m })) })
                setWeekdays(FANTASY_WEEKDAYS.join(', '))
              }}
            >
              Use ready-made fantasy months
            </button>
          </div>
          <div className="cal-month-rows">
            {c.months.map((m, i) => (
              <div key={i} className="cal-month-row">
                <span className="muted small">{i + 1}</span>
                <input className="input" value={m.name} placeholder="Name" onChange={(e) => set({ months: c.months.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                <input className="input" type="number" min={1} max={100} value={m.days} title="Days" onChange={(e) => set({ months: c.months.map((x, j) => (j === i ? { ...x, days: Number(e.target.value) || 1 } : x)) })} />
                <input className="input" value={m.season} placeholder="Season" onChange={(e) => set({ months: c.months.map((x, j) => (j === i ? { ...x, season: e.target.value } : x)) })} />
                <button className="icon-button" title="Remove this month" disabled={c.months.length <= 1} onClick={() => set({ months: c.months.filter((_, j) => j !== i) })}>
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
          <button className="button small" onClick={() => set({ months: [...c.months, { name: `Month ${c.months.length + 1}`, days: 30, season: '' }] })}>
            <Plus size={13} /> Add a month
          </button>
          <label className="field">
            <span className="field-label">Weekdays</span>
            <input className="input" value={weekdays} placeholder="Leave empty for none" onChange={(e) => setWeekdays(e.target.value)} />
            <span className="hint">Separate with commas.</span>
          </label>
        </div>
      )}

      <div className="field-grid">
        <label className="field">
          <span className="field-label">New chats start on</span>
          <DatePicker config={c} day={c.startDay} onChange={(day) => set({ startDay: day })} />
          <span className="hint">Each chat can change its own date from the clock in its header.</span>
        </label>
        <label className="field">
          <span className="field-label">After the year</span>
          <input className="input" value={c.yearSuffix} maxLength={30} placeholder={c.style === 'real' ? 'e.g. AD (usually empty)' : 'e.g. AR, of the Third Age'} onChange={(e) => set({ yearSuffix: e.target.value })} />
        </label>
      </div>
      {c.style === 'real' && (
        <label className="checkbox">
          <input type="checkbox" checked={c.southern} onChange={(e) => set({ southern: e.target.checked })} /> Southern seasons (summer in
          December)
        </label>
      )}

      <div className="cal-festivals">
        <h3>Festivals and special days</h3>
        <p className="muted small">They come back every year. The narrator is told on the day, and up to two weeks before.</p>
        {c.festivals.map((f, i) => (
          <div key={f.id} className="cal-fest-row">
            <input className="input" value={f.name} placeholder="Name, e.g. Halloween" onChange={(e) => festival(i, { name: e.target.value })} />
            <input className="input cal-small" type="number" min={1} value={f.day} title="Day" onChange={(e) => festival(i, { day: Number(e.target.value) || 1 })} />
            <select className="input" value={f.month} onChange={(e) => festival(i, { month: Number(e.target.value) })}>
              {Array.from({ length: monthCount(c) }, (_, m) => (
                <option key={m + 1} value={m + 1}>
                  {monthName(c, m + 1)}
                </option>
              ))}
            </select>
            <input className="input cal-small" type="number" min={1} max={60} value={f.days} title="How many days it lasts" onChange={(e) => festival(i, { days: Number(e.target.value) || 1 })} />
            <span className="muted small">day{f.days === 1 ? '' : 's'}</span>
            <input className="input cal-about" value={f.about} placeholder="What people do (for the narrator)" onChange={(e) => festival(i, { about: e.target.value })} />
            <button className="icon-button" title="Remove" onClick={() => set({ festivals: c.festivals.filter((_, j) => j !== i) })}>
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        <button
          className="button small"
          onClick={() => set({ festivals: [...c.festivals, { id: `f-${Date.now().toString(36)}`, name: 'New festival', month: 1, day: 1, days: 1, about: '' }] })}
        >
          <Plus size={13} /> Add a festival
        </button>
      </div>

      <div className="cal-setup-actions">
        <button className="button primary" disabled={saving} onClick={() => void save()}>
          Save calendar
        </button>
      </div>
    </section>
  )
}
