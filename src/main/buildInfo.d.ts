// Filled in when the app is built (see electron.vite.config.mts).
declare const __BUILD_COMMIT__: string
declare const __BUILD_TIME__: string
declare const __BUILD_SOURCE__: string
declare const __BUILD_MODIFIED__: boolean
/** 'release' for the downloadable version built by GitHub (WK_RELEASE=1), else 'source'. */
declare const __BUILD_CHANNEL__: 'release' | 'source'
declare const __BUILD_VERSION__: string
