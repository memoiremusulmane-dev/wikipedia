/** @type {import('next').NextConfig} */

function getSupabaseRemotePattern() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!supabaseUrl) return null
  try {
    const parsed = new URL(supabaseUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return {
      protocol: parsed.protocol.replace(':', ''),
      hostname: parsed.hostname,
      pathname: '/storage/v1/object/public/soldier-tombs/**',
    }
  } catch {
    return null
  }
}

const supabasePattern = getSupabaseRemotePattern()

const nextConfig = {
  images: supabasePattern ? { remotePatterns: [supabasePattern] } : {},
}

module.exports = nextConfig
