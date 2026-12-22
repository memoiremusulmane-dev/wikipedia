import Image from 'next/image'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, ExternalLink, User } from 'lucide-react'
import WikiHeader from '@/components/WikiHeader'
import WikiFooter from '@/components/WikiFooter'
import ConflictBadge from '@/components/ConflictBadge'
import { getDisplayName, getSoldat, safeHttpUrl } from '@/lib/solda'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export const metadata = {
  title: 'Fiche soldat - Musulmans Français',
  description: 'Fiche d’un soldat musulman importée des classeurs historiques.',
}

const RAW_COLUMN_ORDER = [
  'Source',
  'Conflit',
  'Nom',
  'Prénom',
  'Date de naissance',
  'Lieu de naissance',
  'Département de naissance',
  'Pays de naissance',
  'Classe',
  'Matricule',
  'Bureau de recrutement',
  'Grade',
  'Unité',
  'Date de décès',
  'Lieu de décès',
  'Département de décès',
  'Pays de décès',
  'Mention',
  'Cimetière',
  'Commune',
  'Sépulture - Département',
  'Sépulture - Pays',
  'Carré',
  'Rang',
  'Tombe',
  'Type de tombe',
  'Fiche Mort pour la France',
  'Fiche sépulture',
]

function RawValue({ value }: { value: unknown }) {
  if (value === null || value === undefined) {
    return <span className="italic text-gray-400">Non renseigné</span>
  }

  if (typeof value === 'string') {
    if (!value.trim()) {
      return <span className="italic text-gray-400">Non renseigné</span>
    }
    return <span className="whitespace-pre-wrap break-words">{value}</span>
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
            <dd className="min-w-0 text-sm text-gray-800 sm:col-span-2">
              <RawValue value={nestedValue} />
            </dd>
          </div>
        ))}
      </dl>
    )
  }

  return <span>{String(value)}</span>
}

export default async function SoldatPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const soldat = await getSoldat(id)
  if (!soldat) notFound()

  const displayName = getDisplayName(soldat)
  const ficheUrl = safeHttpUrl(soldat.fiche_url)
  const sepultureUrl = safeHttpUrl(soldat.sepulture_url)
  const raw = soldat.raw_data ?? {}
  const steleSubject =
    [soldat.prenom, soldat.nom]
      .map((part) => part?.trim())
      .filter((part): part is string => Boolean(part))
      .join(' ') || displayName

  const order = new Map(RAW_COLUMN_ORDER.map((key, index) => [key, index]))
  const rawEntries = Object.entries(raw)
    .filter(([key]) => key !== '_row' && key !== '_sheet')
    .sort(([left], [right]) => {
      const leftIndex = order.get(left)
      const rightIndex = order.get(right)
      if (leftIndex !== undefined && rightIndex !== undefined) return leftIndex - rightIndex
      if (leftIndex !== undefined) return -1
      if (rightIndex !== undefined) return 1
      return left.localeCompare(right, 'fr')
    })

  return (
    <div className="min-h-screen bg-[#f5f6f8]">
      <WikiHeader />
      <main className="mx-auto max-w-4xl px-4 py-8 md:px-8">
        <nav className="mb-6 flex items-center gap-2 text-sm text-gray-500" aria-label="Fil d’Ariane">
          <Link href="/" className="text-primary hover:underline">
            Accueil
          </Link>
          <span className="text-gray-300">›</span>
          <Link href="/soldats" className="text-primary hover:underline">
            Soldats musulmans
          </Link>
          <span className="text-gray-300">›</span>
          <span className="truncate text-gray-700">{displayName}</span>
        </nav>

        <div className="mb-5">
          <Link
            href="/soldats"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            Retour à la liste
          </Link>
        </div>

        <article className="rounded-2xl border border-gray-200 bg-white shadow-sm">
          <header className="p-6 md:p-8">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex min-w-0 items-start gap-3">
                <div className="mt-1 shrink-0 rounded-full bg-primary/10 p-2 text-primary">
                  <User size={22} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h1 className="break-words font-serif text-2xl font-bold text-gray-900 md:text-3xl">
                    {displayName}
                  </h1>
                  <p className="mt-1 text-sm text-gray-500">Fiche d’archive</p>
                </div>
              </div>
              <ConflictBadge conflit={soldat.conflit} long />
            </div>
          </header>

          {soldat.tomb_images.length > 0 && (
            <section className="border-t border-gray-100 p-6 md:p-8">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
                Stèle commémorative (illustration)
              </h2>
              <p className="mt-2 text-sm text-gray-500">
                Image d’illustration générée à partir des informations de la fiche.
              </p>
              <div className="mt-4 flex flex-wrap items-start gap-6">
                {soldat.tomb_images.map((image) => {
                  const tombType = image.tomb_type?.trim()
                  return (
                    <figure key={image.id} className="w-[246px] max-w-full">
                      <Image
                        src={image.url}
                        alt={`Illustration de la stèle de ${steleSubject}`}
                        width={246}
                        height={300}
                        sizes="(max-width: 640px) 100vw, 246px"
                        loading="lazy"
                        unoptimized
                        className="h-auto w-[246px] max-w-full rounded-lg border border-gray-200 bg-white shadow-sm"
                      />
                      {tombType && (
                        <figcaption className="mt-2 text-sm text-gray-600">
                          Type de tombe :{' '}
                          <span className="font-medium text-gray-800">{tombType}</span>
                        </figcaption>
                      )}
                    </figure>
                  )
                })}
              </div>
            </section>
          )}

          <section className="border-t border-gray-100 p-6 md:p-8">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
              Données brutes de la ligne source
            </h2>
            <p className="mt-2 text-sm text-gray-500">
              Toutes les colonnes du classeur source sont affichées telles qu’elles ont été importées.
            </p>

            {rawEntries.length > 0 ? (
              <dl className="mt-4 divide-y divide-gray-100">
                {rawEntries.map(([key, value]) => (
                  <div key={key} className="grid gap-1 py-3 sm:grid-cols-3 sm:gap-6">
                    <dt className="text-sm font-medium text-gray-500">{key}</dt>
                    <dd className="min-w-0 break-words text-sm text-gray-800 sm:col-span-2">
                      <RawValue value={value} />
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="mt-4 text-sm text-gray-500">
                Aucune donnée brute n’est disponible pour cette fiche.
              </p>
            )}
          </section>

          <section className="border-t border-gray-100 p-6 md:p-8">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
              Liens source
            </h2>
            {ficheUrl || sepultureUrl ? (
              <div className="mt-3 flex flex-wrap gap-3">
                {ficheUrl && (
                  <a
                    href={ficheUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:opacity-90"
                  >
                    Fiche Mort pour la France
                    <ExternalLink size={14} aria-hidden="true" />
                  </a>
                )}
                {sepultureUrl && (
                  <a
                    href={sepultureUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 transition hover:border-primary/40 hover:text-primary"
                  >
                    Fiche sépulture
                    <ExternalLink size={14} aria-hidden="true" />
                  </a>
                )}
              </div>
            ) : (
              <p className="mt-2 text-sm text-gray-500">Aucun lien source disponible.</p>
            )}
          </section>
        </article>
      </main>
      <WikiFooter />
    </div>
  )
}
