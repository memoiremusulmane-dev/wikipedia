import { ExternalLink, User } from 'lucide-react'
import ConflictBadge from '@/components/ConflictBadge'
import {
  formatSoldatDate,
  formatSoldatPlace,
  rawValueToText,
} from '@/lib/soldat-detail'
import type { SoldatDetail } from '@/types/soldat'

interface SoldatSummaryCardProps {
  soldat: SoldatDetail
  displayName: string
  ficheUrl: string | null
  sepultureUrl: string | null
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold uppercase tracking-wide text-gray-400">{label}</dt>
      <dd className="mt-1 break-words text-sm font-medium text-gray-900 [overflow-wrap:anywhere]">
        {value}
      </dd>
    </div>
  )
}

function PeriodItem({
  label,
  date,
  place,
}: {
  label: string
  date: string | null
  place: string | null
}) {
  if (!date && !place) return null

  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold uppercase tracking-wide text-gray-400">{label}</dt>
      <dd className="mt-1 space-y-1 text-sm text-gray-700">
        {date && (
          <p className="break-words font-medium text-gray-900 [overflow-wrap:anywhere]">{date}</p>
        )}
        {place && <p className="break-words [overflow-wrap:anywhere]">{place}</p>}
      </dd>
    </div>
  )
}

export default function SoldatSummaryCard({
  soldat,
  displayName,
  ficheUrl,
  sepultureUrl,
}: SoldatSummaryCardProps) {
  const raw = soldat.raw_data ?? {}

  const grade = rawValueToText(raw['Grade'])
  const unite = rawValueToText(raw['Unité'])
  const birthDate = formatSoldatDate(raw['Date de naissance'])
  const birthPlace = formatSoldatPlace([
    raw['Lieu de naissance'],
    raw['Département de naissance'],
    raw['Pays de naissance'],
  ])
  const deathDateValue =
    rawValueToText(raw['Date de décès']) !== null ? raw['Date de décès'] : soldat.date_deces
  const deathPlaceValue =
    rawValueToText(raw['Lieu de décès']) !== null ? raw['Lieu de décès'] : soldat.lieu_deces
  const deathDate = formatSoldatDate(deathDateValue)
  const deathPlace = formatSoldatPlace([
    deathPlaceValue,
    raw['Département de décès'],
    raw['Pays de décès'],
  ])
  const mention = rawValueToText(raw['Mention'])

  const hasSummaryFields = Boolean(
    grade || unite || birthDate || birthPlace || deathDate || deathPlace || mention
  )
  const hasActions = Boolean(ficheUrl || sepultureUrl)

  return (
    <section
      aria-labelledby="soldat-summary-title"
      className="min-w-0 rounded-2xl border border-gray-200 bg-white shadow-sm lg:col-start-1 lg:row-start-1"
    >
      <header className="border-b border-gray-100 p-6 md:p-8">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-1 shrink-0 rounded-full bg-primary/10 p-2 text-primary">
              <User size={22} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1
                id="soldat-summary-title"
                className="break-words font-serif text-2xl font-bold text-gray-900 [overflow-wrap:anywhere] md:text-3xl"
              >
                {displayName}
              </h1>
              <p className="mt-1 text-sm text-gray-500">Fiche d’archive</p>
            </div>
          </div>
          <div className="shrink-0 sm:pt-0.5">
            <ConflictBadge conflit={soldat.conflit} long />
          </div>
        </div>
      </header>

      {(hasSummaryFields || hasActions) && (
        <div className="space-y-6 p-6 md:p-8">
          {hasSummaryFields && (
            <dl className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
              {grade && <SummaryItem label="Grade" value={grade} />}
              {unite && <SummaryItem label="Unité" value={unite} />}
              <PeriodItem label="Naissance" date={birthDate} place={birthPlace} />
              <PeriodItem label="Décès" date={deathDate} place={deathPlace} />
              {mention && (
                <div className="min-w-0 sm:col-span-2">
                  <dt className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                    Mention
                  </dt>
                  <dd className="mt-1 break-words text-sm font-medium text-gray-900 [overflow-wrap:anywhere]">
                    {mention}
                  </dd>
                </div>
              )}
            </dl>
          )}

          {hasActions && (
            <div className="border-t border-gray-100 pt-5">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                Liens utiles
              </h2>
              <div className="mt-3 flex flex-wrap gap-3">
                {ficheUrl && (
                  <a
                    href={ficheUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:opacity-90"
                  >
                    <ExternalLink size={15} aria-hidden="true" />
                    Voir la fiche
                    <span className="sr-only"> (s’ouvre dans un nouvel onglet)</span>
                  </a>
                )}
                {sepultureUrl && (
                  <a
                    href={sepultureUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 transition hover:border-primary/40 hover:text-primary"
                  >
                    <ExternalLink size={15} aria-hidden="true" />
                    Sépulture
                    <span className="sr-only"> (s’ouvre dans un nouvel onglet)</span>
                  </a>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
