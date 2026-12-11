// followLocaleCookie: the locale the user chose, followed on every page they
// open, through Next's redirects as Next matches them.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { normalizeConfig } from '../dist/config.js'
import { indicatorsRedirects } from '../dist/routes.js'

const require = createRequire(import.meta.url)
const { getPathMatch } = require('next/dist/shared/lib/router/utils/path-match')
const { matchHas, prepareDestination } = require('next/dist/shared/lib/router/utils/prepare-destination')
const { checkCustomRoutes } = require('next/dist/lib/load-custom-routes')

/** Where Next sends a request, through every redirect in turn: the path, or none. */
const follower = (config) => {
  const redirects = indicatorsRedirects(normalizeConfig(config))
  checkCustomRoutes(redirects, 'redirect')
  // A page load from outside the site, by default: an address typed in.
  return (pathname, { cookie, dest = 'document', site = 'none', host = 'example.org' } = {}) => {
    const headers = {
      host,
      ...(cookie ? { cookie: `locale=${cookie}` } : {}),
      ...(dest ? { 'sec-fetch-dest': dest } : {}),
      ...(site ? { 'sec-fetch-site': site } : {}),
    }
    const seen = []
    let current = pathname
    for (let hops = 0; hops < 5; hops++) {
      const redirect = redirects.find((candidate) => {
        const params = getPathMatch(candidate.source, { strict: true, removeUnnamedParams: true })(current)
        return params && matchHas({ headers }, {}, candidate.has, candidate.missing)
      })
      if (!redirect) break
      const params = {
        ...getPathMatch(redirect.source, { strict: true, removeUnnamedParams: true })(current),
        ...matchHas({ headers }, {}, redirect.has, redirect.missing),
      }
      current = prepareDestination({ destination: redirect.destination, params, query: {} }).parsedDestination.pathname
      seen.push(current)
    }
    return seen.at(-1)
  }
}

const follow = follower({
  locales: ['en', 'fr', 'de'],
  defaultLocale: 'en',
  pagesTranslated: ['fr'],
  followLocaleCookie: true,
})

test('a page opened in another locale than the one chosen redirects to the chosen one', () => {
  assert.equal(follow('/', { cookie: 'fr' }), '/fr')
  assert.equal(follow('/guides/messages', { cookie: 'fr' }), '/fr/guides/messages')
  assert.equal(follow('/de/guides', { cookie: 'fr' }), '/fr/guides')
  assert.equal(follow('/de', { cookie: 'fr' }), '/fr')
  // The default locale has no prefix.
  assert.equal(follow('/fr/guides', { cookie: 'en' }), '/guides')
  assert.equal(follow('/fr', { cookie: 'en' }), '/')
  // The prefix written out goes first, then the cookie.
  assert.equal(follow('/en/guides', { cookie: 'de' }), '/de/guides')
})

test('a page in the chosen locale, or with no choice, stays', () => {
  assert.equal(follow('/fr/guides', { cookie: 'fr' }), undefined)
  assert.equal(follow('/guides', { cookie: 'en' }), undefined)
  assert.equal(follow('/guides'), undefined)
  assert.equal(follow('/guides', { cookie: 'xx' }), undefined)
})

test('only the browser’s own page loads redirect, not the router’s requests', () => {
  assert.equal(follow('/guides', { cookie: 'fr', dest: 'empty' }), undefined)
  assert.equal(follow('/guides', { cookie: 'fr', dest: 'image' }), undefined)
  assert.equal(follow('/guides', { cookie: 'fr', dest: null }), undefined)
  assert.equal(follow('/guides', { cookie: 'fr', dest: 'iframe' }), '/fr/guides')
})

test('off by default, and needs a cookie to follow', () => {
  const plain = follower({ locales: ['en', 'fr'], defaultLocale: 'en' })
  assert.equal(plain('/guides', { cookie: 'fr' }), undefined)
  assert.throws(
    () => normalizeConfig({ locales: ['en', 'fr'], defaultLocale: 'en', localeCookie: false, followLocaleCookie: true }),
    /followLocaleCookie follows the locale cookie, and there is none/
  )
  assert.throws(() => normalizeConfig({ locales: ['en'], defaultLocale: 'en', followLocaleCookie: 'yes' }), /true or false/)
})

test('every locale prefixed: only the prefix changes', () => {
  const always = follower({ locales: ['en', 'fr'], defaultLocale: 'en', localePrefix: 'always', followLocaleCookie: true })
  assert.equal(always('/en/guides', { cookie: 'fr' }), '/fr/guides')
  assert.equal(always('/fr/guides', { cookie: 'en' }), '/en/guides')
})

test('with tenants, on a tenant’s own domain and on a preview host', () => {
  const tenants = follower({
    tenant: { previewHosts: ['localhost'] },
    locales: ['en', 'fr'],
    defaultLocale: 'en',
    followLocaleCookie: true,
  })
  assert.equal(tenants('/guides', { cookie: 'fr', host: 'acme.org' }), '/fr/guides')
  assert.equal(tenants('/acme.org/guides', { cookie: 'fr', host: 'localhost' }), '/acme.org/fr/guides')
  assert.equal(tenants('/acme.org/fr/guides', { cookie: 'en', host: 'localhost' }), '/acme.org/guides')
})

test('a page load the site itself started goes where its link points', () => {
  // A link into English, opened in a new tab or before it could write the
  // cookie: the reader is switching, not arriving.
  assert.equal(follow('/guides', { cookie: 'fr', site: 'same-origin' }), undefined)
  assert.equal(follow('/fr/guides', { cookie: 'en', site: 'same-origin' }), undefined)
  // Arriving from anywhere else is followed.
  assert.equal(follow('/guides', { cookie: 'fr', site: 'cross-site' }), '/fr/guides')
  assert.equal(follow('/guides', { cookie: 'fr', site: 'same-site' }), '/fr/guides')
})
