// The Ctrl+K "Jump to" box's search (see CommandPalette.tsx).

/** Every word of the search must appear somewhere in the item (in any order). */
export function matches(query: string, text: string): boolean {
  const hay = text.toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w))
}

