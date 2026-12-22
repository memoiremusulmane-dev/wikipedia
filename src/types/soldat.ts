export const CONFLICTS = ['WWI', 'WWII', 'Indochina'] as const

export type Conflit = (typeof CONFLICTS)[number]

export interface SoldatListItem {
  id: string
  conflit: Conflit
  nom: string | null
  prenom: string | null
  date_deces: string | null
  lieu_deces: string | null
  fiche_url: string | null
  sepulture_url: string | null
}

export interface Soldat extends SoldatListItem {
  source_file: string | null
  source_id: string
  raw_data: Record<string, unknown> | null
  created_at: string
}

export interface SoldatTombImage {
  id: string
  storage_path: string
  tomb_type: string | null
  position: number
  url: string
}

export interface SoldatDetail extends Soldat {
  tomb_images: SoldatTombImage[]
}

export interface SoldatSuggestion {
  id: string
  conflit: Conflit
  nom: string | null
  prenom: string | null
}

export const CONFLIT_LABELS: Record<Conflit, string> = {
  WWI: 'Première Guerre mondiale',
  WWII: 'Seconde Guerre mondiale',
  Indochina: "Guerre d'Indochine",
}

export const CONFLIT_SHORT_LABELS: Record<Conflit, string> = {
  WWI: '1914-1918',
  WWII: '1939-1945',
  Indochina: 'Indochine',
}

export function isConflit(value: string | null | undefined): value is Conflit {
  return CONFLICTS.includes(value as Conflit)
}
