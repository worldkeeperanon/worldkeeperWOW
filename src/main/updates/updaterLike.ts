import type { UpdateCheckResult, UpdateStatus } from '@shared/types'

/** What Settings → Updates needs from either updater (updater.ts or releaseUpdater.ts). */
export interface UpdaterLike {
  load(): Promise<void>
  status(): UpdateStatus
  setSourceFolder(folder: string): Promise<UpdateStatus>
  check(): Promise<UpdateCheckResult>
  update(): Promise<void>
  cancel(): void
}
