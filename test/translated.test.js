// pagesTranslated: a folder of translated pages, `app/[locale]/fr/…`, found
// by the first routing pass, with the shared pages behind it in `fallback`.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createIndicators } from '../dist/index.js'
import { normalizeConfig, normalizeHardFlags } from '../dist/config.js'
import { splitLocale } from '../dist/hrefs.js'
import {
  hardFlagRewrites,
  indicatorsRedirects,
  indicatorsRewrites,
  translatedPageRewrites,
} from '../dist/routes.js'
import { withFairGardenIndicators } from '../dist/withFairGardenIndicators.js'

// Next's own matcher, `has` evaluation and destination builder.
const require = createRequire(import.meta.url)
const { getPathMatch } = require('next/dist/shared/lib/router/utils/path-match')
const { matchHas, prepareDestination } = require('next/dist/shared/lib/router/utils/prepare-destination')
const { checkCustomRoutes } = require('next/dist/lib/load-custom-routes')

const apply = (rewrite, pathname, req) => {
  const params = getPathMatch(rewrite.source, { strict: true, removeUnnamedParams: true })(pathname)
  if (!params) return undefined
  const hasParams = matchHas(req, {}, rewrite.has, rewrite.missing)
  if (!hasParams) return undefined
  const { parsedDestination } = prepareDestination({
    appendParamsToQuery: true,
    destination: rewrite.destination,
    params: { ...params, ...hasParams },
    query: {},
  })
  assert.deepEqual(parsedDestination.query, {}, `no param of ${rewrite.source} leaks into the query`)
  return parsedDestination.pathname
}

/**
 * What Next does: every `beforeFiles` rewrite against the path the last one
 * produced; then, only while no route matches, each `fallback` rewrite in
 * turn, checking after each.
 */
const router = (config, hardFlags = []) => {
  const hard = hardFlagRewrites(config, hardFlags)
  const translated = translatedPageRewrites(config, hardFlags)
  const beforeFiles = [
    ...indicatorsRewrites(config),
    ...translated.quarantine,
    ...hard.beforeFiles,
    ...translated.inject,
  ]
  const fallback = translated.fallback(hard.fallback)
  checkCustomRoutes(beforeFiles, 'rewrite')
  checkCustomRoutes(fallback, 'rewrite')
  checkCustomRoutes(indicatorsRedirects(config), 'redirect')
  return (routes, pathname, headers = {}) => {
    const req = { headers }
    const exists = (candidate) => routes.some((route) => route.test(candidate))
    let current = pathname
    for (const rewrite of beforeFiles) current = apply(rewrite, current, req) ?? current
    if (exists(current)) return current
    for (const rewrite of fallback) {
      const next = apply(rewrite, current, req)
      if (next === undefined) continue
      current = next
      if (exists(current)) return current
    }
    return `404 ${current}`
  }
}

const config = normalizeConfig({
  locales: ['en', 'fr', 'de'],
  defaultLocale: 'en',
  pagesTranslated: ['fr'],
  prefs: { theme: { values: ['light', 'dark'] } },
})
const serve = router(config)

/** Shared home, login and guides for every locale; French home and login. */
const pages = [
  /^\/(en|fr|de)\/[^/]+\/[^/]+$/,
  /^\/(en|fr|de)\/[^/]+\/[^/]+\/(login|guides)$/,
  /^\/(en|fr|de)\/[^/]+\/[^/]+\/fr$/,
  /^\/(en|fr|de)\/[^/]+\/[^/]+\/fr\/login$/,
]

test('a locale with translated pages is served its own, or the shared one', () => {
  assert.equal(serve(pages, '/fr/login'), '/fr/-/-/fr/login')
  assert.equal(serve(pages, '/fr'), '/fr/-/-/fr')
  assert.equal(serve(pages, '/fr/guides'), '/fr/-/-/guides')
  assert.equal(serve(pages, '/fr/login', { cookie: 'theme=dark' }), '/fr/theme~dark/-/fr/login')
  assert.equal(serve(pages, '/fr/nope'), '404 /fr/-/-/nope')
})

test('the default locale and the others never look for one', () => {
  const rewrites = translatedPageRewrites(config)
  assert.equal(rewrites.inject.length, 1)
  assert.match(rewrites.inject[0].source, /^\/:locale\(fr\)\//)
  assert.equal(serve(pages, '/login'), '/en/-/-/login')
  assert.equal(serve(pages, '/'), '/en/-/-')
  assert.equal(serve(pages, '/de/login'), '/de/-/-/login')
})

test('another locale cannot reach the French pages', () => {
  assert.equal(serve(pages, '/de/fr/login'), '404 /de/-/-/-/fr/login')
  assert.equal(serve(pages, '/fr/login', {}), '/fr/-/-/fr/login')
  assert.equal(serve(pages, '/en/fr/login'), '404 /en/-/-/-/fr/login')
})

test('the folder named in the public path redirects to the page', () => {
  const redirects = indicatorsRedirects(config)
  const to = (pathname) => {
    for (const redirect of redirects) {
      const params = getPathMatch(redirect.source, { strict: true, removeUnnamedParams: true })(pathname)
      if (params) return prepareDestination({ destination: redirect.destination, params, query: {} }).parsedDestination.pathname
    }
    return undefined
  }
  assert.equal(to('/fr/fr/login'), '/fr/login')
  assert.equal(to('/fr/fr'), '/fr')
  assert.equal(to('/fr/login'), undefined)
  assert.ok(redirects.filter((redirect) => redirect.source.startsWith('/fr/fr')).every((r) => r.permanent))
})

test('nothing changes without pagesTranslated', () => {
  const plain = normalizeConfig({ locales: ['en', 'fr'], defaultLocale: 'en' })
  const rewrites = translatedPageRewrites(plain)
  assert.deepEqual(rewrites.quarantine, [])
  assert.deepEqual(rewrites.inject, [])
  const strips = [{ source: '/x', destination: '/y' }]
  assert.equal(rewrites.fallback(strips), strips)
})

// ---- with hard flags ------------------------------------------------------

const flags = normalizeHardFlags(
  { beta: { values: ['yes'] }, labs: { values: ['yes'] } },
  config
)
const serveHard = router(config, flags)
const base = '^\\/(en|fr|de)\\/[^/]+\\/[^/]+'
const page = (path) => new RegExp(`${base}${path}$`)

test('a French beta user is served beta in French, beta, French, then the shared page', () => {
  const beta = { cookie: 'beta=yes' }
  const everything = [page('/login'), page('/beta/login'), page('/fr/login'), page('/beta/fr/login')]
  assert.equal(serveHard(everything, '/fr/login', beta), '/fr/-/-/beta/fr/login')
  assert.equal(serveHard([page('/login'), page('/beta/login'), page('/fr/login')], '/fr/login', beta), '/fr/-/-/beta/login')
  assert.equal(serveHard([page('/login'), page('/fr/login')], '/fr/login', beta), '/fr/-/-/fr/login')
  assert.equal(serveHard([page('/login')], '/fr/login', beta), '/fr/-/-/login')
  // The others are as before.
  assert.equal(serveHard(everything, '/login', beta), '/en/-/-/beta/login')
  assert.equal(serveHard([page('/login')], '/de/login', beta), '/de/-/-/login')
})

test('with two hard flags each combination is tried, the later flag first', () => {
  const both = { cookie: 'beta=yes; labs=yes' }
  assert.equal(
    serveHard([page('/login'), page('/beta/labs/fr/login')], '/fr/login', both),
    '/fr/-/-/beta/labs/fr/login'
  )
  assert.equal(serveHard([page('/login'), page('/beta/fr/login')], '/fr/login', both), '/fr/-/-/beta/fr/login')
  assert.equal(serveHard([page('/login'), page('/fr/login')], '/fr/login', both), '/fr/-/-/fr/login')
  assert.equal(serveHard([page('/login')], '/fr/login', both), '/fr/-/-/login')
})

test('a forged hard or translated segment still matches nothing', () => {
  const everything = [page('/login'), page('/beta/login'), page('/fr/login'), page('/beta/fr/login')]
  assert.match(serveHard(everything, '/fr/beta/login'), /^404 /)
  assert.match(serveHard(everything, '/de/fr/login', { cookie: 'beta=yes' }), /^404 /)
})

// ---- the tree's other shapes ---------------------------------------------

test('a tree that is the locale alone, as a docs site has', () => {
  const docs = normalizeConfig({ segments: ['locale'], locales: ['en-US', 'fr'], defaultLocale: 'en-US', pagesTranslated: ['fr'] })
  const serveDocs = router(docs)
  const routes = [/^\/(en-US|fr)$/, /^\/(en-US|fr)\/overview$/, /^\/(en-US|fr)\/fr$/]
  assert.equal(serveDocs(routes, '/fr'), '/fr/fr')
  assert.equal(serveDocs(routes, '/fr/overview'), '/fr/overview')
  assert.equal(serveDocs(routes, '/'), '/en-US')
})

test('with a tenant, after the host', () => {
  const tenanted = normalizeConfig({
    tenant: true,
    locales: ['en', 'fr'],
    defaultLocale: 'en',
    pagesTranslated: ['fr'],
  })
  const serveTenant = router(tenanted)
  const routes = [
    /^\/host~[^/]+\/(en|fr)\/[^/]+\/[^/]+\/login$/,
    /^\/host~[^/]+\/(en|fr)\/[^/]+\/[^/]+\/fr\/login$/,
  ]
  const host = { host: 'acme.org' }
  assert.equal(serveTenant(routes, '/fr/login', host), '/host~acme.org/fr/-/-/fr/login')
  assert.equal(serveTenant(routes.slice(0, 1), '/fr/login', host), '/host~acme.org/fr/-/-/login')
  assert.equal(serveTenant(routes, '/login', host), '/host~acme.org/en/-/-/login')
})

// ---- config and paths ------------------------------------------------------

test('pagesTranslated lists other locales than the default, once', () => {
  const make = (pagesTranslated) => () => normalizeConfig({ locales: ['en', 'fr'], defaultLocale: 'en', pagesTranslated })
  assert.throws(make(['en']), /default locale, "en": its pages are the shared ones/)
  assert.throws(make(['de']), /"de", which is not one of the locales/)
  assert.throws(make(['fr', 'fr']), /same locale twice/)
  assert.deepEqual(make(['fr'])().pagesTranslated, ['fr'])
  assert.deepEqual(normalizeConfig({ locales: ['en'], defaultLocale: 'en' }).pagesTranslated, [])
})

test('a translated page’s internal path splits as its public one', () => {
  assert.deepEqual(splitLocale(config, '/fr/fr/login'), { locale: 'fr', pathname: '/login' })
  assert.deepEqual(splitLocale(config, '/fr/fr'), { locale: 'fr', pathname: '/' })
  assert.deepEqual(splitLocale(config, '/fr/login'), { locale: 'fr', pathname: '/login' })
  assert.deepEqual(splitLocale(config, '/de/de/login'), { locale: 'de', pathname: '/de/login' })
})

test('the plugin says when a folder named after a locale is not listed', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'indicators-'))
  for (const file of ['app/[locale]/[prefs]/[flags]/login/page.tsx', 'app/[locale]/[prefs]/[flags]/(translated)/de/login/page.tsx']) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), '')
  }
  const site = createIndicators({ locales: ['en', 'fr', 'de'], defaultLocale: 'en', pagesTranslated: ['fr'] })
  const written = []
  const original = process.stderr.write
  process.stderr.write = (chunk) => (written.push(String(chunk)), true)
  try {
    withFairGardenIndicators({}, site, { root })
  } finally {
    process.stderr.write = original
  }
  assert.match(written.join(''), /pagesTranslated does not list it[\s\S]*- de: app\/\[locale\]\/\[prefs\]\/\[flags\]\/\(translated\)\/de\/login/)
})
