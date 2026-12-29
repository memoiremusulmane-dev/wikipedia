import { formatDateDeces } from './solda'
import { getDisplayName } from './soldat-display'
import { CONFLIT_LABELS, type SoldatDetail } from '@/types/soldat'

export const SITE_NAME = 'Mémoire Musulmane'
export const OG_IMAGE_SIZE = { width: 1200, height: 630 } as const
export const OG_IMAGE_CONTENT_TYPE = 'image/png'
export const OG_IMAGE_PATH = 'opengraph-image'

type PreviewSoldat = Pick<
  SoldatDetail,
  'nom' | 'prenom' | 'conflit' | 'date_deces' | 'lieu_deces'
>

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value
  return `${value.slice(0, maxLength - 1).trimEnd()}…`
}

export function getSoldatDocumentTitle(soldat: PreviewSoldat): string {
  return `${getDisplayName(soldat)} — Fiche soldat | ${SITE_NAME}`
}

export function getSoldatSocialTitle(soldat: PreviewSoldat): string {
  return `${getDisplayName(soldat)} — Fiche soldat`
}

export function getSoldatDescription(soldat: PreviewSoldat): string {
  const displayName = getDisplayName(soldat)
  const conflitLabel = CONFLIT_LABELS[soldat.conflit]
  const datePart = soldat.date_deces
    ? ` Décédé le ${formatDateDeces(soldat.date_deces)}.`
    : ''

  return `Fiche de ${displayName}, soldat musulman de la ${conflitLabel}.${datePart} Découvrez son parcours et sa sépulture sur ${SITE_NAME}.`
}

export function getSoldatPreviewSubtitle(soldat: PreviewSoldat): string {
  const parts: string[] = []

  if (soldat.date_deces) {
    parts.push(`Décédé le ${formatDateDeces(soldat.date_deces)}`)
  }

  const lieuDeces = soldat.lieu_deces?.trim()
  if (lieuDeces) {
    parts.push(truncate(lieuDeces, 48))
  }

  return parts.length > 0 ? parts.join(' · ') : 'Fiche d’archive'
}

export function getSoldatPreviewImageAlt(soldat: Pick<SoldatDetail, 'nom' | 'prenom'>): string {
  return `Aperçu de la fiche de ${getDisplayName(soldat)} — ${SITE_NAME}`
}

export function getSoldatOgImagePath(id: string): string {
  return `/soldats/${id}/${OG_IMAGE_PATH}`
}
