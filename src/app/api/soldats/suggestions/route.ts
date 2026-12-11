import { NextResponse } from 'next/server'
import {
  getSoldatSuggestions,
  sanitizeSearchTerm,
  SOLDA_SUGGESTION_MIN_LENGTH,
} from '@/lib/solda'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const q = sanitizeSearchTerm(searchParams.get('q') || '')
  const conflit = searchParams.get('conflit')

  if (q.length < SOLDA_SUGGESTION_MIN_LENGTH) {
    return NextResponse.json({ suggestions: [] })
  }

  const suggestions = await getSoldatSuggestions({ q, conflit })
  return NextResponse.json({ suggestions })
}
