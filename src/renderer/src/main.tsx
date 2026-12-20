import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles/global.css'
import './styles/context.css'
import './styles/bonds.css'
import './styles/spotlight.css'
import './styles/checkpoints.css'
import './styles/themes.css'
import './styles/pictures.css'
import './styles/novel.css'
import './styles/cursed-dark.css'
import './styles/light-themes.css'
import './styles/sakura.css'
import './styles/circus.css'
import './styles/search.css'
import './styles/updates.css'
import './styles/backups.css'
import './styles/stories.css'
import { applyTheme, rememberedTheme } from './theme'

// Put the last-used theme on straight away, so the window doesn't flash the default colours while settings load.
applyTheme(rememberedTheme())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
