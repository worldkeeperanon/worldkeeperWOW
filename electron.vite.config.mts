import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Facts about this build, baked into the app so the update button can tell which
// version is installed and which folder it was built from (see src/main/updates).
function gitCommit(): string {
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return '' // not a git folder: the update button will say it can't tell
  }
}
// True when the code was changed by hand since that commit (files copied in, edits), so the
// commit alone doesn't say what was built. The update button then still offers an update.
// package-lock.json is left out: npm install rewrites it on its own.
function gitModified(): boolean {
  try {
    const out = execSync('git status --porcelain --untracked-files=no', { stdio: ['ignore', 'pipe', 'ignore'] }).toString()
    return out.split('\n').some((line) => line.trim() && !line.trim().endsWith('package-lock.json'))
  } catch {
    return false
  }
}
function packageVersion(): string {
  try {
    return (JSON.parse(readFileSync('package.json', 'utf8')) as { version?: string }).version ?? ''
  } catch {
    return ''
  }
}
const buildInfo = {
  __BUILD_COMMIT__: JSON.stringify(gitCommit()),
  __BUILD_MODIFIED__: JSON.stringify(gitModified()),
  __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  __BUILD_SOURCE__: JSON.stringify(process.cwd()),
  // The downloadable version (built by .github/workflows/release.yml with WK_RELEASE=1)
  // updates from GitHub Releases instead of building from a code folder.
  __BUILD_CHANNEL__: JSON.stringify(process.env.WK_RELEASE === '1' ? 'release' : 'source'),
  __BUILD_VERSION__: JSON.stringify(packageVersion())
}

// electron-vite builds three separate bundles, one for each part of an Electron app:
//   main     -> the Node.js "back end" (files, databases, windows)
//   preload  -> a tiny bridge that safely exposes chosen functions to the UI
//   renderer -> the React user interface (runs like a web page)
export default defineConfig({
  main: {
    define: buildInfo,
    resolve: {
      alias: { '@shared': resolve('src/shared') }
    }
  },
  preload: {
    resolve: {
      alias: { '@shared': resolve('src/shared') }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react()]
  }
})
