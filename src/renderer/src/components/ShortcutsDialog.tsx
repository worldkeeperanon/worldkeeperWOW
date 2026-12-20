import { Modal } from './Modal'

/** Every chat shortcut, for the list. "Alt" is the Alt key on Windows. */
const GROUPS: Array<{ title: string; keys: Array<[string, string]> }> = [
  {
    title: 'Writing',
    keys: [
      ['Enter', 'Send your message'],
      ['Shift + Enter', 'New line'],
      ['Esc', 'Stop the reply (or Impersonate) while it is being written, and stop reading aloud'],
      ['↑', 'In an empty message box: edit your last message (chat view)'],
      ['Alt + C', 'Continue: the narrator keeps going'],
      ['Alt + I', 'Impersonate: the AI writes your next message for you to edit'],
      ['Ctrl + Enter', 'While editing a message: save it'],
      ['Alt + O', 'What could I do? A few ideas for your next move'],
      ['1 – 4', 'While the ideas show: pick one (Shift sends it at once)']
    ]
  },
  {
    title: 'Versions',
    keys: [
      ['Alt + ← / Alt + →', 'Previous / next version of the newest reply. → on the last version writes a new one'],
      ['← / →', 'The same, in an empty message box (chat view)'],
      ['Alt + R', 'Reroll the newest reply'],
      ['Alt + V', 'See every version of the newest reply side by side'],
      ['Alt + M', 'Meanwhile…: a short scene somewhere else'],
      ['Alt + D', 'Character diaries']
    ]
  },
  {
    title: 'Finding things',
    keys: [
      ['Ctrl + F', 'Search this chat'],
      ['Ctrl + B', 'Bookmarks'],
      ['Ctrl + J', 'Chapters: end a chapter, jump between chapters'],
      ['Ctrl + Shift + P', 'Prompt preview: what the narrator reads next'],
      ['Alt + P', 'Previously on…: a short recap of the story'],
      ['Ctrl + /', 'This list (or press ?)']
    ]
  },
  {
    title: 'Anywhere',
    keys: [
      ['Ctrl + K', 'Jump to any screen, chat or character'],
      ['Ctrl + plus / minus', 'Zoom the whole app in or out'],
      ['Ctrl + 0', 'Zoom back to 100%']
    ]
  },
  {
    title: 'Visual novel mode',
    keys: [
      ['Space, Enter, → or click', 'Next line'],
      ['← or PageUp', 'Previous line'],
      ['Scroll up', 'Backlog'],
      ['Right-click', 'Hide or show the text box'],
      ['A', 'Auto: pages turn by themselves'],
      ['Hold Ctrl', 'Skip quickly through pages']
    ]
  }
]

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal
      title="Keyboard shortcuts"
      wide
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="button primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <div className="shortcuts">
        {GROUPS.map((g) => (
          <section key={g.title}>
            <h3>{g.title}</h3>
            <dl>
              {g.keys.map(([keys, what]) => (
                <div key={keys} className="shortcut-row">
                  <dt>
                    {keys.split(' / ').map((k, i) => (
                      <span key={k}>
                        {i > 0 && <span className="muted"> / </span>}
                        {k.split(' + ').map((part, j) => (
                          <span key={part}>
                            {j > 0 && <span className="muted">+</span>}
                            <kbd>{part}</kbd>
                          </span>
                        ))}
                      </span>
                    ))}
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  )
}
