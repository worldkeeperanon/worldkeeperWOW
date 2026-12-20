import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { ChevronRight, Map as MapIcon, MapPin, Minus, Pencil, Plus, Search, Trash2, X, ZoomIn } from 'lucide-react'
import type { ConversationSummary, MapPlace, MapView, StoryWhere, WorldMapsView } from '@shared/types'
import { api, call } from '../api'
import { Modal } from '../components/Modal'
import { AddMapDialog } from '../components/AddMapDialog'
import type { Notify } from '../components/Toasts'
import '../styles/world.css'

const LAST_MAP_KEY = 'worldkeeper.lastMap'

/**
 * World maps: pictures of the world with your World memory places pinned on them.
 * Maps nest: a map can show one place (the Tokyo map shows Tokyo), and that place's
 * pin on a bigger map opens it. The pin of the place a chat's story is at glows.
 */
export function MapScreen({ notify, onOpenPlace }: { notify: Notify; onOpenPlace?: () => void }) {
  const [view, setView] = useState<WorldMapsView | null>(null)
  const [mapId, setMapId] = useState<string | null>(() => localStorage.getItem(LAST_MAP_KEY))
  const [chats, setChats] = useState<ConversationSummary[]>([])
  const [chatId, setChatId] = useState<string>('')
  const [where, setWhere] = useState<StoryWhere | null>(null)
  const [editing, setEditing] = useState(false)
  const [carrying, setCarrying] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [adding, setAdding] = useState<{ placeId: string | null } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [query, setQuery] = useState('')

  const reload = useCallback(() => {
    void call(api.getMaps())
      .then(setView)
      .catch((e: Error) => notify(e.message, 'error'))
  }, [notify])
  useEffect(reload, [reload])
  useEffect(() => {
    void call(api.listConversations())
      .then((list) => {
        const narrated = list.filter((c) => !c.deletedAt)
        setChats(narrated)
        if (narrated[0]) setChatId((id) => id || narrated[0].id)
      })
      .catch(() => {})
  }, [])
  useEffect(() => {
    if (!chatId) return setWhere(null)
    void call(api.storyWhere(chatId))
      .then(setWhere)
      .catch(() => setWhere(null))
  }, [chatId])

  const map = useMemo(() => {
    if (!view?.maps.length) return null
    return view.maps.find((m) => m.id === mapId) ?? view.maps[0]
  }, [view, mapId])
  useEffect(() => {
    if (map) localStorage.setItem(LAST_MAP_KEY, map.id)
  }, [map])

  const open = (id: string) => {
    setMapId(id)
    setSelected(null)
    setCarrying(null)
    setZoom(1)
  }

  if (!view) return <div className="screen" />
  const places = view.places
  const placeById = new Map(places.map((p) => [p.id, p]))

  // Bigger maps this one sits inside, from the place it shows outwards (for the path at the top).
  const trail: MapView[] = []
  if (map) {
    const seen = new Set<string>([map.id])
    let current: MapView | undefined = map
    while (current) {
      const placeId: string | null = current.locationId
      const parent: MapView | undefined = placeId ? view.maps.find((m) => !seen.has(m.id) && m.pins.some((p) => p.locationId === placeId)) : undefined
      if (!parent) break
      seen.add(parent.id)
      trail.unshift(parent)
      current = parent
    }
  }

  // Where the story is, on this map: the nearest place in the chain that has a pin here.
  const herePin = map && where ? where.chain.map((id) => map.pins.find((p) => p.locationId === id)).find(Boolean) ?? null : null
  // If it is not on this map, a map where it is.
  const elsewhere =
    where?.locationId && !herePin
      ? where.chain
          .map((id) => view.maps.find((m) => m.id !== map?.id && m.pins.some((p) => p.locationId === id)))
          .find(Boolean) ?? null
      : null
  const herePlace = where?.locationId ? placeById.get(where.locationId) : null

  const pin = async (locationId: string, x: number, y: number) => {
    if (!map) return
    try {
      setView(await call(api.pinPlace(map.id, locationId, x, y)))
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }
  const unpin = async (locationId: string) => {
    if (!map) return
    try {
      setView(await call(api.unpinPlace(map.id, locationId)))
      setSelected(null)
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }

  const unpinned = map ? places.filter((p) => p.id !== map.locationId && !map.pins.some((x) => x.locationId === p.id)) : []
  const shownUnpinned = unpinned.filter((p) => !query.trim() || p.name.toLowerCase().includes(query.trim().toLowerCase()))
  const selectedPin = map?.pins.find((p) => p.locationId === selected) ?? null
  const selectedPlace = selected ? placeById.get(selected) : null

  return (
    <div className="screen map-screen">
      <header className="screen-header">
        <div>
          <p className="eyebrow">World</p>
          <h1>Map</h1>
          <p className="muted">
            Put your places on a map and see where the story is. Maps can sit inside each other: the pin of a place
            with its own map opens it.
          </p>
        </div>
        <div className="screen-header-actions">
          <button className="button primary" onClick={() => setAdding({ placeId: null })}>
            <Plus size={14} /> Add map
          </button>
        </div>
      </header>

      {!map && (
        <div className="empty-state">
          <MapIcon size={28} />
          <h2>No maps yet</h2>
          <p>
            Upload any map picture you like, or have one drawn (NovelAI or your local picture program). Then drag your World memory places onto it as pins.
            {places.length === 0 && ' (Your world has no places yet: approve some in Memory review, or add them in World memory.)'}
          </p>
          <button className="button primary" onClick={() => setAdding({ placeId: null })}>
            <Plus size={14} /> Add your first map
          </button>
        </div>
      )}

      {map && (
        <>
          <div className="map-bar">
            <nav className="map-trail" aria-label="Maps">
              {trail.map((m) => (
                <span key={m.id} className="map-trail-step">
                  <button className="link-button" onClick={() => open(m.id)}>
                    {m.name}
                  </button>
                  <ChevronRight size={13} />
                </span>
              ))}
              <select className="input map-select" value={map.id} onChange={(e) => open(e.target.value)} aria-label="Map">
                {view.maps.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <button className="icon-button" title="Rename this map, or change the place it shows" onClick={() => setSettingsOpen(true)}>
                <Pencil size={14} />
              </button>
            </nav>
            <span className="spacer" />
            {chats.length > 0 && (
              <label className="map-story-pick small">
                <MapPin size={13} /> Story:
                <select className="input" value={chatId} onChange={(e) => setChatId(e.target.value)}>
                  <option value="">None</option>
                  {chats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="segmented" role="group" aria-label="Mode">
              <button className={`segment${!editing ? ' active' : ''}`} onClick={() => { setEditing(false); setCarrying(null) }}>
                Look
              </button>
              <button className={`segment${editing ? ' active' : ''}`} onClick={() => setEditing(true)}>
                Place pins
              </button>
            </div>
            <span className="map-zoom">
              <button className="icon-button" title="Zoom out" disabled={zoom <= 1} onClick={() => setZoom((z) => Math.max(1, z / 1.5))}>
                <Minus size={14} />
              </button>
              <ZoomIn size={13} className="muted" />
              <button className="icon-button" title="Zoom in" disabled={zoom >= 5} onClick={() => setZoom((z) => Math.min(5, z * 1.5))}>
                <Plus size={14} />
              </button>
            </span>
          </div>

          {chatId && where && (
            <p className="map-where small">
              {herePlace ? (
                <>
                  <span className="map-where-dot" /> The story is at <b>{herePlace.name}</b>
                  {herePin && herePin.locationId !== herePlace.id && <> (in {herePin.name} on this map)</>}
                  {!herePin && elsewhere && (
                    <>
                      {' '}
                      ·{' '}
                      <button className="link-button" onClick={() => open(elsewhere.id)}>
                        show it on {elsewhere.name}
                      </button>
                    </>
                  )}
                  {!herePin && !elsewhere && <> (not pinned on any map yet)</>}
                </>
              ) : (
                <span className="muted">The story hasn't named a saved place yet.</span>
              )}
            </p>
          )}

          <div className={`map-layout${editing ? ' editing' : ''}`}>
            <MapCanvas
              map={map}
              zoom={zoom}
              editing={editing}
              carrying={carrying}
              herePinId={herePin?.id ?? null}
              selected={selected}
              onDrop={(x, y) => {
                if (!carrying) return
                void pin(carrying, x, y)
                setCarrying(null)
              }}
              onMove={(locationId, x, y) => void pin(locationId, x, y)}
              onSelect={(id) => setSelected((s) => (s === id ? null : id))}
              onOpenMap={open}
            />
            {editing && (
              <aside className="map-side">
                <h3>Places to pin</h3>
                <p className="muted small">
                  {carrying ? (
                    <>
                      Now click the map where <b>{placeById.get(carrying)?.name}</b> is.{' '}
                      <button className="link-button" onClick={() => setCarrying(null)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    'Click a place, then click the map. Drag pins to move them.'
                  )}
                </p>
                {unpinned.length > 6 && (
                  <div className="search">
                    <Search size={13} />
                    <input placeholder="Find a place" value={query} onChange={(e) => setQuery(e.target.value)} />
                  </div>
                )}
                <ul className="map-place-list">
                  {shownUnpinned.map((p) => (
                    <li key={p.id}>
                      <button className={`map-place${carrying === p.id ? ' active' : ''}`} onClick={() => setCarrying(carrying === p.id ? null : p.id)}>
                        <MapPin size={13} /> {p.name}
                        {p.insideId && placeById.get(p.insideId) && <span className="muted small"> in {placeById.get(p.insideId)!.name}</span>}
                      </button>
                    </li>
                  ))}
                  {unpinned.length === 0 && <li className="muted small">Every place is on this map.</li>}
                </ul>
              </aside>
            )}
          </div>

          {selectedPin && selectedPlace && (
            <div className="map-card">
              {selectedPlace.backgroundUrl && <img src={selectedPlace.backgroundUrl} alt="" draggable={false} />}
              <div className="map-card-body">
                <div className="row-between">
                  <h3>{selectedPlace.name}</h3>
                  <button className="icon-button tiny" title="Close" onClick={() => setSelected(null)}>
                    <X size={13} />
                  </button>
                </div>
                {selectedPlace.type && <span className="pill">{selectedPlace.type}</span>}
                {selectedPlace.summary && <p className="small">{selectedPlace.summary}</p>}
                <div className="map-card-actions">
                  {selectedPin.innerMapId ? (
                    <button className="button small primary" onClick={() => open(selectedPin.innerMapId!)}>
                      <MapIcon size={13} /> Open its map
                    </button>
                  ) : (
                    <button className="button small" onClick={() => setAdding({ placeId: selectedPlace.id })}>
                      <Plus size={13} /> Add a map of {selectedPlace.name}
                    </button>
                  )}
                  {onOpenPlace && (
                    <button className="button small" onClick={onOpenPlace}>
                      Open in World memory
                    </button>
                  )}
                  {editing && (
                    <button className="button small danger" onClick={() => void unpin(selectedPin.locationId)}>
                      <X size={13} /> Take the pin off
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {adding && (
        <AddMapDialog
          places={places}
          initialPlaceId={adding.placeId}
          notify={notify}
          onClose={() => setAdding(null)}
          onAdded={(v, id) => {
            setView(v)
            open(id)
            setAdding(null)
            setEditing(true)
          }}
        />
      )}
      {settingsOpen && map && (
        <MapSettingsDialog
          map={map}
          places={places}
          notify={notify}
          onClose={() => setSettingsOpen(false)}
          onSaved={(v) => {
            setView(v)
            setSettingsOpen(false)
          }}
        />
      )}
    </div>
  )
}

/** The map picture with its pins. Pins sit at fractions of the picture, so zooming keeps them in place. */
function MapCanvas({
  map,
  zoom,
  editing,
  carrying,
  herePinId,
  selected,
  onDrop,
  onMove,
  onSelect,
  onOpenMap
}: {
  map: MapView
  zoom: number
  editing: boolean
  carrying: string | null
  herePinId: string | null
  selected: string | null
  onDrop: (x: number, y: number) => void
  onMove: (locationId: string, x: number, y: number) => void
  onSelect: (locationId: string) => void
  onOpenMap: (id: string) => void
}) {
  const imageRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<{ locationId: string; x: number; y: number; moved: boolean } | null>(null)

  const at = (clientX: number, clientY: number) => {
    const box = imageRef.current!.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(1, (clientX - box.left) / box.width)),
      y: Math.max(0, Math.min(1, (clientY - box.top) / box.height))
    }
  }

  const startDrag = (e: ReactPointerEvent, locationId: string, x: number, y: number) => {
    if (!editing) return
    e.stopPropagation()
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    setDrag({ locationId, x, y, moved: false })
  }

  return (
    <div className={`map-canvas${carrying ? ' carrying' : ''}`}>
      <div
        ref={imageRef}
        className="map-image"
        style={{ width: `${zoom * 100}%`, aspectRatio: map.width && map.height ? `${map.width} / ${map.height}` : undefined }}
        onClick={(e) => {
          if (carrying) {
            const p = at(e.clientX, e.clientY)
            onDrop(p.x, p.y)
          }
        }}
        onPointerMove={(e) => {
          if (!drag) return
          const p = at(e.clientX, e.clientY)
          setDrag({ ...drag, ...p, moved: true })
        }}
        onPointerUp={() => {
          if (!drag) return
          if (drag.moved) onMove(drag.locationId, drag.x, drag.y)
          else onSelect(drag.locationId)
          setDrag(null)
        }}
      >
        <img src={map.url} alt={map.name} draggable={false} />
        {map.pins.map((p) => {
          const pos = drag?.locationId === p.locationId ? drag : p
          const here = p.id === herePinId
          return (
            <button
              key={p.id}
              className={`map-pin${here ? ' here' : ''}${selected === p.locationId ? ' selected' : ''}${p.innerMapId ? ' has-map' : ''}${editing ? ' editing' : ''}`}
              style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }}
              title={p.innerMapId ? `${p.name}: has its own map (double-click to open)` : p.name}
              onPointerDown={(e) => startDrag(e, p.locationId, p.x, p.y)}
              onClick={(e) => {
                e.stopPropagation()
                if (!editing) onSelect(p.locationId)
              }}
              onDoubleClick={(e) => {
                e.stopPropagation()
                if (p.innerMapId) onOpenMap(p.innerMapId)
              }}
            >
              {here && <span className="map-pin-glow" aria-hidden="true" />}
              <span className="map-pin-dot">{p.innerMapId ? <MapIcon size={10} /> : null}</span>
              <span className="map-pin-label">
                {p.name}
                {here && <span className="map-pin-here"> · story here</span>}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function MapSettingsDialog({
  map,
  places,
  notify,
  onClose,
  onSaved
}: {
  map: MapView
  places: MapPlace[]
  notify: Notify
  onClose: () => void
  onSaved: (view: WorldMapsView) => void
}) {
  const [name, setName] = useState(map.name)
  const [placeId, setPlaceId] = useState(map.locationId ?? '')
  const [confirm, setConfirm] = useState(false)
  const save = async () => {
    try {
      onSaved(await call(api.updateMap(map.id, { name, locationId: placeId || null })))
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }
  const remove = async () => {
    try {
      onSaved(await call(api.deleteMap(map.id)))
      notify('Map removed. Its picture is in the Recycle Bin.')
    } catch (e) {
      notify((e as Error).message, 'error')
    }
  }
  return (
    <Modal
      title="Map settings"
      onClose={onClose}
      footer={
        <>
          {confirm ? (
            <>
              <span className="small danger-text">Remove this map and its pins? The picture goes to the Recycle Bin.</span>
              <button className="button danger" onClick={() => void remove()}>
                Remove
              </button>
            </>
          ) : (
            <button className="button subtle danger-text" onClick={() => setConfirm(true)}>
              <Trash2 size={14} /> Remove map
            </button>
          )}
          <span className="spacer" />
          <button className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" onClick={() => void save()}>
            Save
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">Name</span>
        <input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span className="field-label">This map shows</span>
        <select className="input" value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
          <option value="">The whole world (or no one place)</option>
          {places.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <span className="hint">That place's pin on a bigger map opens this map.</span>
      </label>
    </Modal>
  )
}
