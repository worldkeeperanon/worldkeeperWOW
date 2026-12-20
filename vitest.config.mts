import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  // Generous time per test: GitHub's Windows machines are much slower than a PC.
  test: { include: ['tests/**/*.test.ts'], environment: 'node', testTimeout: 30000 }
})
