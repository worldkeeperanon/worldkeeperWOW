import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { Maximize2, Network, Search, Shield, UserRound, X } from 'lucide-react'
import type { RelationshipWebView, WebLink, WebMood, WebNode } from '@shared/types'
import { layoutWeb, MOOD_LABELS, MOOD_ORDER } from '@shared/relationshipWeb'
import { BOND_SCALES, describeScore } from '@shared/bonds'
import { api, call } from '../api'
import type { Notify } from '../components/Toasts'
import { monogramHue } from '../format'
import '../styles/web.css'

/** Size of the layout box; the view zooms to fit whatever comes out. */
const SIZE = 1000
const R = 22

interface Pair {
  key: string
  a: string
  b: string
  links: WebLink[]
  mood: WebMood
  bond: boolean
}

/** Moods in order of how much they say: the strongest one colours a line with several links. */
const STRENGTH: WebMood[] = ['love', 'enemy', 'family', 'rival', 'friend', 'ally', 'neutral']

/**
 * The relationship web: every character as a dot, every saved relationship as a line,
 * coloured by its mood. Pick a chat to also see how everyone feels about you there
 * (Bonds). Click a dot to see all of its links; drag dots, scroll to zoom, drag the
 * background to move around. Nothing here changes the world: it is a picture of
 * World memory.
 */
export function RelationshipWebScreen({ notify, onOpenMemory }: { notify: Notify; onOpenMemory: () => void }) {
  const [web, setWeb] = useState<RelationshipWebView | null>(null)
  const [chatId, setChatId] = useState<string | null>(() => localStorage.getItem('web.chat') || null)
  const [query, setQuery] = useState('')
  const [moods, setMoods] = useState<Set<WebMood>>(() => new Set(MOOD_ORDER))
  const [showFactions, setShowFactions] = useState(true)
  const [showLonely, setShowLonely] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [hoverPair, setHoverPair] = useState<string | null>(null)

  const load = useCallback(
    (chat: string | null) => {
      void call(api.getRelationshipWeb(chat))
        .then((w) => {
          setWeb(w)
          if (w.chatId !== chat) setChatId(w.chatId)
        })
        .catch((e: Error) => notify(e.message, 'error'))
    },
    [notify]
  )
  useEffect(() => load(chatId), [load, chatId])
  useEffect(() => {
    if (chatId) localStorage.setItem('web.chat', chatId)
    else localStorage.removeItem('web.chat')
  }, [chatId])

  // What is shown: links of the chosen moods, between dots that are shown.
  const { nodes, links } = useMemo(() => {
    if (!web) return { nodes: [] as WebNode[], links: [] as WebLink[] }
    const allowed = web.nodes.filter((n) => showFactions || n.kind !== 'faction')
    const ids = new Set(allowed.map((n) => n.id))
    const shownLinks = web.links.filter((l) => moods.has(l.mood) && ids.has(l.from) && ids.has(l.to))
    const linked = new Set(shownLinks.flatMap((l) => [l.from, l.to]))
    return { nodes: allowed.filter((n) => showLonely || linked.has(n.id)), links: shownLinks }
  }, [web, moods, showFactions, showLonely])

  const pairs = useMemo(() => {
    const map = new Map<string, Pair>()
    for (const l of links) {
      const [a, b] = l.from < l.to ? [l.from, l.to] : [l.to, l.from]
      const key = `${a}|${b}`
      const pair = map.get(key) ?? { key, a, b, links: [], mood: l.mood, bond: false }
      pair.links.push(l)
      if (l.bond) pair.bond = true
      if (STRENGTH.indexOf(l.mood) < STRENGTH.indexOf(pair.mood)) pair.mood = l.mood
      map.set(key, pair)
    }
    return [...map.values()]
  }, [links])

  // Where each dot goes. Recomputed when what is shown changes; dragging moves single dots.
  const layoutKey = `${nodes.map((n) => n.id).join(',')}#${pairs.map((p) => p.key).join(',')}`
  const placed = useMemo(() => {
    const map = new Map<string, { x: number; y: number }>()
    for (const p of layoutWeb(nodes.map((n) => n.id), pairs.map((p) => ({ from: p.a, to: p.b })), SIZE)) map.set(p.id, { x: p.x, y: p.y })
    return map
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey])
  const [moved, setMoved] = useState<Map<string, { x: number; y: number }>>(new Map())
  useEffect(() => setMoved(new Map()), [layoutKey])
  const pos = useCallback((id: string) => moved.get(id) ?? placed.get(id) ?? { x: 0, y: 0 }, [moved, placed])

  // ---------------------------------------------------------------- pan and zoom
  const boxRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 800, h: 600 })
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setSize({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [web])

  const fit = useCallback(() => {
    if (placed.size === 0) return setView({ x: size.w / 2, y: size.h / 2, k: 1 })
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const p of placed.values()) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y)
    }
    // Room around the edge for the dots and their names, which do not scale.
    const padX = 90
    const padY = 60
    const k = Math.min(2.5, Math.max(0.05, Math.min((size.w - padX * 2) / (maxX - minX || 1), (size.h - padY * 2) / (maxY - minY || 1))))
    setView({ x: size.w / 2 - ((minX + maxX) / 2) * k, y: size.h / 2 - ((minY + maxY) / 2) * k, k })
  }, [placed, size])
  useEffect(fit, [layoutKey, size.w, size.h]) // eslint-disable-line react-hooks/exhaustive-deps

  const screen = (id: string) => {
    const p = pos(id)
    return { x: p.x * view.k + view.x, y: p.y * view.k + view.y }
  }

  const drag = useRef<{ kind: 'pan' | 'node'; id?: string; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null)
  const toWorld = (clientX: number, clientY: number) => {
    const rect = boxRef.current!.getBoundingClientRect()
    return { x: (clientX - rect.left - view.x) / view.k, y: (clientY - rect.top - view.y) / view.k }
  }
  const onPointerDown = (e: ReactPointerEvent, nodeId?: string) => {
    if (e.button !== 0) return
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    if (nodeId) {
      const p = pos(nodeId)
      drag.current = { kind: 'node', id: nodeId, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y, moved: false }
    } else drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y, moved: false }
  }
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.sx
    const dy = e.clientY - d.sy
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true
    if (d.kind === 'pan') setView((v) => ({ ...v, x: d.ox + dx, y: d.oy + dy }))
    else if (d.id) {
      const id = d.id
      setMoved((m) => new Map(m).set(id, { x: d.ox + dx / view.k, y: d.oy + dy / view.k }))
    }
  }
  const onPointerUp = () => {
    const d = drag.current
    drag.current = null
    if (!d || d.moved) return
    // A click without dragging: select the dot, or clear the selection on the background.
    setSelected(d.kind === 'node' ? (d.id === selected ? null : d.id!) : null)
  }
  const onWheel = (e: React.WheelEvent) => {
    const at = toWorld(e.clientX, e.clientY)
    const k = Math.min(6, Math.max(0.03, view.k * Math.exp(-e.deltaY * 0.0015)))
    const rect = boxRef.current!.getBoundingClientRect()
    setView({ k, x: e.clientX - rect.left - at.x * k, y: e.clientY - rect.top - at.y * k })
  }

  // ---------------------------------------------------------------- focus
  const q = query.trim().toLowerCase()
  const matchesQuery = (n: WebNode) => !q || n.name.toLowerCase().includes(q)
  const neighbours = useMemo(() => {
    if (!selected) return null
    const set = new Set([selected])
    for (const p of pairs) {
      if (p.a === selected) set.add(p.b)
      if (p.b === selected) set.add(p.a)
    }
    return set
  }, [selected, pairs])
  const nodeById = useMemo(() => new Map((web?.nodes ?? []).map((n) => [n.id, n])), [web])
  const selectedNode = selected ? nodeById.get(selected) : undefined
  useEffect(() => {
    if (selected && !nodes.some((n) => n.id === selected)) setSelected(null)
  }, [nodes, selected])

  // Searching for one name selects it, so its links stand out.
  useEffect(() => {
    if (!q) return
    const hits = nodes.filter(matchesQuery)
    if (hits.length === 1) setSelected(hits[0].id)
  }, [q]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!web) return <div className="screen" />

  const totalRelations = web.links.filter((l) => !l.bond).length
  const moodCounts = new Map<WebMood, number>()
  for (const l of web.links) moodCounts.set(l.mood, (moodCounts.get(l.mood) ?? 0) + 1)
  const selectedLinks = selected ? links.filter((l) => l.from === selected || l.to === selected) : []

  return (
    <div className="screen web-screen">
      <header className="screen-header">
        <div>
          <p className="eyebrow">World</p>
          <h1>Relationship web</h1>
          <p className="muted">
            Who knows, loves or hates who, drawn from the relationships in World memory. Pick a chat to see how everyone
            feels about you there too.
          </p>
        </div>
        <div className="screen-header-actions">
          <div className="search">
            <Search size={14} />
            <input placeholder="Find a name" value={query} onChange={(e) => setQuery(e.target.value)} />
            {query && (
              <button className="icon-button tiny" title="Clear search" onClick={() => setQuery('')}>
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="web-filters">
        <label className="web-chat">
          <span className="small muted">Your bonds from</span>
          <select className="input web-chat-select" value={chatId ?? ''} onChange={(e) => setChatId(e.target.value || null)}>
            <option value="">No chat (world only)</option>
            {web.chats.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
        <div className="web-moods" role="group" aria-label="Show these kinds of links">
          {MOOD_ORDER.filter((m) => moodCounts.has(m)).map((m) => (
            <button
              key={m}
              className={`web-mood-chip mood-${m}${moods.has(m) ? ' on' : ''}`}
              aria-pressed={moods.has(m)}
              onClick={() =>
                setMoods((s) => {
                  const next = new Set(s)
                  if (next.has(m)) next.delete(m)
                  else next.add(m)
                  return next
                })
              }
              title={moods.has(m) ? `Hide ${MOOD_LABELS[m].toLowerCase()}` : `Show ${MOOD_LABELS[m].toLowerCase()}`}
            >
              <i className="web-swatch" /> {MOOD_LABELS[m]} <span className="web-mood-count">{moodCounts.get(m)}</span>
            </button>
          ))}
        </div>
        <label className="web-toggle small">
          <input type="checkbox" checked={showFactions} onChange={(e) => setShowFactions(e.target.checked)} /> Factions
        </label>
        <label className="web-toggle small" title="Also show characters who have no links yet">
          <input type="checkbox" checked={showLonely} onChange={(e) => setShowLonely(e.target.checked)} /> Everyone
        </label>
      </div>

      {totalRelations === 0 && !web.links.length ? (
        <div className="web-empty card">
          <Network size={36} />
          <h3>No relationships yet</h3>
          <p className="muted">
            Relationships appear here once they are in World memory: press <strong>Find memories</strong> in a chat and approve
            the relationship suggestions, import a lorebook, or add them yourself in World memory → Relationships.
            {web.chats.length > 0 && ' You can also pick a chat above to see your bonds.'}
          </p>
          <button className="button" onClick={onOpenMemory}>
            Open World memory
          </button>
        </div>
      ) : (
        <div className="web-body">
          <div
            ref={boxRef}
            className={`web-canvas${selected ? ' focusing' : ''}`}
            onPointerDown={(e) => onPointerDown(e)}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onWheel={onWheel}
          >
            <svg width={size.w} height={size.h} role="img" aria-label="Relationship web">
              {/* Zooming spreads the dots out or pulls them together; the dots and names keep their size. */}
              <g>
                {pairs.map((p) => {
                  const a = screen(p.a)
                  const b = screen(p.b)
                  const dim = neighbours && !(p.a === selected || p.b === selected)
                  const hot = hoverPair === p.key || (selected && (p.a === selected || p.b === selected))
                  return (
                    <g
                      key={p.key}
                      className={`web-link mood-${p.mood}${p.bond ? ' bond' : ''}${dim ? ' dim' : ''}${hot ? ' hot' : ''}`}
                      onPointerEnter={() => setHoverPair(p.key)}
                      onPointerLeave={() => setHoverPair((h) => (h === p.key ? null : h))}
                    >
                      <line className="web-link-hit" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
                      <line className="web-link-line" x1={a.x} y1={a.y} x2={b.x} y2={b.y} style={{ strokeWidth: Math.min(5, 1.6 + p.links.length * 0.8) }} />
                    </g>
                  )
                })}
                {nodes.map((n) => {
                  const p = screen(n.id)
                  const dim = (neighbours && !neighbours.has(n.id)) || (q && !matchesQuery(n))
                  const hue = monogramHue(n.name.toLowerCase())
                  return (
                    <g
                      key={n.id}
                      className={`web-node kind-${n.kind}${n.isPersona ? ' persona' : ''}${selected === n.id ? ' selected' : ''}${dim ? ' dim' : ''}`}
                      transform={`translate(${p.x} ${p.y})`}
                      style={{ '--hue': hue } as CSSProperties}
                      onPointerDown={(e) => onPointerDown(e, n.id)}
                    >
                      {n.kind === 'faction' ? (
                        <rect className="web-node-shape" x={-R} y={-R} width={R * 2} height={R * 2} rx={7} />
                      ) : (
                        <circle className="web-node-shape" r={R} />
                      )}
                      {n.portraitUrl ? (
                        <>
                          <clipPath id={`clip-${n.id}`}>
                            <circle r={R - 2.5} />
                          </clipPath>
                          <image href={n.portraitUrl} x={-R} y={-R} width={R * 2} height={R * 2} clipPath={`url(#clip-${n.id})`} preserveAspectRatio="xMidYMin slice" />
                        </>
                      ) : (
                        <text className="web-node-initial" textAnchor="middle" dy="0.36em">
                          {n.kind === 'you' ? '★' : n.name.charAt(0).toUpperCase()}
                        </text>
                      )}
                      <text className="web-node-label" textAnchor="middle" y={R + 15}>
                        {n.name.length > 22 ? `${n.name.slice(0, 21)}…` : n.name}
                      </text>
                    </g>
                  )
                })}
                {hoverPair &&
                  (() => {
                    const p = pairs.find((x) => x.key === hoverPair)
                    if (!p) return null
                    const a = screen(p.a)
                    const b = screen(p.b)
                    const text = p.links.map((l) => l.label).join(' · ')
                    return (
                      <g className="web-link-label" transform={`translate(${(a.x + b.x) / 2} ${(a.y + b.y) / 2})`}>
                        <text textAnchor="middle" dy="0.35em">
                          {text.length > 60 ? `${text.slice(0, 59)}…` : text}
                        </text>
                      </g>
                    )
                  })()}
              </g>
            </svg>
            <div className="web-canvas-tools">
              <button className="icon-button" onClick={fit} title="Fit everything on screen">
                <Maximize2 size={15} />
              </button>
            </div>
            <div className="web-hint small muted">Click a dot to see its links · drag to move · scroll to zoom</div>
            {nodes.length === 0 && <div className="web-nothing muted">Nothing to show with these filters.</div>}
          </div>

          <aside className="web-side card">
            {!selectedNode ? (
              <div className="web-side-intro">
                <h3>{nodes.filter((n) => n.kind !== 'you').length} on the web</h3>
                <p className="small muted">
                  {totalRelations} relationship{totalRelations === 1 ? '' : 's'} in World memory
                  {web.chatId ? `, plus ${web.links.length - totalRelations} bond${web.links.length - totalRelations === 1 ? '' : 's'} with you (dashed lines)` : ''}.
                </p>
                <p className="small muted">Click anyone to see who they're connected to, and how.</p>
                <ul className="web-legend">
                  {MOOD_ORDER.filter((m) => moodCounts.has(m)).map((m) => (
                    <li key={m} className={`mood-${m}`}>
                      <i className="web-swatch" /> {MOOD_LABELS[m]}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="web-side-detail">
                <div className="web-side-head">
                  {selectedNode.portraitUrl ? (
                    <img className="web-side-face" src={selectedNode.portraitUrl} alt="" draggable={false} />
                  ) : (
                    <div className="web-side-face mono" style={{ '--hue': monogramHue(selectedNode.name.toLowerCase()) } as CSSProperties}>
                      {selectedNode.kind === 'faction' ? <Shield size={20} /> : selectedNode.kind === 'you' ? <UserRound size={20} /> : selectedNode.name.charAt(0)}
                    </div>
                  )}
                  <div>
                    <h3>{selectedNode.name}</h3>
                    <span className="small muted">
                      {selectedNode.kind === 'faction' ? 'Faction' : selectedNode.kind === 'you' ? 'You, in this chat' : selectedNode.isPersona ? 'Your persona' : 'Character'}
                    </span>
                  </div>
                  <button className="icon-button tiny web-side-close" onClick={() => setSelected(null)} aria-label="Close">
                    <X size={13} />
                  </button>
                </div>
                {selectedNode.summary && <p className="web-side-summary small">{selectedNode.summary}</p>}
                <h4 className="web-side-sub">
                  {selectedLinks.length} link{selectedLinks.length === 1 ? '' : 's'}
                </h4>
                <ul className="web-side-links">
                  {selectedLinks.map((l) => {
                    const other = nodeById.get(l.from === selected ? l.to : l.from)
                    if (!other) return null
                    const outgoing = l.from === selected
                    return (
                      <li key={l.id} className={`mood-${l.mood}`}>
                        <button className="web-side-link" onClick={() => setSelected(other.id)}>
                          <i className="web-swatch" />
                          <span>
                            {l.bond ? (
                              <>
                                <strong>{nodeById.get(l.from)?.name}</strong>
                                {' feels: '}
                                <em>{l.label}</em>
                              </>
                            ) : outgoing ? (
                              <>
                                {l.label} <strong>{other.name}</strong>
                              </>
                            ) : (
                              <>
                                <strong>{other.name}</strong> {l.label} {selectedNode.name}
                              </>
                            )}
                          </span>
                        </button>
                        {l.description && <p className="small muted web-side-desc">{l.description}</p>}
                        {l.bond && (
                          <p className="small muted web-side-desc">
                            {BOND_SCALES.map((s) => `${s.label} ${l.bond![s.key] > 0 ? '+' : ''}${l.bond![s.key]} (${describeScore(s.key, l.bond![s.key])})`).join(' · ')}
                          </p>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  )
}
