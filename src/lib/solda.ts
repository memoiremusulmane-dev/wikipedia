import { cache } from 'react'
import { getSupabaseReadOnly } from './supabase'
import { getDisplayName } from './soldat-display'
import {
  SOLDA_PAGE_SIZE,
  SOLDA_SUGGESTION_LIMIT,
  SOLDA_SUGGESTION_MIN_LENGTH,
} from './soldat-config'
import {
  isConflit,
  type Soldat,
  type SoldatDetail,
  type SoldatListItem,
  type SoldatSuggestion,
  type SoldatTombImage,
} from '@/types/soldat'

export { getDisplayName }
export {
  SOLDA_PAGE_SIZE,
  SOLDA_SUGGESTION_LIMIT,
  SOLDA_SUGGESTION_MIN_LENGTH,
} from './soldat-config'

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

export interface SoldatSuggestionFilters {
  conflit?: string | null
  q?: string | null
  limit?: number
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

/**
 * Shared PostgREST filter used by the paginated search and the autocomplete
 * suggestions, so both always match the same nom/prenom fields.
 */
function buildSoldatNameFilter(term: string): string {
  return `nom.ilike."%${term}%",prenom.ilike."%${term}%"`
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
      const filter = buildSoldatNameFilter(term)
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

/**
 * Lightweight autocomplete query. It reads the narrow, trigram-indexed
 * solda_search_mv view (the same source as the exact search count) and fetches
 * only the fields shown in the dropdown. The limit is capped so a keystroke can
 * never trigger an unbounded scan/response.
 */
export async function getSoldatSuggestions(
  filters: SoldatSuggestionFilters = {}
): Promise<SoldatSuggestion[]> {
  const term = sanitizeSearchTerm(filters.q || '')
  if (term.length < SOLDA_SUGGESTION_MIN_LENGTH) return []

  const conflit = isConflit(filters.conflit) ? filters.conflit : null
  const limit = Math.min(
    Math.max(1, Math.floor(filters.limit ?? SOLDA_SUGGESTION_LIMIT)),
    SOLDA_SUGGESTION_LIMIT
  )

  try {
    const supabase = getSupabaseReadOnly()
    let query = supabase.from('solda_search_mv').select('id, conflit, nom, prenom')

    if (conflit) query = query.eq('conflit', conflit)

    const { data, error } = await query
      .or(buildSoldatNameFilter(term))
      .order('nom', { ascending: true, nullsFirst: false })
      .order('prenom', { ascending: true, nullsFirst: false })
      .order('id', { ascending: true })
      .limit(limit)

    if (error) {
      console.error('[getSoldatSuggestions] Supabase error:', {
        message: error.message,
        code: error.code,
        details: error.details,
        hint: error.hint,
      })
      return []
    }

    // The import can contain several rows with the same name and conflict.
    // Collapse those duplicate choices while keeping the first database-ordered
    // record (the selected suggestion still links to a real soldier).
    const seen = new Set<string>()
    return ((data ?? []) as SoldatSuggestion[]).filter(suggestion => {
      const key = `${suggestion.conflit}\u0000${getDisplayName(suggestion).toLowerCase()}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  } catch (error) {
    console.error(
      'Unable to initialise Supabase for solda suggestions:',
      error instanceof Error ? error.message : error
    )
    return []
  }
}

const TOMB_IMAGE_COLUMNS = 'id, storage_path, tomb_type, position'

async function loadSoldat(id: string): Promise<SoldatDetail | null> {
  if (!UUID_RE.test(id)) return null

  try {
    const supabase = getSupabaseReadOnly()
    // Fetch the soldier and its illustrations in the same server-side load,
    // using the public/read-only client only. Images are ordered by position.
    const [soldierResult, imagesResult] = await Promise.all([
      supabase.from('solda').select('*').eq('id', id).maybeSingle(),
      supabase
        .from('solda_tomb_images')
        .select(TOMB_IMAGE_COLUMNS)
        .eq('soldier_id', id)
        .order('position', { ascending: true })
        .order('id', { ascending: true }),
    ])

    if (soldierResult.error) {
      console.error('Unable to load solda record:', soldierResult.error.message)
      return null
    }
    if (!soldierResult.data) return null

    let tombImages: SoldatTombImage[] = []
    if (imagesResult.error) {
      // A missing/broken illustrations query must never break a soldier page.
      console.error('[getSoldat] Supabase tomb images error:', {
        message: imagesResult.error.message,
        code: imagesResult.error.code,
        details: imagesResult.error.details,
        hint: imagesResult.error.hint,
      })
    } else {
      const storage = supabase.storage.from('soldier-tombs')
      tombImages = ((imagesResult.data ?? []) as Array<{
        id: string
        storage_path: string
        tomb_type: string | null
        position: number
      }>)
        .filter((image) => Boolean(image.storage_path))
        .map((image) => ({
          id: image.id,
          storage_path: image.storage_path,
          tomb_type: image.tomb_type,
          position: image.position,
          url: storage.getPublicUrl(image.storage_path).data.publicUrl,
        }))
    }

    return {
      ...(soldierResult.data as Soldat),
      tomb_images: tombImages,
    }
  } catch (error) {
    console.error(
      'Unable to initialise Supabase for solda:',
      error instanceof Error ? error.message : error
    )
    return null
  }
}

// Request-scoped deduplication (generateMetadata + page share one request).
export const getSoldat = cache(loadSoldat)
