import { useCallback, useRef, useState } from 'react'
import { X } from 'lucide-react'

export type ToastKind = 'info' | 'error'
export interface Toast {
  id: number
  message: string
  kind: ToastKind
}
export type Notify = (message: string, kind?: ToastKind) => void

export function useToasts() {
  const [items, setItems] = useState<Toast[]>([])
  const nextId = useRef(1)
  const dismiss = useCallback((id: number) => setItems((all) => all.filter((t) => t.id !== id)), [])
  const push: Notify = useCallback(
    (message, kind = 'info') => {
      const id = nextId.current++
      setItems((all) => [...all, { id, message, kind }])
      setTimeout(() => dismiss(id), kind === 'error' ? 8000 : 4000)
    },
    [dismiss]
  )
  return { items, push, dismiss }
}

export function Toasts({ items, onDismiss }: { items: Toast[]; onDismiss: (id: number) => void }) {
  return (
    <div className="toasts" role="status">
      {items.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.kind}`}>
          <span>{toast.message}</span>
          <button className="icon-button" onClick={() => onDismiss(toast.id)} aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}
