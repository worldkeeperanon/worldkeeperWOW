import type { MemoryKind, MemoryPicksView, PickedMemoryInfo } from '@shared/types'
import { Modal } from './Modal'

const KIND: Record<MemoryKind, string> = {
  character: 'Character',
  location: 'Place',
  faction: 'Group',
  relationship: 'Relationship',
  event: 'Event',
  world_state: 'World state',
  knowledge: 'Belief',
  lore: 'Lore',
  thread: 'Thread',
  bond: 'Bond',
  time: 'Time',
  rumour: 'Rumour'
}

const GROUPS: Array<{ why: PickedMemoryInfo['why']; title: string; hint: string }> = [
  { why: 'thread', title: 'Open story threads', hint: 'Always sent, so the narrator can bring them back.' },
  { why: 'world', title: 'About the whole world', hint: 'Always sent.' },
  { why: 'named', title: 'Named in the scene', hint: 'Mentioned by name in the newest messages.' },
  { why: 'connected', title: 'Connected', hint: 'Tied to something named in the scene.' },
  {
    why: 'related',
    title: 'Fits the scene',
    hint: "Not named, but found because it fits what's happening. The bar shows how well."
  },
  { why: 'recent', title: 'Recent story', hint: 'The newest events.' },
  { why: 'other', title: 'Also known', hint: 'There was still room, so these were sent too.' }
]

/** Which memories the narrator read for the newest reply, grouped by why they were picked. */
export function MemoryPicksDialog({ picks, onClose }: { picks: MemoryPicksView; onClose: () => void }) {
  const total = picks.picks.length
  return (
    <Modal
      title="Memories the narrator used"
      onClose={onClose}
      footer={
        <button className="button" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="picks-dialog">
        <p className="muted small picks-summary">
          For the newest reply, the narrator read {total} {total === 1 ? 'memory' : 'memories'}
          {picks.dropped > 0 ? ` (${picks.dropped} more didn't fit)` : ''}, found by{' '}
          {picks.method === 'meaning' ? 'meaning and keyword search' : 'keyword search'}.
        </p>
        {total === 0 && <p className="hint">This world has no approved memories yet.</p>}
        {GROUPS.map((g) => {
          const items = picks.picks.filter((p) => p.why === g.why)
          if (items.length === 0) return null
          return (
            <section key={g.why} className="picks-group">
              <h3>
                {g.title} · {items.length}
              </h3>
              <p className="hint">{g.hint}</p>
              <ul className="picks-list">
                {items.map((p) => (
                  <li key={`${p.kind}:${p.id}`}>
                    <span className="picks-kind">{KIND[p.kind]}</span>
                    <span className="picks-title" title={p.title}>
                      {p.title}
                    </span>
                    {g.why === 'related' && p.score !== undefined && (
                      <span className="picks-score" title={`Fit: ${Math.round(p.score * 100)}%`}>
                        <span className="picks-bar">
                          <span style={{ width: `${Math.round(p.score * 100)}%` }} />
                        </span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>
    </Modal>
  )
}
