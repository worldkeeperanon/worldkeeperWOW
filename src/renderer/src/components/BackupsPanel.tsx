import { useCallback, useEffect, useState } from 'react'
import { ArchiveRestore, ChevronDown, ChevronRight, Copy, FolderOpen, HardDriveDownload, LoaderCircle, Trash2 } from 'lucide-react'
import type { BackupEntry, BackupGroup, BackupKind, BackupOverview, BackupSettings } from '@shared/types'
import { api, call } from '../api'
import { formatBytes, formatDate, formatRelative } from '../format'
import { Modal } from './Modal'
import type { Notify } from './Toasts'

export const BACKUP_KIND_LABELS: Record<BackupKind, string> = {
  auto: 'Automatic',
  manual: 'Made by you',
  'before-restore': 'Before restore',
  'before-delete': 'Before delete'
}

type Pending =
  | { action: 'restore'; group: BackupGroup; backup: BackupEntry }
  | { action: 'delete'; group: BackupGroup; backup: BackupEntry }

/**
 * Settings → Backups: automatic backups of every universe (database + pictures)
 * and of your personas, and putting one back. See main/backups/backupService.ts.
 */
export function BackupsPanel({ notify }: { notify: Notify }) {
  const [overview, setOverview] = useState<BackupOverview | null>(null)
  const [draft, setDraft] = useState<BackupSettings | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)

  const refresh = useCallback(async () => {
    const next = await call(api.backupOverview())
    setOverview(next)
    setDraft(next.settings)
  }, [])

  useEffect(() => {
    void refresh().catch((e) => notify((e as Error).message, 'error'))
    return api.onBackupEvent((event) => {
      if (event.type === 'failed') notify(`Backup failed: ${event.message}`, 'error')
      void refresh().catch(() => undefined)
    })
  }, [refresh, notify])

  if (!overview || !draft) return null

  const save = async (update: Partial<BackupSettings>) => {
    try {
      const saved = await call(api.saveBackupSettings(update))
      setDraft(saved)
      await refresh()
    } catch (error) {
      notify((error as Error).message, 'error')
      setDraft(overview.settings)
    }
  }

  const run = async (key: string, job: () => Promise<void>) => {
    setBusy(key)
    try {
      await job()
    } catch (error) {
      notify((error as Error).message, 'error')
    } finally {
      setBusy(null)
      await refresh().catch(() => undefined)
    }
  }

  const backUpEverything = () =>
    run('all', async () => {
      const result = await call(api.backupNow())
      notify(`Backed up ${result.made} item${result.made === 1 ? '' : 's'}.`)
    })

  const pickFolder = () =>
    run('folder', async () => {
      const saved = await call(api.pickBackupFolder())
      if (saved) notify('New backups will go to the new folder. Backups made before stay in the old one.')
    })

  const restoreAsCopy = (group: BackupGroup, backup: BackupEntry) =>
    run(`copy:${backup.id}`, async () => {
      await call(api.restoreBackupAsCopy(group.universeId, backup.id))
      notify(`Made a copy of "${group.name}" from ${formatDate(backup.createdAt)}. You'll find it in the Library.`)
    })

  const confirm = async () => {
    if (!pending) return
    const { action, group, backup } = pending
    setPending(null)
    await run(`${action}:${backup.id}`, async () => {
      if (action === 'delete') {
        await call(api.deleteBackup(group.universeId, backup.id))
        notify('Backup moved to the Recycle Bin.')
        return
      }
      const result = await call(api.restoreBackup(group.universeId, backup.id))
      // The open universe (or your personas) changed underneath the window: start it fresh.
      if (result.reopened) {
        window.location.reload()
        return
      }
      notify(group.exists ? `"${group.name}" was restored.` : `"${group.name}" is back. You'll find it in the Library.`)
    })
  }

  const toggle = (id: string) =>
    setExpanded((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <section className="panel backups-panel">
      <h2 className="panel-title">Backups</h2>
      <p className="muted small">
        Worldkeeper keeps copies of your universes: memories, chats, the narrator and every picture (portraits,
        expressions, backgrounds and CGs), plus your personas. Restoring always saves how things are now first, so a
        restore can be undone too.
      </p>

      <label className="checkbox">
        <input type="checkbox" checked={draft.automatic} onChange={(e) => void save({ automatic: e.target.checked })} />
        Back up automatically
      </label>
      <p className="hint backups-when">
        The open universe is backed up when you open it for the first time, every few minutes while something changes,
        when you close it or quit, and just before it is deleted.
      </p>

      <div className="backups-numbers">
        <label className="field">
          <span className="field-label">Check for changes every … minutes</span>
          <input
            className="input"
            type="number"
            min={5}
            max={240}
            disabled={!draft.automatic}
            value={draft.everyMinutes}
            onChange={(e) => setDraft({ ...draft, everyMinutes: Number(e.target.value) })}
            onBlur={() => draft.everyMinutes !== overview.settings.everyMinutes && void save({ everyMinutes: draft.everyMinutes })}
          />
        </label>
        <label className="field">
          <span className="field-label">Automatic backups to keep per universe</span>
          <input
            className="input"
            type="number"
            min={1}
            max={100}
            value={draft.keep}
            onChange={(e) => setDraft({ ...draft, keep: Number(e.target.value) })}
            onBlur={() => draft.keep !== overview.settings.keep && void save({ keep: draft.keep })}
          />
          <span className="hint">Older automatic ones are removed. Backups you made yourself, and the ones made before a restore or delete, stay until you delete them.</span>
        </label>
      </div>

      <dl className="details">
        <dt>Backup folder</dt>
        <dd className="row backups-folder">
          <span className="mono">{overview.folder}</span>
          <button className="button small" onClick={() => void pickFolder()} disabled={busy !== null}>
            <FolderOpen size={14} /> Change folder
          </button>
          <button className="button small" onClick={() => void call(api.openBackupFolder()).catch((e) => notify(e.message, 'error'))}>
            Open in File Explorer
          </button>
          {overview.settings.folder && (
            <button className="button small" onClick={() => void save({ folder: '' })} disabled={busy !== null}>
              Use the default folder
            </button>
          )}
        </dd>
      </dl>
      <p className="hint">Tip: a folder on another drive (like E:) keeps your worlds safe even if this drive breaks.</p>

      <div className="row">
        <button className="button primary" onClick={() => void backUpEverything()} disabled={busy !== null}>
          {busy === 'all' ? <LoaderCircle size={15} className="spin" /> : <HardDriveDownload size={15} />}
          {busy === 'all' ? 'Backing up…' : 'Back up everything now'}
        </button>
      </div>

      <div className="backups-groups">
        {overview.groups.map((group) => {
          const open = expanded.has(group.universeId)
          const latest = group.backups[0]
          return (
            <div className={`backups-group${group.exists ? '' : ' deleted'}`} key={group.universeId}>
              <button className="backups-group-head" onClick={() => toggle(group.universeId)} disabled={group.backups.length === 0}>
                {group.backups.length > 0 ? open ? <ChevronDown size={15} /> : <ChevronRight size={15} /> : <span className="backups-chevron-space" />}
                <span className="backups-group-name">{group.name}</span>
                {group.isOpen && <span className="backups-tag">open</span>}
                {!group.exists && <span className="backups-tag danger">deleted</span>}
                <span className="backups-group-meta muted small">
                  {latest
                    ? `Last backup ${formatRelative(latest.createdAt)} · ${group.backups.length} backup${group.backups.length === 1 ? '' : 's'}`
                    : 'No backups yet'}
                </span>
              </button>
              {open && (
                <ul className="backups-list">
                  {group.backups.map((backup) => (
                    <li key={backup.id} className="backups-item">
                      <div className="backups-item-text">
                        <span>{formatDate(backup.createdAt)}</span>
                        <span className={`backups-kind kind-${backup.kind}`}>{BACKUP_KIND_LABELS[backup.kind]}</span>
                        <span className="muted small">
                          {formatBytes(backup.sizeBytes)} · {backup.pictures} picture{backup.pictures === 1 ? '' : 's'}
                          {group.universeId !== 'library' && backup.name !== group.name ? ` · was called "${backup.name}"` : ''}
                        </span>
                      </div>
                      <div className="backups-item-actions">
                        <button className="button small" disabled={busy !== null} onClick={() => setPending({ action: 'restore', group, backup })}>
                          <ArchiveRestore size={14} /> Restore
                        </button>
                        {group.universeId !== 'library' && (
                          <button
                            className="button small"
                            disabled={busy !== null}
                            title="Makes a new universe from this backup and leaves the current one as it is."
                            onClick={() => void restoreAsCopy(group, backup)}
                          >
                            <Copy size={14} /> Restore as a copy
                          </button>
                        )}
                        <button
                          className="button small backups-delete"
                          disabled={busy !== null}
                          title="Delete this backup"
                          aria-label="Delete this backup"
                          onClick={() => setPending({ action: 'delete', group, backup })}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )
        })}
      </div>

      {pending && (
        <Modal
          title={pending.action === 'restore' ? `Restore "${pending.group.name}"?` : 'Delete this backup?'}
          onClose={() => setPending(null)}
          footer={
            <>
              <button className="button" onClick={() => setPending(null)}>
                Cancel
              </button>
              <button className={`button ${pending.action === 'delete' ? 'danger' : 'primary'}`} onClick={() => void confirm()}>
                {pending.action === 'restore' ? 'Restore' : 'Delete backup'}
              </button>
            </>
          }
        >
          {pending.action === 'restore' ? (
            <RestoreText group={pending.group} backup={pending.backup} />
          ) : (
            <p>
              The backup from {formatDate(pending.backup.createdAt)} ({BACKUP_KIND_LABELS[pending.backup.kind].toLowerCase()}) goes
              to the Recycle Bin. Your universe itself is not touched.
            </p>
          )}
        </Modal>
      )}
    </section>
  )
}

function RestoreText({ group, backup }: { group: BackupGroup; backup: BackupEntry }) {
  const when = formatDate(backup.createdAt)
  if (group.universeId === 'library')
    return (
      <>
        <p>Your personas and their pictures go back to how they were on {when}.</p>
        <p className="muted small">
          A "Before restore" backup of your personas as they are now is made first. Pictures added since are kept on disk.
          Worldkeeper reloads the window afterwards.
        </p>
      </>
    )
  if (!group.exists)
    return (
      <>
        <p>
          "{group.name}" was deleted. Restoring brings it back to your Library as it was on {when}, with its pictures.
        </p>
      </>
    )
  return (
    <>
      <p>
        "{group.name}" goes back to how it was on {when}: memories, chats, the narrator, story threads, bonds and
        checkpoints. Anything made after that is replaced.
      </p>
      <p className="muted small">
        A "Before restore" backup of how it is right now is made first, so you can undo this. Pictures made since are never
        deleted. {group.isOpen ? 'Any reply being written is stopped, and the window reloads afterwards.' : ''}
      </p>
      <p className="muted small">Want to keep both? Use "Restore as a copy" instead.</p>
    </>
  )
}
