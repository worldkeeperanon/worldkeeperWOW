import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { ChevronLeft, ChevronRight, Download, ImagePlus, Sparkles, Star, Trash2, Wand2, X } from 'lucide-react'
import { cleanExpressionLabel, EXPRESSION_PRESETS } from '@shared/expressions'
import { cleanOutfitLabel, OUTFIT_PRESETS } from '@shared/outfits'
import type { GalleryView, ImageOwner, ImageUpload, ImageView } from '@shared/types'
import { IMAGE_BATCH_MAX, IMAGE_EXTENSIONS, IMAGE_MAX_BYTES } from '@shared/validation'
import { api, call } from '../api'
import { Modal } from './Modal'
import { NovelAiDialog, type NovelAiMode } from './NovelAiDialog'
import { LoraBox } from './LoraBox'
import type { Notify } from './Toasts'

/**
 * A character's pictures: add them (button or drag and drop), choose the portrait,
 * tag them with an expression, look at them full size, and delete them (they go to
 * Recently deleted).
 */
export function GalleryDialog({
  owner,
  name,
  note,
  canCopyFromLibrary,
  deletedHint = 'Deleted pictures go to Recently deleted on the Personas page, where you can restore them.',
  notify,
  onClose,
  onChanged
}: {
  owner: ImageOwner
  name: string
  /** A line under the title, e.g. which universe these pictures belong to. */
  note: string
  /** For a persona's copy in a universe whose library persona still exists. */
  canCopyFromLibrary?: boolean
  /** Where deleted pictures can be found again. */
  deletedHint?: string
  notify: Notify
  onClose: () => void
  onChanged: () => void
}) {
  const [gallery, setGallery] = useState<GalleryView | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [viewing, setViewing] = useState<number | null>(null)
  const dragDepth = useRef(0)
  // The NovelAI window, opened from here. It takes this window's place while open.
  const [novelai, setNovelai] = useState<{ mode: NovelAiMode; image: ImageView | null } | null>(null)

  useEffect(() => {
    void call(api.getGallery(owner))
      .then(setGallery)
      .catch((e: Error) => notify(e.message, 'error'))
  }, [owner, notify])

  const run = useCallback(
    async (action: () => Promise<GalleryView | null>, message?: string) => {
      setBusy(true)
      try {
        const next = await action()
        if (next) {
          setGallery(next)
          if (message) notify(message)
          onChanged()
        }
      } catch (e) {
        notify((e as Error).message, 'error')
      } finally {
        setBusy(false)
      }
    },
    [notify, onChanged]
  )

  const addFiles = async (files: File[]) => {
    if (files.length === 0) return
    if (files.length > IMAGE_BATCH_MAX) return notify(`Add at most ${IMAGE_BATCH_MAX} pictures at a time.`, 'error')
    const tooBig = files.find((f) => f.size > IMAGE_MAX_BYTES)
    if (tooBig) return notify(`"${tooBig.name}" is larger than ${IMAGE_MAX_BYTES / 1024 / 1024} MB.`, 'error')
    await run(async () => {
      const uploads: ImageUpload[] = await Promise.all(
        files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }))
      )
      return call(api.addImages(owner, uploads))
    }, files.length === 1 ? 'Picture added.' : `${files.length} pictures added.`)
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    void addFiles(Array.from(e.dataTransfer.files))
  }

  const images = gallery?.images ?? []
  const shown = viewing !== null ? images[viewing] : null

  if (novelai)
    return (
      <NovelAiDialog
        owner={owner}
        name={name}
        mode={novelai.mode}
        startImage={novelai.image}
        gallery={gallery}
        notify={notify}
        onClose={() => setNovelai(null)}
        onGallery={(next) => {
          setGallery(next)
          onChanged()
        }}
      />
    )

  return (
    <Modal
      title={`${name}'s pictures`}
      wide
      onClose={viewing !== null ? () => setViewing(null) : onClose}
      footer={
        <>
          {canCopyFromLibrary && (
            <button
              className="button"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const n = await call(api.copyLibraryImages(owner.id))
                  notify(n === 0 ? 'No new pictures in your library.' : `Copied ${n} new picture${n === 1 ? '' : 's'} from your library.`)
                  return call(api.getGallery(owner))
                })
              }
              title="Bring in pictures you added to the library persona after it was first used here"
            >
              <Download size={14} /> Copy new pictures from library
            </button>
          )}
          <span className="spacer" />
          <button className="button" onClick={onClose}>
            Close
          </button>
          <button className="button primary" disabled={busy} onClick={() => run(() => call(api.pickImages(owner)), 'Pictures added.')}>
            <ImagePlus size={14} /> Add pictures
          </button>
        </>
      }
    >
      <p className="muted small gallery-note">{note}</p>
      <p className="hint gallery-expression-hint">
        Give a picture an expression (pick one or type your own) and the story shows it when it fits,
        for example when {name.split(' ')[0]} is angry. The portrait is shown the rest of the time.
      </p>
      <p className="hint gallery-expression-hint">
        Outfits: mark pictures with an outfit (uniform, pajamas, …) to make outfit sets. When the story says{' '}
        {name.split(' ')[0]} changes clothes, visual novel mode switches to that set. Pictures with no outfit are the usual look.
      </p>
      <div className="gallery-novelai">
        <span className="small muted">Make pictures:</span>
        <button className="button small" disabled={busy} onClick={() => setNovelai({ mode: 'portrait', image: null })} title="Make a picture with NovelAI or your local picture program (Settings → Pictures)">
          <Sparkles size={13} /> Generate a picture
        </button>
        <button
          className="button small"
          disabled={busy}
          onClick={() => setNovelai({ mode: 'pack', image: null })}
          title="Make a picture again with different expressions"
        >
          <Wand2 size={13} /> Expression pack
        </button>
      </div>
      {gallery && (
        <LoraBox
          name={name}
          lora={gallery.lora ?? null}
          busy={busy}
          onSave={(lora) => void run(() => call(api.setLora(owner, lora)), lora ? 'LoRA saved.' : 'LoRA removed.')}
        />
      )}
      <datalist id="expression-presets">
        {EXPRESSION_PRESETS.map((p) => (
          <option key={p.label} value={p.label} />
        ))}
      </datalist>
      <datalist id="outfit-presets">
        {[...new Set([...images.map((i) => i.outfit).filter(Boolean), ...OUTFIT_PRESETS.map((p) => p.label)])].map((o) => (
          <option key={o} value={o} />
        ))}
      </datalist>
      <div
        className={`gallery-drop${dragging ? ' dragging' : ''}`}
        onDragEnter={(e) => {
          e.preventDefault()
          dragDepth.current++
          setDragging(true)
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (dragDepth.current === 0) setDragging(false)
        }}
        onDrop={onDrop}
      >
        {gallery && images.length === 0 ? (
          <div className="gallery-empty">
            <ImagePlus size={26} />
            <p>Drop pictures here, or use Add pictures.</p>
            <p className="hint">
              {IMAGE_EXTENSIONS.filter((e) => e !== 'jpeg').map((e) => e.toUpperCase()).join(', ')} up to{' '}
              {IMAGE_MAX_BYTES / 1024 / 1024} MB each. The first picture becomes the portrait.
            </p>
          </div>
        ) : (
          <div className="gallery-grid">
            {images.map((img, index) => (
              <GalleryTile
                key={img.id}
                image={img}
                isPortrait={img.id === gallery?.portraitId}
                disabled={busy}
                onOpen={() => setViewing(index)}
                onPortrait={() => run(() => call(api.setPortrait(owner, img.id)), `${name}'s portrait changed.`)}
                onExpression={(label) =>
                  run(
                    () => call(api.setImageExpression(owner, img.id, label)),
                    label ? `Tagged as "${cleanExpressionLabel(label)}".` : 'Expression removed.'
                  )
                }
                onOutfit={(outfit) =>
                  run(
                    () => call(api.setImageOutfit(owner, img.id, outfit)),
                    outfit ? `Marked as outfit "${cleanOutfitLabel(outfit)}".` : 'Outfit removed (usual look).'
                  )
                }
                onDelete={() => run(() => call(api.deleteImage(owner, img.id)), 'Moved to Recently deleted.')}
                onPack={img.fileName.toLowerCase().endsWith('.png') ? () => setNovelai({ mode: 'pack', image: img }) : undefined}
              />
            ))}
          </div>
        )}
        {dragging && <div className="gallery-drop-hint">Drop to add</div>}
      </div>
      <p className="hint">{deletedHint}</p>

      {shown && (
        <div className="lightbox" onMouseDown={() => setViewing(null)}>
          <img src={shown.url} alt={shown.fileName} onMouseDown={(e) => e.stopPropagation()} />
          <div className="lightbox-bar" onMouseDown={(e) => e.stopPropagation()}>
            <button className="icon-button" disabled={viewing === 0} onClick={() => setViewing(viewing! - 1)} aria-label="Previous picture">
              <ChevronLeft size={18} />
            </button>
            <span className="small">
              {shown.fileName} · {viewing! + 1} of {images.length}
              {shown.id === gallery?.portraitId ? ' · Portrait' : ''}
              {shown.label ? ` · ${shown.label}` : ''}
              {shown.outfit ? ` · outfit: ${shown.outfit}` : ''}
            </span>
            <button
              className="icon-button"
              disabled={viewing === images.length - 1}
              onClick={() => setViewing(viewing! + 1)}
              aria-label="Next picture"
            >
              <ChevronRight size={18} />
            </button>
            <button className="icon-button" onClick={() => setViewing(null)} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}

function GalleryTile({
  image,
  isPortrait,
  disabled,
  onOpen,
  onPortrait,
  onExpression,
  onOutfit,
  onDelete,
  onPack
}: {
  image: ImageView
  isPortrait: boolean
  disabled: boolean
  onOpen: () => void
  onPortrait: () => void
  onExpression: (label: string) => void
  onOutfit: (outfit: string) => void
  onDelete: () => void
  /** Start a NovelAI expression pack from this picture (PNGs only). */
  onPack?: () => void
}) {
  const [label, setLabel] = useState(image.label)
  useEffect(() => setLabel(image.label), [image.label])
  const [outfit, setOutfit] = useState(image.outfit)
  useEffect(() => setOutfit(image.outfit), [image.outfit])
  const saveOutfit = () => {
    if (cleanOutfitLabel(outfit) !== image.outfit) onOutfit(outfit)
    else setOutfit(image.outfit)
  }
  const save = () => {
    if (cleanExpressionLabel(label) !== image.label) onExpression(label)
    else setLabel(image.label)
  }
  return (
    <figure className={`gallery-tile${isPortrait ? ' is-portrait' : ''}`}>
      <button className="gallery-thumb" onClick={onOpen} title={`${image.fileName}: click to view`}>
        <img src={image.url} alt={image.fileName} loading="lazy" draggable={false} />
      </button>
      {isPortrait && (
        <span className="gallery-badge">
          <Star size={11} /> Portrait
        </span>
      )}
      <div className="gallery-tile-actions">
        {!isPortrait && (
          <button className="icon-button tiny" disabled={disabled} onClick={onPortrait} title="Use as portrait">
            <Star size={13} />
          </button>
        )}
        {onPack && (
          <button className="icon-button tiny" disabled={disabled} onClick={onPack} title="Make an expression pack from this picture">
            <Wand2 size={13} />
          </button>
        )}
        <button className="icon-button tiny danger-hover" disabled={disabled} onClick={onDelete} title="Delete">
          <Trash2 size={13} />
        </button>
      </div>
      <input
        className={`gallery-expression${image.label ? ' tagged' : ''}`}
        list="expression-presets"
        value={label}
        placeholder="Expression…"
        maxLength={30}
        disabled={disabled}
        aria-label={`Expression for ${image.fileName}`}
        title="The expression this picture shows, e.g. happy or angry. Leave empty for none."
        onChange={(e) => setLabel(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            setLabel(image.label)
          }
        }}
      />
      <input
        className={`gallery-expression gallery-outfit${image.outfit ? ' tagged' : ''}`}
        list="outfit-presets"
        value={outfit}
        placeholder="Outfit…"
        maxLength={30}
        disabled={disabled}
        aria-label={`Outfit for ${image.fileName}`}
        title="The outfit this picture shows, e.g. uniform or pajamas. Leave empty for the usual look."
        onChange={(e) => setOutfit(e.target.value)}
        onBlur={saveOutfit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            setOutfit(image.outfit)
          }
        }}
      />
    </figure>
  )
}
