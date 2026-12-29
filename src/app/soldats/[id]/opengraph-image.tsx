import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { ImageResponse } from 'next/og'
import sharp from 'sharp'
import { getSoldat } from '@/lib/solda'
import { getDisplayName } from '@/lib/soldat-display'
import {
  OG_IMAGE_CONTENT_TYPE,
  OG_IMAGE_SIZE,
  SITE_NAME,
  getSoldatPreviewSubtitle,
} from '@/lib/soldat-preview'
import { CONFLIT_LABELS, type SoldatTombImage } from '@/types/soldat'

export const runtime = 'nodejs'
export const alt = `Aperçu de la fiche soldat — ${SITE_NAME}`
export const size = OG_IMAGE_SIZE
export const contentType = OG_IMAGE_CONTENT_TYPE

const FETCH_TIMEOUT_MS = 5000
const MAX_STELE_WIDTH = 246
const MAX_STELE_HEIGHT = 300
const MAX_FALLBACK_WIDTH = 300
const MAX_FALLBACK_HEIGHT = 190

const COLORS = {
  primary: '#037887',
  primarySoft: '#e3f1f2',
  panel: '#e8f4f5',
  background: '#f4f7f8',
  text: '#102a33',
  muted: '#45636c',
  border: '#d5e4e6',
  white: '#ffffff',
} as const

interface PreviewVisual {
  dataUrl: string
  width: number
  height: number
  displayWidth: number
  displayHeight: number
  kind: 'stele' | 'fallback'
}

function fitWithin(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number
): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    return { width: maxWidth, height: maxHeight }
  }

  const scale = Math.min(1, maxWidth / width, maxHeight / height)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

async function toPngDataUrl(
  input: Buffer
): Promise<{ dataUrl: string; width: number; height: number }> {
  const { data, info } = await sharp(input).png().toBuffer({ resolveWithObject: true })
  if (!info.width || !info.height) {
    throw new Error('Converted image has invalid dimensions')
  }

  return {
    dataUrl: `data:image/png;base64,${data.toString('base64')}`,
    width: info.width,
    height: info.height,
  }
}

async function loadSteleVisual(url: string): Promise<PreviewVisual | null> {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null

    const response = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (!response.ok) return null

    const imageBuffer = Buffer.from(await response.arrayBuffer())
    if (imageBuffer.byteLength === 0) return null

    const png = await toPngDataUrl(imageBuffer)
    const display = fitWithin(png.width, png.height, MAX_STELE_WIDTH, MAX_STELE_HEIGHT)

    return {
      ...png,
      displayWidth: display.width,
      displayHeight: display.height,
      kind: 'stele',
    }
  } catch (error) {
    console.error(
      '[opengraph-image] Unable to load stele image:',
      error instanceof Error ? error.message : 'unknown error'
    )
    return null
  }
}

async function loadFallbackVisual(): Promise<PreviewVisual | null> {
  try {
    const filePath = path.join(process.cwd(), 'public', 'logofrance.png')
    const input = await readFile(filePath)
    const png = await toPngDataUrl(input)
    const display = fitWithin(png.width, png.height, MAX_FALLBACK_WIDTH, MAX_FALLBACK_HEIGHT)

    return {
      ...png,
      displayWidth: display.width,
      displayHeight: display.height,
      kind: 'fallback',
    }
  } catch (error) {
    console.error(
      '[opengraph-image] Unable to load fallback illustration:',
      error instanceof Error ? error.message : 'unknown error'
    )
    return null
  }
}

async function loadPreviewVisual(images: SoldatTombImage[]): Promise<PreviewVisual | null> {
  for (const image of images) {
    if (!image.url) continue
    const visual = await loadSteleVisual(image.url)
    if (visual) return visual
  }

  return loadFallbackVisual()
}

function getNameFontSize(displayName: string): number {
  if (displayName.length <= 22) return 72
  if (displayName.length <= 34) return 60
  if (displayName.length <= 48) return 50
  return 42
}

export default async function OpengraphImage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const soldat = await getSoldat(id)

  if (!soldat) {
    return new Response('Not Found', { status: 404 })
  }

  const displayName = getDisplayName(soldat)
  const conflictLabel = CONFLIT_LABELS[soldat.conflit]
  const subtitle = getSoldatPreviewSubtitle(soldat)
  const visual = await loadPreviewVisual(soldat.tomb_images)
  const nameFontSize = getNameFontSize(displayName)

  return new ImageResponse(
    (
      <div
        style={{
          width: '1200px',
          height: '630px',
          display: 'flex',
          backgroundColor: COLORS.background,
          color: COLORS.text,
          fontFamily: 'sans-serif',
        }}
      >
        <div
          style={{
            width: '20px',
            height: '630px',
            display: 'flex',
            backgroundColor: COLORS.primary,
          }}
        />

        <div
          style={{
            flex: 1,
            height: '630px',
            display: 'flex',
            flexDirection: 'column',
            padding: '46px 56px 40px 56px',
          }}
        >
          <div
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <div
                style={{
                  width: '14px',
                  height: '14px',
                  borderRadius: '999px',
                  backgroundColor: COLORS.primary,
                  marginRight: '14px',
                  display: 'flex',
                }}
              />
              <div
                style={{
                  display: 'flex',
                  fontSize: '25px',
                  letterSpacing: '3px',
                  textTransform: 'uppercase',
                  color: COLORS.primary,
                }}
              >
                {SITE_NAME}
              </div>
            </div>

            <div style={{ display: 'flex', fontSize: '21px', color: COLORS.muted }}>
              Fiche soldat
            </div>
          </div>

          <div
            style={{
              flex: 1,
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              paddingTop: '18px',
            }}
          >
            <div
              style={{
                width: '640px',
                display: 'flex',
                flexDirection: 'column',
                marginRight: '42px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignSelf: 'flex-start',
                  backgroundColor: COLORS.primarySoft,
                  color: COLORS.primary,
                  borderRadius: '999px',
                  padding: '10px 20px',
                  fontSize: '23px',
                  marginBottom: '24px',
                }}
              >
                {conflictLabel}
              </div>

              <div
                style={{
                  display: 'flex',
                  fontSize: `${nameFontSize}px`,
                  lineHeight: 1.08,
                  color: COLORS.text,
                  fontWeight: 700,
                  wordBreak: 'break-word',
                }}
              >
                {displayName}
              </div>

              <div
                style={{
                  display: 'flex',
                  marginTop: '26px',
                  fontSize: '27px',
                  lineHeight: 1.35,
                  color: COLORS.muted,
                }}
              >
                {subtitle}
              </div>
            </div>

            <div
              style={{
                width: '360px',
                height: '452px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: COLORS.panel,
                borderRadius: '30px',
                padding: '24px',
              }}
            >
              {visual ? (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    backgroundColor: COLORS.white,
                    border: `1px solid ${COLORS.border}`,
                    borderRadius: '22px',
                    padding: '26px 28px 20px 28px',
                  }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={visual.dataUrl}
                    width={visual.displayWidth}
                    height={visual.displayHeight}
                    alt=""
                    style={{
                      width: `${visual.displayWidth}px`,
                      height: `${visual.displayHeight}px`,
                      objectFit: 'contain',
                      borderRadius: visual.kind === 'stele' ? '14px' : '8px',
                      display: 'flex',
                    }}
                  />
                  <div
                    style={{
                      display: 'flex',
                      marginTop: '14px',
                      fontSize: '17px',
                      color: COLORS.muted,
                      textAlign: 'center',
                    }}
                  >
                    {visual.kind === 'stele'
                      ? 'Stèle commémorative (illustration)'
                      : 'Fiche d’archive'}
                  </div>
                </div>
              ) : (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    textAlign: 'center',
                    color: COLORS.primary,
                  }}
                >
                  <div style={{ display: 'flex', fontSize: '30px', fontWeight: 700 }}>
                    {SITE_NAME}
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      marginTop: '12px',
                      fontSize: '19px',
                      color: COLORS.muted,
                    }}
                  >
                    Fiche d’archive
                  </div>
                </div>
              )}
            </div>
          </div>

          <div
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              borderTop: `1px solid ${COLORS.border}`,
              paddingTop: '16px',
              fontSize: '20px',
              color: COLORS.muted,
            }}
          >
            <div style={{ display: 'flex' }}>Histoire et mémoire des soldats musulmans</div>
            <div style={{ display: 'flex', color: COLORS.primary }}>
              memoiremusulmane.fr
            </div>
          </div>
        </div>
      </div>
    ),
    {
      ...OG_IMAGE_SIZE,
      headers: {
        'Cache-Control': 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
      },
    }
  )
}
