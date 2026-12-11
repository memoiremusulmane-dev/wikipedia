'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Search } from 'lucide-react'
import ConflictBadge from '@/components/ConflictBadge'
import { getDisplayName } from '@/lib/soldat-display'
import {
  SOLDA_SUGGESTION_LIMIT,
  SOLDA_SUGGESTION_MIN_LENGTH,
} from '@/lib/soldat-config'
import type { Conflit, SoldatSuggestion } from '@/types/soldat'

const DEBOUNCE_MS = 250

interface SoldatSearchInputProps {
  defaultValue: string
  conflit: Conflit | null
}

export default function SoldatSearchInput({
  defaultValue,
  conflit,
}: SoldatSearchInputProps) {
  const router = useRouter()
  const listboxId = useId()
  const containerRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState(defaultValue)
  const [suggestions, setSuggestions] = useState<SoldatSuggestion[]>([])
  const [isOpen, setIsOpen] = useState(false)
  const [isFocused, setIsFocused] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)

  function getOptionId(index: number): string {
    return `${listboxId}-option-${index}`
  }

  // Keep the controlled input in sync with server-side filter/search navigation
  // (for example the "Réinitialiser" link or a normal form submit).
  useEffect(() => {
    setQuery(defaultValue)
    setSuggestions([])
    setIsOpen(false)
    setActiveIndex(-1)
  }, [defaultValue])

  // Suggestions are tied to the active conflict filter: clear the previous
  // conflict's results when the filter changes.
  useEffect(() => {
    setSuggestions([])
    setIsOpen(false)
    setActiveIndex(-1)
  }, [conflit])

  // Close the dropdown when the user clicks outside of the search box.
  useEffect(() => {
    function handleClickOutside(event: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false)
        setActiveIndex(-1)
      }
    }

    document.addEventListener('pointerdown', handleClickOutside)
    return () => document.removeEventListener('pointerdown', handleClickOutside)
  }, [])

  // Debounced suggestions. Requests are aborted as soon as the query or the
  // conflict filter changes, so only the latest keystrokes can update the list.
  useEffect(() => {
    const term = query.trim()

    if (term.length < SOLDA_SUGGESTION_MIN_LENGTH) {
      setSuggestions([])
      setIsOpen(false)
      setIsLoading(false)
      setActiveIndex(-1)
      return
    }

    // Keep the current list visible when focus moves to a suggestion on touch
    // devices; the click/outside handlers decide when to close it.
    if (!isFocused) {
      setIsLoading(false)
      return
    }

    const controller = new AbortController()
    const timeout = setTimeout(async () => {
      setIsLoading(true)

      try {
        const params = new URLSearchParams({ q: term })
        if (conflit) params.set('conflit', conflit)

        const response = await fetch(`/api/soldats/suggestions?${params.toString()}`, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        })

        if (!response.ok) {
          throw new Error(`Suggestions request failed with HTTP ${response.status}`)
        }

        const data = await response.json()
        const nextSuggestions: SoldatSuggestion[] = Array.isArray(data?.suggestions)
          ? data.suggestions.slice(0, SOLDA_SUGGESTION_LIMIT)
          : []

        setSuggestions(nextSuggestions)
        setIsOpen(nextSuggestions.length > 0)
        setActiveIndex(-1)
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error('Unable to load soldier suggestions:', error)
          setSuggestions([])
          setIsOpen(false)
          setActiveIndex(-1)
        }
      } finally {
        if (!controller.signal.aborted) setIsLoading(false)
      }
    }, DEBOUNCE_MS)

    return () => {
      clearTimeout(timeout)
      controller.abort()
    }
  }, [query, conflit, isFocused])

  function handleChange(event: React.ChangeEvent<HTMLInputElement>) {
    const value = event.target.value
    setQuery(value)
    setActiveIndex(-1)
    setIsOpen(false)
    if (value.trim().length < SOLDA_SUGGESTION_MIN_LENGTH) {
      setSuggestions([])
    }
  }

  function handleSelect(suggestion: SoldatSuggestion) {
    setIsOpen(false)
    setSuggestions([])
    setActiveIndex(-1)
    router.push(`/soldats/${suggestion.id}`)
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      if (!isOpen || suggestions.length === 0) return
      event.preventDefault()
      setActiveIndex(current => (current + 1) % suggestions.length)
      return
    }

    if (event.key === 'ArrowUp') {
      if (!isOpen || suggestions.length === 0) return
      event.preventDefault()
      setActiveIndex(current =>
        current <= 0 ? suggestions.length - 1 : current - 1
      )
      return
    }

    if (event.key === 'Enter') {
      if (isOpen && activeIndex >= 0 && suggestions[activeIndex]) {
        event.preventDefault()
        handleSelect(suggestions[activeIndex])
      }
      return
    }

    if (event.key === 'Escape' && isOpen) {
      event.preventDefault()
      setIsOpen(false)
      setActiveIndex(-1)
    }
  }

  return (
    <div ref={containerRef} className="relative flex-1">
      <Search
        size={18}
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
        aria-hidden="true"
      />
      <input
        type="search"
        name="q"
        value={query}
        onChange={handleChange}
        onFocus={() => setIsFocused(true)}
        onBlur={event => {
          setIsFocused(false)
          setActiveIndex(-1)
          const nextFocus = event.relatedTarget as Node | null
          if (nextFocus && !containerRef.current?.contains(nextFocus)) {
            setIsOpen(false)
          }
        }}
        onKeyDown={handleKeyDown}
        maxLength={80}
        placeholder="Rechercher par nom ou prénom…"
        aria-label="Rechercher un soldat par nom ou prénom"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listboxId : undefined}
        aria-activedescendant={
          isOpen && activeIndex >= 0 ? getOptionId(activeIndex) : undefined
        }
        aria-busy={isLoading}
        autoComplete="off"
        className="w-full rounded-lg border border-gray-300 bg-white py-2.5 pl-10 pr-3 text-sm text-gray-900 shadow-sm outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
      />

      <div className="sr-only" role="status" aria-live="polite">
        {isLoading
          ? 'Recherche de suggestions…'
          : isOpen
            ? `${suggestions.length} suggestion${suggestions.length > 1 ? 's' : ''} disponible${suggestions.length > 1 ? 's' : ''}.`
            : ''}
      </div>

      {isOpen && suggestions.length > 0 && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Suggestions de soldats"
          className="absolute left-0 right-0 top-full z-50 mt-1.5 max-h-80 overflow-y-auto rounded-xl border border-gray-200 bg-white shadow-xl"
        >
          {suggestions.map((suggestion, index) => (
            <button
              key={suggestion.id}
              id={getOptionId(index)}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={index === activeIndex}
              onMouseDown={event => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => handleSelect(suggestion)}
              className={`flex w-full items-center justify-between gap-3 border-b border-gray-100 px-4 py-2.5 text-left transition-colors last:border-0 ${
                index === activeIndex ? 'bg-gray-50' : 'hover:bg-gray-50'
              }`}
            >
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-900">
                {getDisplayName(suggestion)}
              </span>
              <ConflictBadge conflit={suggestion.conflit} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
