#!/usr/bin/env node
/**
 * Import the Mémoire Musulmane Excel workbooks into public.solda.
 *
 * Usage:
 *   node scripts/import-solda.mjs                  # dry run, no writes
 *   node scripts/import-solda.mjs --limit=50       # dry run on a sample
 *   node scripts/import-solda.mjs --execute --confirm-target=<supabase-host>
 *
 * The script reads .env.local (or the process environment) for
 * NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. The service-role key
 * is only used here, never by the Next.js frontend.
 */

import { existsSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import ExcelJS from 'exceljs'
import { createClient } from '@supabase/supabase-js'

const WORKBOOKS = [
  {
    file: 'soldats_musulmans_1914-1918_et_1939-1945.xlsx',
    defaultConflict: null,
  },
  {
    file: 'soldats_musulmans_indochine_avec_tombes.xlsx',
    defaultConflict: 'Indochina',
  },
]

const BATCH_SIZE = 250
const RETRY_DELAYS_MS = [1500, 4000, 8000]

const FIELD_BY_HEADER = new Map([
  ['nom', 'nom'],
  ['prenom', 'prenom'],
  ['date de deces', 'date_deces'],
  ['lieu de deces', 'lieu_deces'],
  ['fiche mort pour la france', 'fiche_url'],
  ['fiche sepulture', 'sepulture_url'],
  ['conflit', 'conflit'],
])

const NON_RETRYABLE_CODES = new Set([
  '42P01', // undefined table
  '23514', // check constraint
  '23505', // unique constraint
  '42501', // permission denied
  'PGRST204', // column not found
  'PGRST205', // table not found
])

function loadLocalEnv() {
  const envPath = resolve(process.cwd(), '.env.local')
  if (!existsSync(envPath)) return

  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([^#=]+)=(.*)$/)
    if (!match) continue
    const key = match[1].trim()
    if (process.env[key] !== undefined) continue
    process.env[key] = match[2].trim().replace(/^["']|["']$/g, '')
  }
}

function parseArgs(argv) {
  const args = {
    execute: false,
    limit: Infinity,
    dir: process.env.EXCEL_DATA_DIR || join(homedir(), 'projects', 'excel-data'),
    confirmTarget: null,
    workbook: null,
  }

  for (const arg of argv) {
    if (arg === '--execute') {
      args.execute = true
    } else if (arg === '--dry-run') {
      args.execute = false
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      process.exit(0)
    } else if (arg.startsWith('--limit=')) {
      const value = Number(arg.slice('--limit='.length))
      if (!Number.isInteger(value) || value < 1) {
        throw new Error('--limit must be a positive integer')
      }
      args.limit = value
    } else if (arg.startsWith('--dir=')) {
      args.dir = arg.slice('--dir='.length)
    } else if (arg.startsWith('--confirm-target=')) {
      args.confirmTarget = arg.slice('--confirm-target='.length)
    } else if (arg.startsWith('--workbook=')) {
      args.workbook = arg.slice('--workbook='.length).toLowerCase()
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return args
}

function printUsage() {
  console.log(`Usage:
  node scripts/import-solda.mjs
  node scripts/import-solda.mjs --limit=50
  node scripts/import-solda.mjs --execute --confirm-target=<supabase-host>

Options:
  --execute                 Write to Supabase (default: dry run)
  --confirm-target=<host>   Required with --execute; must match the URL host
  --limit=<n>               Process at most n records (useful for a smoke test)
  --dir=<path>              Excel directory (default: ~/projects/excel-data)
  --workbook=<substring>    Only import a workbook whose filename contains this text
`)
}

function normalizeLabel(value) {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function pad4(year) {
  return String(year).padStart(4, '0')
}

function formatDate(date, numFmt) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null
  const year = pad4(date.getUTCFullYear())
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  const format = String(numFmt || '').toLowerCase()
  const hasDay = /d/.test(format)
  const hasYear = /y/.test(format)
  if (hasYear && !hasDay) return `${year}-${month}`
  return `${year}-${month}-${day}`
}

function extractUrl(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!/^https?:\/\//i.test(trimmed)) return null
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

function extractUrlFromCell(cell) {
  if (!cell) return null
  const value = cell.value
  const candidates = []

  if (value && typeof value === 'object') {
    if (typeof value.hyperlink === 'string') candidates.push(value.hyperlink)
    if (value.hyperlink && typeof value.hyperlink === 'object') {
      candidates.push(value.hyperlink.target, value.hyperlink.href)
    }
    if (typeof value.result === 'string') candidates.push(value.result)
    if (typeof value.formula === 'string') {
      const match = value.formula.match(/HYPERLINK\(\s*"([^"]+)"/i)
      if (match) candidates.push(match[1])
    }
    if (typeof value.text === 'string') candidates.push(value.text)
  }

  if (typeof cell.hyperlink === 'string') candidates.push(cell.hyperlink)
  if (cell.hyperlink && typeof cell.hyperlink === 'object') {
    candidates.push(cell.hyperlink.target, cell.hyperlink.href)
  }
  if (typeof cell.text === 'string') candidates.push(cell.text)

  for (const candidate of candidates) {
    const url = extractUrl(candidate)
    if (url) return url
  }
  return null
}

function normalizeCellValue(cell) {
  if (!cell) return null
  const value = cell.value
  if (value === null || value === undefined) return null

  if (value instanceof Date) {
    return formatDate(value, cell.style?.numFmt)
  }

  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) {
      const text = value.richText.map(part => part.text || '').join('').trim()
      return text || null
    }
    if (value.formula) {
      if (value.result !== undefined && value.result !== null) {
        return normalizePlainValue(value.result)
      }
      return extractUrlFromCell(cell)
    }
    if (typeof value.text === 'string') {
      const text = value.text.trim()
      return text || null
    }
    if (typeof value.hyperlink === 'string') return extractUrl(value.hyperlink)
    if (value.error) return null
    return null
  }

  return normalizePlainValue(value)
}

function normalizePlainValue(value) {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return formatDate(value)
  if (typeof value === 'string') {
    const text = value.trim()
    return text || null
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value
  return String(value)
}

function asText(value) {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text || null
}

function normalizeDeathDate(value) {
  if (value === null || value === undefined) return null

  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= 1900 && value <= 2100) return String(value)
    return null
  }

  const text = String(value).trim()
  if (!text) return null

  const match = text.match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/)
  if (match) {
    const year = Number(match[1])
    // ExcelJS can turn corrupt negative serials into dates in year 0914/0915.
    if (year < 1900 || year > 2100) return null
  }
  return text
}

function normalizeConflict(value) {
  if (value === null || value === undefined) return null
  const text = normalizeLabel(value)
  if (text.includes('1914') && text.includes('1918')) return 'WWI'
  if (text.includes('1939') && text.includes('1945')) return 'WWII'
  if (text.includes('indochine')) return 'Indochina'
  if (text.includes('premiere guerre')) return 'WWI'
  if (text.includes('seconde guerre')) return 'WWII'
  return null
}

function isBlankCell(value) {
  return value === null || value === undefined || (typeof value === 'string' && !value.trim())
}

function parseHeaderRow(row) {
  const columns = []
  row.eachCell({ includeEmpty: false }, (cell, index) => {
    const header = cell.text?.trim()
    if (!header) return
    columns.push({
      index,
      header,
      field: FIELD_BY_HEADER.get(normalizeLabel(header)) || null,
    })
  })
  return columns
}

function buildRecord({ row, columns, workbookFile, sheetId, defaultConflict }) {
  const raw = {}
  const values = {}
  const cellByField = new Map()
  let hasRealValue = false

  for (const column of columns) {
    const cell = row.getCell(column.index)
    const value = normalizeCellValue(cell)
    if (column.field && !cellByField.has(column.field)) {
      cellByField.set(column.field, cell)
    }
    if (!isBlankCell(value)) {
      hasRealValue = true
      raw[column.header] = value
      if (column.field) values[column.field] = value
    }
  }

  if (!hasRealValue) return null

  const rawConflict = values.conflit
  const conflit = normalizeConflict(rawConflict) || defaultConflict
  if (!conflit) {
    throw new Error(
      `Unknown conflict "${rawConflict ?? ''}" in ${workbookFile}, sheet ${sheetId}, row ${row.number}`
    )
  }

  raw._sheet = sheetId
  raw._row = row.number

  return {
    conflit,
    nom: asText(values.nom),
    prenom: asText(values.prenom),
    date_deces: normalizeDeathDate(values.date_deces),
    lieu_deces: asText(values.lieu_deces),
    fiche_url: extractUrlFromCell(cellByField.get('fiche_url')),
    sepulture_url: extractUrlFromCell(cellByField.get('sepulture_url')),
    source_file: workbookFile,
    source_id: `${workbookFile}::sheet${sheetId}::row${row.number}`,
    raw_data: raw,
  }
}

function sleep(ms) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, ms))
}

function formatError(error) {
  const parts = [error.message]
  if (error.code) parts.push(`code ${error.code}`)
  if (error.details) parts.push(error.details)
  if (error.hint) parts.push(error.hint)
  return parts.filter(Boolean).join(' | ')
}

async function insertBatch(supabase, rows) {
  let lastError = null

  for (let attempt = 0; attempt < RETRY_DELAYS_MS.length; attempt += 1) {
    const { error } = await supabase
      .from('solda')
      .upsert(rows, { onConflict: 'source_id', ignoreDuplicates: true })

    if (!error) return
    lastError = error

    if (NON_RETRYABLE_CODES.has(error.code)) break
    if (attempt < RETRY_DELAYS_MS.length - 1) {
      await sleep(RETRY_DELAYS_MS[attempt])
    }
  }

  throw new Error(`Supabase insert failed: ${formatError(lastError)}`)
}

async function refreshSearchView(supabase) {
  console.log('\nRefreshing public.solda_search_mv...')
  const startedAt = Date.now()

  const { error } = await supabase.rpc('refresh_solda_search_mv')

  if (error) {
    throw new Error(
      `materialized view refresh failed: ${formatError(error)}. ` +
        'The imported rows are committed, but search totals may be stale. ' +
        'Run "refresh materialized view public.solda_search_mv;" manually.'
    )
  }

  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
  console.log(`Search view refreshed in ${seconds}s.`)
}

async function readWorkbook({ filePath, workbookFile, defaultConflict, supabase, options, stats, samples }) {
  const workbook = new ExcelJS.stream.xlsx.WorkbookReader(filePath, {
    worksheets: 'emit',
    sharedStrings: 'cache',
    hyperlinks: 'emit',
    styles: 'cache',
    entries: 'emit',
  })

  for await (const worksheet of workbook) {
    let columns = null
    let batch = []

    const flush = async () => {
      if (batch.length === 0) return
      const rows = batch
      batch = []
      if (options.execute) {
        await insertBatch(supabase, rows)
      }
    }

    for await (const row of worksheet) {
      if (stats.prepared >= options.limit) break

      if (!columns) {
        const parsed = parseHeaderRow(row)
        if (parsed.length === 0) continue
        if (!parsed.some(column => column.field === 'nom')) {
          console.log(`  Skipping sheet ${worksheet.id}: no soldier headers`)
          break
        }
        columns = parsed
        console.log(
          `  Sheet ${worksheet.id}: ${columns.length} columns detected ` +
            `(${columns.filter(column => column.field).map(column => column.field).join(', ')})`
        )
        continue
      }

      const record = buildRecord({
        row,
        columns,
        workbookFile,
        sheetId: worksheet.id,
        defaultConflict,
      })

      if (!record) {
        stats.skippedEmptyRows += 1
        continue
      }

      stats.prepared += 1
      stats.byConflict[record.conflit] += 1
      if (record.fiche_url) stats.withFicheUrl += 1
      if (record.sepulture_url) stats.withSepultureUrl += 1
      if (!record.nom) stats.withoutName += 1
      if (!record.date_deces) stats.withoutDeathDate += 1

      if (!samples[record.conflit]) {
        samples[record.conflit] = {
          source_id: record.source_id,
          conflit: record.conflit,
          nom: record.nom,
          prenom: record.prenom,
          date_deces: record.date_deces,
          lieu_deces: record.lieu_deces,
          fiche_url: record.fiche_url,
          sepulture_url: record.sepulture_url,
        }
      }

      batch.push(record)
      if (batch.length >= BATCH_SIZE) {
        await flush()
        if (stats.prepared % 10000 < BATCH_SIZE) {
          console.log(`  ... ${stats.prepared.toLocaleString('fr-FR')} records prepared`)
        }
      }
    }

    await flush()
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const dataDir = resolve(options.dir)
  const mode = options.execute ? 'EXECUTE' : 'DRY RUN'
  const stats = {
    prepared: 0,
    skippedEmptyRows: 0,
    byConflict: { WWI: 0, WWII: 0, Indochina: 0 },
    withFicheUrl: 0,
    withSepultureUrl: 0,
    withoutName: 0,
    withoutDeathDate: 0,
  }
  const samples = {}

  console.log('Mémoire Musulmane — import solda')
  console.log(`Mode: ${mode}`)
  console.log(`Excel directory: ${dataDir}`)
  if (options.limit !== Infinity) console.log(`Limit: ${options.limit} records`)

  let supabase = null
  if (options.execute) {
    loadLocalEnv()
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!url || !key) {
      throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY')
    }

    const host = new URL(url).host
    if (!options.confirmTarget) {
      throw new Error(`Refusing to write without --confirm-target=${host}`)
    }
    if (options.confirmTarget !== host) {
      throw new Error(
        `Target confirmation mismatch: got "${options.confirmTarget}", expected "${host}"`
      )
    }

    supabase = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    console.log(`Supabase target: ${host}`)
  } else {
    console.log('No database writes. Use --execute after the target is approved.')
  }

  for (const workbook of WORKBOOKS) {
    if (stats.prepared >= options.limit) break
    if (options.workbook && !workbook.file.toLowerCase().includes(options.workbook)) continue
    const filePath = join(dataDir, workbook.file)
    if (!existsSync(filePath)) {
      throw new Error(`Workbook not found: ${filePath}`)
    }

    console.log(`\nReading ${basename(filePath)}`)
    await readWorkbook({
      filePath,
      workbookFile: workbook.file,
      defaultConflict: workbook.defaultConflict,
      supabase,
      options,
      stats,
      samples,
    })
  }

  console.log('\nSummary')
  console.log(`  Records prepared: ${stats.prepared.toLocaleString('fr-FR')}`)
  console.log(`  WWI: ${stats.byConflict.WWI.toLocaleString('fr-FR')}`)
  console.log(`  WWII: ${stats.byConflict.WWII.toLocaleString('fr-FR')}`)
  console.log(`  Indochina: ${stats.byConflict.Indochina.toLocaleString('fr-FR')}`)
  console.log(`  With fiche URL: ${stats.withFicheUrl.toLocaleString('fr-FR')}`)
  console.log(`  With sepulture URL: ${stats.withSepultureUrl.toLocaleString('fr-FR')}`)
  console.log(`  Missing name: ${stats.withoutName.toLocaleString('fr-FR')} (allowed)`)
  console.log(`  Missing death date: ${stats.withoutDeathDate.toLocaleString('fr-FR')} (allowed)`)
  console.log(`  Empty rows skipped: ${stats.skippedEmptyRows.toLocaleString('fr-FR')}`)

  if (!options.execute) {
    console.log('\nSample records (dry run):')
    console.log(JSON.stringify(samples, null, 2))
    console.log('\nNo data was written.')
  } else {
    try {
      await refreshSearchView(supabase)
    } catch (error) {
      console.error(`\nImport completed, but ${error.message}`)
      process.exitCode = 1
      return
    }
    console.log('\nImport finished. Re-running the same command is safe: source_id is unique.')
  }
}

main().catch(error => {
  console.error(`\nImport failed: ${error.message}`)
  process.exitCode = 1
})
