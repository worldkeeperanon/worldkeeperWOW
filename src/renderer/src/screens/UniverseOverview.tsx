import { useCallback, useEffect, useState } from 'react'
import { Database, FolderClosed, HardDriveDownload, LoaderCircle, LogOut } from 'lucide-react'
import type { BackupGroup, OpenUniverseInfo } from '@shared/types'
import { api, call } from '../api'
import { formatBytes, formatDate, formatRelative } from '../format'
import type { Notify } from '../components/Toasts'
import { BACKUP_KIND_LABELS } from '../components/BackupsPanel'

const TABLE_LABELS: Record<string, string> = {
  characters: 'Characters',
  original_characters: 'Original characters (OCs)',
  locations: 'Locations',
  factions: 'Factions',
  relationships: 'Relationships',
  events: 'Events',
  world_state: 'World state',
  character_knowledge: 'Character knowledge',
  conversations: 'Conversations',
  messages: 'Messages',
  memory_proposals: 'Waiting for review',
  lore_entries: 'Lore entries'
}

export function UniverseOverview({ universe, onClose, notify }: { universe: OpenUniverseInfo; onClose: () => void; notify: Notify }) {
  return (
    <div className="screen">
      <header className="screen-header">
        <div>
          <p className="eyebrow">Universe</p>
          <h1>{universe.name}</h1>
        </div>
        <div className="header-actions">
          <button className="button" onClick={onClose}>
            <LogOut size={15} /> Close universe
          </button>
        </div>
      </header>

      <section className="panel">
        <h2 className="panel-title">Description</h2>
        <p className={universe.description ? 'prose' : 'muted'}>
          {universe.description || 'No description yet. You can add one from the Library.'}
        </p>
      </section>

      <section className="panel">
        <h2 className="panel-title">
          <Database size={15} /> World database
        </h2>
        <p className="muted small">
          What this universe holds right now. Removed memories, deleted chats and older versions of edited facts are not counted. Approved memories fill the world tables as you play.
        </p>
        <div className="stat-grid">
          {Object.entries(universe.tableCounts).map(([table, count]) => (
            <div className="stat" key={table}>
              <span className="stat-value">{count}</span>
              <span className="stat-label">{TABLE_LABELS[table] ?? table}</span>
            </div>
          ))}
        </div>
      </section>

      <BackupBox universeId={universe.id} notify={notify} />

      <section className="panel">
        <h2 className="panel-title">
          <FolderClosed size={15} /> Storage
        </h2>
        <dl className="details">
          <dt>Created</dt>
          <dd>{formatDate(universe.createdAt)}</dd>
          <dt>Size on disk</dt>
          <dd>{formatBytes(universe.sizeBytes)}</dd>
          <dt>Schema version</dt>
          <dd>{universe.schemaVersion}</dd>
          <dt>Folder</dt>
          <dd className="mono">{universe.folderPath}</dd>
          <dt>Universe id</dt>
          <dd className="mono">{universe.id}</dd>
        </dl>
      </section>
    </div>
  )
}

/** This universe's newest backup, and a button to make one now. Everything else is in Settings → Backups. */
function BackupBox({ universeId, notify }: { universeId: string; notify: Notify }) {
  const [group, setGroup] = useState<BackupGroup | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    void call(api.backupOverview())
      .then((o) => setGroup(o.groups.find((g) => g.universeId === universeId) ?? null))
      .catch(() => setGroup(null))
  }, [universeId])

  useEffect(() => {
    refresh()
    return api.onBackupEvent(refresh)
  }, [refresh])

  const backUp = async () => {
    setBusy(true)
    try {
      await call(api.backupNow(universeId))
      notify('Backed up.')
    } catch (error) {
      notify((error as Error).message, 'error')
    } finally {
      setBusy(false)
      refresh()
    }
  }

  const latest = group?.backups[0]
  return (
    <section className="panel">
      <h2 className="panel-title">
        <HardDriveDownload size={15} /> Backups
      </h2>
      <div className="overview-backup">
        <span className="muted small">
          {latest
            ? `Last backup ${formatRelative(latest.createdAt)} (${BACKUP_KIND_LABELS[latest.kind].toLowerCase()}, ${latest.pictures} picture${latest.pictures === 1 ? '' : 's'}). ${group!.backups.length} saved. Restore one in Settings → Backups.`
            : 'No backup yet. Settings → Backups has the options.'}
        </span>
        <button className="button" onClick={() => void backUp()} disabled={busy}>
          {busy ? <LoaderCircle size={15} className="spin" /> : <HardDriveDownload size={15} />} {busy ? 'Backing up…' : 'Back up now'}
        </button>
      </div>
    </section>
  )
}
