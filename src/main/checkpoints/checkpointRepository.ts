import { randomUUID } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { DatabaseSync } from 'node:sqlite'
import type {
  ChatCheckpointsView,
  CheckpointCounts,
  CheckpointKind,
  CheckpointView,
  RewindChange,
  RewindPreview,
  RewindResult,
  RouteView
} from '@shared/types'
import { transaction } from '../chat/chatRepository'
import { BondRepository, type BondRow } from '../bonds/bondRepository'
import { clampScore } from '@shared/bonds'
import { ClockRepository } from '../world/clockRepository'
import { formatClock, parseTimeOfDay, type TimeOfDay } from '@shared/calendar'

/**
 * Story checkpoints and routes (see migration 17).
 *
 * A checkpoint is a saved copy of the world at one moment of a chat. Going back to it
 * ("rewind") puts the chat back on that message AND puts the world back the way it was:
 *
 *  * Memories that did not exist yet are moved to Removed (archived_at), not deleted.
 *  * Memories that were changed get their old wording back, in place, with a
 *    before/after copy in record_history (the same as an edit in the world editor).
 *  * World facts and bonds are never rewritten: a NEW row with the old values is
 *    added on top, so their history shows the rewind as one more step.
 *  * An automatic "Before rewinding" checkpoint is always saved first, so a rewind
 *    can itself be undone by going to that checkpoint.
 *
 * Things a rewind deliberately leaves alone: your personas (they are yours, not the
 * story's), the chat's old character card, pictures (portraits, backgrounds and the
 * CG gallery are keepsakes), the narrator settings, and Memory review suggestions.
 *
 * A route is a "what if" path through one chat. Leaving a route saves where you were
 * as a checkpoint on it ("route-tip"); switching back restores that checkpoint.
 */
export class CheckpointRepository {
  private readonly bonds: BondRepository

  constructor(private readonly getDb: () => DatabaseSync) {
    this.bonds = new BondRepository(getDb)
  }

  // ------------------------------------------------------------- reading

  /** Everything the chat's Checkpoints window shows. */
  forChat(conversationId: string, showHidden = false): ChatCheckpointsView {
    const db = this.getDb()
    const conv = this.conversation(conversationId)
    const routes = db
      .prepare('SELECT * FROM story_routes WHERE conversation_id = ? AND archived_at IS NULL ORDER BY created_at, rowid')
      .all(conversationId) as unknown as RouteRow[]
    const rows = db
      .prepare(
        `SELECT id, conversation_id, route_id, message_id, message_path, label, kind, counts, created_at, hidden_at
           FROM checkpoints WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC`
      )
      .all(conversationId) as unknown as CheckpointRow[]
    const hiddenCount = rows.filter((r) => r.hidden_at).length
    const views = rows.filter((r) => showHidden || !r.hidden_at).map((r) => this.view(r, conv.user_name))
    const routeViews: RouteView[] = routes.map((r) => ({
      id: r.id,
      name: r.name,
      current: r.id === conv.route_id,
      createdAt: r.created_at,
      startedFrom: r.started_from_checkpoint_id
        ? ((db.prepare('SELECT label FROM checkpoints WHERE id = ?').get(r.started_from_checkpoint_id) as { label: string } | undefined)
            ?.label ?? null)
        : null,
      checkpoints: views.filter((v) => v.routeId === r.id)
    }))
    // The route you are on comes first.
    routeViews.sort((a, b) => Number(b.current) - Number(a.current))
    const loose = views.filter((v) => !v.routeId || !routes.some((r) => r.id === v.routeId))
    if (loose.length) routeViews.push({ id: '', name: 'Other checkpoints', current: false, createdAt: '', startedFrom: null, checkpoints: loose })
    return { conversationId, routes: routeViews, hiddenCount }
  }

  /** What going back to a checkpoint would change, without changing anything. */
  preview(checkpointId: string): RewindPreview {
    const cp = this.checkpoint(checkpointId)
    const snapshot = this.unpack(cp)
    const plan = this.plan(cp.conversation_id, snapshot, cp.label)
    return {
      checkpointId,
      label: cp.label,
      changes: plan.ops.map((o) => o.change),
      chatGoesTo: this.excerptOf(cp.conversation_id, this.leafFor(cp.conversation_id, snapshot.chat.path)),
      missing: plan.missing
    }
  }

  /** What switching to a route would change (its newest checkpoint is where you left it). */
  previewRoute(routeId: string): RewindPreview {
    return this.preview(this.newestOf(routeId).id)
  }

  // ------------------------------------------------------------- saving

  /** Saves the world as it is right now, at the message the chat is showing. */
  save(conversationId: string, label: string, kind: CheckpointKind = 'manual'): string {
    const db = this.getDb()
    return transaction(db, () => {
      const routeId = this.ensureRoute(conversationId)
      const clean = label.trim().slice(0, 120) || defaultLabel(kind)
      return this.insert(conversationId, routeId, clean, kind)
    })
  }

  /** The automatic checkpoint every new chat gets, so you can always go back to the very start. */
  saveStart(conversationId: string): string {
    return this.save(conversationId, 'Story start', 'start')
  }

  /** Remove (hide) or restore a checkpoint in the list. Nothing is deleted. */
  setHidden(checkpointId: string, hidden: boolean): void {
    this.checkpoint(checkpointId)
    this.getDb()
      .prepare(`UPDATE checkpoints SET hidden_at = ${hidden ? NOW : 'NULL'} WHERE id = ?`)
      .run(checkpointId)
  }

  renameRoute(routeId: string, name: string): void {
    const clean = name.trim().slice(0, 80)
    if (!clean) throw new Error('A route needs a name.')
    const result = this.getDb().prepare('UPDATE story_routes SET name = ? WHERE id = ?').run(clean, routeId)
    if (Number(result.changes) === 0) throw new Error('That route no longer exists.')
  }

  // ------------------------------------------------------------- going back

  /**
   * Rewind: the route you are on goes back to this checkpoint. Where you were is
   * saved first ("Before rewinding"), so this can be undone.
   */
  rewind(checkpointId: string): RewindResult {
    const db = this.getDb()
    const cp = this.checkpoint(checkpointId)
    return transaction(db, () => {
      this.ensureRoute(cp.conversation_id)
      const undo = this.insertUnlessSame(cp.conversation_id, `Before rewinding to "${cp.label}"`, 'before-rewind')
      const changed = this.restore(cp)
      return { changed, undoCheckpointId: undo }
    })
  }

  /**
   * Starts a new "what if" route from a checkpoint. The route you were on keeps
   * where you left it, so you can switch back to it at any time.
   */
  startRoute(checkpointId: string, name: string): RewindResult {
    const db = this.getDb()
    const cp = this.checkpoint(checkpointId)
    const clean = name.trim().slice(0, 80)
    if (!clean) throw new Error('Give the new route a name.')
    return transaction(db, () => {
      const fromRoute = this.ensureRoute(cp.conversation_id)
      const undo = this.insertUnlessSame(cp.conversation_id, `Where you left "${this.routeName(fromRoute)}"`, 'route-tip')
      const routeId = randomUUID()
      db.prepare('INSERT INTO story_routes (id, conversation_id, name, started_from_checkpoint_id) VALUES (?, ?, ?, ?)').run(
        routeId,
        cp.conversation_id,
        clean,
        cp.id
      )
      db.prepare('UPDATE conversations SET route_id = ? WHERE id = ?').run(routeId, cp.conversation_id)
      const changed = this.restore(cp)
      return { changed, undoCheckpointId: undo }
    })
  }

  /** Switches to another route: where you are is saved, and the other route comes back as you left it. */
  switchRoute(routeId: string): RewindResult {
    const db = this.getDb()
    const route = db.prepare('SELECT * FROM story_routes WHERE id = ? AND archived_at IS NULL').get(routeId) as
      | RouteRow
      | undefined
    if (!route) throw new Error('That route no longer exists.')
    const target = this.newestOf(routeId)
    return transaction(db, () => {
      const fromRoute = this.ensureRoute(route.conversation_id)
      if (fromRoute === routeId) throw new Error('You are already on that route.')
      const undo = this.insertUnlessSame(route.conversation_id, `Where you left "${this.routeName(fromRoute)}"`, 'route-tip')
      db.prepare('UPDATE conversations SET route_id = ? WHERE id = ?').run(routeId, route.conversation_id)
      const changed = this.restore(target)
      return { changed, undoCheckpointId: undo }
    })
  }

  // ------------------------------------------------------------- internals

  /** Puts the world and the chat back to a checkpoint. Must run inside a transaction. */
  private restore(cp: CheckpointRow): number {
    const db = this.getDb()
    const snapshot = this.unpack(cp)
    const plan = this.plan(cp.conversation_id, snapshot, cp.label)
    // Each change is tried on its own: if one points at something deleted forever since
    // (a place, a character), that one is skipped and the rest still go back.
    let skipped = 0
    for (const op of plan.ops) {
      db.exec('SAVEPOINT checkpoint_op;')
      try {
        op.apply()
        db.exec('RELEASE checkpoint_op;')
      } catch {
        db.exec('ROLLBACK TO checkpoint_op;')
        db.exec('RELEASE checkpoint_op;')
        skipped++
      }
    }
    const leaf = this.leafFor(cp.conversation_id, snapshot.chat.path)
    const cg = snapshot.chat.shownCgId
      ? (db.prepare('SELECT id FROM cgs WHERE id = ? AND deleted_at IS NULL').get(snapshot.chat.shownCgId) as { id: string } | undefined)?.id ??
        null
      : null
    db.prepare(`UPDATE conversations SET active_leaf_id = ?, shown_cg_id = ?, updated_at = ${NOW} WHERE id = ?`).run(
      leaf,
      cg,
      cp.conversation_id
    )
    return plan.ops.length - skipped
  }

  /** Works out every change needed to get from the world now to the snapshot. */
  private plan(conversationId: string, snap: Snapshot, label: string): { ops: Op[]; missing: number } {
    const db = this.getDb()
    const ops: Op[] = []
    let missing = 0
    const names = this.names()

    // 1. Memories that are changed in place (with record_history).
    for (const t of MUTABLE) {
      const nowRows = db.prepare(`SELECT * FROM ${t.table} WHERE ${t.where}`).all() as Row[]
      const then = new Map((snap.tables[t.table] ?? []).map((r) => [String(r.id), r]))
      const nowIds = new Set<string>()
      for (const row of nowRows) {
        const id = String(row.id)
        nowIds.add(id)
        const old = then.get(id)
        if (!old) {
          if (row.archived_at) continue
          ops.push({
            change: { kind: t.kind, name: t.name(row, names), action: 'remove' },
            apply: () => this.setColumns(t.table, row, { archived_at: nowIso() }, 'archive')
          })
          continue
        }
        const cols = Object.keys(row).filter((c) => !FIXED_COLUMNS.has(c) && c in old)
        const differs = cols.some((c) => c !== 'updated_at' && !same(row[c], old[c]))
        if (!differs) continue
        const values: Row = {}
        for (const c of cols) values[c] = old[c]
        const action: RewindChange['action'] =
          row.archived_at && !old.archived_at ? 'restore' : !row.archived_at && old.archived_at ? 'remove' : 'revert'
        ops.push({
          change: { kind: t.kind, name: t.name(old, names), action },
          apply: () =>
            this.setColumns(t.table, row, values, action === 'restore' ? 'restore' : action === 'remove' ? 'archive' : 'update')
        })
      }
      for (const id of then.keys()) if (!nowIds.has(id)) missing++
    }

    // 2. World facts: one current value per subject + key. A new row is added on top.
    const factKey = (r: Row) => `${r.subject_type}|${r.subject_id ?? ''}|${String(r.key).toLowerCase()}`
    const factsNow = new Map(
      (db.prepare('SELECT * FROM world_state WHERE superseded_by_id IS NULL').all() as Row[]).map((r) => [factKey(r), r])
    )
    const factsThen = new Map(snap.worldState.map((r) => [factKey(r), r]))
    const factName = (r: Row) => `${r.subject_type === 'world' ? 'World' : names.get(String(r.subject_id)) || 'Someone'}: ${r.key}`
    for (const [key, cur] of factsNow) {
      if (factsThen.has(key) || cur.archived_at) continue
      ops.push({
        change: { kind: 'World fact', name: factName(cur), action: 'remove' },
        apply: () => this.setColumns('world_state', cur, { archived_at: nowIso() }, 'archive')
      })
    }
    const factExists = db.prepare('SELECT 1 FROM world_state WHERE id = ?')
    const subjectExists = (r: Row) =>
      r.subject_type === 'world' ||
      ['characters', 'locations', 'factions'].some((t) => db.prepare(`SELECT 1 FROM ${t} WHERE id = ?`).get(String(r.subject_id)))
    for (const [key, old] of factsThen) {
      const cur = factsNow.get(key)
      // Deleted forever since (the fact, or what it is about): it stays gone.
      if (!factExists.get(String(old.id)) || !subjectExists(old)) {
        missing++
        continue
      }
      if (cur && same(cur.value, old.value) && Boolean(cur.archived_at) === Boolean(old.archived_at)) continue
      if (cur && same(cur.value, old.value)) {
        const action = old.archived_at ? 'remove' : 'restore'
        ops.push({
          change: { kind: 'World fact', name: factName(old), action },
          apply: () =>
            this.setColumns('world_state', cur, { archived_at: old.archived_at ? nowIso() : null }, action === 'remove' ? 'archive' : 'restore')
        })
        continue
      }
      ops.push({
        change: { kind: 'World fact', name: factName(old), action: cur && !cur.archived_at ? 'revert' : 'restore' },
        apply: () => this.addFactVersion(cur ?? null, old)
      })
    }

    // 3. This chat's bonds: a new step with the old scores is added on top.
    const bondsNow = new Map(
      (
        db.prepare('SELECT * FROM bonds WHERE conversation_id = ? AND superseded_by_id IS NULL').all(conversationId) as unknown as BondRow[]
      ).map((b) => [b.character_id, b])
    )
    const bondsThen = new Map((snap.bonds as unknown as BondRow[]).map((b) => [b.character_id, b]))
    const bondName = (id: string) => names.get(id) || 'Someone'
    for (const [characterId, cur] of bondsNow) {
      if (bondsThen.has(characterId) || cur.archived_at) continue
      ops.push({
        change: { kind: 'Bond', name: bondName(characterId), action: 'remove' },
        apply: () => this.hideBond(cur, true)
      })
    }
    for (const [characterId, old] of bondsThen) {
      const cur = bondsNow.get(characterId)
      if (!db.prepare('SELECT 1 FROM characters WHERE id = ?').get(characterId)) {
        missing++
        continue
      }
      const sameScores =
        cur && cur.trust === old.trust && cur.affection === old.affection && cur.respect === old.respect && cur.feeling === old.feeling
      if (cur && sameScores && Boolean(cur.archived_at) === Boolean(old.archived_at)) continue
      if (cur && sameScores) {
        ops.push({
          change: { kind: 'Bond', name: bondName(characterId), action: old.archived_at ? 'remove' : 'restore' },
          apply: () => this.hideBond(cur, Boolean(old.archived_at))
        })
        continue
      }
      ops.push({
        change: { kind: 'Bond', name: bondName(characterId), action: cur && !cur.archived_at ? 'revert' : 'restore' },
        apply: () => this.addBondVersion(conversationId, cur ?? null, old, label)
      })
    }

    // 4. This chat's clock: a step back to the old date is added on top.
    // (Checkpoints made before the calendar existed have no clock, and leave it alone.)
    if (snap.clock) {
      const clocks = new ClockRepository(this.getDb)
      const nowClock = clocks.now(conversationId)
      const then = snap.clock
      const thenDay = then.started ? then.day : clocks.config().startDay
      const thenTime = (parseTimeOfDay(then.timeOfDay) ?? 'morning') as TimeOfDay
      if (nowClock.started && (nowClock.day !== thenDay || nowClock.timeOfDay !== thenTime)) {
        const c = clocks.config()
        ops.push({
          change: { kind: 'Clock', name: formatClock(c, { day: thenDay, timeOfDay: thenTime }), action: 'revert' },
          apply: () => {
            const step = clocks.addStep(conversationId, {
              day: thenDay,
              timeOfDay: thenTime,
              why: `Rewound to the checkpoint "${label}".`,
              changedBy: 'system'
            })
            this.history('chat_clock', step.id, 'update', step.before, step.after)
          }
        })
      }
    }

    // 5. This chat's rumours: new ones fade, changed ones get their old words and state back.
    if (snap.rumours) {
      const then = new Map(snap.rumours.map((r) => [String(r.id), r]))
      const nowRows = db.prepare('SELECT * FROM rumours WHERE conversation_id = ?').all(conversationId) as Row[]
      for (const row of nowRows) {
        const old = then.get(String(row.id))
        if (!old) {
          if (row.status === 'faded') continue
          ops.push({
            change: { kind: 'Rumour', name: short(row.headline), action: 'remove' },
            apply: () => this.setColumns('rumours', row, { status: 'faded' }, 'archive')
          })
          continue
        }
        const cols = ['kind', 'headline', 'details', 'heard_at', 'truth', 'status'].filter((c) => !same(row[c], old[c]))
        if (!cols.length) continue
        const values: Row = {}
        for (const c of cols) values[c] = old[c]
        const action: RewindChange['action'] =
          row.status === 'faded' && old.status === 'active' ? 'restore' : row.status === 'active' && old.status === 'faded' ? 'remove' : 'revert'
        ops.push({
          change: { kind: 'Rumour', name: short(old.headline), action },
          apply: () => this.setColumns('rumours', row, values, action === 'restore' ? 'restore' : action === 'remove' ? 'archive' : 'update')
        })
      }
      for (const id of then.keys()) if (!nowRows.some((r) => String(r.id) === id)) missing++
    }
    return { ops, missing }
  }

  /** Changes some columns of a memory row and keeps a before/after copy. */
  private setColumns(table: string, row: Row, values: Row, change: 'update' | 'archive' | 'restore'): void {
    const db = this.getDb()
    const cols = Object.keys(values)
    if (!cols.length) return
    const before = JSON.stringify(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(String(row.id)))
    db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(
      ...cols.map((c) => toSql(values[c])),
      String(row.id)
    )
    const after = JSON.stringify(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(String(row.id)))
    this.history(table, String(row.id), change, before, after)
  }

  /** A world fact goes back to an old value: a new row on top, the history stays. */
  private addFactVersion(cur: Row | null, old: Row): void {
    const db = this.getDb()
    const id = randomUUID()
    db.exec('PRAGMA defer_foreign_keys = ON;')
    if (cur) db.prepare('UPDATE world_state SET superseded_by_id = ? WHERE id = ?').run(id, String(cur.id))
    const validFrom =
      old.valid_from_event_id && db.prepare('SELECT 1 FROM events WHERE id = ?').get(String(old.valid_from_event_id))
        ? String(old.valid_from_event_id)
        : null
    db.prepare(
      'INSERT INTO world_state (id, subject_type, subject_id, key, value, valid_from_event_id, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, String(old.subject_type), toSql(old.subject_id), String(old.key), String(old.value), validFrom, toSql(old.archived_at))
    const after = JSON.stringify(db.prepare('SELECT * FROM world_state WHERE id = ?').get(id))
    const before = cur ? JSON.stringify(db.prepare('SELECT * FROM world_state WHERE id = ?').get(String(cur.id))) : null
    this.history('world_state', id, cur ? 'update' : 'create', before, after)
  }

  /** A bond goes back to its old scores: a new step on top, with why = the rewind. */
  private addBondVersion(conversationId: string, cur: BondRow | null, old: BondRow, label: string): void {
    const base = cur && !cur.archived_at ? cur : null
    const step = this.bonds.addStep(conversationId, old.character_id, {
      changes: {
        trust: clampScore(old.trust) - (base?.trust ?? 0),
        affection: clampScore(old.affection) - (base?.affection ?? 0),
        respect: clampScore(old.respect) - (base?.respect ?? 0)
      },
      feeling: old.feeling,
      why: `Rewound to the checkpoint "${label}".`,
      changedBy: 'user'
    })
    if (old.archived_at) this.getDb().prepare(`UPDATE bonds SET archived_at = ${NOW} WHERE id = ?`).run(step.id)
    this.history('bonds', step.id, cur ? 'update' : 'create', step.before, step.after)
  }

  private hideBond(bond: BondRow, hidden: boolean): void {
    this.setColumns('bonds', bond as unknown as Row, { archived_at: hidden ? nowIso() : null }, hidden ? 'archive' : 'restore')
  }

  private history(table: string, id: string, change: string, before: string | null, after: string): void {
    this.getDb()
      .prepare(
        `INSERT INTO record_history (record_table, record_id, change_type, before_json, after_json, changed_by)
         VALUES (?, ?, ?, ?, ?, 'system')`
      )
      .run(table, id, change, before, after)
  }

  /** Takes the snapshot: a copy of every memory table and this chat's place. */
  private take(conversationId: string): Snapshot {
    const db = this.getDb()
    const tables: Record<string, Row[]> = {}
    for (const t of MUTABLE) tables[t.table] = db.prepare(`SELECT * FROM ${t.table} WHERE ${t.where} ORDER BY rowid`).all() as Row[]
    const conv = this.conversation(conversationId)
    return {
      version: 1,
      tables,
      worldState: db.prepare('SELECT * FROM world_state WHERE superseded_by_id IS NULL ORDER BY rowid').all() as Row[],
      bonds: db
        .prepare('SELECT * FROM bonds WHERE conversation_id = ? AND superseded_by_id IS NULL ORDER BY rowid')
        .all(conversationId) as Row[],
      chat: { activeLeafId: conv.active_leaf_id, path: this.pathTo(conv.active_leaf_id), shownCgId: conv.shown_cg_id },
      clock: new ClockRepository(this.getDb).now(conversationId),
      rumours: db.prepare('SELECT * FROM rumours WHERE conversation_id = ? ORDER BY rowid').all(conversationId) as Row[]
    }
  }

  private insert(conversationId: string, routeId: string, label: string, kind: CheckpointKind, snap?: Snapshot): string {
    const snapshot = snap ?? this.take(conversationId)
    const id = randomUUID()
    this.getDb()
      .prepare(
        `INSERT INTO checkpoints (id, conversation_id, route_id, message_id, message_path, label, kind, snapshot, counts)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        conversationId,
        routeId,
        snapshot.chat.activeLeafId,
        JSON.stringify(snapshot.chat.path),
        label,
        kind,
        gzipSync(Buffer.from(JSON.stringify(snapshot), 'utf8')),
        JSON.stringify(countsOf(snapshot))
      )
    return id
  }

  /**
   * Saves an automatic checkpoint on the route you are on, unless its newest
   * checkpoint already holds exactly this world (then that one is the way back).
   */
  private insertUnlessSame(conversationId: string, label: string, kind: CheckpointKind): string {
    const routeId = this.ensureRoute(conversationId)
    const snapshot = this.take(conversationId)
    // Only a checkpoint still in the list counts: one you removed can't be the way back,
    // because the rewind message sends you to the list to find it.
    const newest = this.getDb()
      .prepare('SELECT * FROM checkpoints WHERE route_id = ? AND hidden_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(routeId) as CheckpointRow | undefined
    if (newest) {
      // "The same" means going back to it would change nothing: same message, nothing to put back.
      const saved = this.unpack(newest)
      const sameMessage = this.leafFor(conversationId, saved.chat.path) === snapshot.chat.activeLeafId
      if (sameMessage && this.plan(conversationId, saved, newest.label).ops.length === 0) return newest.id
    }
    return this.insert(conversationId, routeId, label, kind, snapshot)
  }

  /** The route the chat is on, making a "Main route" first if it has none yet. */
  private ensureRoute(conversationId: string): string {
    const db = this.getDb()
    const conv = this.conversation(conversationId)
    if (conv.route_id && db.prepare('SELECT 1 FROM story_routes WHERE id = ? AND archived_at IS NULL').get(conv.route_id))
      return conv.route_id
    const id = randomUUID()
    db.prepare("INSERT INTO story_routes (id, conversation_id, name) VALUES (?, ?, 'Main route')").run(id, conversationId)
    db.prepare('UPDATE conversations SET route_id = ? WHERE id = ?').run(id, conversationId)
    return id
  }

  private routeName(routeId: string): string {
    return (this.getDb().prepare('SELECT name FROM story_routes WHERE id = ?').get(routeId) as { name: string } | undefined)?.name ?? 'route'
  }

  private newestOf(routeId: string): CheckpointRow {
    const row = this.getDb()
      .prepare('SELECT * FROM checkpoints WHERE route_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get(routeId) as CheckpointRow | undefined
    if (!row) throw new Error('That route has no saved place to go back to.')
    return row
  }

  private checkpoint(id: string): CheckpointRow {
    const row = this.getDb().prepare('SELECT * FROM checkpoints WHERE id = ?').get(id) as CheckpointRow | undefined
    if (!row) throw new Error('That checkpoint no longer exists.')
    return row
  }

  private conversation(id: string): ConversationRow {
    const row = this.getDb()
      .prepare('SELECT id, user_name, active_leaf_id, shown_cg_id, route_id FROM conversations WHERE id = ?')
      .get(id) as ConversationRow | undefined
    if (!row) throw new Error('That chat no longer exists.')
    return row
  }

  private unpack(cp: CheckpointRow): Snapshot {
    const bytes = cp.snapshot as unknown as Uint8Array
    return JSON.parse(gunzipSync(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)).toString('utf8')) as Snapshot
  }

  /** The visible branch ending at `leaf`, oldest first. */
  private pathTo(leaf: string | null): string[] {
    const db = this.getDb()
    const path: string[] = []
    const seen = new Set<string>()
    let current = leaf
    while (current && !seen.has(current)) {
      seen.add(current)
      path.push(current)
      current =
        (db.prepare('SELECT parent_message_id FROM messages WHERE id = ?').get(current) as { parent_message_id: string | null } | undefined)
          ?.parent_message_id ?? null
    }
    return path.reverse()
  }

  /** The newest message of a saved branch that still exists (messages can be deleted later). */
  private leafFor(conversationId: string, path: string[]): string | null {
    const stmt = this.getDb().prepare('SELECT 1 FROM messages WHERE id = ? AND conversation_id = ?')
    for (let i = path.length - 1; i >= 0; i--) if (stmt.get(path[i], conversationId)) return path[i]
    return null
  }

  private excerptOf(conversationId: string, messageId: string | null): string {
    if (!messageId) return 'The very beginning (no messages)'
    const row = this.getDb().prepare('SELECT content FROM messages WHERE id = ? AND conversation_id = ?').get(messageId, conversationId) as
      | { content: string }
      | undefined
    return row ? shorten(row.content) : ''
  }

  private view(r: CheckpointRow, userName: string): CheckpointView {
    const db = this.getDb()
    const leaf = this.leafFor(r.conversation_id, parseList(r.message_path))
    const msg = leaf
      ? (db.prepare('SELECT role, content FROM messages WHERE id = ?').get(leaf) as { role: string; content: string } | undefined)
      : undefined
    return {
      id: r.id,
      routeId: r.route_id,
      label: r.label,
      kind: r.kind,
      createdAt: r.created_at,
      messageExcerpt: msg ? shorten(msg.content) : '',
      messageSpeaker: msg ? (msg.role === 'user' ? userName : 'Narrator') : '',
      counts: { ...EMPTY_COUNTS, ...(safeJson(r.counts) as Partial<CheckpointCounts>) },
      hidden: Boolean(r.hidden_at)
    }
  }

  /** Names of characters, places and groups by id, for the change list. */
  private names(): Map<string, string> {
    const out = new Map<string, string>()
    for (const t of ['characters', 'locations', 'factions'])
      for (const r of this.getDb().prepare(`SELECT id, name FROM ${t}`).all() as Array<{ id: string; name: string }>) out.set(r.id, r.name)
    return out
  }
}

// ------------------------------------------------------------------ helpers

const NOW = `(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`

type Row = Record<string, unknown>

interface Op {
  change: RewindChange
  apply: () => void
}

interface Snapshot {
  version: 1
  tables: Record<string, Row[]>
  worldState: Row[]
  bonds: Row[]
  chat: { activeLeafId: string | null; path: string[]; shownCgId: string | null }
  /** The chat's clock (added with the calendar; older checkpoints have none). */
  clock?: { day: number; timeOfDay: string; started: boolean }
  /** This chat's rumours (added with the rumour board; older checkpoints have none). */
  rumours?: Row[]
}

interface CheckpointRow {
  id: string
  conversation_id: string
  route_id: string | null
  message_id: string | null
  message_path: string
  label: string
  kind: CheckpointKind
  snapshot: Uint8Array
  counts: string
  created_at: string
  hidden_at: string | null
}

interface RouteRow {
  id: string
  conversation_id: string
  name: string
  started_from_checkpoint_id: string | null
  created_at: string
}

interface ConversationRow {
  id: string
  user_name: string
  active_leaf_id: string | null
  shown_cg_id: string | null
  route_id: string | null
}

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v))
const short = (v: unknown, n = 60) => {
  const s = text(v).replace(/\s+/g, ' ').trim()
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

/**
 * The memory tables a checkpoint copies, in the order they are put back.
 * Persona copies (yours, not the story's) and the old character-chat cards are left out.
 */
const MUTABLE: Array<{ table: string; kind: string; where: string; name: (r: Row, names: Map<string, string>) => string }> = [
  {
    table: 'characters',
    kind: 'Character',
    where: 'is_persona = 0 AND id NOT IN (SELECT character_id FROM conversations WHERE character_id IS NOT NULL)',
    name: (r) => text(r.name)
  },
  { table: 'locations', kind: 'Place', where: '1', name: (r) => text(r.name) },
  { table: 'factions', kind: 'Group', where: '1', name: (r) => text(r.name) },
  { table: 'lore_entries', kind: 'Lore', where: '1', name: (r) => text(r.title) },
  { table: 'story_threads', kind: 'Story thread', where: '1', name: (r) => text(r.title) },
  { table: 'events', kind: 'Event', where: '1', name: (r) => text(r.title) },
  {
    table: 'relationships',
    kind: 'Relationship',
    where: '1',
    name: (r, n) => `${n.get(text(r.source_id)) || '?'} → ${n.get(text(r.target_id)) || '?'}: ${short(r.relationship_type, 30)}`
  },
  {
    table: 'character_knowledge',
    kind: 'Knowledge',
    where: '1',
    name: (r, n) => `${n.get(text(r.character_id)) || 'Someone'} knows: ${short(r.belief)}`
  }
]

/** Columns a rewind never touches: the row's identity, and the pictures picked for it. */
const FIXED_COLUMNS = new Set(['id', 'created_at', 'portrait_image_id', 'background_id', 'is_persona', 'persona_library_id'])

const EMPTY_COUNTS: CheckpointCounts = { memories: 0, events: 0, openThreads: 0, bonds: 0, messages: 0 }

function countsOf(s: Snapshot): CheckpointCounts {
  const live = (rows: Row[] | undefined) => (rows ?? []).filter((r) => !r.archived_at)
  const events = live(s.tables.events).filter((r) => r.status === 'canon').length
  const memories =
    MUTABLE.filter((t) => t.table !== 'events').reduce((n, t) => n + live(s.tables[t.table]).length, 0) + live(s.worldState).length
  return {
    memories,
    events,
    openThreads: live(s.tables.story_threads).filter((r) => r.status === 'open').length,
    bonds: live(s.bonds).length,
    messages: s.chat.path.length
  }
}

function defaultLabel(kind: CheckpointKind): string {
  if (kind === 'start') return 'Story start'
  return `Checkpoint, ${new Date().toLocaleString()}`
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null)
  return String(a) === String(b)
}

function toSql(v: unknown): string | number | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'number' || typeof v === 'string') return v
  if (typeof v === 'bigint') return Number(v)
  if (typeof v === 'boolean') return v ? 1 : 0
  return JSON.stringify(v)
}

function nowIso(): string {
  return new Date().toISOString()
}

function shorten(content: string): string {
  // Drop "(Narrator)" / "(Name)" speaker lines so the excerpt starts with the story.
  const body = content
    .split('\n')
    .filter((l) => !/^\s*\([^)]{1,60}\)\s*$/.test(l))
    .join(' ')
  return short(body, 140)
}

function parseList(json: string): string[] {
  const v = safeJson(json)
  return Array.isArray(v) ? v.map(String) : []
}

function safeJson(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return {}
  }
}
