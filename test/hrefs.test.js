import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeConfig } from '../dist/config.js'
import { localizeHref, localizePath, mountHref, splitLocale } from '../dist/hrefs.js'

const config = normalizeConfig({ locales: ['en', 'fr'], defaultLocale: 'en', exclude: ['oidc'] })
const always = normalizeConfig({ ...config, locales: ['en', 'fr'], localePrefix: 'always' })

test('leaves the default locale out of the path', () => {
  assert.equal(localizePath(config, '/login', 'en'), '/login')
  assert.equal(localizePath(config, '/', 'en'), '/')
})

test('prefixes other locales', () => {
  assert.equal(localizePath(config, '/login', 'fr'), '/fr/login')
  assert.equal(localizePath(config, '/', 'fr'), '/fr')
  assert.equal(localizePath(config, '/a/b', 'fr'), '/fr/a/b')
})

test('prefixes the default locale too when localePrefix is always', () => {
  assert.equal(localizePath(always, '/login', 'en'), '/en/login')
  assert.equal(localizePath(always, '/', 'en'), '/en')
})

test('keeps the query and fragment after the path', () => {
  assert.equal(localizePath(config, '/login?next=%2F#form', 'fr'), '/fr/login?next=%2F#form')
  assert.equal(localizePath(config, '/?x=1', 'fr'), '/fr?x=1')
  assert.equal(localizePath(config, '/#top', 'fr'), '/fr#top')
})

test('leaves a path that already names a locale alone', () => {
  assert.equal(localizePath(config, '/en/login', 'fr'), '/en/login')
  assert.equal(localizePath(config, '/fr', 'en'), '/fr')
})

test('leaves excluded paths alone', () => {
  assert.equal(localizePath(config, '/api/health', 'fr'), '/api/health')
  assert.equal(localizePath(config, '/_next/static/a.js', 'fr'), '/_next/static/a.js')
  assert.equal(localizePath(config, '/oidc/auth', 'fr'), '/oidc/auth')
  assert.equal(localizePath(config, '/.well-known/x', 'fr'), '/.well-known/x')
})

test('does not mistake a lookalike for a locale or an exclusion', () => {
  assert.equal(localizePath(config, '/entries', 'fr'), '/fr/entries')
  assert.equal(localizePath(config, '/apiary', 'fr'), '/fr/apiary')
})

test('leaves absolute, protocol-relative, fragment and relative hrefs alone', () => {
  for (const href of ['https://example.com/a', '//example.com/a', '#section', 'login', '']) {
    assert.equal(localizePath(config, href, 'fr'), href)
  }
})

test('localizes the pathname of an object href and keeps the rest', () => {
  assert.deepEqual(localizeHref(config, { pathname: '/a', query: { x: '1' } }, 'fr'), {
    pathname: '/fr/a',
    query: { x: '1' },
  })
  assert.deepEqual(localizeHref(config, { query: { x: '1' } }, 'fr'), { query: { x: '1' } })
})

test('splits a locale off a public path', () => {
  assert.deepEqual(splitLocale(config, '/fr/login'), { locale: 'fr', pathname: '/login' })
  assert.deepEqual(splitLocale(config, '/fr'), { locale: 'fr', pathname: '/' })
  assert.deepEqual(splitLocale(config, '/login'), { locale: undefined, pathname: '/login' })
  assert.deepEqual(splitLocale(config, '/french'), { locale: undefined, pathname: '/french' })
})

test('mounts hrefs the way the monolith does', () => {
  assert.equal(mountHref('/a/b', ''), '/a/b')
  assert.equal(mountHref('/a/b', '/id'), '/id/a/b')
  // the root is the mount itself, as under basePath
  assert.equal(mountHref('/', '/id'), '/id')
  assert.equal(mountHref('/?x=1', '/id'), '/id?x=1')
  assert.equal(mountHref('/#top', '/id'), '/id#top')
  assert.equal(mountHref('https://example.com/a', '/id'), 'https://example.com/a')
  assert.equal(mountHref('//example.com/a', '/id'), '//example.com/a')
  assert.equal(mountHref('#section', '/id'), '#section')
  assert.equal(mountHref('login', '/id'), 'login')
  assert.equal(mountHref('/id/a/b', '/id'), '/id/a/b')
  assert.equal(mountHref('/id', '/id'), '/id')
  assert.equal(mountHref('/id?x=1', '/id'), '/id?x=1')
  assert.equal(mountHref('/identity', '/id'), '/id/identity')
  assert.deepEqual(mountHref({ pathname: '/a', query: { x: '1' } }, '/id'), {
    pathname: '/id/a',
    query: { x: '1' },
  })
})

test('applies the locale before the mount', () => {
  assert.equal(mountHref(localizePath(config, '/login', 'fr'), '/id'), '/id/fr/login')
  assert.equal(mountHref(localizePath(config, '/login', 'en'), '/id'), '/id/login')
})

// ---- tenants -----------------------------------------------------------------

import { decodeTenant, tenantHref, tenantPath } from '../dist/hrefs.js'

const tenanted = normalizeConfig({ tenant: { exclude: ['health'] }, locales: ['en', 'fr'], defaultLocale: 'en' })

test('decodes a tenant segment to its hostname, and whether it came from the path', () => {
  assert.deepEqual(decodeTenant('host~acme.org'), { host: 'acme.org', inPath: false })
  assert.deepEqual(decodeTenant('path~acme.org'), { host: 'acme.org', inPath: true })
  assert.deepEqual(decodeTenant('host~localhost'), { host: 'localhost', inPath: false })
  // only the rewrites write a marker: a segment without one is a path they left alone
  for (const segment of [
    'acme.org',
    'health',
    'favicon.ico',
    '-',
    'path~path~acme.org',
    'path~host~acme.org',
    'host~Acme.org',
    'host~acme.org.',
    'host~acme..org',
    'host~',
    '~acme.org',
    '',
    undefined,
    ['host~acme.org'],
  ]) {
    assert.equal(decodeTenant(segment), undefined, String(segment))
  }
})

test('carries the tenant only where it came from the path', () => {
  assert.equal(tenantPath(tenanted, '/login', 'path~acme.org'), '/acme.org/login')
  // not /acme.org/, which Next would redirect away from on every navigation
  assert.equal(tenantPath(tenanted, '/', 'path~acme.org'), '/acme.org')
  assert.equal(tenantPath(tenanted, '/?page=2', 'path~acme.org'), '/acme.org?page=2')
  assert.equal(tenantPath(tenanted, '/fr/login?x=1', 'path~acme.org'), '/acme.org/fr/login?x=1')
  assert.equal(tenantPath(tenanted, '/login', 'host~acme.org'), '/login')
  // an API's public path has the tenant first too, on a preview
  assert.equal(tenantPath(tenanted, '/api/orders', 'path~acme.org'), '/acme.org/api/orders')
  // what is served without one, and what is not the app's, stays
  for (const href of ['/health', '/_next/x', 'https://example.com/x', '//cdn.example/x', '#top', 'about']) {
    assert.equal(tenantPath(tenanted, href, 'path~acme.org'), href)
  }
  // never twice
  assert.equal(tenantPath(tenanted, '/acme.org/login', 'path~acme.org'), '/acme.org/login')
  // nothing without a tenant segment in the config
  assert.equal(tenantPath(config, '/login', 'path~acme.org'), '/login')
  assert.deepEqual(tenantHref(tenanted, { pathname: '/login', query: { a: 1 } }, 'path~acme.org'), {
    pathname: '/acme.org/login',
    query: { a: 1 },
  })
})

test('leaves what is served without a tenant unlocalized', () => {
  assert.equal(localizePath(tenanted, '/health', 'fr'), '/health')
  assert.equal(localizePath(tenanted, '/health/live?x=1', 'fr'), '/health/live?x=1')
  assert.equal(localizePath(tenanted, '/healthy', 'fr'), '/fr/healthy')
})

test('takes a tenant in front of the path off before the locale, given the page\'s tenant', () => {
  assert.deepEqual(splitLocale(tenanted, '/acme.org/fr/login', 'path~acme.org'), { locale: 'fr', pathname: '/login' })
  assert.deepEqual(splitLocale(tenanted, '/acme.org', 'path~acme.org'), { locale: undefined, pathname: '/' })
  assert.deepEqual(splitLocale(tenanted, '/fr/login', 'host~acme.org'), { locale: 'fr', pathname: '/login' })
  // without it, the tenant is the path's first segment
  assert.deepEqual(splitLocale(tenanted, '/acme.org/fr/login'), { locale: undefined, pathname: '/acme.org/fr/login' })
})

import { linkHref } from '../dist/hrefs.js'

test('builds a link from the current URL without doubling the mount, the tenant or the locale', () => {
  const on = (locale, tenantSegment, mount) => ({ locale, tenantSegment, mount })
  // what usePathname gives on a French page of a preview, mounted or not
  assert.equal(linkHref(tenanted, '/acme.org/fr/list?page=2', on('fr', 'path~acme.org')), '/acme.org/fr/list?page=2')
  assert.equal(linkHref(tenanted, '/id/acme.org/fr/list', on('fr', 'path~acme.org', '/id')), '/id/acme.org/fr/list')
  assert.equal(linkHref(tenanted, '/fr/list', on('fr', 'host~acme.org', '/id')), '/id/fr/list')
  assert.equal(linkHref(config, '/id/fr/list', on('fr', undefined, '/id')), '/id/fr/list')
  // and an app-relative one as before
  assert.equal(linkHref(tenanted, '/list', on('fr', 'path~acme.org', '/id')), '/id/acme.org/fr/list')
  assert.equal(linkHref(tenanted, '/', on('en', 'path~acme.org')), '/acme.org')
  assert.equal(linkHref(tenanted, '/', on('fr', 'path~acme.org')), '/acme.org/fr')
  // a lookalike of the tenant or the mount is a path of its own
  assert.equal(linkHref(tenanted, '/acme.organic', on('fr', 'path~acme.org')), '/acme.org/fr/acme.organic')
  assert.equal(linkHref(config, '/identity', on('fr', undefined, '/id')), '/id/fr/identity')
})
