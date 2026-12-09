import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { normalizeConfig } from '../dist/config.js'
import { indicatorsRedirects, indicatorsRewrites } from '../dist/routes.js'

// Next's own matcher, `has` evaluation and destination builder, so the chain
// is checked against what will actually run rather than a reimplementation.
const require = createRequire(import.meta.url)
const { getPathMatch } = require('next/dist/shared/lib/router/utils/path-match')
const { matchHas, prepareDestination } = require('next/dist/shared/lib/router/utils/prepare-destination')
const { checkCustomRoutes } = require('next/dist/lib/load-custom-routes')

const config = normalizeConfig({
  locales: ['en', 'fr'],
  defaultLocale: 'en',
  exclude: ['oidc'],
  prefs: { theme: { values: ['light', 'dark'] } },
  flags: {
    tz: {
      header: 'X-Vercel-IP-Timezone',
      values: { EST: 'America/(New_York|Toronto)', PST: 'America/Los_Angeles' },
    },
    'feature-a': { cookie: 'feature-a', values: ['true'] },
  },
})

const options = { exclude: ['next.svg'], excludeStems: ['sitemap'] }

/** What Next does with `beforeFiles`: every rewrite is tried, each against the path the last one produced. */
const resolve = (rewrites, pathname, headers = {}) => {
  const req = { headers }
  let current = pathname
  for (const rewrite of rewrites) {
    const params = getPathMatch(rewrite.source, { strict: true, removeUnnamedParams: true })(current)
    if (!params) continue
    const hasParams = matchHas(req, {}, rewrite.has, rewrite.missing)
    if (!hasParams) continue
    const { parsedDestination } = prepareDestination({
      appendParamsToQuery: true,
      destination: rewrite.destination,
      params: { ...params, ...hasParams },
      query: {},
    })
    assert.deepEqual(parsedDestination.query, {}, 'no param leaks into the query')
    current = parsedDestination.pathname
  }
  return current
}

const rewrites = indicatorsRewrites(config, options)

test('produces routes Next accepts', () => {
  // Prints and throws on anything invalid.
  checkCustomRoutes(rewrites, 'rewrite')
  checkCustomRoutes(indicatorsRedirects(config, options), 'redirect')
  checkCustomRoutes(indicatorsRedirects({ ...config, localePrefix: 'always' }, options), 'redirect')
})

test('grows with the number of values, not combinations', () => {
  // 3 locale steps, 2 theme values + cleanup, 3 flag values + cleanup
  assert.equal(rewrites.length, 3 + 3 + 4)
})

test('gives every path a locale and the two empty segments', () => {
  assert.equal(resolve(rewrites, '/'), '/en/-/-')
  assert.equal(resolve(rewrites, '/login'), '/en/-/-/login')
  assert.equal(resolve(rewrites, '/a/b/c'), '/en/-/-/a/b/c')
  assert.equal(resolve(rewrites, '/fr'), '/fr/-/-')
  assert.equal(resolve(rewrites, '/fr/login'), '/fr/-/-/login')
})

test('does not mistake a lookalike for a locale', () => {
  assert.equal(resolve(rewrites, '/entries'), '/en/-/-/entries')
  assert.equal(resolve(rewrites, '/french'), '/en/-/-/french')
})

test('leaves excluded and Next-owned paths alone', () => {
  for (const path of [
    '/_next/static/chunks/a.js',
    '/api/oidc/auth',
    '/.well-known/openid-configuration',
    '/oidc/auth',
    '/next.svg',
    '/sitemap.xml',
    '/sitemap/1.xml',
  ]) {
    assert.equal(resolve(rewrites, path, { cookie: 'theme=dark' }), path)
  }
  assert.equal(resolve(rewrites, '/apiary'), '/en/-/-/apiary')
})

test('puts a preference in the path when its cookie matches', () => {
  assert.equal(resolve(rewrites, '/login', { cookie: 'theme=dark' }), '/en/theme~dark/-/login')
  assert.equal(resolve(rewrites, '/fr/login', { cookie: 'theme=light' }), '/fr/theme~light/-/login')
  assert.equal(resolve(rewrites, '/', { cookie: 'theme=dark' }), '/en/theme~dark/-')
})

test('ignores a cookie whose value is not one of the listed ones', () => {
  assert.equal(resolve(rewrites, '/login', { cookie: 'theme=blue' }), '/en/-/-/login')
  assert.equal(resolve(rewrites, '/login', { cookie: 'theme=' }), '/en/-/-/login')
})

test('puts a flag in the path when its header matches in full', () => {
  assert.equal(
    resolve(rewrites, '/login', { 'x-vercel-ip-timezone': 'America/New_York' }),
    '/en/-/tz~EST/login'
  )
  assert.equal(
    resolve(rewrites, '/login', { 'x-vercel-ip-timezone': 'America/Toronto' }),
    '/en/-/tz~EST/login'
  )
  assert.equal(
    resolve(rewrites, '/login', { 'x-vercel-ip-timezone': 'Europe/London' }),
    '/en/-/-/login'
  )
  // Full match: a prefix is not enough.
  assert.equal(
    resolve(rewrites, '/login', { 'x-vercel-ip-timezone': 'America/New_York_Extra' }),
    '/en/-/-/login'
  )
})

test('matches a pattern with alternatives in full, not just its outer ones', () => {
  const regional = normalizeConfig({
    locales: ['en'],
    defaultLocale: 'en',
    flags: {
      region: { header: 'x-country', values: { eu: 'AT|BE|DE' } },
      zone: { header: 'x-country', values: { eu: 'AT|BE|DE' }, stylesheet: '/zone.css' },
    },
  })
  const chain = indicatorsRewrites(regional)
  assert.equal(resolve(chain, '/login', { 'x-country': 'BE' }), '/en/-/region~eu/login')
  assert.equal(resolve(chain, '/zone.css', { 'x-country': 'BE' }), '/zone.eu.css')
  for (const country of ['BEL', 'DEU', 'ATX', 'XAT']) {
    assert.equal(resolve(chain, '/login', { 'x-country': country }), '/en/-/-/login', country)
    assert.equal(resolve(chain, '/zone.css', { 'x-country': country }), '/zone.default.css', country)
  }
})

test('combines everything in canonical order', () => {
  assert.equal(
    resolve(rewrites, '/login', {
      cookie: 'feature-a=true; theme=dark',
      'x-vercel-ip-timezone': 'America/Los_Angeles',
    }),
    '/en/theme~dark/feature-a~true.tz~PST/login'
  )
  assert.equal(resolve(rewrites, '/fr', { cookie: 'feature-a=true' }), '/fr/-/feature-a~true')
})

test('lets a flag come from a cookie, so a feature flag can pick a route', () => {
  assert.equal(resolve(rewrites, '/login', { cookie: 'feature-a=true' }), '/en/-/feature-a~true/login')
})

test('takes the first value whose pattern matches when several would', () => {
  const overlapping = normalizeConfig({
    locales: ['en'],
    defaultLocale: 'en',
    flags: { ua: { header: 'user-agent', values: { mobile: '.*Mobile.*', any: '.*' } } },
  })
  const chain = indicatorsRewrites(overlapping)
  assert.equal(resolve(chain, '/x', { 'user-agent': 'Mobile Safari' }), '/en/-/ua~mobile/x')
  assert.equal(resolve(chain, '/x', { 'user-agent': 'Desktop' }), '/en/-/ua~any/x')
})

test('does not let a separator further along the path block a key', () => {
  assert.equal(
    resolve(rewrites, '/a.tz~1', { 'x-vercel-ip-timezone': 'America/New_York' }),
    '/en/-/tz~EST/a.tz~1'
  )
})

test('does not serve an internal path that is requested directly', () => {
  // The chain inserts the empty segments regardless, so the result matches no route.
  assert.equal(resolve(rewrites, '/en/-/-/login', { cookie: 'theme=dark' }), '/en/theme~dark/-/-/-/login')
  assert.equal(resolve(rewrites, '/en/theme~dark/-/login'), '/en/-/-/theme~dark/-/login')
})

test('emits no cleanup step for a kind with nothing declared', () => {
  const none = normalizeConfig({ locales: ['en'], defaultLocale: 'en' })
  assert.equal(indicatorsRewrites(none).length, 3)
  assert.equal(resolve(indicatorsRewrites(none), '/login', { cookie: 'theme=dark' }), '/en/-/-/login')
})

test('redirects the default locale prefix away when it is as-needed', () => {
  assert.deepEqual(indicatorsRedirects(config), [
    { source: '/en', destination: '/', permanent: true },
    { source: '/en/:path*', destination: '/:path*', permanent: true },
  ])
})

test('redirects unprefixed paths to the default locale when it is always', () => {
  const redirects = indicatorsRedirects({ ...config, localePrefix: 'always' }, options)
  assert.equal(redirects.length, 1)
  assert.equal(redirects[0].permanent, false)
  assert.equal(redirects[0].destination, '/en/:path')
  const match = getPathMatch(redirects[0].source, { strict: true, removeUnnamedParams: true })
  assert.ok(match('/login'))
  assert.ok(!match('/fr/login'))
  assert.ok(!match('/api/x'))
  assert.ok(!match('/next.svg'))
  assert.ok(!match('/'))
})

// ---- hard flags -----------------------------------------------------------

import { normalizeHardFlags } from '../dist/config.js'
import { hardFlagRewrites } from '../dist/routes.js'

const hard = hardFlagRewrites(
  config,
  normalizeHardFlags(
    {
      labs: { values: { on: 'on|yes' } },
      beta: { values: ['secret-value'] },
    },
    config
  )
)
const withHard = [...rewrites, ...hard.beforeFiles]

/** The app's routes: home and login for everyone, a beta login. */
const exists = (pathname) =>
  [
    /^\/(en|fr)\/[^/]+\/[^/]+$/,
    /^\/(en|fr)\/[^/]+\/[^/]+\/login$/,
    /^\/(en|fr)\/[^/]+\/[^/]+\/beta\/login$/,
  ].some((route) => route.test(pathname))

/** The chain, then — only when nothing matched — each fallback strip, checking after each. */
const serve = (pathname, headers = {}) => {
  let current = resolve(withHard, pathname, headers)
  if (exists(current)) return current
  for (const rewrite of hard.fallback) {
    const params = getPathMatch(rewrite.source, { strict: true, removeUnnamedParams: true })(current)
    if (!params) continue
    const { parsedDestination } = prepareDestination({
      appendParamsToQuery: true,
      destination: rewrite.destination,
      params,
      query: {},
    })
    assert.deepEqual(parsedDestination.query, {})
    current = parsedDestination.pathname
    if (exists(current)) return current
  }
  return `404 ${current}`
}

test('hard flag routes are ones Next accepts', () => {
  checkCustomRoutes(hard.beforeFiles, 'rewrite')
  checkCustomRoutes(hard.fallback, 'rewrite')
  // the quarantine and an injection per flag; then, for paths left alone,
  // the push off its place
  assert.equal(hard.beforeFiles.length, 1 + 2)
  assert.equal(hard.afterFiles.length, 1)
  checkCustomRoutes(hard.afterFiles, 'rewrite')
  assert.equal(hard.fallback.length, 2)
  assert.deepEqual(hardFlagRewrites(config, []), { beforeFiles: [], afterFiles: [], fallback: [] })
})

test('injects a hard segment after the flags when the cookie matches in full', () => {
  assert.equal(serve('/login'), '/en/-/-/login')
  assert.equal(serve('/login', { cookie: 'beta=secret-value' }), '/en/-/-/beta/login')
  assert.equal(serve('/login', { cookie: 'beta=wrong' }), '/en/-/-/login')
  assert.equal(serve('/login', { cookie: 'beta=secret-value-2' }), '/en/-/-/login')
  assert.equal(serve('/fr/login', { cookie: 'beta=secret-value' }), '/fr/-/-/beta/login')
})

test('keeps preferences and flags alongside a hard flag', () => {
  assert.equal(
    serve('/login', { cookie: 'beta=secret-value; theme=dark', 'x-vercel-ip-timezone': 'America/Toronto' }),
    '/en/theme~dark/tz~EST/beta/login'
  )
})

test('strips a hard segment again for a page that has no version under it', () => {
  assert.equal(serve('/', { cookie: 'beta=secret-value' }), '/en/-/-')
  assert.equal(serve('/login', { cookie: 'labs=yes' }), '/en/-/-/login')
})

test('injects several hard flags in sorted order and strips the last first', () => {
  assert.equal(
    resolve(withHard, '/login', { cookie: 'labs=on; beta=secret-value' }),
    '/en/-/-/beta/labs/login'
  )
  assert.equal(serve('/login', { cookie: 'labs=on; beta=secret-value' }), '/en/-/-/beta/login')
})

test('never serves a hard segment named in the public path', () => {
  assert.equal(serve('/beta/login'), '404 /en/-/-/-/beta/login')
  assert.equal(serve('/beta'), '404 /en/-/-/-/beta')
  // With the cookie the segment is injected in front of the quarantined
  // one, matches nothing, and the fallback takes it off again: still a 404.
  assert.equal(resolve(withHard, '/beta/login', { cookie: 'beta=secret-value' }), '/en/-/-/beta/-/beta/login')
  assert.equal(serve('/beta/login', { cookie: 'beta=secret-value' }), '404 /en/-/-/-/beta/login')
  assert.equal(serve('/fr/beta/login', { cookie: 'beta=secret-value' }), '404 /fr/-/-/-/beta/login')
  assert.equal(serve('/labs/beta/login', { cookie: 'beta=secret-value' }), '404 /en/-/-/-/labs/beta/login')
})

test('refuses a hard flag named like a path that is never rewritten', () => {
  const bare = normalizeConfig({ segments: [], exclude: ['docs'] })
  const flags = normalizeHardFlags({ docs: { values: ['x'] } }, bare)
  assert.throws(() => hardFlagRewrites(bare, flags), /never rewritten/)
  const images = normalizeHardFlags({ images: { values: ['x'] } }, bare)
  assert.throws(() => hardFlagRewrites(bare, images, { exclude: ['images'] }), /never rewritten/)
  assert.doesNotThrow(() => hardFlagRewrites(bare, images))
})

test('does not quarantine a lookalike', () => {
  assert.equal(serve('/betamax/login'.replace('/login', '')), '404 /en/-/-/betamax')
  assert.equal(resolve(withHard, '/betamax'), '/en/-/-/betamax')
})

// ---- segments ----------------------------------------------------------------

import { clientHintHeaders, stylesheetHeaders, stylesheetPreloadHeaders } from '../dist/routes.js'

test('inserts only the segments the tree has', () => {
  const only = normalizeConfig({ locales: ['en', 'fr'], defaultLocale: 'en', segments: ['locale'] })
  const chain = indicatorsRewrites(only)
  checkCustomRoutes(chain, 'rewrite')
  assert.equal(chain.length, 2)
  assert.equal(resolve(chain, '/'), '/en')
  assert.equal(resolve(chain, '/login'), '/en/login')
  assert.equal(resolve(chain, '/fr/login'), '/fr/login')
  assert.equal(resolve(chain, '/login', { cookie: 'theme=dark' }), '/en/login')

  const flagsOnly = normalizeConfig({
    locales: ['en'],
    defaultLocale: 'en',
    segments: ['locale', 'flags'],
    flags: { tz: { header: 'x-vercel-ip-timezone', values: { EST: 'America/New_York' } } },
  })
  const flagsChain = indicatorsRewrites(flagsOnly)
  checkCustomRoutes(flagsChain, 'rewrite')
  assert.equal(resolve(flagsChain, '/login'), '/en/-/login')
  assert.equal(resolve(flagsChain, '/login', { 'x-vercel-ip-timezone': 'America/New_York' }), '/en/tz~EST/login')

  const prefsOnly = normalizeConfig({
    locales: ['en'],
    defaultLocale: 'en',
    segments: ['locale', 'prefs'],
    prefs: { theme: { values: ['dark'] }, tz: { values: ['EST'] } },
  })
  const prefsChain = indicatorsRewrites(prefsOnly)
  checkCustomRoutes(prefsChain, 'rewrite')
  assert.equal(resolve(prefsChain, '/login'), '/en/-/login')
  assert.equal(resolve(prefsChain, '/login', { cookie: 'tz=EST; theme=dark' }), '/en/theme~dark.tz~EST/login')
})

test('puts hard flags straight after the locale when there are no other segments', () => {
  const only = normalizeConfig({ locales: ['en', 'fr'], defaultLocale: 'en', segments: ['locale'] })
  const hardOnly = hardFlagRewrites(only, normalizeHardFlags({ beta: { values: ['secret'] } }, only))
  checkCustomRoutes(hardOnly.beforeFiles, 'rewrite')
  checkCustomRoutes(hardOnly.fallback, 'rewrite')
  const chain = [...indicatorsRewrites(only), ...hardOnly.beforeFiles]
  assert.equal(resolve(chain, '/login', { cookie: 'beta=secret' }), '/en/beta/login')
  assert.equal(resolve(chain, '/beta/login'), '/en/-/beta/login')
  assert.equal(resolve(chain, '/beta/login', { cookie: 'beta=secret' }), '/en/beta/-/beta/login')
})

// ---- stylesheets -------------------------------------------------------------

const styled = normalizeConfig({
  locales: ['en'],
  defaultLocale: 'en',
  segments: ['locale'],
  prefs: { theme: { values: ['light', 'dark'], stylesheet: '/theme.css' } },
  flags: {
    motion: { header: 'Sec-CH-Prefers-Reduced-Motion', values: ['reduce'], stylesheet: '/css/motion.css' },
  },
})

test('rewrites a stylesheet to the file for the matching value, else the default', () => {
  const chain = indicatorsRewrites(styled)
  checkCustomRoutes(chain, 'rewrite')
  assert.equal(resolve(chain, '/theme.css'), '/theme.default.css')
  assert.equal(resolve(chain, '/theme.css', { cookie: 'theme=dark' }), '/theme.dark.css')
  assert.equal(resolve(chain, '/theme.css', { cookie: 'theme=light' }), '/theme.light.css')
  assert.equal(resolve(chain, '/theme.css', { cookie: 'theme=blue' }), '/theme.default.css')
  assert.equal(resolve(chain, '/css/motion.css', { 'sec-ch-prefers-reduced-motion': 'reduce' }), '/css/motion.reduce.css')
  assert.equal(resolve(chain, '/css/motion.css'), '/css/motion.default.css')
})

test('never localizes a stylesheet or the files it is rewritten to', () => {
  const chain = indicatorsRewrites(styled)
  assert.equal(resolve(chain, '/theme.dark.css'), '/theme.dark.css')
  assert.equal(resolve(chain, '/css/motion.reduce.css'), '/css/motion.reduce.css')
  // and the indicator plays no part in the page's path
  assert.equal(resolve(chain, '/login', { cookie: 'theme=dark' }), '/en/login')
})

test('tells the browser to ask for a stylesheet again on every page', () => {
  assert.deepEqual(stylesheetHeaders(styled), [
    {
      source: '/css/motion.css',
      headers: [{ key: 'Cache-Control', value: 'private, no-cache, stale-if-error=86400' }],
    },
    {
      source: '/theme.css',
      headers: [{ key: 'Cache-Control', value: 'private, no-cache, stale-if-error=86400' }],
    },
  ])
  checkCustomRoutes(stylesheetHeaders(styled), 'header')
})

test('names the stylesheets in a preload header on every page', () => {
  const headers = stylesheetPreloadHeaders(styled, { exclude: ['next.svg', 'health'], excludeStems: ['icon'] })
  checkCustomRoutes(headers, 'header')
  assert.equal(headers.length, 1)
  // not motion's, which reads a hint the browser sends only when asked
  assert.deepEqual(headers[0].headers, [{ key: 'Link', value: '</theme.css>; rel=preload; as=style' }])
  const page = getPathMatch(headers[0].source, { strict: true, removeUnnamedParams: true })
  for (const path of [
    '/',
    '/login',
    '/login/',
    '/en',
    '/en/login',
    '/entries',
    '/blog/v1.2/intro',
    // beside a stylesheet, but no file of it
    '/theme',
    '/theme/x',
    '/css',
    '/css/login',
  ]) {
    assert.ok(page(path), `${path} is a page`)
  }
  for (const path of [
    '/theme.css',
    '/theme.dark.css',
    '/css/motion.css',
    '/css/motion.reduce.css',
    '/api',
    '/api/users',
    '/_next/static/chunks/a.js',
    '/_next/data/b/login.json',
    '/.well-known/openid-configuration',
    '/next.svg',
    '/health',
    '/icon',
    '/favicon.ico',
    '/docs/guide.pdf',
  ]) {
    assert.equal(page(path), false, `${path} is not a page`)
  }
  assert.deepEqual(stylesheetPreloadHeaders(config, options), [])
})

test('preloads only the stylesheets every page links, but asks for every hint', () => {
  const scoped = normalizeConfig({
    segments: [],
    prefs: { theme: { values: ['dark'], stylesheet: '/theme.css' } },
    flags: { arch: { header: 'sec-ch-ua-arch', values: { arm: '"arm"' }, stylesheet: '/arch.css', global: false } },
  })
  assert.deepEqual(stylesheetPreloadHeaders(scoped)[0].headers, [
    { key: 'Link', value: '</theme.css>; rel=preload; as=style' },
  ])
  // the browser remembers what it was asked for across the site
  assert.deepEqual(clientHintHeaders(scoped)[0].headers, [{ key: 'Accept-CH', value: 'sec-ch-ua-arch' }])
  // and a stylesheet that is not global is served and cached like any other
  assert.deepEqual(stylesheetHeaders(scoped).map((header) => header.source), ['/arch.css', '/theme.css'])
  const onlyScoped = normalizeConfig({ segments: [], flags: { arch: { header: 'x', values: ['a'], stylesheet: '/arch.css', global: false } } })
  assert.deepEqual(stylesheetPreloadHeaders(onlyScoped), [])
})

test('preloads no stylesheet whose hint the browser has yet to be asked for', () => {
  const hinted = normalizeConfig({
    segments: [],
    prefs: { theme: { values: ['dark'], stylesheet: '/theme.css' } },
    flags: {
      memory: { header: 'Device-Memory', values: { low: '0\\.25|0\\.5|1|2' }, stylesheet: '/memory.css' },
      platform: { header: 'Sec-CH-UA-Platform', values: { mac: '"macOS"' }, stylesheet: '/platform.css' },
    },
  })
  // On a first visit a 103 comes before the Accept-CH, so the preload would
  // fetch memory.default.css; the platform is sent unasked.
  assert.deepEqual(stylesheetPreloadHeaders(hinted)[0].headers, [
    { key: 'Link', value: '</platform.css>; rel=preload; as=style, </theme.css>; rel=preload; as=style' },
  ])
  assert.deepEqual(clientHintHeaders(hinted)[0].headers, [
    { key: 'Accept-CH', value: 'device-memory, sec-ch-ua-platform' },
  ])
})

test('asks for every client hint an indicator or hard flag reads, on every page', () => {
  const hinted = normalizeConfig({
    locales: ['en'],
    defaultLocale: 'en',
    prefs: { theme: { values: ['dark'], stylesheet: '/theme.css' } },
    flags: {
      data: { header: 'ECT', values: ['slow-2g', '2g'] },
      motion: { header: 'Sec-CH-Prefers-Reduced-Motion', values: ['reduce'], stylesheet: '/motion.css' },
      tz: { header: 'x-vercel-ip-timezone', values: { EST: 'America/New_York' } },
      width: { query: 'sec-ch-viewport-width', values: ['1'] },
    },
  })
  const hard = normalizeHardFlags(
    { mobile: { header: 'Sec-CH-UA-Mobile', values: { yes: '\\?1' } }, beta: { values: ['s'] } },
    hinted
  )
  const headers = clientHintHeaders(hinted, hard, options)
  checkCustomRoutes(headers, 'header')
  // not a cookie, a query, or a header that is no hint
  assert.deepEqual(headers[0].headers, [
    { key: 'Accept-CH', value: 'ect, sec-ch-prefers-reduced-motion, sec-ch-ua-mobile' },
  ])
  // on the same pages as the preload
  assert.equal(headers[0].source, stylesheetPreloadHeaders(hinted, options)[0].source)
  const page = getPathMatch(headers[0].source, { strict: true, removeUnnamedParams: true })
  assert.ok(page('/en/login'))
  assert.equal(page('/api/x'), false)

  // Critical only for what the path reads: the stylesheet has it from the first page.
  assert.deepEqual(clientHintHeaders(hinted, hard, { ...options, critical: true })[0].headers, [
    { key: 'Accept-CH', value: 'ect, sec-ch-prefers-reduced-motion, sec-ch-ua-mobile' },
    { key: 'Critical-CH', value: 'ect, sec-ch-ua-mobile' },
  ])
  assert.deepEqual(clientHintHeaders(styled, [], { critical: true })[0].headers, [
    { key: 'Accept-CH', value: 'sec-ch-prefers-reduced-motion' },
  ])
  assert.deepEqual(clientHintHeaders(config, [], options), [])
})

// ---- a site in one language --------------------------------------------------

/** One fallback pass: the first strip that matches, applied once. */
const stripOnce = (fallback, pathname) => {
  for (const rewrite of fallback) {
    const params = getPathMatch(rewrite.source, { strict: true, removeUnnamedParams: true })(pathname)
    if (!params) continue
    return prepareDestination({
      appendParamsToQuery: true,
      destination: rewrite.destination,
      params,
      query: {},
    }).parsedDestination.pathname
  }
  return pathname
}

test('needs no locale step for a site in one language', () => {
  const none = normalizeConfig({ prefs: { theme: { values: ['dark'] } } })
  const chain = indicatorsRewrites(none, { exclude: ['next.svg'] })
  checkCustomRoutes(chain, 'rewrite')
  assert.equal(resolve(chain, '/'), '/-/-')
  assert.equal(resolve(chain, '/login'), '/-/-/login')
  assert.equal(resolve(chain, '/login', { cookie: 'theme=dark' }), '/theme~dark/-/login')
  for (const path of ['/_next/static/chunks/a.js', '/api/x', '/next.svg', '/.well-known/x']) {
    assert.equal(resolve(chain, path, { cookie: 'theme=dark' }), path)
  }
  assert.deepEqual(indicatorsRedirects(none), [])
})

test('anchors the first segment without a locale, so Next-owned paths are untouched', () => {
  const flagsOnly = normalizeConfig({
    segments: ['flags'],
    flags: { tz: { header: 'x-vercel-ip-timezone', values: { EST: 'America/New_York' } } },
  })
  const chain = indicatorsRewrites(flagsOnly)
  checkCustomRoutes(chain, 'rewrite')
  const inNewYork = { 'x-vercel-ip-timezone': 'America/New_York', cookie: 'beta=s' }
  assert.equal(resolve(chain, '/login', inNewYork), '/tz~EST/login')
  assert.equal(resolve(chain, '/_next/static/x.js', inNewYork), '/_next/static/x.js')
  const hard = hardFlagRewrites(flagsOnly, normalizeHardFlags({ beta: { values: ['s'] } }, flagsOnly))
  const all = [...chain, ...hard.beforeFiles]
  assert.equal(resolve(all, '/_next/static/x.js', inNewYork), '/_next/static/x.js')
  assert.equal(resolve(all, '/login', inNewYork), '/tz~EST/beta/login')
})

test('has only its stylesheets to rewrite for a site with neither locales nor segments', () => {
  const bare = normalizeConfig({ segments: [], prefs: { theme: { values: ['dark'], stylesheet: '/theme.css' } } })
  const chain = indicatorsRewrites(bare)
  assert.equal(chain.length, 2)
  assert.equal(resolve(chain, '/login', { cookie: 'theme=dark' }), '/login')
  assert.equal(resolve(chain, '/theme.css', { cookie: 'theme=dark' }), '/theme.dark.css')
})

test('puts a hard segment at the front when there is no segment at all', () => {
  const bare = normalizeConfig({ segments: [] })
  const hard = hardFlagRewrites(bare, normalizeHardFlags({ beta: { values: ['secret'] } }, bare), {
    exclude: ['next.svg'],
  })
  checkCustomRoutes(hard.beforeFiles, 'rewrite')
  checkCustomRoutes(hard.fallback, 'rewrite')
  const chain = hard.beforeFiles
  assert.equal(resolve(chain, '/', { cookie: 'beta=secret' }), '/beta')
  assert.equal(resolve(chain, '/login', { cookie: 'beta=secret' }), '/beta/login')
  assert.equal(resolve(chain, '/login'), '/login')
  for (const path of ['/_next/static/a.js', '/next.svg', '/api/x']) {
    assert.equal(resolve(chain, path, { cookie: 'beta=secret' }), path)
  }
  assert.equal(resolve(chain, '/beta/login'), '/-/beta/login')
  assert.equal(resolve(chain, '/beta/login', { cookie: 'beta=secret' }), '/beta/-/beta/login')
  assert.equal(stripOnce(hard.fallback, '/beta'), '/')
  assert.equal(stripOnce(hard.fallback, '/beta/about'), '/about')
  assert.equal(stripOnce(hard.fallback, '/-/beta/login'), '/-/beta/login')
})

// ---- tenants -----------------------------------------------------------------

import { tenantRewrites } from '../dist/routes.js'
import { decodeTenant } from '../dist/hrefs.js'

const tenanted = normalizeConfig({
  tenant: true,
  locales: ['en', 'fr'],
  defaultLocale: 'en',
  exclude: ['oidc'],
  prefs: { theme: { values: ['light', 'dark'] }, accent: { values: ['blue'], stylesheet: '/accent.css' } },
  flags: { tz: { header: 'x-vercel-ip-timezone', values: { EST: 'America/New_York' } } },
})
// what the plugin finds: public/ and app/ beside [tenant], then app/[tenant]/ beside [locale]
const tenantOptions = {
  exclude: ['next.svg', 'status', 'downloads'],
  excludeStems: ['sitemap', 'icon'],
  underTenant: { exclude: ['feed'], excludeStems: ['opengraph-image'] },
}
const tenantChain = indicatorsRewrites(tenanted, tenantOptions)
const own = (extra = {}) => ({ host: 'acme.org', ...extra })
const preview = (extra = {}) => ({ host: 'my-app-git-x-team.vercel.app', ...extra })

/** The first redirect whose source and conditions match, as Next picks one. */
const redirectOf = (redirects, pathname, headers = {}) => {
  for (const redirect of redirects) {
    const params = getPathMatch(redirect.source, { strict: true, removeUnnamedParams: true })(pathname)
    if (!params) continue
    const hasParams = matchHas({ headers }, {}, redirect.has, redirect.missing)
    if (!hasParams) continue
    return prepareDestination({
      appendParamsToQuery: false,
      destination: redirect.destination,
      params: { ...params, ...hasParams },
      query: {},
    }).parsedDestination.pathname
  }
  return undefined
}

/** Whether any of the header rules applies to a request. */
const appliesTo = (rules, pathname, headers = {}) =>
  rules.some(
    (rule) =>
      getPathMatch(rule.source, { strict: true, removeUnnamedParams: true })(pathname) &&
      matchHas({ headers }, {}, rule.has, rule.missing)
  )

test('tenant routes are ones Next accepts', () => {
  checkCustomRoutes(tenantChain, 'rewrite')
  checkCustomRoutes(indicatorsRedirects(tenanted, tenantOptions), 'redirect')
  checkCustomRoutes(indicatorsRedirects({ ...tenanted, localePrefix: 'always' }, tenantOptions), 'redirect')
  checkCustomRoutes(stylesheetPreloadHeaders(tenanted, tenantOptions), 'header')
  // on a preview: the API's guard and move, then the path; on a tenant's
  // domain: the API, the path and the root; without a host: the API and the path
  assert.equal(tenantRewrites(tenanted, tenantOptions).length, 3 + 3 + 2)
})

test('puts a tenant\'s host in front of the path on its own domain, marked', () => {
  assert.equal(resolve(tenantChain, '/', own()), '/host~acme.org/en/-/-')
  assert.equal(resolve(tenantChain, '/login', own()), '/host~acme.org/en/-/-/login')
  assert.equal(resolve(tenantChain, '/fr', own()), '/host~acme.org/fr/-/-')
  assert.equal(resolve(tenantChain, '/fr/login', own()), '/host~acme.org/fr/-/-/login')
  assert.equal(
    resolve(tenantChain, '/login', own({ cookie: 'theme=dark', 'x-vercel-ip-timezone': 'America/New_York' })),
    '/host~acme.org/en/theme~dark/tz~EST/login'
  )
  // as Next hands the host to a condition: lowercased, without its port
  assert.equal(resolve(tenantChain, '/login', { host: 'Shop.Acme.ORG:443' }), '/host~shop.acme.org/en/-/-/login')
})

test('takes the tenant from the path on a preview host, and marks it', () => {
  for (const host of ['my-app-git-x-team.vercel.app', 'localhost:3000', 'members.localhost:1355', '127.0.0.1:3000']) {
    assert.equal(resolve(tenantChain, '/acme.org', { host }), '/path~acme.org/en/-/-', host)
    assert.equal(resolve(tenantChain, '/acme.org/login', { host }), '/path~acme.org/en/-/-/login', host)
  }
  assert.equal(
    resolve(tenantChain, '/acme.org/fr/login', preview({ cookie: 'theme=light' })),
    '/path~acme.org/fr/theme~light/-/login'
  )
  // the root names no tenant: it is the app's own, outside the tree
  assert.equal(resolve(tenantChain, '/', preview()), '/')
  // a label is one label
  assert.equal(resolve(tenantChain, '/login', { host: 'a.b.vercel.app' }), '/host~a.b.vercel.app/en/-/-/login')
})

test('groups the preview hosts, so a condition matches them whole', () => {
  const isPreview = (host) =>
    Boolean(matchHas({ headers: { host } }, {}, [{ type: 'host', value: tenanted.tenant.previewPattern }]))
  // as Next hands a host to a condition: lowercased, cut at its first colon,
  // so [::1]:3000 is [
  for (const host of ['localhost', 'members.localhost', '127.0.0.1', 'x.vercel.app', 'x.vercel.app.', 'localhost.', '[::1]:3000']) {
    assert.ok(isPreview(host), host)
  }
  for (const host of ['localhostel.com', 'a.b.vercel.app', 'shop.localhost.example.com', 'vercel.app', 'evil.org']) {
    assert.equal(isPreview(host), false, host)
  }
})

test('takes a tenant named like a file for a tenant, and a file for a file', () => {
  const sheets = normalizeConfig({
    tenant: true,
    locales: ['en'],
    defaultLocale: 'en',
    prefs: { theme: { values: ['dark'], stylesheet: '/theme.css' } },
  })
  const chain = indicatorsRewrites(sheets, { excludeStems: ['icon', 'sitemap'] })
  for (const tenant of ['icon.example.com', 'favicon.io', 'sitemap.acme.org', 'theme.example.com']) {
    assert.equal(resolve(chain, '/login', { host: tenant }), `/host~${tenant}/en/-/-/login`, tenant)
    assert.equal(resolve(chain, `/${tenant}/login`, preview()), `/path~${tenant}/en/-/-/login`, tenant)
  }
  for (const headers of [own(), preview()]) {
    for (const path of ['/icon', '/icon.png', '/icon/1', '/sitemap.xml', '/sitemap/0.xml', '/theme.dark.css']) {
      assert.equal(resolve(chain, path, headers), path, `${headers.host} ${path}`)
    }
    assert.equal(resolve(chain, '/theme.css', { ...headers, cookie: 'theme=dark' }), '/theme.dark.css')
  }
  // and a path naming one on another's domain is just a path
  assert.equal(
    resolve(chain, '/icon.example.com/en/-/-/login', { host: 'evil.org' }),
    '/host~evil.org/en/-/-/icon.example.com/en/-/-/login'
  )
})

test('serves public/, Next\'s own paths and routes beside the tenant without one', () => {
  for (const headers of [own(), preview(), { host: 'localhost:3000' }, {}]) {
    const label = headers.host ?? 'no host'
    for (const path of [
      '/_next/static/chunks/a.js',
      '/next.svg',
      '/status',
      '/status/live',
      '/sitemap.xml',
      '/downloads/-.cache/x/y.zip',
    ]) {
      assert.equal(resolve(tenantChain, path, { ...headers, cookie: 'theme=dark' }), path, `${label} ${path}`)
    }
    // a stylesheet, which lives in public/ too
    assert.equal(resolve(tenantChain, '/accent.css', { ...headers, cookie: 'accent=blue' }), '/accent.blue.css')
    assert.equal(resolve(tenantChain, '/accent.css', headers), '/accent.default.css')
  }
  // a lookalike is a page
  assert.equal(resolve(tenantChain, '/statuses', own()), '/host~acme.org/en/-/-/statuses')
})

test('serves routes beside the locale under the tenant, without a locale', () => {
  for (const path of ['/oidc/auth', '/.well-known/openid-configuration', '/feed', '/opengraph-image.png']) {
    assert.equal(resolve(tenantChain, path, own()), `/host~acme.org${path}`)
    assert.equal(resolve(tenantChain, `/acme.org${path}`, preview()), `/path~acme.org${path}`)
  }
})

test('puts an API\'s tenant after /api, where the Pages Router serves one', () => {
  assert.equal(resolve(tenantChain, '/api', own()), '/api/host~acme.org')
  assert.equal(resolve(tenantChain, '/api/orders/7', own({ cookie: 'theme=dark' })), '/api/host~acme.org/orders/7')
  assert.equal(resolve(tenantChain, '/acme.org/api', preview()), '/api/path~acme.org')
  assert.equal(resolve(tenantChain, '/acme.org/api/orders/7', preview()), '/api/path~acme.org/orders/7')
  assert.equal(resolve(tenantChain, '/acme.org/api/orders', { host: 'localhost:3000' }), '/api/path~acme.org/orders')
  // a lookalike is a page
  assert.equal(resolve(tenantChain, '/apiary', own()), '/host~acme.org/en/-/-/apiary')
  // the path never chooses the tenant on a tenant's domain, and on a preview
  // or without a host the internal form gets the empty one
  assert.equal(resolve(tenantChain, '/api/host~evil.org/orders', own()), '/api/host~acme.org/host~evil.org/orders')
  assert.equal(resolve(tenantChain, '/api/host~acme.org/orders', preview()), '/api/-/host~acme.org/orders')
  assert.equal(resolve(tenantChain, '/api/path~acme.org/orders', preview()), '/api/-/path~acme.org/orders')
  assert.equal(resolve(tenantChain, '/api/host~acme.org/orders'), '/api/-/host~acme.org/orders')
})

test('serves an API without a tenant when tenant.exclude names it', () => {
  const shared = normalizeConfig({ tenant: { exclude: ['api'] }, locales: ['en'], defaultLocale: 'en' })
  const chain = indicatorsRewrites(shared)
  checkCustomRoutes(chain, 'rewrite')
  assert.equal(resolve(chain, '/api/orders', own()), '/api/orders')
  assert.equal(resolve(chain, '/api/orders', preview()), '/api/orders')
  assert.equal(resolve(chain, '/api/orders'), '/api/orders')
  assert.equal(resolve(chain, '/acme.org/api/orders', preview()), '/path~acme.org/api/orders')
  assert.equal(resolve(chain, '/login', own()), '/host~acme.org/en/-/-/login')
})

test('never lets a path choose the tenant on a tenant\'s own domain', () => {
  assert.equal(resolve(tenantChain, '/evil.org/login', own()), '/host~acme.org/en/-/-/evil.org/login')
  assert.equal(resolve(tenantChain, '/host~evil.org/login', own()), '/host~acme.org/en/-/-/host~evil.org/login')
  // the internal path, asked for directly, gets the locale and segments again
  assert.equal(
    resolve(tenantChain, '/host~acme.org/en/-/-/login', own()),
    '/host~acme.org/en/-/-/host~acme.org/en/-/-/login'
  )
  assert.equal(resolve(tenantChain, '/en/-/-/login', own()), '/host~acme.org/en/-/-/-/-/login')
})

test('never serves an internal path asked for on a preview host, or without a host', () => {
  assert.equal(resolve(tenantChain, '/acme.org/en/-/-/login', preview()), '/path~acme.org/en/-/-/-/-/login')
  // marked twice, which is no hostname
  const twice = resolve(tenantChain, '/host~acme.org/en/-/-/login', preview())
  assert.equal(twice, '/path~host~acme.org/en/-/-/-/-/login')
  assert.equal(decodeTenant(twice.split('/')[1]), undefined)
  // no host: the empty tenant, which is none, and nothing after it is touched
  assert.equal(resolve(tenantChain, '/host~acme.org/en/-/-/login'), '/-/host~acme.org/en/-/-/login')
  assert.equal(resolve(tenantChain, '/login', { host: '' }), '/-/login')
  // but what is served without a tenant still is, so a probe gets its answer
  assert.equal(resolve(tenantChain, '/status'), '/status')
  assert.equal(resolve(tenantChain, '/_next/static/a.js'), '/_next/static/a.js')
})

test('takes preview hosts from the config, or none', () => {
  const custom = normalizeConfig({ tenant: { previewHosts: ['*.preview.acme.dev'] }, segments: ['tenant'] })
  const chain = indicatorsRewrites(custom)
  checkCustomRoutes(chain, 'rewrite')
  assert.equal(resolve(chain, '/shop.org/x', { host: 'pr-1.preview.acme.dev' }), '/path~shop.org/x')
  assert.equal(resolve(chain, '/x', { host: 'my-app.vercel.app' }), '/host~my-app.vercel.app/x')

  const none = normalizeConfig({ tenant: { previewHosts: [] }, segments: ['tenant'] })
  const bare = indicatorsRewrites(none)
  checkCustomRoutes(bare, 'rewrite')
  // the API, the path and the root on any host; the API and the path without one
  assert.equal(bare.length, 5)
  assert.ok(bare.every((rewrite) => rewrite.has === undefined || rewrite.missing === undefined))
  assert.equal(resolve(bare, '/x', { host: 'localhost:3000' }), '/host~localhost/x')
})

test('needs only the tenant step when the tenant is the only segment', () => {
  const only = normalizeConfig({ tenant: true, segments: ['tenant'] })
  const chain = indicatorsRewrites(only, { exclude: ['next.svg'] })
  assert.equal(resolve(chain, '/', own()), '/host~acme.org')
  assert.equal(resolve(chain, '/login', own()), '/host~acme.org/login')
  assert.equal(resolve(chain, '/acme.org/login', preview()), '/path~acme.org/login')
  assert.equal(resolve(chain, '/next.svg', own()), '/next.svg')
  assert.deepEqual(indicatorsRedirects(only), [])
})

test('puts the empty segments after the tenant for a site in one language', () => {
  const single = normalizeConfig({ tenant: true, prefs: { theme: { values: ['dark'] } } })
  const chain = indicatorsRewrites(single, { exclude: ['downloads'] })
  checkCustomRoutes(chain, 'rewrite')
  assert.equal(resolve(chain, '/', own()), '/host~acme.org/-/-')
  assert.equal(resolve(chain, '/login', own({ cookie: 'theme=dark' })), '/host~acme.org/theme~dark/-/login')
  assert.equal(resolve(chain, '/acme.org', preview()), '/path~acme.org/-/-')
  // anchored after the tenant, so a route beside the segments is left alone
  assert.equal(resolve(chain, '/feed', own({ cookie: 'theme=dark' })), '/host~acme.org/theme~dark/-/feed')
  assert.equal(resolve(chain, '/.well-known/x', own({ cookie: 'theme=dark' })), '/host~acme.org/.well-known/x')
  assert.equal(
    resolve(chain, '/acme.org/.well-known/x', preview({ cookie: 'theme=dark' })),
    '/path~acme.org/.well-known/x'
  )
  assert.equal(resolve(chain, '/api/x', own({ cookie: 'theme=dark' })), '/api/host~acme.org/x')
  // and the cleanup of the marker never reaches a path without a tenant
  assert.equal(resolve(chain, '/downloads/-.cache/x/y.zip', own()), '/downloads/-.cache/x/y.zip')
})

test('redirects the default locale away in whichever shape the host gives the path', () => {
  const redirects = indicatorsRedirects(tenanted, tenantOptions)
  assert.equal(redirectOf(redirects, '/en', own()), '/')
  assert.equal(redirectOf(redirects, '/en/login', own()), '/login')
  assert.equal(redirectOf(redirects, '/acme.org/en', preview()), '/acme.org')
  assert.equal(redirectOf(redirects, '/acme.org/en/login', preview()), '/acme.org/login')
  assert.equal(redirectOf(redirects, '/icon.example.com/en/login', preview()), '/icon.example.com/login')
  // a preview's first segment is a tenant, which may well be called en
  assert.equal(redirectOf(redirects, '/en/login', preview()), undefined)
  assert.equal(redirectOf(redirects, '/acme.org/en/login', own()), undefined)
  assert.equal(redirectOf(redirects, '/fr/login', own()), undefined)

  const always = indicatorsRedirects({ ...tenanted, localePrefix: 'always' }, tenantOptions)
  assert.equal(redirectOf(always, '/login', own()), '/en/login')
  assert.equal(redirectOf(always, '/acme.org/login', preview()), '/acme.org/en/login')
  for (const [path, headers] of [
    ['/fr/login', own()],
    ['/acme.org/fr/login', preview()],
    ['/next.svg', own()],
    ['/next.svg', preview()],
    ['/api/x', own()],
    ['/acme.org/api/x', preview()],
    ['/accent.css', own()],
    ['/', own()],
    ['/', preview()],
    ['/acme.org', preview()],
  ]) {
    assert.equal(redirectOf(always, path, headers), undefined, `${headers.host} ${path}`)
  }
})

test('finds the pages for the headers on either kind of host', () => {
  const headers = stylesheetPreloadHeaders(tenanted, tenantOptions)
  assert.equal(headers.length, 2)
  for (const [path, request] of [
    ['/', own()],
    ['/login', own()],
    ['/fr/login', own()],
    ['/acme.org', preview()],
    ['/acme.org/', preview()],
    ['/acme.org/login', preview()],
    ['/acme.org/fr/login/', preview()],
    ['/icon.example.com/login', preview()],
  ]) {
    assert.ok(appliesTo(headers, path, request), `${request.host} ${path} is a page`)
  }
  for (const [path, request] of [
    ['/api/x', own()],
    ['/feed', own()],
    ['/next.svg', own()],
    ['/status', own()],
    ['/accent.css', own()],
    ['/_next/static/a.js', own()],
    ['/', preview()],
    ['/next.svg', preview()],
    ['/status', preview()],
    ['/accent.css', preview()],
    ['/accent.blue.css', preview()],
    ['/icon.png', preview()],
    ['/acme.org/api/x', preview()],
    ['/acme.org/feed', preview()],
    ['/acme.org/logo.png', preview()],
  ]) {
    assert.equal(appliesTo(headers, path, request), false, `${request.host} ${path} is not a page`)
  }
  const hinted = normalizeConfig({ tenant: true, segments: ['tenant'], flags: { m: { header: 'ect', values: ['2g'], stylesheet: '/m.css' } } })
  assert.equal(clientHintHeaders(hinted).length, 2)
})

test('puts hard segments after the flags under a tenant, and quarantines them in either shape', () => {
  const flags = normalizeHardFlags({ beta: { values: ['secret'] } }, tenanted)
  const hardTenant = hardFlagRewrites(tenanted, flags, tenantOptions)
  checkCustomRoutes(hardTenant.beforeFiles, 'rewrite')
  checkCustomRoutes(hardTenant.fallback, 'rewrite')
  const chain = [...tenantChain, ...hardTenant.beforeFiles]
  assert.equal(resolve(chain, '/login', own({ cookie: 'beta=secret' })), '/host~acme.org/en/-/-/beta/login')
  assert.equal(resolve(chain, '/acme.org/login', preview({ cookie: 'beta=secret' })), '/path~acme.org/en/-/-/beta/login')
  assert.equal(resolve(chain, '/beta/login', own()), '/host~acme.org/en/-/-/-/beta/login')
  assert.equal(resolve(chain, '/acme.org/beta/login', preview()), '/path~acme.org/en/-/-/-/beta/login')
  assert.equal(stripOnce(hardTenant.fallback, '/host~acme.org/en/-/-/beta/about'), '/host~acme.org/en/-/-/about')
  // a name left alone under the tenant cannot be one
  assert.throws(
    () => hardFlagRewrites(tenanted, normalizeHardFlags({ feed: { values: ['x'] } }, tenanted), tenantOptions),
    /never rewritten/
  )
  // one served without a tenant never reaches a hard segment
  assert.doesNotThrow(() =>
    hardFlagRewrites(tenanted, normalizeHardFlags({ status: { values: ['x'] } }, tenanted), tenantOptions)
  )
})

test('refuses a name served without a tenant that would be taken for one', () => {
  assert.throws(() => tenantRewrites(tenanted, { exclude: ['host~x.org'] }), /would be taken for one/)
})

test('serves a single tenant on every host, previews and all, with nothing in the path', () => {
  const single = normalizeConfig({
    tenant: 'acme.org',
    locales: ['en', 'fr'],
    defaultLocale: 'en',
    prefs: { theme: { values: ['dark'] }, accent: { values: ['blue'], stylesheet: '/accent.css' } },
  })
  const chain = indicatorsRewrites(single, { exclude: ['next.svg'] })
  checkCustomRoutes(chain, 'rewrite')
  // the API, the path and the root: no host condition, no guard
  const steps = tenantRewrites(single, { exclude: ['next.svg'] })
  assert.equal(steps.length, 3)
  assert.ok(steps.every((rewrite) => rewrite.has === undefined && rewrite.missing === undefined))

  for (const headers of [own(), preview(), { host: 'localhost:3000' }, {}]) {
    const label = headers.host ?? 'no host'
    assert.equal(resolve(chain, '/', headers), '/host~acme.org/en/-/-', label)
    assert.equal(resolve(chain, '/fr/login', { ...headers, cookie: 'theme=dark' }), '/host~acme.org/fr/theme~dark/-/login', label)
    assert.equal(resolve(chain, '/api/orders', headers), '/api/host~acme.org/orders', label)
    assert.equal(resolve(chain, '/next.svg', headers), '/next.svg', label)
    assert.equal(resolve(chain, '/accent.css', { ...headers, cookie: 'accent=blue' }), '/accent.blue.css', label)
    // no path names another tenant
    assert.equal(resolve(chain, '/host~shop.org/login', headers), '/host~acme.org/en/-/-/host~shop.org/login', label)
    assert.equal(resolve(chain, '/api/host~shop.org/orders', headers), '/api/host~acme.org/host~shop.org/orders', label)
  }

  // one shape of public path, so one redirect each and one header rule, for any host
  const redirects = indicatorsRedirects(single)
  checkCustomRoutes(redirects, 'redirect')
  assert.deepEqual(redirects, [
    { source: '/en', destination: '/', permanent: true },
    { source: '/en/:path*', destination: '/:path*', permanent: true },
  ])
  assert.equal(redirectOf(redirects, '/en/login', preview()), '/login')
  const headers = stylesheetPreloadHeaders(single, { exclude: ['next.svg'] })
  assert.equal(headers.length, 1)
  assert.equal(headers[0].has, undefined)
  assert.equal(headers[0].missing, undefined)
  assert.ok(appliesTo(headers, '/login', preview()))
  assert.equal(appliesTo(headers, '/api/x', preview()), false)
})


/**
 * What Next does after `beforeFiles`: a file or a static route at the
 * path is served; otherwise each `afterFiles` rewrite is tried in turn,
 * and the first that matches decides the path the dynamic routes see.
 */
const afterChain = (before, after, pathname, headers = {}, files = []) => {
  const current = resolve(before, pathname, headers)
  if (files.includes(current)) return current
  for (const rewrite of after) {
    const params = getPathMatch(rewrite.source, { strict: true, removeUnnamedParams: true })(current)
    if (!params) continue
    const hasParams = matchHas({ headers }, {}, rewrite.has, rewrite.missing)
    if (!hasParams) continue
    return prepareDestination({
      appendParamsToQuery: true,
      destination: rewrite.destination,
      params: { ...params, ...hasParams },
      query: {},
    }).parsedDestination.pathname
  }
  return current
}

test('never lets a path left alone reach a tenant\'s pages, nor a hard segment', () => {
  const flags = normalizeHardFlags({ beta: { values: ['secret'] }, canary: { values: ['c'] } }, tenanted)
  const hard = hardFlagRewrites(tenanted, flags, tenantOptions)
  const before = [...tenantChain, ...hard.beforeFiles]
  const serve = (path, headers = {}, files = []) => afterChain(before, hard.afterFiles, path, headers, files)
  for (const headers of [own(), preview(), {}]) {
    const label = headers.host ?? 'no host'
    // Left alone, so it matches app/[tenant]/… with a segment read refuses.
    for (const path of ['/next.svg/en/-/-/login', '/downloads/fr/-/-/x']) {
      assert.equal(serve(path, { ...headers, cookie: 'beta=secret' }), path, `${label} ${path}`)
      assert.equal(decodeTenant(path.split('/')[1]), undefined, path)
    }
    // Next renders a page beside the layout that refuses it, so a hard
    // segment in its place gets an empty one in front, and no gated route
    // matches; nothing before it moves.
    assert.equal(serve('/status/en/-/-/beta/login', headers), '/status/en/-/-/-/beta/login', label)
    assert.equal(serve('/sitemap.xml/a/b/c/beta/x', headers), '/sitemap.xml/a/b/c/-/beta/x', label)
    // with two flags, the earlier one stays where it is, off the gated place
    assert.equal(serve('/status/a/b/beta/canary/login', headers), '/status/a/b/beta/-/canary/login', label)
  }
  // a file or a static route there is served before any of it
  assert.equal(
    serve('/downloads/v2/linux/beta/app.zip', own(), ['/downloads/v2/linux/beta/app.zip']),
    '/downloads/v2/linux/beta/app.zip'
  )
  // after the tenant too: what is left alone beside [locale]
  assert.equal(
    serve('/.well-known/x/y/beta/login', own()),
    '/host~acme.org/.well-known/x/y/-/beta/login'
  )
  assert.equal(
    serve('/acme.org/feed/x/y/beta/login', preview()),
    '/path~acme.org/feed/x/y/-/beta/login'
  )
  // the API's tenant and the hostless guard's empty one are left alone too
  assert.equal(serve('/api/x/y/beta/login', own()), '/api/host~acme.org/x/y/-/beta/login')
  assert.equal(serve('/x/y/z/beta/login'), '/-/x/y/z/-/beta/login')
  // and a beta user is still let in, the chain's own path untouched
  assert.equal(serve('/login', own({ cookie: 'beta=secret' })), '/host~acme.org/en/-/-/beta/login')
  assert.equal(serve('/fr/login', own({ cookie: 'beta=secret; canary=c' })), '/host~acme.org/fr/-/-/beta/canary/login')
})

test('pushes a hard segment off its place in a path the chain left alone, tenant or not', () => {
  const flags = normalizeHardFlags({ beta: { values: ['secret'] }, canary: { values: ['c'] } }, config)
  const hard = hardFlagRewrites(config, flags, options)
  const serve = (path, headers = {}, files = []) =>
    afterChain([...rewrites, ...hard.beforeFiles], hard.afterFiles, path, headers, files)
  // next.svg and oidc are left alone, so they would match app/[locale]/…/beta/…
  assert.equal(serve('/next.svg/-/-/beta/login'), '/next.svg/-/-/-/beta/login')
  assert.equal(serve('/oidc/a/b/beta'), '/oidc/a/b/-/beta')
  assert.equal(serve('/oidc/a/beta/canary/login'), '/oidc/a/beta/-/canary/login')
  // a static route or a file there wins, as it did before
  assert.equal(serve('/api/v1/features/beta', {}, ['/api/v1/features/beta']), '/api/v1/features/beta')
  // a path the chain did localize is the quarantine's, as before
  assert.equal(serve('/fr/beta/login'), '/fr/-/-/-/beta/login')
  assert.equal(serve('/fr/login', { cookie: 'beta=secret' }), '/fr/-/-/beta/login')
  // and what is left alone without one in that place stays as it is
  assert.equal(serve('/oidc/a/b/c/beta'), '/oidc/a/b/c/beta')
})

test('takes a host with a trailing dot for the same tenant', () => {
  assert.equal(resolve(tenantChain, '/login', { host: 'acme.org.' }), '/host~acme.org/en/-/-/login')
  assert.equal(resolve(tenantChain, '/api/x', { host: 'Acme.Org.:443' }), '/api/host~acme.org/x')
})

test('takes the tenant from the path on a preview host however Next was handed it', () => {
  assert.equal(resolve(tenantChain, '/acme.org/login', { host: 'my-app.vercel.app.' }), '/path~acme.org/en/-/-/login')
  assert.equal(resolve(tenantChain, '/acme.org/login', { host: '[::1]:3000' }), '/path~acme.org/en/-/-/login')
})

test('leaves /api alone on a preview, with nothing put in the query', () => {
  // resolve checks that no param leaks into the query
  assert.equal(resolve(tenantChain, '/api', preview()), '/api')
  assert.equal(resolve(tenantChain, '/api/x', preview()), '/api/-/x')
})
