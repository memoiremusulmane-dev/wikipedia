import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, User } from 'lucide-react'
import WikiHeader from '@/components/WikiHeader'
import WikiFooter from '@/components/WikiFooter'
import ConflictBadge from '@/components/ConflictBadge'
import SoldatDetailsCard from '@/components/SoldatDetailsCard'
import SteleCard from '@/components/SteleCard'
import { getDisplayName, getSoldat } from '@/lib/solda'
import { buildSoldatDetailSections, getSortedRawEntries } from '@/lib/soldat-detail'
import { getAbsoluteUrl } from '@/lib/site-url'
import {
  OG_IMAGE_CONTENT_TYPE,
  OG_IMAGE_SIZE,
  SITE_NAME,
  getSoldatDescription,
  getSoldatDocumentTitle,
  getSoldatOgImagePath,
  getSoldatPreviewImageAlt,
  getSoldatSocialTitle,
} from '@/lib/soldat-preview'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>
}): Promise<Metadata> {
  const { id } = await params
  const soldat = await getSoldat(id)

  if (!soldat) {
    return {
      title: `Fiche soldat introuvable | ${SITE_NAME}`,
      description: 'Cette fiche de soldat n’existe pas ou n’est plus disponible.',
    }
  }

  const title = getSoldatDocumentTitle(soldat)
  const socialTitle = getSoldatSocialTitle(soldat)
  const description = getSoldatDescription(soldat)
  const canonicalUrl = getAbsoluteUrl(`/soldats/${soldat.id}`)
  const imageUrl = getAbsoluteUrl(getSoldatOgImagePath(soldat.id))
  const imageAlt = getSoldatPreviewImageAlt(soldat)

  return {
    title,
    description,
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title: socialTitle,
      description,
      url: canonicalUrl,
      siteName: SITE_NAME,
      locale: 'fr_FR',
      type: 'website',
      images: [
        {
          url: imageUrl,
          width: OG_IMAGE_SIZE.width,
          height: OG_IMAGE_SIZE.height,
          type: OG_IMAGE_CONTENT_TYPE,
          alt: imageAlt,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: socialTitle,
      description,
      images: [
        {
          url: imageUrl,
          width: OG_IMAGE_SIZE.width,
          height: OG_IMAGE_SIZE.height,
          alt: imageAlt,
        },
      ],
    },
  }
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

        <header className="mb-6 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm md:p-8">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <div className="mt-1 shrink-0 rounded-full bg-primary/10 p-2 text-primary">
                <User size={22} aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h1 className="break-words font-serif text-2xl font-bold text-gray-900 [overflow-wrap:anywhere] md:text-3xl">
                  {displayName}
                </h1>
                <p className="mt-1 text-sm text-gray-500">Fiche d’archive</p>
              </div>
            </div>
            <div className="shrink-0 self-end sm:self-start sm:pt-0.5">
              <ConflictBadge conflit={soldat.conflit} long />
            </div>
          </div>
        </header>

        <div
          className={`grid grid-cols-1 gap-6 ${
            hasStele ? 'md:grid-cols-[minmax(0,1fr)_380px] md:items-start' : ''
          }`}
        >
          <SoldatDetailsCard sections={sections} rawEntries={rawEntries} />

          {hasStele && (
            <SteleCard images={soldat.tomb_images} steleSubject={steleSubject} />
          )}
        </div>
      </main>
      <WikiFooter />
    </div>
  )
}
