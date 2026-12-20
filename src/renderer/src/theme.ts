import { THEME_NAMES, type ThemeName } from '@shared/types'

/** What the Settings page shows for each theme. */
export const THEMES: { id: ThemeName; name: string; description: string }[] = [
  { id: 'midnight', name: 'Midnight', description: 'The original calm dark look.' },
  { id: 'cursed', name: 'Cursed Energy', description: 'Ink black and aged parchment, red brush-stroke name tags and seal stamps.' },
  { id: 'cursed-dark', name: 'Cursed Energy Dark', description: 'The same brush tags, seals and torn edges, on charred ink paper with light text.' },
  { id: 'neon', name: 'Neon Grid', description: 'Cyberpunk: neon cyan, gold and warning red, texts in angled bubbles.' },
  { id: 'sakura', name: 'Sakura Academy', description: 'A soft pastel school story: blossom pink and sky blue, rounded letters, notebook paper and falling petals.' },
  { id: 'circus', name: 'Pastel Circus', description: 'A candy-coloured big top: tent stripes, harlequin diamonds, star-badged ribbon name tags and framed portraits.' }
]

const STORAGE_KEY = 'worldkeeper.theme'

/**
 * Switches the whole app to a theme. The stylesheet (styles/themes.css) reacts to the
 * data-theme attribute on <html>. We also keep a copy in localStorage so the next start-up
 * can show the right colours before settings.json has been read.
 */
export function applyTheme(theme: ThemeName): void {
  // "Cursed Energy Dark" reuses every Cursed Energy rule (data-theme="cursed") and adds
  // data-shade="dark" on top, which styles/cursed-dark.css uses to swap the parchment for dark paper.
  const root = document.documentElement
  if (theme === 'cursed-dark') {
    root.dataset.theme = 'cursed'
    root.dataset.shade = 'dark'
  } else {
    root.dataset.theme = theme
    delete root.dataset.shade
  }
  try {
    localStorage.setItem(STORAGE_KEY, theme)
  } catch {
    // Not important if this fails; settings.json is the real record.
  }
}

export function rememberedTheme(): ThemeName {
  try {
    const saved = localStorage.getItem(STORAGE_KEY) as ThemeName | null
    if (saved && THEME_NAMES.includes(saved)) return saved
  } catch {
    // fall through
  }
  return 'midnight'
}
