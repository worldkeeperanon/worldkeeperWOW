import { spawn, type ChildProcess } from 'node:child_process'

export interface CommandResult {
  code: number
  output: string
}

/**
 * Runs a program (git or npm) in a folder and reports each line it prints.
 * Kept behind this small interface so tests can swap in fake commands.
 */
export interface CommandRunner {
  run(command: string, args: string[], cwd: string, onLine?: (line: string) => void): Promise<CommandResult>
  /** Stops the program that is running right now, if any. */
  cancel(): void
}

/** The real runner. On Windows it goes through cmd.exe, so npm (really npm.cmd) is found the same way a terminal finds it. */
export class ShellCommandRunner implements CommandRunner {
  private current: ChildProcess | null = null

  run(command: string, args: string[], cwd: string, onLine?: (line: string) => void): Promise<CommandResult> {
    return new Promise((resolve) => {
      const isWindows = process.platform === 'win32'
      const child = spawn(command, args.map((a) => (isWindows && /\s/.test(a) ? `"${a}"` : a)), {
        cwd,
        shell: isWindows,
        windowsHide: true,
        // Plain text without colour codes, and no "press a key" prompts from npm.
        // GIT_TERMINAL_PROMPT=0: git may not wait for a typed password in a window nobody can see. It fails
        // with a clear message instead (Git Credential Manager's own sign-in window still opens).
        env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', npm_config_yes: 'true', GIT_TERMINAL_PROMPT: '0' }
      })
      this.current = child
      let output = ''
      let partial = ''
      const onData = (chunk: Buffer) => {
        const text = partial + chunk.toString()
        const lines = text.split(/\r?\n|\r/)
        partial = lines.pop() ?? ''
        for (const line of lines) {
          output += line + '\n'
          if (line.trim()) onLine?.(line)
        }
      }
      child.stdout?.on('data', onData)
      child.stderr?.on('data', onData)
      child.on('error', (error) => {
        this.current = null
        resolve({ code: -1, output: output + String(error.message) })
      })
      child.on('close', (code) => {
        this.current = null
        if (partial.trim()) {
          output += partial
          onLine?.(partial)
        }
        resolve({ code: code ?? -1, output })
      })
    })
  }

  cancel(): void {
    const child = this.current
    if (!child?.pid) return
    if (process.platform === 'win32') {
      // npm starts more programs of its own; taskkill /T stops the whole family.
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } else {
      child.kill()
    }
  }
}
