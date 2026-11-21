// Exercise the plugin's host half without a running harness: mount it on a
// fake cordis root, then drive the route handler and the injection rows.
//
// usage: node test/host.test.mjs   (or: npm test)
//
// Point DSH_ENDFIELD_PKG at an installed or unpacked copy to run the same
// assertions against what actually ships — `npm pack` honours `files`, so a
// directory that this suite passes on can still hand the world a package that
// is missing a file. Running it against the tarball is what catches that.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const packageDir = process.env.DSH_ENDFIELD_PKG ?? fileURLToPath(new URL('..', import.meta.url))

// The backdrop directory is resolved from DSH_HOME when the module loads, so point it at a
// temporary home: the route tests then read and write nothing of the user's.
const testHome = mkdtempSync(join(tmpdir(), 'ef-home-'))
process.env.DSH_HOME = testHome

const { default: plugin, stripSelfFromProfile } = await import(
  pathToFileURL(join(packageDir, 'lib/index.js')).href
)

const { parsePricingHtml, resetPricingCache } = await import(
  pathToFileURL(join(packageDir, 'lib/pricing.js')).href
)

const rows = []
const routes = []
const taps = []
let injectCallback = null
let effectCleanups = []

const root = {
  on(event, callback) {
    if (event === 'webserver/index-inject') rows.push(callback)
  },
  inject(services, callback) {
    assert.deepEqual(services, ['webServer'])
    injectCallback = callback
  },
  effect(callback) {
    effectCleanups.push(callback())
  },
}

assert.equal(plugin.name, 'dsh-endfield-theme')
plugin.apply(root)

// --- injection table -------------------------------------------------------
const table = []
for (const subscriber of rows) subscriber(table)
assert.equal(table.length, 4, 'canvas style + splash html + splash marker + theme loader')

assert.equal(table[0].kind, 'style')
assert.match(table[0].text, /html,body\{background-color:#050606\}/)

// The splash row is one unit: the sheet and the markup can never be applied
// apart, or an unmatched #ef-splash would paint as loose text.
assert.equal(table[1].kind, 'html')
assert.equal(table[1].placement, 'body')
assert.match(table[1].html, /<style data-dsh-endfield-splash>/)
assert.match(table[1].html, /id="ef-splash"/)
// The wordmark is no longer a layer of its own: the artwork carries its own text and is
// what the wipe reveals, so the sheet must reference the artwork and must not still be
// drawing a separate mark on top of it.
assert.match(table[1].html, /ef-splash__emblem/)
assert.match(table[1].html, /url\(\/dsh-endfield\/assets\/endfield-emblem\.webp\)/)
assert.doesNotMatch(table[1].html, /ef-splash__mark/)
assert.match(table[1].html, /ef-splash__pct/)
assert.match(table[1].html, /animation-delay:1\.14s/)
assert.match(table[1].html, /终末地工业/)
assert.match(table[1].html, /ef-splash__band/, 'title-bar band element')
// The caption strip is handed a TRANSPARENT fill, never a charcoal one: the
// overlay paints above the page, so a flat colour can only ever be a rectangle
// lying on the artwork, and setTitleBarOverlay takes one colour — a gradient
// cannot be passed to it. Transparent hands the 40px back to the page.
assert.match(table[1].html, /--dsw-specific-sidebar-fill: rgba\(5, 6, 6, 0\)/)
assert.match(table[1].html, /--dsw-alias-label-primary: #f2f013/)
assert.match(table[1].html, /html\[data-windows-titlebar\] \.ef-splash__tape--top/, 'tape returns to y=0 on desktop')
assert.ok(table[1].html.indexOf('<style') < table[1].html.indexOf('id="ef-splash"'), 'sheet before markup')

// The marker row is what turns the Windows caption strip black and yellow.
assert.equal(table[2].kind, 'script')
assert.equal(table[2].placement, 'body')
assert.match(table[2].text, /data-ef-splash/)
assert.match(table[2].text, /h\.lang=h\.lang/)
assert.match(table[2].text, /prefers-reduced-motion/)

assert.equal(table[3].kind, 'script')
assert.equal(table[3].placement, 'body')
assert.match(table[3].text, /\/dsh-endfield\/theme\.js/)
assert.match(table[3].text, /onerror/)

// idempotent: a second collection must not append a duplicate row
const secondTable = [...table]
for (const subscriber of rows) subscriber(secondTable)
assert.equal(secondTable.length, 4, 'row de-duplication')

// --- routes ---------------------------------------------------------------
const ctx = {
  webServer: {
    register(route) {
      routes.push(route)
      return () => routes.splice(routes.indexOf(route), 1)
    },
    tapIndex(transform) {
      taps.push(transform)
      return () => taps.splice(taps.indexOf(transform), 1)
    },
  },
  effect(callback) {
    effectCleanups.push(callback())
  },
}

const call = (path, { method = 'GET', headers = {} } = {}) => {
  const route = routes.find((candidate) => path.startsWith(candidate.path))
  assert.ok(route !== undefined, `no route for ${path}`)
  const result = { status: null, body: Buffer.alloc(0), headers: null }
  const response = {
    writeHead(code, hdrs) {
      result.status = code
      result.headers = hdrs ?? null
    },
    end(payload) {
      if (Buffer.isBuffer(payload)) result.body = payload
      else if (typeof payload === 'string') result.body = Buffer.from(payload, 'utf8')
    },
  }
  route.handler({
    method,
    url: path,
    headers: { host: 'dsh.test', 'sec-fetch-site': 'same-origin', ...headers },
  }, response)
  return result
}

/**
 * The same call, for handlers that answer asynchronously.
 *
 * `/pricing` reads a remote document, so its handler returns before the response is written.
 * Poll the result object instead of guessing a delay; the cap keeps a hung handler a failure
 * rather than a hang.
 */
const callAsync = async (path, options) => {
  const result = call(path, options)
  for (let attempt = 0; attempt < 100 && result.status === null; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return result
}

injectCallback(ctx)

assert.equal(routes.length, 1)
assert.equal(routes[0].kind, 'prefix')
assert.equal(routes[0].path, '/dsh-endfield')
assert.equal(taps.length, 1)

const css = call('/dsh-endfield/theme.css')
assert.equal(css.status, 200)
assert.equal(css.headers['content-type'], 'text/css; charset=utf-8')
const themeText = css.body.toString('utf8')
assert.match(themeText, /--ef-y:/)
// The caption strip is made transparent by overriding the preload's probe
// element, so the overlay stops double-layering the sidebar token — that step
// at y=40 is what read as "the title bar is a different surface".
assert.match(themeText, /body > span\[style\*='visibility:hidden'\]\[style\*='--dsw-specific-sidebar-fill'\]/)
// The shell's own 40px band is re-cut to continue whatever sits below it.
assert.match(themeText, /\[data-windows-titlebar\] \[data-slot='root'\] > div::before/)
assert.match(themeText, /var\(--ef-col-left, 280px\)/)
assert.match(themeText, /var\(--ef-col-right, 100%\)/)
// The brand swap is client-only; the sheet carries the hiding rules and the
// script carries the replacement mark.
assert.match(themeText, /\[data-slot='sidebar\.brand\.mark'\]/)
assert.match(themeText, /\.ef-brand__badge/)
assert.equal(css.body.byteLength, Number(css.headers['content-length']))

const js = call('/dsh-endfield/theme.js')
assert.equal(js.status, 200)
assert.equal(js.headers['content-type'], 'text/javascript; charset=utf-8')
const jsText = js.body.toString('utf8')
assert.match(jsText, /__dshEndfieldTheme/)
assert.match(jsText, /decorateBrand/)
assert.match(jsText, /终末地工业/)
// The opt-out switches moved behind the settings store: the URL parameter is now assembled
// from a prefix and a setting name, so assert the mechanism rather than one literal spelling.
assert.match(jsText, /dsh-endfield-theme\.settings/, 'settings store key')
assert.match(jsText, /'dsh-endfield-'\s*\+\s*name/, 'URL override prefix')
assert.match(jsText, /function setting\(/)

const art = call('/dsh-endfield/assets/endfield-field.jpg')
assert.equal(art.status, 200)
assert.equal(art.headers['content-type'], 'image/jpeg')
assert.ok(art.body.byteLength > 100_000)
assert.equal(art.body.subarray(0, 2).toString('hex'), 'ffd8', 'JPEG magic')

const icon = call('/dsh-endfield/assets/endfield-icon.svg')
assert.equal(icon.status, 200)
assert.equal(icon.headers['content-type'], 'image/svg+xml; charset=utf-8')

// Every asset the browser half names must actually be there, and must be served.
// A renamed art file whose reference was not updated is a silent 404: the splash
// would render without that layer and nothing else would complain.
const clientDir = join(packageDir, 'client')
const named = new Set()
for (const file of ['splash.css', 'splash.html', 'theme.css', 'theme.js']) {
  if (!existsSync(join(clientDir, file))) continue
  const source = readFileSync(join(clientDir, file), 'utf8')
  // Two spellings, because the client uses both: `url(/dsh-endfield/assets/x)` in
  // CSS, and `ROOT + '/assets/x'` in JS. Matching only the first left the boot audio
  // outside the guard entirely - a deleted mp3 would have been a silent 404.
  //
  // A real extension is still required: the client also writes the route shape as a
  // placeholder inside comments, which is not a reference to anything.
  for (const match of source.matchAll(/(?:\/dsh-endfield)?\/assets\/([\w.\-/]+\.(?:png|jpe?g|webp|avif|gif|svg|mp3|woff2?))/g)) {
    named.add(match[1])
  }
}
assert.ok(named.size >= 5, `expected the client to name several assets, found ${named.size}`)
for (const asset of named) {
  assert.ok(
    existsSync(join(clientDir, 'assets', asset)),
    `${asset} is referenced by the client but missing from client/assets/`,
  )
  assert.equal(call(`/dsh-endfield/assets/${asset}`).status, 200, `${asset} is referenced but not served`)
}

// A served file is not the same as a correctly typed one. The boot audio went out as
// application/octet-stream because `.mp3` was missing from the host's content-type
// map: it still decoded, so nothing failed, but the type was wrong and no check said so.
for (const [asset, type] of [
  ['endfield-boot.mp3', 'audio/mpeg'],
  ['endfield-boot-arknights.m4a', 'audio/mp4'],
  ['endfield-emblem.webp', 'image/webp'],
  ['endfield-mark-zh.png', 'image/png'],
  ['endfield-field.jpg', 'image/jpeg'],
]) {
  assert.equal(
    call(`/dsh-endfield/assets/${asset}`).headers['content-type'],
    type,
    `${asset} is served with the wrong content type`,
  )
}

// The splash sheet and markup are served too: theme.js falls back to fetching
// them when a page got the script without the injection row.
const splashCss = call('/dsh-endfield/splash.css')
assert.equal(splashCss.status, 200)
assert.equal(splashCss.headers['content-type'], 'text/css; charset=utf-8')
assert.match(splashCss.body.toString('utf8'), /--efs-ink/)
assert.match(splashCss.body.toString('utf8'), /data-ef-splash/)

const splashHtml = call('/dsh-endfield/splash.html')
assert.equal(splashHtml.status, 200)
assert.match(splashHtml.body.toString('utf8'), /id="ef-splash"/)

assert.equal(call('/dsh-endfield/').status, 302, 'directory redirect')
assert.equal(call('/dsh-endfield/theme.css', { method: 'POST' }).status, 405)
assert.equal(call('/dsh-endfield/nope.css').status, 404, 'missing file')
assert.equal(call('/dsh-endfield/../../package.json').status, 404, 'traversal')
assert.equal(call('/dsh-endfield/%2e%2e/%2e%2e/package.json').status, 404, 'encoded traversal')
assert.equal(call('/dsh-endfield/theme.css', { headers: { 'sec-fetch-site': 'cross-site' } }).status, 403, 'cross-site')
assert.equal(call('/dsh-endfield/theme.css', { headers: { origin: 'http://evil.test' } }).status, 403, 'foreign origin')

const head = call('/dsh-endfield/theme.css', { method: 'HEAD' })
assert.equal(head.status, 200)
assert.equal(head.body.byteLength, 0)
assert.equal(Number(head.headers['content-length']), css.body.byteLength)

// --- index tap ------------------------------------------------------------
const tapped = taps[0]('<html><body><div id="root"></div></body></html>')
assert.match(tapped, /\/dsh-endfield\/theme\.js/)
assert.ok(tapped.indexOf('<style>') < tapped.indexOf('</body>'))
assert.equal(taps[0](tapped), tapped, 'tap is idempotent')

// --- backdrops ------------------------------------------------------------
//
// The mechanism ships, the pictures do not: these routes serve whatever the user put in the
// backdrop folder. The tests create one file there and check the list, the bytes, and the refusals.
const backdropRoot = join(testHome, 'endfield-backdrops')
mkdirSync(backdropRoot, { recursive: true })
const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
writeFileSync(join(backdropRoot, 'char-01.png'), pngBytes)
writeFileSync(join(backdropRoot, 'notes.txt'), 'not an image')

const backdropList = call('/dsh-endfield/backdrops')
assert.equal(backdropList.status, 200)
const listed = JSON.parse(backdropList.body.toString('utf8'))
assert.equal(listed.ok, true)
assert.equal(listed.files.length, 1, 'only image extensions are listed')
assert.equal(listed.files[0].name, 'char-01.png')
assert.equal(listed.files[0].size, pngBytes.length)

const servedImage = call('/dsh-endfield/backdrop/char-01.png')
assert.equal(servedImage.status, 200)
assert.equal(servedImage.headers['content-type'], 'image/png')
assert.ok(servedImage.body.equals(pngBytes), 'bytes come back unchanged')

assert.equal(call('/dsh-endfield/backdrop/notes.txt').status, 404, 'not an image extension')
assert.equal(call('/dsh-endfield/backdrop/missing.png').status, 404, 'missing file')
assert.equal(call('/dsh-endfield/backdrop/%2e%2e%2fpackage.json').status, 404, 'encoded traversal refused')
// A bare encoded `..` is normalised away by the URL parser before the handler ever sees it, so this
// one answers with the prefix redirect rather than a 404. What matters is that no file is served.
assert.notEqual(call('/dsh-endfield/backdrop/%2e%2e').status, 200, 'dot-dot never serves a file')

// --- pricing --------------------------------------------------------------
//
// The sidebar's price line is read from the official docs table, in CNY, so what has to be
// proven is that the parser understands the table the docs actually serve: a header row whose
// first model cell carries a footnote marker, then 空闲/高峰 rows where the meter label appears
// only on the first row of each pair (the second one is a rowspan continuation).
const PRICING_FIXTURE = `<table style="text-align:center">
<tr>
<td colspan="3">模型</td>
<td>deepseek-flash<sup>(1)</sup></td>
<td>deepseek-v4-pro</td>
</tr>
<tr>
<td rowspan="6">价格<sup>(2)</sup></td>
<td rowspan="2">百万tokens输入<br>（缓存命中）</td>
<td>空闲时段</td>
<td>0.02元</td>
<td>0.15元</td>
</tr>
<tr>
<td>高峰时段</td>
<td>0.04元</td>
<td>0.30元</td>
</tr>
<tr>
<td rowspan="2">百万tokens输入<br>（缓存未命中）</td>
<td>空闲时段</td>
<td>1元</td>
<td>4.5元</td>
</tr>
<tr>
<td>高峰时段</td>
<td>2元</td>
<td>9.0元</td>
</tr>
<tr>
<td rowspan="2">百万tokens输出</td>
<td>空闲时段</td>
<td>4元</td>
<td>13.5元</td>
</tr>
<tr>
<td>高峰时段</td>
<td>8元</td>
<td>27.0元</td>
</tr>
</table>`

const parsed = parsePricingHtml(PRICING_FIXTURE)
assert.equal(parsed.currency, 'CNY')
assert.equal(parsed.symbol, '¥')
assert.deepEqual(parsed.order, ['deepseek-flash', 'deepseek-v4-pro'])
assert.deepEqual(parsed.models['deepseek-flash'], {
  inputCacheHit: { offpeak: 0.02, peak: 0.04 },
  inputCacheMiss: { offpeak: 1, peak: 2 },
  output: { offpeak: 4, peak: 8 },
})
assert.deepEqual(parsed.models['deepseek-v4-pro'].output, { offpeak: 13.5, peak: 27 })

// A redesigned page must throw rather than hand the browser NaN: the route turns that into the
// captured table instead of a price line full of blanks.
assert.throws(() => parsePricingHtml(''), /empty/)
assert.throws(() => parsePricingHtml('<table><tr><td>模型</td></tr></table>'), /not found/)

// The route runs the same reader, so stub fetch rather than the network.
const realFetch = globalThis.fetch
globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => PRICING_FIXTURE })
resetPricingCache()
const pricing = await callAsync('/dsh-endfield/pricing')
assert.equal(pricing.status, 200, 'pricing route answers even when the docs are far away')
assert.equal(pricing.headers['content-type'], 'application/json; charset=utf-8')
const pricingPayload = JSON.parse(pricing.body.toString('utf8'))
assert.equal(pricingPayload.ok, true)
assert.equal(pricingPayload.models['deepseek-flash'].output.peak, 8)

// An unreachable page still answers 200 with the captured CNY figures: the panel keeps a price
// line instead of blanking out, and the currency never falls back to dollars.
globalThis.fetch = async () => {
  throw new Error('offline')
}
resetPricingCache()
const offlinePricing = JSON.parse((await callAsync('/dsh-endfield/pricing')).body.toString('utf8'))
assert.equal(offlinePricing.ok, false)
assert.equal(offlinePricing.currency, 'CNY')
assert.equal(offlinePricing.models['deepseek-flash'].output.offpeak, 4)
globalThis.fetch = realFetch
resetPricingCache()

// --- teardown -------------------------------------------------------------
for (const cleanup of effectCleanups) cleanup()
assert.equal(routes.length, 0, 'routes disposed')
assert.equal(taps.length, 0, 'taps disposed')
rmSync(testHome, { recursive: true, force: true })


// --- file hygiene ---------------------------------------------------------
//
// Text that has been through a GBK round-trip. `Get-Content` reads a UTF-8 file as GBK on a
// Chinese Windows console and `Set-Content` writes it back as UTF-8, so every multi-byte
// character returns as its GBK misreading. It has happened twice while editing this plugin -
// once inside CSS comments, once inside a Chinese string the code actually uses - and both
// times it was caught by eye rather than by a check. This is the check.
//
// The BOM is the same mistake's other half: `Set-Content -Encoding UTF8` adds one, and a BOM in
// a `.js` file that a browser loads is at best noise.
const MOJIBAKE = /鈥|鈫|脳|寮€|灞忓|姩鐢|缁堟|湯鍦|锛|鐨|鏂|鍒|涓€|鍜|鏄|涓嶈/

for (const file of [
  'lib/index.js',
  'client/theme.js',
  'client/theme.css',
  'client/splash.css',
  'client/splash.html',
  'package.json',
]) {
  const bytes = readFileSync(join(packageDir, file))
  assert.notEqual(bytes[0], 0xef, `${file} starts with a UTF-8 BOM`)
  assert.doesNotMatch(
    bytes.toString('utf8'),
    MOJIBAKE,
    `${file} contains text that has been through a GBK round-trip`,
  )
}

// --- self-uninstall -------------------------------------------------------
//
// This is the one code path in the plugin that writes to a profile's own configuration, so it
// gets fixtures rather than trust: a synthetic profile that also contains OTHER plugins, and
// assertions that only this plugin's entries go and everything else survives byte for byte.
const fixtureRoot = mkdtempSync(join(tmpdir(), 'ef-uninstall-'))
try {
  const profile = join(fixtureRoot, 'profiles', 'desktop')
  mkdirSync(profile, { recursive: true })

  const manifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {
      'dsh-endfield-theme': '^1.2.0',
      dshmarket: '^1.66.6',
      'dsh-whale-widget': '0.3.17',
    },
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', 'dshmarket', 'dsh-whale-widget', 'dsh-endfield-theme'],
      },
    },
  }
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
  writeFileSync(join(profile, 'package.json'), manifestText)

  const patch = [
    '# a comment that must survive',
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    '    model: deepseek-flash',
    '- id: dsh-endfield-theme',
    '  disabled: false',
    '- id: ui-chat',
    '  name: "@deepseek-ai/dsh-client-ui-chat"',
    '  config:',
    '    transcriptView: detailed',
    '',
  ].join('\n')
  writeFileSync(join(profile, 'cordis.patch.yml'), patch)

  const summary = stripSelfFromProfile(profile)
  assert.equal(summary.error, null)
  assert.deepEqual(
    [...summary.changed].sort(),
    ['bundles', 'dependencies', 'patch.yml (1 项)'].sort(),
    'reports exactly what it changed',
  )
  assert.equal(summary.backup.length, 2, 'both files are backed up before being written')

  const after = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
  assert.equal('dsh-endfield-theme' in after.dependencies, false, 'our dependency is gone')
  assert.deepEqual(
    after.dsh.profile.bundles,
    ['@deepseek-ai/dsh-base', 'dshmarket', 'dsh-whale-widget'],
    'only our bundle entry is gone',
  )
  assert.equal(after.dependencies.dshmarket, '^1.66.6', 'other dependencies untouched')

  const afterPatch = readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')
  assert.doesNotMatch(afterPatch, /dsh-endfield-theme/, 'our patch entry is gone')
  assert.match(afterPatch, /# a comment that must survive/, 'comments survive')
  assert.match(afterPatch, /- id: agent-default-model/, 'the entry before ours survives')
  assert.match(afterPatch, /    model: deepseek-flash/, 'and its config lines with it')
  assert.match(afterPatch, /- id: ui-chat/, 'the entry after ours survives')
  assert.match(afterPatch, /    transcriptView: detailed/, 'and its config lines with it')

  // The backups hold the ORIGINAL, which is the difference between a repair and a reinstall.
  const backedUpManifest = JSON.parse(readFileSync(`${join(profile, 'package.json')}.ef-uninstall-backup`, 'utf8'))
  assert.ok('dsh-endfield-theme' in backedUpManifest.dependencies, 'backup is the original manifest')
  assert.equal(readFileSync(`${join(profile, 'cordis.patch.yml')}.ef-uninstall-backup`, 'utf8'), patch, 'backup is the original patch')

  // Running it again finds nothing to do, and does not pile up more backups.
  const again = stripSelfFromProfile(profile)
  assert.deepEqual(again.changed, [], 'a second run changes nothing')
  assert.deepEqual(again.backup, [], 'a second run writes no backups')

  // A profile that never named the plugin is left completely alone.
  const clean = join(fixtureRoot, 'profiles', 'web')
  mkdirSync(clean, { recursive: true })
  const cleanManifest = '{"name":"dsh-profile-web","private":true}\n'
  writeFileSync(join(clean, 'package.json'), cleanManifest)
  const cleanSummary = stripSelfFromProfile(clean)
  assert.deepEqual(cleanSummary.changed, [], 'nothing to change in an unrelated profile')
  assert.equal(readFileSync(join(clean, 'package.json'), 'utf8'), cleanManifest, 'left byte for byte identical')
  assert.equal(
    existsSync(`${join(clean, 'package.json')}.ef-uninstall-backup`),
    false,
    'and no backup is written for a file it did not touch',
  )
} finally {
  rmSync(fixtureRoot, { recursive: true, force: true })
}

// A content hash makes accidental truncation of a shipped asset visible.
const hash = (path) => createHash('sha256').update(path).digest('hex').slice(0, 12)
console.log('host half OK — routes, injection row, tap, guards, teardown')
console.log('theme.css sha256[:12]  ', hash(css.body), `(${css.body.byteLength} B)`)
console.log('theme.js  sha256[:12]  ', hash(js.body), `(${js.body.byteLength} B)`)
console.log('backdrop  sha256[:12]  ', hash(art.body), `(${art.body.byteLength} B)`)
