import { randomUUID } from 'node:crypto'
import { makeZip, type ZipEntry } from './zip'
import {
  BOOK_CSS,
  bookSections,
  chapterHeading,
  chapterWord,
  contentsHtml,
  coverHtml,
  escapeHtml,
  sectionBody,
  type BookImage,
  type BookInput
} from './storyBook'

/**
 * The story as an ebook (EPUB 3, with an EPUB 2 table of contents too, so older
 * readers show the chapters). An EPUB is a ZIP of web pages: a title page, one
 * page per chapter, the pictures as files, and a list of all of them (content.opf).
 * It opens in the Windows "Books"-style apps, Calibre, Apple Books, Google Play
 * Books, and can be sent to a Kindle.
 */

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }

function page(title: string, body: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" type="text/css" href="style.css" />
</head>
<body>
${body}
</body>
</html>
`
}

const EPUB_CSS = `${BOOK_CSS}
body { margin: 0 4%; font-family: Georgia, 'Palatino Linotype', serif; line-height: 1.6; color: var(--ink); }
.cover { border: none; padding-top: 15%; }
.cg { margin: 1.5rem 0; }
.cg img { box-shadow: none; }
.face { width: 2.6rem; height: 2.6rem; }
`

export function buildStoryEpub(input: BookInput): Buffer {
  const images = new Map<string, { file: string; image: BookImage }>()
  const src = (image: BookImage): string => {
    let entry = images.get(image.id)
    if (!entry) {
      entry = { file: `images/${image.id}.${EXT[image.mime] ?? 'png'}`, image }
      images.set(image.id, entry)
    }
    return entry.file
  }

  const sections = bookSections(input)
  const fileOf = (i: number) => `part-${String(i + 1).padStart(3, '0')}.xhtml`
  const chapterFile = new Map<number, string>()
  sections.forEach((s, i) => s.chapter && chapterFile.set(s.chapter.number, fileOf(i)))
  const pages: Array<{ file: string; title: string; xhtml: string }> = []
  pages.push({
    file: 'title.xhtml',
    title: input.title,
    xhtml: page(input.title, coverHtml(input, src) + '\n' + contentsHtml(input, (c) => chapterFile.get(c.number) ?? 'title.xhtml'))
  })
  sections.forEach((s, i) => {
    const title = s.chapter ? `${chapterWord(s.chapter.number)}${s.chapter.title.trim() ? `: ${s.chapter.title.trim()}` : ''}` : 'Prologue'
    const end = i === sections.length - 1 ? `\n<p class="end">· The end, for now ·<br /><small>Made with Worldkeeper</small></p>` : ''
    pages.push({
      file: fileOf(i),
      title,
      xhtml: page(title, (s.chapter ? chapterHeading(s.chapter) + '\n' : '') + sectionBody(s.messages, input, src) + end)
    })
  })

  const navItems = pages.map((p) => `<li><a href="${p.file}">${escapeHtml(p.file === 'title.xhtml' ? 'Title page' : p.title)}</a></li>`).join('\n')
  const nav = page(
    'Contents',
    `<nav epub:type="toc" id="toc"><h2>Contents</h2><ol>\n${navItems}\n</ol></nav>`
  )
  const id = `urn:uuid:${randomUUID()}`
  const ncx = `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="${id}" /></head>
<docTitle><text>${escapeHtml(input.title)}</text></docTitle>
<navMap>
${pages.map((p, i) => `<navPoint id="np${i + 1}" playOrder="${i + 1}"><navLabel><text>${escapeHtml(p.file === 'title.xhtml' ? 'Title page' : p.title)}</text></navLabel><content src="${p.file}" /></navPoint>`).join('\n')}
</navMap>
</ncx>
`
  const modified = input.exportedAt.toISOString().replace(/\.\d{3}Z$/, 'Z')
  const manifest = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />',
    '<item id="css" href="style.css" media-type="text/css" />',
    ...pages.map((p, i) => `<item id="p${i}" href="${p.file}" media-type="application/xhtml+xml" />`),
    ...[...images.values()].map((e, i) => `<item id="img${i}" href="${e.file}" media-type="${e.image.mime}" />`)
  ].join('\n    ')
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${id}</dc:identifier>
    <dc:title>${escapeHtml(input.title)}</dc:title>
    <dc:creator>${escapeHtml(input.userName)} and the narrator</dc:creator>
    <dc:language>en</dc:language>
    <dc:publisher>Worldkeeper</dc:publisher>
    <dc:description>${escapeHtml(`A story in ${input.universeName}`)}</dc:description>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    ${manifest}
  </manifest>
  <spine toc="ncx">
    ${pages.map((_, i) => `<itemref idref="p${i}" />`).join('\n    ')}
  </spine>
</package>
`
  const entries: ZipEntry[] = [
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    {
      name: 'META-INF/container.xml',
      data: `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" /></rootfiles>
</container>
`
    },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/nav.xhtml', data: nav },
    { name: 'OEBPS/toc.ncx', data: ncx },
    { name: 'OEBPS/style.css', data: EPUB_CSS },
    ...pages.map((p) => ({ name: `OEBPS/${p.file}`, data: p.xhtml })),
    // Pictures are already compressed, so they are stored as they are.
    ...[...images.values()].map((e) => ({ name: `OEBPS/${e.file}`, data: e.image.bytes, store: true }))
  ]
  return makeZip(entries, input.exportedAt)
}
