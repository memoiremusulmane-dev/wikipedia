import { getSupabaseReadOnly } from './supabase'
import { isConflit, type Soldat, type SoldatListItem } from '@/types/soldat'

export const SOLDA_PAGE_SIZE = 25

const LIST_COLUMNS =
  'id, conflit, nom, prenom, date_deces, lieu_deces, fiche_url, sepulture_url'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface SoldatFilters {
  conflit?: string | null
  q?: string | null
  page?: number
}

export interface SoldatListResult {
  soldats: SoldatListItem[]
  total: number
  page: number
  error: string | null
}

/**
 * Remove characters that have a meaning in a PostgREST `or` filter and cap
 * the term length. Accents, apostrophes and hyphens are kept for names.
 */
export function sanitizeSearchTerm(input: string): string {
  return input
    .trim()
    .replace(/[%_,()"\\*]/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .trim()
}

export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

export function getDisplayName(soldat: { nom: string | null; prenom: string | null }): string {
  const parts = [soldat.nom, soldat.prenom].filter(
    (part): part is string => Boolean(part && part.trim())
  )
  return parts.length > 0 ? parts.join(' ') : 'Nom inconnu'
}

export function formatDateDeces(value: string | null): string {
  if (!value) return 'Date de décès inconnue'

  const fullDate = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (fullDate) return `${fullDate[3]}/${fullDate[2]}/${fullDate[1]}`

  const monthAndYear = value.match(/^(\d{4})-(\d{2})$/)
  if (monthAndYear) return `${monthAndYear[2]}/${monthAndYear[1]}`

  return value
}

export async function getSoldats(filters: SoldatFilters = {}): Promise<SoldatListResult> {
  const conflit = isConflit(filters.conflit) ? filters.conflit : null
  const term = sanitizeSearchTerm(filters.q || '')
  const page = Math.max(1, Math.floor(filters.page || 1))
  const from = (page - 1) * SOLDA_PAGE_SIZE
  const to = from + SOLDA_PAGE_SIZE - 1

  try {
    const supabase = getSupabaseReadOnly()
    // The exact count reads the narrow materialized view. The page query keeps
    // reading the full table so the public result shape and ordering are
    // unchanged. Running both in parallel hides the count latency.
    let countQuery = supabase
      .from('solda_search_mv')
      .select('id', { count: 'exact', head: true })
    let pageQuery = supabase.from('solda').select(LIST_COLUMNS)

    if (conflit) {
      countQuery = countQuery.eq('conflit', conflit)
      pageQuery = pageQuery.eq('conflit', conflit)
    }
    if (term) {
      const filter = `nom.ilike."%${term}%",prenom.ilike."%${term}%"`
      countQuery = countQuery.or(filter)
      pageQuery = pageQuery.or(filter)
    }

    const [countResult, pageResult] = await Promise.all([
      countQuery,
      pageQuery
        .order('nom', { ascending: true, nullsFirst: false })
        .order('prenom', { ascending: true, nullsFirst: false })
        .range(from, to),
    ])
    const total = countResult.count

    if (countResult.error) {
      console.error('[getSoldats] Supabase count error:', {
        message: countResult.error.message,
        code: countResult.error.code,
        details: countResult.error.details,
        hint: countResult.error.hint,
      })
    } else if (total === null) {
      console.error('[getSoldats] Supabase count error:', {
        message: 'Exact count missing from solda_search_mv response',
        code: null,
        details: null,
        hint: 'PostgREST did not return a Content-Range count for count=exact.',
      })
    }
    if (pageResult.error) {
      console.error('[getSoldats] Supabase error:', {
        message: pageResult.error.message,
        code: pageResult.error.code,
        details: pageResult.error.details,
        hint: pageResult.error.hint,
      })
    }

    if (countResult.error || pageResult.error || total === null) {
      return {
        soldats: [],
        total: 0,
        page,
        error: 'Impossible de charger les soldats pour le moment.',
      }
    }

    return {
      soldats: (pageResult.data ?? []) as SoldatListItem[],
      total,
      page,
      error: null,
    }
  } catch (error) {
    console.error(
      'Unable to initialise Supabase for solda:',
      error instanceof Error ? error.message : error
    )
    return {
      soldats: [],
      total: 0,
      page,
      error: 'La base de données des soldats n’est pas disponible.',
    }
  }
}

export async function getSoldat(id: string): Promise<Soldat | null> {
  if (!UUID_RE.test(id)) return null

  try {
    const supabase = getSupabaseReadOnly()
    const { data, error } = await supabase
      .from('solda')
      .select('*')
      .eq('id', id)
      .maybeSingle()

    if (error) {
      console.error('Unable to load solda record:', error.message)
      return null
    }

    return (data as Soldat | null) ?? null
  } catch (error) {
    console.error(
      'Unable to initialise Supabase for solda:',
      error instanceof Error ? error.message : error
    )
    return null
  }
}
