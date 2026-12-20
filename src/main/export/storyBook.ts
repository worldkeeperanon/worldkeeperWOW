import { isNarratorLabel, parseNarration } from '@shared/narration'
import { matchCharacter } from '@shared/characterMatch'
import { chapterWord } from '@shared/chapters'

/**
 * Story book export: turns a chat into something that reads like a book.
 *
 *  * HTML: one self-contained web page (pictures are put inside the file, so it works
 *    anywhere, even offline). The PDF is this same page, printed by the app.
 *  * EPUB: an ebook (see epub.ts), built from the same chapter pages.
 *  * Plain text.
 *
 * Chapters come from your chapter breaks (or, for older chats without any, from your
 * named bookmarks), and CGs appear right after the moment they were made for.
 *
 * Everything from the chat is escaped, so text from the AI can never become markup.
 * The markup is also valid XHTML (`<br />`, `<img … />`), which ebooks need.
 */

/** A picture to put in the book. Each format decides how to point at it. */
export interface BookImage {
  /** A short id, unique in this book (used for ebook file names). */
  id: string
  mime: string
  bytes: Uint8Array
}

export interface BookCharacter {
  name: string
  aliases: string[]
  portrait: BookImage | null
}

export interface BookChapter {
  number: number
  title: string
  summary: string
  /** The first message of the chapter. */
  firstMessageId: string
}

export interface BookInput {
  universeName: string
  title: string
  /** Under the title, for example "Chapter 3: The rooftop" when only one chapter is exported. */
  subtitle?: string
  userName: string
  messages: Array<{ id: string; role: 'user' | 'assistant' | 'system'; content: string; speakerName: string | null }>
  characters: BookCharacter[]
  /** In story order. Messages before the first one are a prologue without a heading. */
  chapters: BookChapter[]
  /** CGs by the message they were made for. */
  cgs: Map<string, Array<{ image: BookImage | null; description: string }>>
  /** Put each chapter's summary under its title in the contents. */
  summaries?: boolean
  exportedAt: Date
}

/** How a format points at a picture: a data: URL (HTML/PDF) or a file in the ebook. */
export type ImageSrc = (image: BookImage) => string

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export function dataUrlOf(image: BookImage): string {
  return `data:${image.mime};base64,${Buffer.from(image.bytes).toString('base64')}`
}

export { chapterWord }

/** *actions* in italics and "speech" highlighted, like in the chat. Escapes first. */
function inline(text: string): string {
  return escapeHtml(text)
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/(&quot;[^\n]+?&quot;|“[^”\n]+”)/g, '<span class="speech">$1</span>')
}

function hue(name: string): number {
  let h = 0
  for (const c of name.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) % 360
  return h
}

function speakerBlock(name: string, lines: string, character: BookCharacter | null, src: ImageSrc | null, extraClass = ''): string {
  const face =
    character?.portrait && src
      ? `<img class="face" src="${src(character.portrait)}" alt="" />`
      : `<span class="face mono" style="--h:${hue(name)}">${escapeHtml(name.slice(0, 1).toUpperCase())}</span>`
  return `<div class="speaker ${extraClass}" style="--h:${hue(name)}">${face}<div class="said"><div class="name">${escapeHtml(name)}</div>${lines}</div></div>`
}

function lineHtml(l: { kind: 'text' | 'action'; text: string }): string {
  return l.kind === 'action' ? `<p class="action">${inline(l.text)}</p>` : `<p>${inline(l.text)}</p>`
}

function messageHtml(m: BookInput['messages'][number], input: BookInput, src: ImageSrc | null): string {
  if (m.role === 'user') {
    const who = m.speakerName || input.userName
    const lines = m.content
      .split(/\n{2,}/)
      .filter((p) => p.trim())
      .map((p) => `<p>${inline(p.trim()).replace(/\n/g, '<br />')}</p>`)
      .join('')
    return speakerBlock(who, lines, matchCharacter(who, input.characters), src, 'you')
  }
  const out: string[] = []
  for (const block of parseNarration(m.content)) {
    const lines = block.lines.filter((l) => l.text.trim())
    if (!lines.length) continue
    const body = lines.map(lineHtml).join('')
    if (!block.speaker || isNarratorLabel(block.speaker)) out.push(body)
    else out.push(speakerBlock(block.speaker, body, matchCharacter(block.speaker, input.characters), src))
  }
  return out.join('\n')
}

/** The story split at chapter starts: a heading-less prologue (maybe empty), then each chapter. */
export function bookSections(input: BookInput): Array<{ chapter: BookChapter | null; messages: BookInput['messages'] }> {
  const starts = new Map(input.chapters.map((c) => [c.firstMessageId, c]))
  const sections: Array<{ chapter: BookChapter | null; messages: BookInput['messages'] }> = [{ chapter: null, messages: [] }]
  for (const m of input.messages) {
    const c = starts.get(m.id)
    if (c) sections.push({ chapter: c, messages: [] })
    sections.at(-1)!.messages.push(m)
  }
  return sections.filter((s) => s.chapter || s.messages.length)
}

export function chapterHeading(c: BookChapter): string {
  return `<h2 class="chapter" id="chapter-${c.number}"><span>${chapterWord(c.number)}</span>${c.title.trim() ? escapeHtml(c.title.trim()) : ''}</h2>`
}

/** The messages of one section (and the CGs after them) as book markup. */
export function sectionBody(messages: BookInput['messages'], input: BookInput, src: ImageSrc | null): string {
  const body: string[] = []
  for (const m of messages) {
    body.push(`<section class="msg ${m.role}">${messageHtml(m, input, src)}</section>`)
    for (const cg of input.cgs.get(m.id) ?? []) {
      if (!cg.image || !src) continue
      body.push(
        `<figure class="cg"><img src="${src(cg.image)}" alt="" />${cg.description ? `<figcaption>${inline(cg.description)}</figcaption>` : ''}</figure>`
      )
    }
  }
  return body.join('\n')
}

/** The cast on the title page: characters with a portrait who speak in the story first. */
export function bookCast(input: BookInput): BookCharacter[] {
  const speaking = new Set<BookCharacter>()
  for (const m of input.messages) {
    if (m.role === 'user') {
      const c = matchCharacter(m.speakerName || input.userName, input.characters)
      if (c) speaking.add(c)
      continue
    }
    for (const block of parseNarration(m.content)) {
      if (!block.speaker || isNarratorLabel(block.speaker)) continue
      const c = matchCharacter(block.speaker, input.characters)
      if (c) speaking.add(c)
    }
  }
  return [...speaking].filter((c) => c.portrait).slice(0, 12)
}

/** The title page (cover) markup. */
export function coverHtml(input: BookInput, src: ImageSrc | null): string {
  const cast = src ? bookCast(input) : []
  const date = input.exportedAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
  return `<header class="cover">
  <div class="kicker">${escapeHtml(input.universeName)}</div>
  <h1>${escapeHtml(input.title)}</h1>
  ${input.subtitle ? `<div class="subtitle">${escapeHtml(input.subtitle)}</div>` : ''}
  <div class="rule"></div>
  <div class="byline">A story told by the narrator, with ${escapeHtml(input.userName)}</div>
  ${cast.length ? `<div class="cast">${cast.map((c) => `<figure><img src="${src!(c.portrait!)}" alt="" /><figcaption>${escapeHtml(c.name)}</figcaption></figure>`).join('')}</div>` : ''}
  <div class="date">${escapeHtml(date)} · ${input.messages.length} messages${input.chapters.length > 1 ? ` · ${input.chapters.length} chapters` : ''}</div>
</header>`
}

/** The contents list (only when there are two chapters or more). `href` says where each chapter is. */
export function contentsHtml(input: BookInput, href: (c: BookChapter) => string): string {
  if (input.chapters.length < 2) return ''
  const items = input.chapters
    .map(
      (c) =>
        `<li><a href="${href(c)}"><span class="toc-num">${chapterWord(c.number)}</span>${c.title.trim() ? ` <span class="toc-title">${escapeHtml(c.title.trim())}</span>` : ''}</a>${
          input.summaries && c.summary.trim() ? `<p class="toc-summary">${inline(c.summary.trim())}</p>` : ''
        }</li>`
    )
    .join('\n')
  return `<nav class="contents"><h2>Contents</h2><ol>\n${items}\n</ol></nav>`
}

export function buildStoryBookHtml(input: BookInput, src: ImageSrc | null = dataUrlOf): string {
  const body = bookSections(input)
    .map((s) => (s.chapter ? chapterHeading(s.chapter) + '\n' : '') + sectionBody(s.messages, input, src))
    .join('\n')
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(input.title)} · ${escapeHtml(input.universeName)}</title>
<style>${BOOK_CSS}${PAGE_CSS}</style>
</head>
<body>
${coverHtml(input, src)}
${contentsHtml(input, (c) => `#chapter-${c.number}`)}
<main>
${body}
</main>
<footer class="end">· The end, for now ·<br /><small>Made with Worldkeeper</small></footer>
</body>
</html>`
}

/** The same story as plain text: (Name) labels kept, so it reads like the chat. */
export function buildStoryText(input: BookInput): string {
  const lines: string[] = [`${input.title}`]
  if (input.subtitle) lines.push(input.subtitle)
  lines.push(`${input.universeName}`, '='.repeat(Math.max(8, input.title.length)), '')
  if (input.chapters.length > 1) {
    lines.push('Contents', '')
    for (const c of input.chapters) {
      lines.push(`  ${c.number}. ${c.title.trim() || chapterWord(c.number)}`)
      if (input.summaries && c.summary.trim()) lines.push(`     ${c.summary.trim()}`)
    }
    lines.push('')
  }
  for (const s of bookSections(input)) {
    if (s.chapter) lines.push('', `--- ${chapterWord(s.chapter.number)}${s.chapter.title.trim() ? `: ${s.chapter.title.trim()}` : ''} ---`, '')
    for (const m of s.messages) {
      if (m.role === 'user') lines.push(`(${m.speakerName || input.userName})`, m.content.trim(), '')
      else {
        // Expression tags like [angry] are for the app, not for readers.
        lines.push(m.content.replace(/^(\([^)\n]{1,60}\))\s*\[[^\]\n]{1,30}\]\s*$/gm, '$1').trim(), '')
      }
      for (const cg of input.cgs.get(m.id) ?? []) if (cg.description) lines.push(`[Picture: ${cg.description}]`, '')
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

/** The look of the book's text: shared by the web page, the PDF and the ebook. */
export const BOOK_CSS = `
:root { --paper:#f6f0e4; --ink:#2b2622; --muted:#7a6f63; --accent:#8c3b2e; --line:#ddd2bf; }
.cover { text-align: center; padding: 3rem 0 2.5rem; border-bottom: 1px solid var(--line); margin-bottom: 2.5rem; }
.kicker { letter-spacing: .3em; text-transform: uppercase; font-size: .75rem; color: var(--accent); }
h1 { font-size: 2.6rem; line-height: 1.15; margin: .5rem 0 0; font-weight: normal; }
.subtitle { font-size: 1.15rem; font-style: italic; margin-top: .5rem; }
.rule { width: 6rem; height: 2px; margin: 1.2rem auto; background: linear-gradient(90deg, transparent, var(--accent), transparent); }
.byline { font-style: italic; color: var(--muted); }
.cast { display: flex; flex-wrap: wrap; justify-content: center; gap: 1rem; margin: 2rem 0 1rem; }
.cast figure { margin: 0; width: 5.5rem; display: inline-block; }
.cast img { width: 5.5rem; height: 7rem; object-fit: cover; object-position: top; border-radius: 6px; border: 1px solid var(--line); }
.cast figcaption { font-size: .75rem; color: var(--muted); line-height: 1.3; margin-top: .3rem; }
.date { font-size: .8rem; color: var(--muted); margin-top: 1rem; }
.contents { margin: 0 0 3rem; padding-bottom: 2rem; border-bottom: 1px solid var(--line); }
.contents h2 { text-align: center; font-weight: normal; font-size: .8rem; letter-spacing: .3em; text-transform: uppercase; color: var(--accent); }
.contents ol { list-style: none; padding: 0; margin: 0; }
.contents li { margin: 0 0 .8rem; }
.contents a { color: inherit; text-decoration: none; }
.toc-num { font-variant: small-caps; letter-spacing: .05em; color: var(--accent); }
.toc-title { font-size: 1.1rem; }
.toc-summary { margin: .15rem 0 0 1.2rem; font-size: .88rem; color: var(--muted); font-style: italic; line-height: 1.5; }
.chapter { text-align: center; font-weight: normal; font-size: 1.6rem; margin: 3.5rem 0 2rem; }
.chapter span { display: block; font-size: .72rem; letter-spacing: .3em; text-transform: uppercase; color: var(--accent); margin-bottom: .3rem; }
.msg { margin: 0 0 1.2rem; }
.msg p { margin: 0 0 .9rem; }
p.action { font-style: italic; color: var(--muted); }
.speech { color: #5a2c1f; }
.speaker { display: flex; gap: .9rem; margin: 0 0 1rem; }
.face { flex: none; width: 3.2rem; height: 3.2rem; border-radius: 50%; object-fit: cover; object-position: top; border: 2px solid hsl(var(--h) 35% 60%); }
.face.mono { display: grid; place-items: center; background: hsl(var(--h) 35% 85%); color: hsl(var(--h) 40% 30%); font-weight: bold; }
.said { flex: 1; min-width: 0; padding-left: .9rem; border-left: 2px solid hsl(var(--h) 35% 70%); }
.said .name { font-variant: small-caps; letter-spacing: .06em; color: hsl(var(--h) 40% 35%); font-size: .9rem; }
.speaker.you .said { border-left-style: dashed; }
.speaker.you .said p { font-style: italic; }
.cg { margin: 2rem -1.5rem; text-align: center; page-break-inside: avoid; break-inside: avoid; }
.cg img { max-width: 100%; border-radius: 4px; box-shadow: 0 6px 24px rgba(60,40,20,.25); }
.cg figcaption { font-style: italic; color: var(--muted); font-size: .9rem; margin-top: .6rem; }
.end { text-align: center; color: var(--muted); font-style: italic; margin-top: 3rem; padding-top: 2rem; border-top: 1px solid var(--line); }
`

/** Only for the web page and the PDF: the paper page in the middle of the screen. */
const PAGE_CSS = `
* { box-sizing: border-box; }
html { background: #e9e1d2; }
body { margin: 0 auto; max-width: 46rem; padding: 3rem 3.2rem 4rem; background: var(--paper); color: var(--ink);
  font: 18px/1.75 Georgia, 'Iowan Old Style', 'Palatino Linotype', serif; box-shadow: 0 0 60px rgba(60,40,20,.18); min-height: 100vh; }
@media print {
  html { background: none; }
  body { box-shadow: none; max-width: none; padding: 0; font-size: 12pt; min-height: 0; }
  .cover { page-break-after: always; break-after: page; border: none; padding-top: 30%; }
  .contents { page-break-after: always; break-after: page; border: none; }
  .chapter { page-break-before: always; break-before: page; margin-top: 4rem; }
  .speaker, .msg p { break-inside: avoid; }
  .cg { margin: 1.5rem 0; }
  a { color: inherit; text-decoration: none; }
}
@media (max-width: 700px) { body { padding: 1.5rem; font-size: 16px; } .cg { margin: 1.5rem 0; } }
`
