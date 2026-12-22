import { ChevronDown, FileText } from 'lucide-react'
import type { DetailSection } from '@/lib/soldat-detail'

function RawValue({ value }: { value: unknown }) {
  if (value === null || value === undefined) {
    return <span className="italic text-gray-400">Non renseigné</span>
  }

  if (typeof value === 'string') {
    if (!value.trim()) {
      return <span className="italic text-gray-400">Non renseigné</span>
    }
    return <span className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{value}</span>
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return <span>{String(value)}</span>
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="italic text-gray-400">Aucune valeur</span>
    }
    return (
      <ul className="space-y-1.5">
        {value.map((item, index) => (
          <li key={index} className="flex gap-2">
            <span className="select-none text-gray-300" aria-hidden="true">•</span>
            <div className="min-w-0 flex-1">
              <RawValue value={item} />
            </div>
          </li>
        ))}
      </ul>
    )
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length === 0) {
      return <span className="italic text-gray-400">Aucune valeur</span>
    }
    return (
      <dl className="mt-1 space-y-2 border-l-2 border-gray-100 pl-3">
        {entries.map(([key, nestedValue]) => (
          <div key={key} className="grid gap-1 sm:grid-cols-3 sm:gap-3">
            <dt className="text-xs font-semibold uppercase tracking-wide text-gray-400">{key}</dt>
            <dd className="min-w-0 break-words text-sm text-gray-800 [overflow-wrap:anywhere] sm:col-span-2">
              <RawValue value={nestedValue} />
            </dd>
          </div>
        ))}
      </dl>
    )
  }

  return <span>{String(value)}</span>
}

interface SoldatDetailsCardProps {
  sections: DetailSection[]
  rawEntries: Array<[string, unknown]>
}

export default function SoldatDetailsCard({ sections, rawEntries }: SoldatDetailsCardProps) {
  return (
    <section
      aria-labelledby="soldat-details-title"
      className="min-w-0 rounded-2xl border border-gray-200 bg-white shadow-sm lg:col-start-1 lg:row-start-1"
    >
      <header className="border-b border-gray-100 p-6 lg:p-8">
        <div className="flex items-center gap-2.5">
          <span className="rounded-full bg-gray-100 p-1.5 text-gray-500">
            <FileText size={16} aria-hidden="true" />
          </span>
          <h2 id="soldat-details-title" className="font-serif text-lg font-bold text-gray-900">
            Informations détaillées
          </h2>
        </div>
      </header>

      <div className="space-y-7 p-6 lg:p-8">
        {sections.map((section) => (
          <section key={section.id} aria-labelledby={`${section.id}-title`}>
            <h3
              id={`${section.id}-title`}
              className="text-xs font-semibold uppercase tracking-wide text-gray-400"
            >
              {section.title}
            </h3>
            <dl className="mt-2.5 divide-y divide-gray-100">
              {section.fields.map((field) => (
                <div
                  key={field.label}
                  className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] gap-x-4 py-2.5 text-sm lg:grid-cols-[minmax(0,11rem)_minmax(0,1fr)]"
                >
                  <dt className="text-gray-500">{field.label}</dt>
                  <dd className="min-w-0 break-words font-medium text-gray-800 [overflow-wrap:anywhere]">
                    {field.value}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}

        <details className="group rounded-xl border border-gray-200 bg-gray-50/60">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm font-medium text-gray-700 transition hover:text-primary [&::-webkit-details-marker]:hidden">
            <span>Voir toutes les données de la source</span>
            <ChevronDown
              size={18}
              className="shrink-0 text-gray-400 transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>
          <div className="border-t border-gray-200 px-4 py-3">
            {rawEntries.length > 0 ? (
              <dl className="divide-y divide-gray-100">
                {rawEntries.map(([key, value]) => (
                  <div
                    key={key}
                    className="grid gap-1 py-2.5 lg:grid-cols-[minmax(0,11rem)_minmax(0,1fr)] lg:gap-x-5"
                  >
                    <dt className="break-words text-xs font-semibold uppercase tracking-wide text-gray-500 [overflow-wrap:anywhere] sm:text-sm sm:font-medium sm:normal-case sm:tracking-normal">
                      {key}
                    </dt>
                    <dd className="min-w-0 break-words text-sm text-gray-800 [overflow-wrap:anywhere]">
                      <RawValue value={value} />
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-sm text-gray-500">
                Aucune donnée brute n’est disponible pour cette fiche.
              </p>
            )}
          </div>
        </details>
      </div>
    </section>
  )
}
