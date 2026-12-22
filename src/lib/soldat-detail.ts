const FRENCH_MONTHS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
]

export const RAW_COLUMN_ORDER = [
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

export interface DetailField {
  label: string
  value: string
}

export interface DetailSection {
  id: string
  title: string
  fields: DetailField[]
}

/**
 * Convert a raw cell value into displayable text. Empty values become null so
 * they can be omitted from the organised detail sections.
 */
export function rawValueToText(value: unknown): string | null {
  if (value === null || value === undefined) return null

  if (typeof value === 'string') {
    const text = value.trim()
    return text ? text : null
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }

  if (Array.isArray(value)) {
    const parts = value
      .map((item) => rawValueToText(item))
      .filter((item): item is string => Boolean(item))
    return parts.length > 0 ? parts.join(', ') : null
  }

  if (typeof value === 'object') {
    const parts = Object.entries(value as Record<string, unknown>)
      .map(([key, nestedValue]) => {
        const text = rawValueToText(nestedValue)
        return text ? `${key} : ${text}` : null
      })
      .filter((item): item is string => Boolean(item))
    return parts.length > 0 ? parts.join('; ') : null
  }

  return String(value)
}

/**
 * Format ISO-like dates in French without inventing missing precision.
 * `1943-11-16` → `16 novembre 1943`, `1943-11` → `novembre 1943`,
 * `1920` → `1920`. Non-date values are returned trimmed as-is.
 */
export function formatSoldatDate(value: unknown): string | null {
  if (value === null || value === undefined) return null

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return String(value)
  }

  if (typeof value !== 'string') return rawValueToText(value)

  const text = value.trim()
  if (!text) return null

  const match = text.match(/^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/)
  if (!match) return text

  const yearText = match[1]
  const year = Number(yearText)
  const monthText = match[2]
  const dayText = match[3]

  if (!monthText) return yearText

  const month = Number(monthText)
  if (!Number.isInteger(month) || month < 1 || month > 12) return text
  const monthLabel = FRENCH_MONTHS[month - 1]

  if (!dayText) return `${monthLabel} ${yearText}`

  const day = Number(dayText)
  if (!Number.isInteger(day) || day < 1 || day > 31) return text

  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return text
  }

  return `${day} ${monthLabel} ${yearText}`
}

/** Join non-empty place parts without duplicating identical values. */
export function formatSoldatPlace(parts: unknown[]): string | null {
  const values: string[] = []
  for (const part of parts) {
    const text = rawValueToText(part)
    if (text && !values.includes(text)) values.push(text)
  }
  return values.length > 0 ? values.join(', ') : null
}

function firstAvailable(primary: unknown, fallback: unknown): unknown {
  return rawValueToText(primary) !== null ? primary : fallback
}

function addField(
  fields: DetailField[],
  label: string,
  value: unknown,
  options: { date?: boolean } = {}
) {
  const text = options.date ? formatSoldatDate(value) : rawValueToText(value)
  if (text !== null) fields.push({ label, value: text })
}

export function buildSoldatDetailSections(input: {
  raw_data: Record<string, unknown> | null
  date_deces: string | null
  lieu_deces: string | null
}): DetailSection[] {
  const raw = input.raw_data ?? {}

  const deathFields: DetailField[] = []
  addField(
    deathFields,
    'Date de décès',
    firstAvailable(raw['Date de décès'], input.date_deces),
    { date: true }
  )
  addField(deathFields, 'Lieu de décès', firstAvailable(raw['Lieu de décès'], input.lieu_deces))
  addField(deathFields, 'Département de décès', raw['Département de décès'])
  addField(deathFields, 'Pays de décès', raw['Pays de décès'])
  addField(deathFields, 'Mention', raw['Mention'])

  const birthFields: DetailField[] = []
  addField(birthFields, 'Date de naissance', raw['Date de naissance'], { date: true })
  addField(birthFields, 'Lieu de naissance', raw['Lieu de naissance'])
  addField(birthFields, 'Département de naissance', raw['Département de naissance'])
  addField(birthFields, 'Pays de naissance', raw['Pays de naissance'])
  addField(birthFields, 'Classe', raw['Classe'])
  addField(birthFields, 'Matricule', raw['Matricule'])
  addField(birthFields, 'Bureau de recrutement', raw['Bureau de recrutement'])
  addField(birthFields, 'Grade', raw['Grade'])
  addField(birthFields, 'Unité', raw['Unité'])

  const burialFields: DetailField[] = []
  addField(burialFields, 'Cimetière', raw['Cimetière'])
  addField(burialFields, 'Commune', raw['Commune'])
  addField(burialFields, 'Sépulture - Département', raw['Sépulture - Département'])
  addField(burialFields, 'Sépulture - Pays', raw['Sépulture - Pays'])
  addField(burialFields, 'Carré', raw['Carré'])
  addField(burialFields, 'Rang', raw['Rang'])
  addField(burialFields, 'Tombe', raw['Tombe'])
  addField(burialFields, 'Type de tombe', raw['Type de tombe'])

  return (
    [
      { id: 'deces', title: 'Décès', fields: deathFields },
      { id: 'naissance-recrutement', title: 'Naissance et recrutement', fields: birthFields },
      { id: 'sepulture', title: 'Sépulture', fields: burialFields },
    ] satisfies DetailSection[]
  ).filter((section) => section.fields.length > 0)
}

/**
 * Every original column is kept for the collapsible source section, including
 * internal metadata columns that are hidden from the default presentation.
 */
export function getSortedRawEntries(
  raw: Record<string, unknown>
): Array<[string, unknown]> {
  const order = new Map(RAW_COLUMN_ORDER.map((key, index) => [key, index]))
  return Object.entries(raw).sort(([left], [right]) => {
    const leftIndex = order.get(left)
    const rightIndex = order.get(right)
    if (leftIndex !== undefined && rightIndex !== undefined) return leftIndex - rightIndex
    if (leftIndex !== undefined) return -1
    if (rightIndex !== undefined) return 1
    return left.localeCompare(right, 'fr')
  })
}
