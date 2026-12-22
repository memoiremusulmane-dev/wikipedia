import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import WikiHeader from '@/components/WikiHeader'
import WikiFooter from '@/components/WikiFooter'
import SoldatSummaryCard from '@/components/SoldatSummaryCard'
import SoldatDetailsCard from '@/components/SoldatDetailsCard'
import SteleCard from '@/components/SteleCard'
import { getDisplayName, getSoldat, safeHttpUrl } from '@/lib/solda'
import { buildSoldatDetailSections, getSortedRawEntries } from '@/lib/soldat-detail'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export const metadata = {
  title: 'Fiche soldat - Musulmans Français',
  description: 'Fiche d’un soldat musulman importée des classeurs historiques.',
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

  const sections = buildSoldatDetailSections(soldat)
  const rawEntries = getSortedRawEntries(raw)
  const hasStele = soldat.tomb_images.length > 0

  return (
    <div className="min-h-screen bg-[#f5f6f8]">
      <WikiHeader />
      <main className="mx-auto max-w-5xl px-4 py-8 md:px-8">
        <nav
          className="mb-6 flex min-w-0 items-center gap-2 text-sm text-gray-500"
          aria-label="Fil d’Ariane"
        >
          <Link href="/" className="shrink-0 text-primary hover:underline">
            Accueil
          </Link>
          <span className="shrink-0 text-gray-300" aria-hidden="true">›</span>
          <Link href="/soldats" className="shrink-0 text-primary hover:underline">
            Soldats musulmans
          </Link>
          <span className="shrink-0 text-gray-300" aria-hidden="true">›</span>
          <span className="min-w-0 truncate text-gray-700">{displayName}</span>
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

        <div
          className={`grid grid-cols-1 gap-6 ${
            hasStele ? 'lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start' : ''
          }`}
        >
          <SoldatSummaryCard
            soldat={soldat}
            displayName={displayName}
            ficheUrl={ficheUrl}
            sepultureUrl={sepultureUrl}
          />

          {hasStele && (
            <SteleCard images={soldat.tomb_images} steleSubject={steleSubject} />
          )}

          <SoldatDetailsCard sections={sections} rawEntries={rawEntries} />
        </div>
      </main>
      <WikiFooter />
    </div>
  )
}
