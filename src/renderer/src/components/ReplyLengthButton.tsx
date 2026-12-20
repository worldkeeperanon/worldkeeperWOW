import { Ruler } from 'lucide-react'
import { REPLY_LENGTH_LABELS, nextReplyLength, type ReplyLength } from '@shared/replyLength'

const HINTS: Record<ReplyLength, string> = {
  short: 'Short replies: one or two paragraphs.',
  normal: 'Normal replies: as long as the narrator likes.',
  long: 'Long replies: four to six richer paragraphs.'
}

/** One click cycles Normal → Short → Long for this chat. */
export function ReplyLengthButton(props: {
  value: ReplyLength
  onChange: (next: ReplyLength) => void
  disabled?: boolean
  compact?: boolean
}) {
  const next = nextReplyLength(props.value)
  const title = `${HINTS[props.value]} Click for ${REPLY_LENGTH_LABELS[next]}. Saved for this chat.`
  if (props.compact) {
    return (
      <button
        className={`icon-button tiny reply-length-mini length-${props.value}`}
        onClick={() => props.onChange(next)}
        disabled={props.disabled}
        title={title}
      >
        {REPLY_LENGTH_LABELS[props.value][0]}
      </button>
    )
  }
  return (
    <button
      className={`button small reply-length length-${props.value}${props.value !== 'normal' ? ' active' : ''}`}
      onClick={() => props.onChange(next)}
      disabled={props.disabled}
      title={title}
    >
      <Ruler size={14} /> {REPLY_LENGTH_LABELS[props.value]}
    </button>
  )
}
