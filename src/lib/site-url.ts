const DEVELOPMENT_FALLBACK_URL = 'http://localhost:3000'
const PRODUCTION_FALLBACK_URL = 'https://www.memoiremusulmane.fr'

/**
 * Validate and normalize a public website URL.
 * Returns null for missing, malformed or non-HTTP(S) values.
 */
export function normalizeSiteUrl(value: string | null | undefined): string | null {
  if (!value) return null

  const trimmed = value.trim()
  if (!trimmed) return null

  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (!url.hostname) return null
    if (url.username || url.password) return null

    url.search = ''
    url.hash = ''
    const pathname = url.pathname.replace(/\/+$/, '')
    return `${url.origin}${pathname}`
  } catch {
    return null
  }
}

/**
 * Canonical public site URL.
 *
 * Production never falls back to localhost: if NEXT_PUBLIC_SITE_URL is missing
 * or invalid, the known production domain is used and a warning is logged.
 * Development uses localhost only when no valid URL is configured.
 */
export function getSiteUrl(): string {
  const configured = normalizeSiteUrl(process.env.NEXT_PUBLIC_SITE_URL)
  if (configured) return configured

  if (process.env.NODE_ENV === 'production') {
    console.warn(
      '[site-url] NEXT_PUBLIC_SITE_URL is missing or invalid; using the default production URL.'
    )
    return PRODUCTION_FALLBACK_URL
  }

  return DEVELOPMENT_FALLBACK_URL
}

export function getAbsoluteUrl(pathname = '/'): string {
  const base = getSiteUrl()
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`
  return `${base}${normalizedPath}`
}
