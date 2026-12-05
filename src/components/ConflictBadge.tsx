import {
  CONFLIT_LABELS,
  CONFLIT_SHORT_LABELS,
  type Conflit,
} from '@/types/soldat'

const STYLES: Record<Conflit, string> = {
  WWI: 'border-amber-200 bg-amber-50 text-amber-800',
  WWII: 'border-blue-200 bg-blue-50 text-blue-800',
  Indochina: 'border-emerald-200 bg-emerald-50 text-emerald-800',
}

export default function ConflictBadge({
  conflit,
  long = false,
}: {
  conflit: Conflit
  long?: boolean
}) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STYLES[conflit]}`}
    >
      {long ? CONFLIT_LABELS[conflit] : CONFLIT_SHORT_LABELS[conflit]}
    </span>
  )
}
