'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Image from 'next/image'
import { X, ZoomIn } from 'lucide-react'
import type { SoldatTombImage } from '@/types/soldat'

interface SteleCardProps {
  images: SoldatTombImage[]
  steleSubject: string
}

export default function SteleCard({ images, steleSubject }: SteleCardProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const triggerRefs = useRef<Array<HTMLButtonElement | null>>([])
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const lastActiveRef = useRef<number | null>(null)

  const openAt = (index: number) => {
    lastActiveRef.current = index
    setActiveIndex(index)
  }

  const closeLightbox = useCallback(() => {
    const triggerIndex = lastActiveRef.current
    setActiveIndex(null)
    if (triggerIndex !== null) {
      window.requestAnimationFrame(() => {
        triggerRefs.current[triggerIndex]?.focus()
      })
    }
  }, [])

  useEffect(() => {
    if (activeIndex === null) return

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeLightbox()
        return
      }

      if (event.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button, [href], [tabindex]:not([tabindex="-1"])'
          )
        ).filter((element) => !element.hasAttribute('disabled'))

        if (focusable.length === 0) {
          event.preventDefault()
          return
        }

        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        const activeElement = document.activeElement

        if (event.shiftKey) {
          if (activeElement === first || !dialogRef.current.contains(activeElement)) {
            event.preventDefault()
            last.focus()
          }
        } else if (activeElement === last) {
          event.preventDefault()
          first.focus()
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [activeIndex, closeLightbox])

  if (images.length === 0) return null

  const activeImage = activeIndex !== null ? images[activeIndex] : null
  const activeTombType = activeImage?.tomb_type?.trim() || null
  const tombTypes = Array.from(
    new Set(
      images
        .map((image) => image.tomb_type?.trim())
        .filter((tombType): tombType is string => Boolean(tombType))
    )
  )

  return (
    <>
      <aside
        aria-labelledby="stele-card-title"
        className="mx-auto w-full max-w-[380px] rounded-2xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mx-0 lg:max-w-none lg:self-start"
      >
        <figure className="flex flex-col items-center">
          <div className="flex w-full flex-col items-center gap-4">
            {images.map((image, index) => (
              <button
                key={image.id}
                ref={(element) => {
                  triggerRefs.current[index] = element
                }}
                type="button"
                onClick={() => openAt(index)}
                aria-label={`Agrandir l’illustration de la stèle de ${steleSubject}`}
                aria-haspopup="dialog"
                aria-expanded={activeIndex === index}
                className="group relative block w-full max-w-[320px] cursor-zoom-in rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
              >
                <Image
                  src={image.url}
                  alt={`Illustration de la stèle de ${steleSubject}`}
                  width={246}
                  height={300}
                  sizes="(max-width: 380px) calc(100vw - 72px), 320px"
                  loading="lazy"
                  unoptimized
                  className="h-auto w-full rounded-xl border border-gray-200 bg-white object-contain shadow-sm transition group-hover:border-primary/40 group-hover:shadow-md"
                />
                <span className="pointer-events-none absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 rounded-full bg-white/95 px-2.5 py-1 text-[11px] font-semibold text-gray-700 shadow-sm ring-1 ring-gray-200">
                  <ZoomIn size={13} aria-hidden="true" />
                  Agrandir
                </span>
              </button>
            ))}
          </div>

          <figcaption className="mt-4 w-full text-center">
            <h2
              id="stele-card-title"
              className="font-serif text-base font-bold text-gray-900"
            >
              Stèle commémorative (illustration)
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-gray-500">
              Image d&apos;illustration générée à partir des informations de la fiche.
            </p>
            {tombTypes.length > 0 && (
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                {tombTypes.map((tombType) => (
                  <span
                    key={tombType}
                    title="Type de tombe"
                    className="inline-flex items-center rounded-full border border-gray-200 bg-gray-50 px-2.5 py-0.5 text-xs font-semibold text-gray-700"
                  >
                    <span className="sr-only">Type de tombe : </span>
                    {tombType}
                  </span>
                ))}
              </div>
            )}
          </figcaption>
        </figure>
      </aside>

      {activeIndex !== null && activeImage && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={closeLightbox}
        >
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="stele-lightbox-title"
            className="relative flex max-h-[92vh] w-full max-w-xl flex-col rounded-2xl bg-white p-4 shadow-2xl sm:p-6"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-3 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h2
                  id="stele-lightbox-title"
                  className="font-serif text-base font-bold text-gray-900 sm:text-lg"
                >
                  Stèle commémorative (illustration)
                </h2>
                <p className="mt-0.5 break-words text-xs text-gray-500 [overflow-wrap:anywhere]">
                  Illustration de la stèle de {steleSubject}
                </p>
              </div>
              <button
                ref={closeButtonRef}
                type="button"
                onClick={closeLightbox}
                aria-label="Fermer l’agrandissement de l’illustration"
                className="shrink-0 rounded-lg border border-gray-200 bg-white p-2 text-gray-600 transition hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>

            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border border-gray-200 bg-gray-50 p-2 sm:p-4">
              <Image
                src={activeImage.url}
                alt={`Illustration de la stèle de ${steleSubject}`}
                width={246}
                height={300}
                unoptimized
                className="h-auto max-h-[68vh] w-auto max-w-full rounded-lg object-contain"
                style={{ width: 'min(92vw, 492px)' }}
              />
            </div>

            <div className="mt-3 flex flex-col items-center gap-2 text-center">
              <p className="text-xs text-gray-500">
                Image d&apos;illustration générée à partir des informations de la fiche.
              </p>
              {activeTombType && (
                <span
                  title="Type de tombe"
                  className="inline-flex items-center rounded-full border border-gray-200 bg-gray-50 px-2.5 py-0.5 text-xs font-semibold text-gray-700"
                >
                  <span className="sr-only">Type de tombe : </span>
                  {activeTombType}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
