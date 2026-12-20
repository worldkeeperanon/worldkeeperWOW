import { useState } from 'react'
import { BookOpenText, FileText, FileType, TabletSmartphone } from 'lucide-react'
import type { StoryExportOptions, StoryFormat } from '@shared/types'
import { chapterWord, type Chapter } from '@shared/chapters'
import { Modal } from './Modal'

interface Props {
  title: string
  /** The chapters of the story on screen (one unfinished chapter when there are no breaks). */
  chapters: Chapter[]
  /** Open with one chapter picked (from the chapter list's export button). */
  initialChapter?: number | null
  /** True when the story has no chapter breaks but has named bookmarks (they become chapters, like before). */
  bookmarkChapters: boolean
  onClose: () => void
  onExport: (options: StoryExportOptions) => Promise<void>
}

const FORMATS: Array<{ id: StoryFormat; icon: typeof FileText; name: string; text: string }> = [
  { id: 'pdf', icon: FileType, name: 'PDF', text: 'Book-sized pages with page numbers, ready to read or print. Each chapter starts on a new page.' },
  { id: 'epub', icon: TabletSmartphone, name: 'Ebook (EPUB)', text: 'For ebook apps and readers: Calibre, Apple Books, Google Play Books, Kobo, or Send to Kindle.' },
  { id: 'html', icon: BookOpenText, name: 'Story book web page', text: 'One page that reads like a book. Opens in your browser.' },
  { id: 'text', icon: FileText, name: 'Plain text', text: 'Just the words, with (Name) labels, like the chat.' }
]

/** Save a chat as a PDF, an ebook, a story book web page or plain text. */
export function ExportStoryDialog({ title, chapters, initialChapter, bookmarkChapters, onClose, onExport }: Props) {
  const [format, setFormat] = useState<StoryFormat>('pdf')
  const [pictures, setPictures] = useState(true)
  const [summaries, setSummaries] = useState(false)
  const [chapter, setChapter] = useState<number | null>(initialChapter ?? null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const realChapters = chapters.length > 1 || chapters.some((c) => c.ended)
  const go = async () => {
    setBusy(true)
    setError(null)
    try {
      await onExport({ format, pictures, summaries, chapter: realChapters ? chapter : null })
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Export the story"
      onClose={onClose}
      wide
      footer={
        <>
          <button className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" onClick={() => void go()} disabled={busy}>
            {busy ? (format === 'pdf' ? 'Making the PDF…' : 'Saving…') : 'Choose where to save…'}
          </button>
        </>
      }
    >
      <p className="muted small">
        Saves <strong>{title}</strong> as it is on screen (the versions you picked), split into{' '}
        {realChapters ? 'your chapters' : bookmarkChapters ? 'chapters at your named bookmarks' : 'chapters once you end some (Chapters panel)'}. Nothing in the app changes.
      </p>
      <div className="export-options export-grid" role="radiogroup">
        {FORMATS.map((f) => (
          <button
            key={f.id}
            type="button"
            role="radio"
            aria-checked={format === f.id}
            className={`export-option${format === f.id ? ' active' : ''}`}
            onClick={() => setFormat(f.id)}
          >
            <f.icon size={22} />
            <span>
              <strong>{f.name}</strong>
              <span className="small muted">{f.text}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="export-settings">
        {realChapters && (
          <label className="field">
            <span className="field-label">What to export</span>
            <select className="input" value={chapter ?? ''} onChange={(e) => setChapter(e.target.value ? Number(e.target.value) : null)}>
              <option value="">The whole story ({chapters.length} chapters)</option>
              {chapters.map((c) => (
                <option key={c.number} value={c.number}>
                  Only {chapterWord(c.number)}
                  {c.title ? `: ${c.title}` : c.ended ? '' : ' (in progress)'}
                </option>
              ))}
            </select>
          </label>
        )}
        {format !== 'text' && (
          <label className="checkbox">
            <input type="checkbox" checked={pictures} onChange={(e) => setPictures(e.target.checked)} />
            Include portraits, the cast and CGs (makes a bigger file)
          </label>
        )}
        {realChapters && chapter === null && (
          <label className="checkbox">
            <input type="checkbox" checked={summaries} onChange={(e) => setSummaries(e.target.checked)} />
            Show each chapter's summary in the contents
          </label>
        )}
      </div>
      {error && <p className="form-error">{error}</p>}
    </Modal>
  )
}
