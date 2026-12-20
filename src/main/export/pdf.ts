import { BrowserWindow, app } from 'electron'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * Makes a PDF from the story book page: the app opens the page in a hidden window
 * (with scripts and links turned off) and prints it to a PDF file, the same way
 * Chrome's "Save as PDF" does. A5 pages, like a paperback.
 */
export async function printHtmlToPdf(html: string): Promise<Buffer> {
  const temp = join(app.getPath('temp'), `worldkeeper-book-${randomUUID()}.html`)
  await writeFile(temp, html, 'utf8')
  const win = new BrowserWindow({
    show: false,
    width: 800,
    height: 1100,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  try {
    await win.loadFile(temp)
    return await win.webContents.printToPDF({
      pageSize: 'A5',
      printBackground: false,
      margins: { top: 0.6, bottom: 0.6, left: 0.55, right: 0.55 },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="width:100%;text-align:center;font-family:Georgia,serif;font-size:8px;color:#8a7f73"><span class="pageNumber"></span></div>',
      generateDocumentOutline: true
    })
  } finally {
    win.destroy()
    await rm(temp, { force: true }).catch(() => {})
  }
}
