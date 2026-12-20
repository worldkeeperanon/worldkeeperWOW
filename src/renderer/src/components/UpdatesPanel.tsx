import { useEffect, useRef, useState } from 'react'
import { Check, CircleAlert, Download, FolderOpen, LoaderCircle, RefreshCw, Square } from 'lucide-react'
import { RELEASE_UPDATE_STEPS, UPDATE_STEPS, type UpdateCheckResult, type UpdateStatus } from '@shared/types'
import { api, call } from '../api'
import type { Notify } from './Toasts'

/**
 * Settings → Updates. The downloadable version gets the newest installer from GitHub Releases;
 * a copy built on your own PC downloads the newest code, builds it and installs it.
 */
export function UpdatesPanel({ notify }: { notify: Notify }) {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [check, setCheck] = useState<UpdateCheckResult | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  // The running (or last) update.
  const [step, setStep] = useState<number | null>(null)
  const [running, setRunning] = useState(false)
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string } | null>(null)
  const [log, setLog] = useState<string[]>([])
  const [showLog, setShowLog] = useState(false)
  const logRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    void call(api.updateStatus()).then((s) => {
      setStatus(s)
      setRunning(s.busy)
    })
    return api.onUpdateEvent((event) => {
      if (event.type === 'step') setStep(event.step)
      else if (event.type === 'log') setLog((lines) => [...lines.slice(-400), event.line])
      else if (event.type === 'done') {
        if (!event.restarting) setRunning(false)
        setCheck(null) // the list of changes is out of date now
        setOutcome({ ok: true, message: event.message })
      } else {
        setRunning(false)
        setOutcome({ ok: false, message: event.message })
      }
    })
  }, [])

  useEffect(() => {
    if (showLog && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight
  }, [log, showLog])

  if (!status) return null

  const runCheck = async () => {
    setChecking(true)
    setCheckError(null)
    try {
      setCheck(await call(api.checkForUpdates()))
    } catch (error) {
      setCheck(null)
      setCheckError((error as Error).message)
    } finally {
      setChecking(false)
    }
  }

  const pickFolder = async () => {
    try {
      const updated = await call(api.pickUpdateFolder())
      if (updated) {
        setStatus(updated)
        setCheck(null)
        setCheckError(null)
      }
    } catch (error) {
      notify((error as Error).message, 'error')
    }
  }

  const startUpdate = async () => {
    setLog([])
    setOutcome(null)
    setStep(null)
    setRunning(true)
    try {
      await call(api.runUpdate())
    } catch (error) {
      setRunning(false)
      setOutcome({ ok: false, message: (error as Error).message })
    }
  }

  const release = status.channel === 'release'
  const steps: readonly string[] = release ? RELEASE_UPDATE_STEPS : UPDATE_STEPS
  const built = status.builtCommit ? status.builtCommit.slice(0, 7) + (status.builtModified ? ' (with hand-made changes)' : '') : 'unknown'
  const builtDate = status.builtAt ? new Date(status.builtAt).toLocaleString() : ''
  const hasChanges = check !== null && !check.upToDate

  return (
    <section className="panel updates-panel">
      <h2 className="panel-title">Updates</h2>
      <p className="muted small">
        {release
          ? 'Downloads the newest Worldkeeper from its GitHub Releases page and installs it, then reopens the app.'
          : 'Gets the newest Worldkeeper from GitHub, builds it on this computer and installs it, then reopens the app.'}{' '}
        Your universes are kept in a separate folder that updates never touch.
      </p>
      <dl className="details">
        <dt>This version</dt>
        <dd>
          <span className="mono">{release ? status.version : built}</span>
          {builtDate && <span className="muted"> · built {builtDate}</span>}
        </dd>
        {!release && (
          <>
            <dt>Code folder</dt>
            <dd className="row updates-folder">
              <span className="mono">{status.sourceFolder || 'Not picked yet'}</span>
              <button className="button small" onClick={() => void pickFolder()} disabled={running}>
                <FolderOpen size={14} /> Change folder
              </button>
            </dd>
          </>
        )}
      </dl>

      <div className="row">
        <button className="button" onClick={() => void runCheck()} disabled={checking || running}>
          <RefreshCw size={15} className={checking ? 'spin' : undefined} /> {checking ? 'Checking…' : 'Check for updates'}
        </button>
        {hasChanges && !running && (
          <button className="button primary" onClick={() => void startUpdate()}>
            <Download size={15} /> Update now
          </button>
        )}
        {check?.upToDate && (
          <span className="ok-text">
            You have the newest version ({release ? check.latestCommit : `GitHub's newest is ${check.latestCommit.slice(0, 7)}`}).
          </span>
        )}
      </div>
      {checkError && <p className="danger-text updates-message">{checkError}</p>}

      {hasChanges && check.changes.length === 0 && check.modifiedBuild && (
        <p className="muted small">
          No new changes on GitHub, but this copy was built from code that was changed by hand. Update now rebuilds it
          from GitHub's code (your hand-made changes are kept in a git stash).
        </p>
      )}
      {hasChanges && check.changes.length > 0 && (
        <div className="updates-changes">
          <span className="field-label">
            {release
              ? `What's new in ${check.latestCommit}`
              : check.unknownBase
              ? 'Latest changes (this copy was built from code GitHub doesn\'t know, so this list may not be complete)'
              : `What's new (${check.changes.length} ${check.changes.length === 1 ? 'change' : 'changes'})`}
          </span>
          <ul>
            {check.changes.slice(0, 15).map((change) => (
              <li key={change.hash}>
                <span>{change.title}</span>
                {change.date && <span className="muted small"> {new Date(change.date).toLocaleDateString()}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {(running || step !== null || outcome) && (
        <div className="updates-progress">
          <ol>
            {steps.map((label, index) => {
              const done = step !== null && (index < step || (index === step && outcome?.ok === true))
              const active = running && step === index && !done
              const failed = outcome?.ok === false && step === index
              return (
                <li key={label} className={done ? 'done' : active ? 'active' : failed ? 'failed' : ''}>
                  {done ? (
                    <Check size={15} />
                  ) : active ? (
                    <LoaderCircle size={15} className="spin" />
                  ) : failed ? (
                    <CircleAlert size={15} />
                  ) : (
                    <span className="updates-dot" />
                  )}
                  {label}
                </li>
              )
            })}
          </ol>
          {running && !release && step === 2 && <p className="hint">Building takes a few minutes. You can keep using Worldkeeper meanwhile.</p>}
          {outcome && (
            <p className={`updates-message ${outcome.ok ? 'ok-text' : 'danger-text'}`}>{outcome.message}</p>
          )}
          <div className="row">
            {running && !outcome?.ok && (
              <button className="button" onClick={() => void call(api.cancelUpdate())}>
                <Square size={13} /> Stop
              </button>
            )}
            {log.length > 0 && (
              <button className="button small" onClick={() => setShowLog((v) => !v)}>
                {showLog ? 'Hide details' : 'Show details'}
              </button>
            )}
          </div>
          {showLog && (
            <pre className="updates-log" ref={logRef}>
              {log.join('\n')}
            </pre>
          )}
        </div>
      )}
      {!status.installed && !release && (
        <p className="hint">
          You're running Worldkeeper with npm run dev, so Update now downloads and builds but doesn't install.
        </p>
      )}
    </section>
  )
}
