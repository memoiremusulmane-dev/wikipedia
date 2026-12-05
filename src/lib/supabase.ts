import { createClient, SupabaseClient } from '@supabase/supabase-js'

let _supabase: SupabaseClient | null = null
let _supabaseReadOnly: SupabaseClient | null = null

export function getSupabase(): SupabaseClient {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!url || !key) {
      throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY')
    }
    _supabase = createClient(url, key)
  }
  return _supabase
}

/**
 * Server-side client for public read-only pages. Uses the anon key when it is
 * configured so that reads go through the table's RLS SELECT policy. The
 * service-role key is only a fallback for deployments that have not added the
 * anon key yet; it is never sent to the browser.
 */
export function getSupabaseReadOnly(): SupabaseClient {
  if (!_supabaseReadOnly) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const key =
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!url || !key) {
      throw new Error(
        'Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY/SUPABASE_SERVICE_ROLE_KEY'
      )
    }
    _supabaseReadOnly = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  }
  return _supabaseReadOnly
}

// Backward-compatible export
export const supabase = new Proxy({} as SupabaseClient, {
  get(_, prop) {
    return (getSupabase() as any)[prop]
  },
})
