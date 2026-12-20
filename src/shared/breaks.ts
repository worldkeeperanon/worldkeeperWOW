// "Welcome back": how long a chat was quiet (see RecapCard.tsx).

/** How long a chat must have been quiet before "Welcome back" offers a recap. */
export const BREAK_HOURS = 6

/** "2 days", "9 hours": how long ago something was, for the welcome-back strip. */
export function breakLength(since: string, now = Date.now()): string {
  const hours = Math.max(0, (now - new Date(since).getTime()) / 3_600_000)
  if (hours < 24) return `${Math.max(1, Math.round(hours))} hour${Math.round(hours) === 1 ? '' : 's'}`
  const days = Math.round(hours / 24)
  if (days < 14) return `${days} day${days === 1 ? '' : 's'}`
  const weeks = Math.round(days / 7)
  return `${weeks} weeks`
}

