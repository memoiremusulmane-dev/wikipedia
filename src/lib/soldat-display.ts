export interface SoldatNameParts {
  nom: string | null
  prenom: string | null
}

/**
 * Build the public display name for a soldier. Kept in a dependency-free module
 * so client components can use the same rule as the server-rendered pages.
 */
export function getDisplayName(soldat: SoldatNameParts): string {
  const parts = [soldat.nom, soldat.prenom].filter(
    (part): part is string => Boolean(part && part.trim())
  )
  return parts.length > 0 ? parts.join(' ') : 'Nom inconnu'
}
