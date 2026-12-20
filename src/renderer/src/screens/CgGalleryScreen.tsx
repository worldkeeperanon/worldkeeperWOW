import { CgGallery } from '../components/CgGallery'
import type { Notify } from '../components/Toasts'
import '../styles/cg.css'

/** The CG gallery page: every CG kept in this universe, to look back at your story. */
export function CgGalleryScreen({ notify }: { notify: Notify }) {
  return (
    <div className="screen">
      <header className="screen-header">
        <div>
          <p className="eyebrow">Story</p>
          <h1>CG gallery</h1>
          <p className="muted">
            The big story pictures you kept in visual novel mode, newest first, each with what happened. Click one to see it
            full size or change its description.
          </p>
        </div>
      </header>
      <CgGallery notify={notify} />
    </div>
  )
}
