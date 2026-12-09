import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createIndicators } from '../dist/index.js'
import { detectExclusions, withFairGardenIndicators } from '../dist/withFairGardenIndicators.js'

const indicators = createIndicators({
  locales: ['en', 'fr'],
  defaultLocale: 'en',
  prefs: { theme: { values: ['light', 'dark'] } },
})

const fixture = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'indicators-'))
  const touch = (file) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), '')
  }
  touch('public/next.svg')
  touch('public/fonts/a.woff2')
  touch('app/[locale]/[prefs]/[flags]/login/page.tsx')
  touch('app/(marketing)/about/page.tsx')
  touch('app/@modal/default.tsx')
  touch('app/_lib/x.ts')
  touch('app/api/health/route.ts')
  touch('app/status/page.tsx')
  touch('app/layout.tsx')
  touch('app/not-found.tsx')
  touch('app/globals.css')
  touch('app/sitemap.ts')
  touch('app/favicon.ico')
  touch('app/opengraph-image.png')
  return root
}

test('finds the paths an app serves outside the locale tree', () => {
  const found = detectExclusions(fixture())
  assert.deepEqual(found.exclude.sort(), ['api', 'fonts', 'next.svg', 'status'])
  assert.deepEqual(found.excludeStems.sort(), ['favicon', 'opengraph-image', 'sitemap'])
})

test('keeps top-level route directories when the routes are not under a segment', () => {
  const found = detectExclusions(fixture(), false)
  assert.deepEqual(found.exclude.sort(), ['fonts', 'next.svg'])
  assert.deepEqual(found.excludeStems.sort(), ['favicon', 'opengraph-image', 'sitemap'])
})

test('looks under src/app when app/ is not there', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'indicators-'))
  mkdirSync(path.join(root, 'src', 'app', 'health'), { recursive: true })
  assert.deepEqual(detectExclusions(root).exclude, ['health'])
})

test('finds nothing in an empty directory', () => {
  assert.deepEqual(detectExclusions(mkdtempSync(path.join(tmpdir(), 'indicators-'))), {
    exclude: [],
    excludeStems: [],
  })
})

test('appends its rewrites after the app\'s own beforeFiles, and keeps the other phases', async () => {
  const config = withFairGardenIndicators(
    {
      reactStrictMode: true,
      rewrites: async () => ({
        beforeFiles: [{ source: '/oidc/:path*', destination: '/api/oidc/:path*' }],
        afterFiles: [{ source: '/a', destination: '/b' }],
        fallback: [{ source: '/c', destination: '/d' }],
      }),
    },
    indicators,
    { root: fixture() }
  )

  assert.equal(config.reactStrictMode, true)
  const rewrites = await config.rewrites()
  assert.deepEqual(rewrites.beforeFiles[0], { source: '/oidc/:path*', destination: '/api/oidc/:path*' })
  assert.deepEqual(rewrites.beforeFiles[1], { source: '/', destination: '/en' })
  assert.equal(rewrites.beforeFiles.length, 1 + 3 + 3)
  assert.deepEqual(rewrites.afterFiles, [{ source: '/a', destination: '/b' }])
  assert.deepEqual(rewrites.fallback, [{ source: '/c', destination: '/d' }])
})

test('treats a bare rewrites array as afterFiles', async () => {
  const config = withFairGardenIndicators(
    { rewrites: async () => [{ source: '/a', destination: '/b' }] },
    indicators,
    { root: fixture() }
  )
  const rewrites = await config.rewrites()
  assert.deepEqual(rewrites.afterFiles, [{ source: '/a', destination: '/b' }])
  assert.equal(rewrites.beforeFiles.length, 6)
})

test('works on a config with no routing at all', async () => {
  const config = withFairGardenIndicators({}, indicators, { root: fixture() })
  const rewrites = await config.rewrites()
  assert.equal(rewrites.beforeFiles.length, 6)
  assert.deepEqual(rewrites.afterFiles, [])
  assert.deepEqual(await config.redirects(), [
    { source: '/en', destination: '/', permanent: true },
    { source: '/en/:path*', destination: '/:path*', permanent: true },
  ])
})

test('keeps the app\'s redirects first', async () => {
  const config = withFairGardenIndicators(
    { redirects: async () => [{ source: '/old', destination: '/new', permanent: true }] },
    indicators,
    { root: fixture() }
  )
  const redirects = await config.redirects()
  assert.deepEqual(redirects[0], { source: '/old', destination: '/new', permanent: true })
  assert.equal(redirects.length, 3)
})

test('uses what it found in the app to leave those paths alone', async () => {
  const config = withFairGardenIndicators({}, indicators, { root: fixture() })
  const [, localize] = (await config.rewrites()).beforeFiles
  assert.match(localize.source, /next\\\.svg\(\?:\/\|\$\)/)
  assert.match(localize.source, /status\(\?:\/\|\$\)/)
  assert.match(localize.source, /sitemap\(\?:\\\.\[\^\/\]\*\)\?\(\?:\/\|\$\)/)
})

test('can be told not to look', async () => {
  const config = withFairGardenIndicators({}, indicators, {
    root: fixture(),
    detectExclusions: false,
  })
  const [, localize] = (await config.rewrites()).beforeFiles
  assert.doesNotMatch(localize.source, /next\\\.svg/)
})

test('puts nothing in env', () => {
  const config = withFairGardenIndicators({}, indicators, { root: fixture() })
  assert.equal(config.env, undefined)
})

test('adds hard flag rewrites after the chain, and their strips to fallback', async () => {
  const config = withFairGardenIndicators(
    { rewrites: async () => ({ fallback: [{ source: '/x', destination: '/y' }] }) },
    indicators,
    { root: fixture(), hardFlags: { beta: { values: ['secret'] } } }
  )
  const rewrites = await config.rewrites()
  assert.equal(rewrites.beforeFiles.length, 6 + 3)
  assert.match(rewrites.beforeFiles.at(-2).source, /:hard\(beta\)/)
  assert.deepEqual(rewrites.beforeFiles.at(-1).has, [{ type: 'cookie', key: 'beta', value: '(?:secret)' }])
  assert.deepEqual(rewrites.fallback[0], { source: '/x', destination: '/y' })
  assert.equal(rewrites.fallback.length, 2)
  assert.match(rewrites.fallback[1].source, /\/beta\/:path\*$/)
})

const styled = createIndicators({
  locales: ['en', 'fr'],
  defaultLocale: 'en',
  segments: ['locale'],
  prefs: { theme: { values: ['light', 'dark'], stylesheet: '/theme.css' } },
})

test("adds a cache policy per stylesheet after the app's own headers, and its rewrites first", async () => {
  const config = withFairGardenIndicators(
    { headers: async () => [{ source: '/x', headers: [{ key: 'a', value: 'b' }] }] },
    styled,
    { root: fixture(), detectExclusions: false, preloadStylesheets: false }
  )
  const headers = await config.headers()
  assert.deepEqual(headers, [
    { source: '/x', headers: [{ key: 'a', value: 'b' }] },
    { source: '/theme.css', headers: [{ key: 'Cache-Control', value: 'private, no-cache, stale-if-error=86400' }] },
  ])
  const rewrites = await config.rewrites()
  assert.equal(rewrites.beforeFiles[0].source, '/theme.css')
  // two values and the default, then the root and the localize step: no empty segments
  assert.equal(rewrites.beforeFiles.length, 3 + 2)
  assert.deepEqual(await withFairGardenIndicators({}, indicators, { root: fixture() }).headers(), [])
})

test("preloads the stylesheets on pages by default, ahead of the app's own headers", async () => {
  const own = { source: '/:path*', headers: [{ key: 'Link', value: '<https://api.example>; rel=preconnect' }] }
  const headers = await withFairGardenIndicators({ headers: async () => [own] }, styled, {
    root: fixture(),
  }).headers()
  assert.equal(headers.length, 3)
  assert.deepEqual(headers[0].headers, [{ key: 'Link', value: '</theme.css>; rel=preload; as=style' }])
  // what it found in the app is no page either
  assert.ok(headers[0].source.includes('status(?:/|$)'))
  assert.deepEqual(headers[1], own)
  assert.equal(headers[2].source, '/theme.css')
})

test('asks for the client hints the indicators read, and names the path\'s as critical on request', async () => {
  const hinted = createIndicators({
    segments: ['flags'],
    flags: {
      data: { header: 'ect', values: ['2g'] },
      motion: { header: 'sec-ch-prefers-reduced-motion', values: ['reduce'], stylesheet: '/motion.css' },
    },
  })
  const headersOf = async (clientHints) =>
    (await withFairGardenIndicators({}, hinted, {
      root: fixture(),
      preloadStylesheets: false,
      hardFlags: { mobile: { header: 'sec-ch-ua-mobile', values: { yes: '\\?1' } } },
      ...(clientHints === undefined ? {} : { clientHints }),
    }).headers()).filter((rule) => rule.source !== '/motion.css')

  assert.deepEqual((await headersOf())[0].headers, [
    { key: 'Accept-CH', value: 'ect, sec-ch-prefers-reduced-motion, sec-ch-ua-mobile' },
  ])
  assert.deepEqual((await headersOf('critical'))[0].headers, [
    { key: 'Accept-CH', value: 'ect, sec-ch-prefers-reduced-motion, sec-ch-ua-mobile' },
    { key: 'Critical-CH', value: 'ect, sec-ch-ua-mobile' },
  ])
  assert.deepEqual(await headersOf(false), [])
  // nothing to ask for, nothing added
  assert.deepEqual(await withFairGardenIndicators({}, styled, { root: fixture(), preloadStylesheets: false }).headers(), [
    { source: '/theme.css', headers: [{ key: 'Cache-Control', value: 'private, no-cache, stale-if-error=86400' }] },
  ])
})

test('reports the files a stylesheet needs when they are not in public/', async () => {
  const written = []
  const original = process.stderr.write
  process.stderr.write = (chunk) => (written.push(String(chunk)), true)
  try {
    const bare = fixture()
    withFairGardenIndicators({}, styled, { root: bare })
    assert.match(written.join(''), /theme\.light\.css/)
    assert.match(written.join(''), /theme\.default\.css/)
    // once per app, however often Next loads the config
    withFairGardenIndicators({}, styled, { root: bare })
    assert.equal(written.length, 1)

    const complete = fixture()
    for (const name of ['light', 'dark', 'default']) {
      writeFileSync(path.join(complete, 'public', `theme.${name}.css`), '')
    }
    withFairGardenIndicators({}, styled, { root: complete })
    assert.equal(written.length, 1)
  } finally {
    process.stderr.write = original
  }
})

test('adds no redirects or locale rewrites for a site in one language', async () => {
  const single = createIndicators({
    segments: [],
    prefs: { theme: { values: ['dark'], stylesheet: '/theme.css' } },
  })
  const config = withFairGardenIndicators({}, single, {
    root: fixture(),
    detectExclusions: false,
    hardFlags: { beta: { values: ['s'] } },
  })
  assert.deepEqual(await config.redirects(), [])
  const rewrites = await config.rewrites()
  // the stylesheet's two, then the quarantine and the two injections
  assert.equal(rewrites.beforeFiles.length, 2 + 3)
  assert.equal(rewrites.fallback.length, 2)
})

// ---- tenants -----------------------------------------------------------------

const tenantFixture = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'indicators-'))
  const touch = (file) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), '')
  }
  touch('public/logo.svg')
  touch('app/[tenant]/[locale]/[prefs]/[flags]/login/page.tsx')
  touch('app/api/[tenant]/orders/route.ts')
  touch('app/[tenant]/feed/route.ts')
  touch('app/[tenant]/layout.tsx')
  touch('app/[tenant]/sitemap.ts')
  touch('app/health/route.ts')
  touch('app/page.tsx')
  touch('app/robots.ts')
  return root
}

test('finds what is served without a tenant, and what under it without a locale', () => {
  assert.deepEqual(detectExclusions(tenantFixture(), true, { underSegment: true }), {
    exclude: ['logo.svg', 'api', 'health'],
    excludeStems: ['robots'],
    underTenant: { exclude: ['feed'], excludeStems: ['sitemap'] },
  })
  // the tenant alone: what is under it is the routes
  assert.deepEqual(detectExclusions(tenantFixture(), true, { underSegment: false }).underTenant, {
    exclude: [],
    excludeStems: ['sitemap'],
  })
})

test('serves public/ without a tenant and the app\'s routes under one', async () => {
  const site = createIndicators({ tenant: true, locales: ['en', 'fr'], defaultLocale: 'en' })
  const config = withFairGardenIndicators({}, site, { root: tenantFixture() })
  const { beforeFiles } = await config.rewrites()
  // the tenant steps, then the locale steps
  assert.equal(beforeFiles.length, 8 + 3)
  const fromPath = beforeFiles[2]
  const fromHost = beforeFiles[4]
  assert.deepEqual(fromPath.has, [{ type: 'host', value: site.config.tenant.previewPattern }])
  assert.deepEqual(fromHost.missing, fromPath.has)
  assert.deepEqual(fromHost.has, [{ type: 'host', value: '(?<tenant>.+)' }])
  assert.match(fromHost.source, /logo\\\.svg\(\?:\/\|\$\)/)
  assert.match(fromHost.source, /health\(\?:\/\|\$\)/)
  assert.doesNotMatch(fromHost.source, /feed/)
  const localize = beforeFiles[9]
  assert.match(localize.source, /^\/:tenant\(/)
  assert.match(localize.source, /feed\(\?:\/\|\$\)/)
  assert.match(localize.source, /sitemap\(/)
  // on either kind of host
  assert.equal((await config.redirects()).length, 4)
})

test('reports image metadata under a segment the rewrites fill in, whose tag would point nowhere', () => {
  const written = []
  const original = process.stderr.write
  process.stderr.write = (chunk) => (written.push(String(chunk)), true)
  try {
    const site = createIndicators({ tenant: true, locales: ['en'], defaultLocale: 'en' })
    const root = tenantFixture()
    const touch = (file) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      writeFileSync(path.join(root, file), '')
    }
    touch('app/[tenant]/[locale]/[prefs]/[flags]/blog/opengraph-image.tsx')
    touch('app/[tenant]/icon1.png')
    touch('app/[tenant]/opengraph-image.tsx')
    withFairGardenIndicators({}, site, { root })
    const report = written.join('')
    assert.match(report, /app\/\[tenant\]\/\[locale\]\/\[prefs\]\/\[flags\]\/blog\/opengraph-image\.tsx/)
    assert.match(report, /app\/\[tenant\]\/icon1\.png/)
    // a sitemap carries no tag, and one at the top of app/ is served as it is
    assert.doesNotMatch(report, /robots|sitemap/)
    // once per app, however often Next loads the config
    withFairGardenIndicators({}, site, { root })
    assert.equal(written.length, 1)

    // under the locale alone the URL is a public one
    const localized = mkdtempSync(path.join(tmpdir(), 'indicators-'))
    mkdirSync(path.join(localized, 'app', '[locale]'), { recursive: true })
    writeFileSync(path.join(localized, 'app', '[locale]', 'opengraph-image.png'), '')
    withFairGardenIndicators({}, createIndicators({ locales: ['en'], defaultLocale: 'en', segments: ['locale'] }), { root: localized })
    assert.equal(written.length, 1)
  } finally {
    process.stderr.write = original
  }
})
