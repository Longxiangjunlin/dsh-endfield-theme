#!/usr/bin/env node
/**
 * Print the official DeepSeek prices as the plugin reads them.
 *
 *   node scripts/fetch-pricing.mjs         # the pairs the sidebar draws
 *   node scripts/fetch-pricing.mjs --raw   # the payload the host route answers with
 *
 * Not shipped: package.json's `files` keeps `scripts/` out of the tarball. It exists so the
 * parser can be exercised against the live docs page without opening the app.
 */
import { readPricing } from '../lib/pricing.js'

const pricing = await readPricing()
if (pricing.ok !== true) {
  console.error(`pricing read failed (${pricing.reason ?? 'unknown'}): ${pricing.message ?? ''}`)
  process.exitCode = 1
}

const models = pricing.models ?? {}
for (const id of pricing.order ?? Object.keys(models)) {
  const output = models[id]?.output
  if (output === undefined) continue
  console.log(`${id.padEnd(18)} 输出  谷 ¥${output.offpeak}  峰 ¥${output.peak}`)
}

const when = pricing.fetchedAt ?? `fallback as of ${pricing.fallbackAsOf ?? '?'}`
console.log(`source ${pricing.source}  fetched ${when}`)
if (process.argv.includes('--raw')) console.log(JSON.stringify(pricing, null, 2))
