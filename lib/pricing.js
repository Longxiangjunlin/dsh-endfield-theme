/**
 * Official DeepSeek pricing, read from the published price table.
 *
 * `api.deepseek.com` exposes the account balance but not the price list; the prices only exist
 * as the table on `api-docs.deepseek.com`, and that page is server-rendered, so the numbers are
 * in the HTML before any script runs. This module fetches that page, reads the three meter rows
 * out of it, and hands the browser the result in CNY - the currency the table publishes and the
 * one the sidebar's reserve is already drawn in.
 *
 * Nothing here is load-bearing: the price line is decoration. A docs redesign, a DNS failure or
 * an offline machine must cost the price line and nothing else, so a failed read falls back to
 * the last good answer for six hours and then to the CNY figures captured below.
 */

export const PRICING_PAGE = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'

/** Re-read the docs at most this often. The table changes a few times a year. */
const CACHE_MS = 10 * 60 * 1000

/** A stale-but-real read still beats guesswork for this long after the last success. */
const STALE_MS = 6 * 60 * 60 * 1000

const FETCH_TIMEOUT_MS = 8000

/** CNY per 1M tokens, as published. Only used when the docs cannot be read at all. */
const FALLBACK_AS_OF = '2026-11'
const FALLBACK_MODELS = {
  'deepseek-flash': {
    inputCacheHit: { offpeak: 0.02, peak: 0.04 },
    inputCacheMiss: { offpeak: 1, peak: 2 },
    output: { offpeak: 4, peak: 8 },
  },
  'deepseek-v4-pro': {
    inputCacheHit: { offpeak: 0.15, peak: 0.3 },
    inputCacheMiss: { offpeak: 4.5, peak: 9 },
    output: { offpeak: 13.5, peak: 27 },
  },
}

const TABLE_RE = /<table\b[^>]*>[\s\S]*?<\/table>/gi
const ROW_RE = /<tr\b[^>]*>[\s\S]*?<\/tr>/gi
const CELL_RE = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi

const ENTITIES = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
}

/** The text of one table cell, with its markup and the few entities the docs use removed. */
function cellText(cellHtml) {
  return cellHtml
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39|#x27);/gu, (entity) => ENTITIES[entity] ?? ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** "8元" -> 8, "13.5元" -> 13.5, anything else -> null. */
function readCny(text) {
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*元$/u.exec(text)
  return match === null ? null : Number(match[1])
}

function rowCells(rowHtml) {
  const cells = []
  CELL_RE.lastIndex = 0
  for (const match of rowHtml.matchAll(CELL_RE)) cells.push(cellText(match[1]))
  return cells
}

/**
 * Read the model table out of the pricing page.
 *
 * The table is one header row naming the models, then three blocks - input (cache hit), input
 * (cache miss) and output - each with an off-peak row and a peak row, each cell a "N元" price
 * in the header's model order. Rows are grouped by their meter label rather than by position,
 * so an added block or a reordered one still parses.
 *
 * @throws when the table is absent or a model has no output price: the caller decides whether
 *         that is worth falling back to the last good read.
 */
export function parsePricingHtml(html) {
  if (typeof html !== 'string' || html === '') throw new Error('pricing page is empty')
  const tables = html.match(TABLE_RE) ?? []
  for (const table of tables) {
    if (!table.includes('百万tokens输出')) continue
    const rows = table.match(ROW_RE) ?? []

    // The model columns come from the header, so a renamed or added model needs no code change.
    // The cells carry footnote markers ("deepseek-flash(1)") and the version rows further down
    // are capitalised ("DeepSeek-V4.1-Flash-1017"), so only a lowercase id with an optional
    // trailing "(n)" counts.
    let modelIds = []
    for (const row of rows) {
      const named = rowCells(row)
        .map((cell) => /^(deepseek-[a-z0-9.-]+)(?:\s*\(\d+\))?$/u.exec(cell)?.[1])
        .filter((id) => id !== undefined)
      if (named.length > 0) {
        modelIds = [...new Set(named)]
        break
      }
    }
    if (modelIds.length === 0) throw new Error('pricing table names no models')

    const models = {}
    for (const id of modelIds) models[id] = {}

    // The meter label lives on the FIRST row of each pair (rowspan="2"), so it has to be carried
    // across rows: the 高峰时段 row repeats only its three price cells.
    let meter = null
    for (const row of rows) {
      const cells = rowCells(row)
      const label = cells.join(' ')
      if (label.includes('百万tokens')) {
        meter = label.includes('百万tokens输出')
          ? 'output'
          : label.includes('缓存未命中')
            ? 'inputCacheMiss'
            : label.includes('缓存命中')
              ? 'inputCacheHit'
              : null
      }
      if (meter === null) continue

      for (let index = 0; index < cells.length; index++) {
        const period = cells[index] === '空闲时段'
          ? 'offpeak'
          : cells[index] === '高峰时段'
            ? 'peak'
            : null
        if (period === null) continue
        const prices = []
        for (let next = index + 1; next < cells.length && prices.length < modelIds.length; next++) {
          const value = readCny(cells[next])
          if (value !== null) prices.push(value)
        }
        if (prices.length !== modelIds.length) continue
        modelIds.forEach((id, column) => {
          models[id][meter] ??= {}
          models[id][meter][period] = prices[column]
        })
      }
    }

    for (const id of modelIds) {
      const output = models[id].output
      if (output === undefined || typeof output.peak !== 'number' || typeof output.offpeak !== 'number') {
        throw new Error(`pricing table has no output price for ${id}`)
      }
    }

    return {
      ok: true,
      source: PRICING_PAGE,
      currency: 'CNY',
      symbol: '¥',
      unit: 'per 1M tokens',
      models,
      order: modelIds,
      fetchedAt: null,
    }
  }
  throw new Error('pricing table not found')
}

/** The shape the browser half understands, filled with the figures captured above. */
export function fallbackPricing(reason, message = null) {
  return {
    ok: false,
    reason,
    message,
    source: PRICING_PAGE,
    currency: 'CNY',
    symbol: '¥',
    unit: 'per 1M tokens',
    models: FALLBACK_MODELS,
    order: Object.keys(FALLBACK_MODELS),
    fallbackAsOf: FALLBACK_AS_OF,
    fetchedAt: null,
  }
}

let cache = null
let inFlight = null

async function fetchPricing() {
  const response = await fetch(PRICING_PAGE, {
    headers: { accept: 'text/html', 'user-agent': 'dsh-endfield-theme pricing reader' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`pricing page answered ${response.status}`)
  const body = parsePricingHtml(await response.text())
  return { ...body, fetchedAt: new Date().toISOString() }
}

/**
 * The prices to draw, never throwing.
 *
 * One read per CACHE_MS, shared by every caller (the browser polls, and a settings page left
 * open must not mean one docs request per second per tab). A failed refresh keeps the last
 * good answer while it is under STALE_MS old, then falls back to the captured figures.
 */
export async function readPricing() {
  if (cache !== null && Date.now() - cache.at < CACHE_MS) {
    return { ...cache.body, cached: true }
  }
  if (inFlight !== null) return inFlight
  inFlight = (async () => {
    try {
      const body = await fetchPricing()
      cache = { at: Date.now(), body }
      return body
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (cache !== null && Date.now() - cache.at < STALE_MS) {
        return { ...cache.body, cached: true, stale: true, staleReason: message }
      }
      return fallbackPricing('unreachable', message)
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

/** Test seam: forget the cached read. */
export function resetPricingCache() {
  cache = null
  inFlight = null
}
