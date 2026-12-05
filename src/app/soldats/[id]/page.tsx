import Link from 'next/link'
import { notFound } from 'next/navigation'
import {
  ArrowLeft,
  Calendar,
  ExternalLink,
  FileText,
  MapPin,
  User,
} from 'lucide-react'
import WikiHeader from '@/components/WikiHeader'
import WikiFooter from '@/components/WikiFooter'
import ConflictBadge from '@/components/ConflictBadge'
import {
  formatDateDeces,
  getDisplayName,
  getSoldat,
  safeHttpUrl,
} from '@/lib/solda'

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

function isBlankRawValue(value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  return false
}

function formatRawValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(formatRawValue).join(', ')
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function InfoItem({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode
  label: string
  value: string
}) {
  return (
    <div className="rounded-lg border border-gray-100 bg-gray-50/60 p-4">
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400">
        {icon}
        {label}
      </div>
      <p className="mt-1.5 text-sm font-medium text-gray-800">{value}</p>
    </div>
  )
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

  const order = new Map(RAW_COLUMN_ORDER.map((key, index) => [key, index]))
  const rawEntries = Object.entries(raw)
    .filter(([key, value]) => !key.startsWith('_') && !isBlankRawValue(value))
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

        <header className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm md:p-8">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="mt-1 rounded-full bg-primary/10 p-2 text-primary">
                <User size={22} aria-hidden="true" />
              </div>
              <div>
                <h1 className="font-serif text-2xl font-bold text-gray-900 md:text-3xl">
                  {displayName}
                </h1>
                <p className="mt-1 text-sm text-gray-500">Fiche d’archive</p>
              </div>
            </div>
            <ConflictBadge conflit={soldat.conflit} long />
          </div>

          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <InfoItem
              icon={<Calendar size={13} aria-hidden="true" />}
              label="Date de décès"
              value={formatDateDeces(soldat.date_deces)}
            />
            <InfoItem
              icon={<MapPin size={13} aria-hidden="true" />}
              label="Lieu de décès"
              value={soldat.lieu_deces || 'Non renseigné'}
            />
            <InfoItem
              icon={<FileText size={13} aria-hidden="true" />}
              label="Fichier source"
              value={soldat.source_file || 'Non renseigné'}
            />
            <InfoItem
              icon={<FileText size={13} aria-hidden="true" />}
              label="Identifiant source"
              value={soldat.source_id || 'Non renseigné'}
            />
          </div>

          <div className="mt-6 border-t border-gray-100 pt-5">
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
          </div>
        </header>

        <section className="mt-6 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm md:p-8">
          <details>
            <summary className="cursor-pointer font-semibold text-gray-800">
              Données brutes de la ligne source
            </summary>
            <p className="mt-2 text-sm text-gray-500">
              Toutes les colonnes du classeur Excel sont conservées, y compris celles qui ne sont
              pas affichées dans le résumé ci-dessus.
            </p>

            {rawEntries.length > 0 ? (
              <div className="mt-4 overflow-x-auto">
                <table className="min-w-full border-collapse text-sm">
                  <tbody>
                    {rawEntries.map(([key, value]) => (
                      <tr key={key} className="border-t border-gray-100 align-top">
                        <th className="w-1/3 py-2.5 pr-4 text-left font-medium text-gray-500">
                          {key}
                        </th>
                        <td className="py-2.5 text-gray-800">{formatRawValue(value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-3 text-sm text-gray-500">Aucune donnée brute enregistrée.</p>
            )}
          </details>
        </section>
      </main>
      <WikiFooter />
    </div>
  )
}
