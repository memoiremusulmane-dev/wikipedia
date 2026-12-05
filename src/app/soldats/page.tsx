import Link from 'next/link'
import {
  AlertCircle,
  Calendar,
  ChevronRight,
  ExternalLink,
  MapPin,
  Search,
  User,
} from 'lucide-react'
import WikiHeader from '@/components/WikiHeader'
import WikiFooter from '@/components/WikiFooter'
import PaginationControls from '@/components/PaginationControls'
import ConflictBadge from '@/components/ConflictBadge'
import {
  formatDateDeces,
  getDisplayName,
  getSoldats,
  safeHttpUrl,
  SOLDA_PAGE_SIZE,
} from '@/lib/solda'
import {
  CONFLICTS,
  CONFLIT_LABELS,
  CONFLIT_SHORT_LABELS,
  isConflit,
  type Conflit,
} from '@/types/soldat'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export const metadata = {
  title: 'Soldats musulmans - Musulmans Français',
  description:
    'Consultez les soldats musulmans morts pendant la Première Guerre mondiale, la Seconde Guerre mondiale et la guerre d’Indochine.',
}

interface SoldatsPageProps {
  searchParams?: Promise<{
    conflit?: string | string[]
    q?: string | string[]
    page?: string | string[]
  }>
}

function firstValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] || '' : value || ''
}

function buildFilterHref(conflit: Conflit | null, q: string): string {
  const params = new URLSearchParams()
  if (conflit) params.set('conflit', conflit)
  if (q) params.set('q', q)
  const query = params.toString()
  return query ? `/soldats?${query}` : '/soldats'
}

export default async function SoldatsPage({ searchParams }: SoldatsPageProps) {
  const params = (await searchParams) || {}
  const conflitValue = firstValue(params.conflit)
  const conflit: Conflit | null = isConflit(conflitValue) ? conflitValue : null
  const q = firstValue(params.q).trim().slice(0, 100)
  const pageValue = Number.parseInt(firstValue(params.page), 10)
  const requestedPage = Number.isFinite(pageValue) ? Math.max(1, pageValue) : 1

  let result = await getSoldats({ conflit, q, page: requestedPage })
  let totalPages = Math.max(1, Math.ceil(result.total / SOLDA_PAGE_SIZE))

  // A stale page number (for example after changing a filter) should not show
  // an empty list when the last page still has records.
  if (result.total > 0 && requestedPage > totalPages) {
    result = await getSoldats({ conflit, q, page: totalPages })
    totalPages = Math.max(1, Math.ceil(result.total / SOLDA_PAGE_SIZE))
  }

  const currentPage = Math.min(requestedPage, totalPages)
  const listBasePath = buildFilterHref(conflit, q)

  return (
    <div className="min-h-screen bg-[#f5f6f8]">
      <WikiHeader />
      <main className="mx-auto max-w-6xl px-4 py-8 md:px-8">
        <nav className="mb-6 flex items-center gap-2 text-sm text-gray-500" aria-label="Fil d’Ariane">
          <Link href="/" className="text-primary hover:underline">
            Accueil
          </Link>
          <span className="text-gray-300">›</span>
          <span className="text-gray-700">Soldats musulmans</span>
        </nav>

        <section className="mb-6 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm md:p-8">
          <h1 className="font-serif text-3xl font-bold text-gray-900 md:text-4xl">
            Soldats musulmans
          </h1>
          <p className="mt-2 max-w-3xl text-gray-600">
            Recherchez les soldats morts pendant la Première Guerre mondiale, la Seconde Guerre
            mondiale et la guerre d’Indochine. Les fiches proviennent des classeurs historiques
            importés dans la base.
          </p>

          <form action="/soldats" method="get" className="mt-5 flex flex-col gap-3 sm:flex-row">
            {conflit && <input type="hidden" name="conflit" value={conflit} />}
            <div className="relative flex-1">
              <Search
                size={18}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                aria-hidden="true"
              />
              <input
                type="search"
                name="q"
                defaultValue={q}
                maxLength={80}
                placeholder="Rechercher par nom ou prénom…"
                aria-label="Rechercher un soldat par nom ou prénom"
                className="w-full rounded-lg border border-gray-300 bg-white py-2.5 pl-10 pr-3 text-sm text-gray-900 shadow-sm outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:opacity-90"
            >
              Rechercher
            </button>
            {(q || conflit) && (
              <Link
                href="/soldats"
                className="inline-flex items-center justify-center rounded-lg border border-gray-300 px-4 py-2.5 text-sm font-medium text-gray-600 transition hover:border-primary/40 hover:text-primary"
              >
                Réinitialiser
              </Link>
            )}
          </form>
        </section>

        <div className="mb-5 flex flex-wrap gap-2" aria-label="Filtrer par conflit">
          <Link
            href={buildFilterHref(null, q)}
            aria-current={!conflit ? 'page' : undefined}
            className={`rounded-full border px-4 py-1.5 text-sm font-medium transition ${
              !conflit
                ? 'border-primary bg-primary text-white'
                : 'border-gray-200 bg-white text-gray-700 hover:border-primary/40 hover:text-primary'
            }`}
          >
            Tous
          </Link>
          {CONFLICTS.map(value => (
            <Link
              key={value}
              href={buildFilterHref(value, q)}
              aria-current={conflit === value ? 'page' : undefined}
              title={CONFLIT_LABELS[value]}
              className={`rounded-full border px-4 py-1.5 text-sm font-medium transition ${
                conflit === value
                  ? 'border-primary bg-primary text-white'
                  : 'border-gray-200 bg-white text-gray-700 hover:border-primary/40 hover:text-primary'
              }`}
            >
              {CONFLIT_SHORT_LABELS[value]}
            </Link>
          ))}
        </div>

        {result.error ? (
          <div className="rounded-xl border border-red-200 bg-white p-8 text-center shadow-sm">
            <AlertCircle size={32} className="mx-auto mb-3 text-red-400" aria-hidden="true" />
            <p className="font-medium text-gray-800">{result.error}</p>
            <p className="mt-2 text-sm text-gray-500">
              La table <code className="rounded bg-gray-100 px-1.5 py-0.5">solda</code> doit être
              créée et alimentée avant de pouvoir consulter les fiches.
            </p>
          </div>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-gray-500">
                {result.total.toLocaleString('fr-FR')} soldat
                {result.total !== 1 ? 's' : ''} trouvé{result.total !== 1 ? 's' : ''}
              </p>
              <p className="text-sm text-gray-400">
                Page {currentPage} sur {totalPages}
              </p>
            </div>

            {result.soldats.length === 0 ? (
              <div className="rounded-xl border border-gray-200 bg-white p-10 text-center shadow-sm">
                <User size={32} className="mx-auto mb-3 text-gray-300" aria-hidden="true" />
                <p className="font-medium text-gray-700">Aucun soldat ne correspond à ces critères.</p>
                <p className="mt-1 text-sm text-gray-500">
                  Essayez un autre nom ou un autre conflit.
                </p>
              </div>
            ) : (
              <ul className="space-y-3">
                {result.soldats.map(soldat => {
                  const ficheUrl = safeHttpUrl(soldat.fiche_url)
                  const sepultureUrl = safeHttpUrl(soldat.sepulture_url)

                  return (
                    <li
                      key={soldat.id}
                      className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm transition hover:border-primary/30 hover:shadow-md md:p-5"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <Link
                            href={`/soldats/${soldat.id}`}
                            className="group inline-flex items-center gap-1.5"
                          >
                            <h2 className="text-lg font-semibold text-gray-900 transition-colors group-hover:text-primary">
                              {getDisplayName(soldat)}
                            </h2>
                            <ChevronRight
                              size={16}
                              className="text-gray-300 transition-colors group-hover:text-primary"
                              aria-hidden="true"
                            />
                          </Link>

                          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-gray-500">
                            <span className="inline-flex items-center gap-1.5">
                              <Calendar size={14} aria-hidden="true" />
                              {formatDateDeces(soldat.date_deces)}
                            </span>
                            <span className="inline-flex items-center gap-1.5">
                              <MapPin size={14} aria-hidden="true" />
                              {soldat.lieu_deces || 'Lieu de décès inconnu'}
                            </span>
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
                          <ConflictBadge conflit={soldat.conflit} />
                          <div className="flex flex-wrap gap-3 text-sm">
                            {ficheUrl && (
                              <a
                                href={ficheUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-primary hover:underline"
                              >
                                Fiche
                                <ExternalLink size={12} aria-hidden="true" />
                              </a>
                            )}
                            {sepultureUrl && (
                              <a
                                href={sepultureUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-primary hover:underline"
                              >
                                Sépulture
                                <ExternalLink size={12} aria-hidden="true" />
                              </a>
                            )}
                          </div>
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}

            <PaginationControls
              basePath={listBasePath}
              currentPage={currentPage}
              totalPages={totalPages}
            />
          </>
        )}
      </main>
      <WikiFooter />
    </div>
  )
}
