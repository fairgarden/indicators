// How far a chosen locale or preference reaches: the cookies a server writes,
// and the ones Link, useSetLocale and usePref write in the browser.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime.js'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { preferenceCookies, serializeCookie, siteDomain } from '../dist/cookies.js'
import { createIndicators } from '../dist/index.js'
import { createNavigation } from '../dist/link.js'

const config = {
  locales: ['en', 'fr'],
  defaultLocale: 'en',
  prefs: { theme: { values: ['light', 'dark'] }, gender: { values: ['male', 'female', 'other'], maxAge: 60 } },
}
const site = createIndicators({ ...config, cookieDomain: 'site' })
const host = createIndicators(config)

test('a site is its registrable domain, and a public suffix is not one', () => {
  assert.equal(siteDomain('acme.org'), 'acme.org')
  assert.equal(siteDomain('id.acme.co.uk'), 'acme.co.uk')
  // Vercel's own suffix: two previews are two sites.
  assert.equal(siteDomain('my-app.vercel.app'), 'my-app.vercel.app')
  assert.equal(siteDomain('localhost'), undefined)
  assert.equal(siteDomain('127.0.0.1'), undefined)
  assert.equal(siteDomain('[::1]'), undefined)
})

test('a server writes the cookies the hooks would, for the whole site', () => {
  const cookies = preferenceCookies(site, { locale: 'fr', prefs: { gender: 'female' } }, { url: 'https://id.acme.org/x' })
  assert.deepEqual(cookies.map(serializeCookie), [
    // First, any cookie of its name for this host alone, from before they were shared.
    'locale=; Path=/; Max-Age=0; SameSite=Lax; Secure',
    'locale=fr; Domain=acme.org; Path=/; Max-Age=31536000; SameSite=Lax; Secure',
    'gender=; Path=/; Max-Age=0; SameSite=Lax; Secure',
    'gender=female; Domain=acme.org; Path=/; Max-Age=60; SameSite=Lax; Secure',
  ])
})

test('for the host alone by default, and where there is no domain to name', () => {
  const [own] = preferenceCookies(host, { locale: 'fr' }, { url: 'https://id.acme.org' })
  assert.equal(own.options.domain, undefined)
  const [local] = preferenceCookies(site, { locale: 'fr' }, { url: 'http://localhost:3000' })
  assert.equal(serializeCookie(local), 'locale=fr; Path=/; Max-Age=31536000; SameSite=Lax')
})

test('what the config does not know is never written, so it makes no variant', () => {
  const url = 'https://acme.org'
  assert.deepEqual(preferenceCookies(site, { locale: 'tlh', prefs: { gender: 'x; Domain=evil', nope: '1' } }, { url }), [])
  assert.deepEqual(preferenceCookies(site, { prefs: { gender: undefined } }, { url }), [])
  // Null forgets.
  const gone = preferenceCookies(site, { prefs: { gender: null } }, { url })
  assert.deepEqual(gone.map(({ options }) => [options.domain, options.maxAge]), [[undefined, 0], ['acme.org', 0]])
})

/** A browser's cookies for one host, as far as writing them goes: a public suffix is refused. */
const browser = (hostname, suffixes) => {
  const jar = new Map()
  const written = []
  globalThis.location = { hostname, protocol: 'https:' }
  globalThis.document = {
    get cookie() {
      return [...jar.values()].map(({ name, value }) => `${name}=${value}`).join('; ')
    },
    set cookie(header) {
      const [pair, ...attributes] = header.split('; ')
      const [name, value] = pair.split('=')
      const of = (key) => attributes.find((attribute) => attribute.startsWith(`${key}=`))?.slice(key.length + 1)
      const domain = of('Domain')
      if (domain && (suffixes.includes(domain) || !`.${hostname}`.endsWith(`.${domain}`))) return
      const key = `${name}@${domain ?? 'host'}`
      if (of('Max-Age') === '0') jar.delete(key)
      else jar.set(key, { name, value, domain })
      if (name !== 'indicators_probe') written.push({ name, value, domain, age: of('Max-Age') })
    },
  }
  return { jar, written }
}

/** Follow a link into French, as a click on it does. */
const chooseFrench = (indicators) => {
  const { Link } = createNavigation(indicators)
  const Probe = () => {
    Link({ href: '/', locale: 'fr', children: 'Français' }).props.onClick({ defaultPrevented: false })
    return null
  }
  renderToStaticMarkup(createElement(Probe))
}

test('in the browser, the widest domain it allows; a cookie for the host alone gives way', () => {
  const { jar, written } = browser('id.acme.co.uk', ['uk', 'co.uk'])
  jar.set('locale@host', { name: 'locale', value: 'en' })
  chooseFrench(site)
  assert.deepEqual([...jar.values()], [{ name: 'locale', value: 'fr', domain: 'acme.co.uk' }])
  assert.equal(written.at(-1).domain, 'acme.co.uk')
})

test('in the browser, the host alone where the config or the host says so', () => {
  const plain = browser('id.acme.org', ['org'])
  chooseFrench(host)
  assert.deepEqual([...plain.jar.values()], [{ name: 'locale', value: 'fr', domain: undefined }])

  for (const hostname of ['localhost', '127.0.0.1']) {
    const local = browser(hostname, [])
    chooseFrench(site)
    assert.deepEqual([...local.jar.values()], [{ name: 'locale', value: 'fr', domain: undefined }])
  }
})

test('whether a locale was ever chosen is nobody’s to say on the server', () => {
  const { useChosenLocale } = createNavigation(site)
  let seen = 'unset'
  const Probe = () => {
    seen = useChosenLocale()
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  assert.equal(seen, undefined)
})

test('a preference refreshes the route, or only writes its cookie', () => {
  const { usePref } = createNavigation(site)
  let refreshed = 0
  const choose = (value, options) => {
    const Probe = () => {
      usePref('theme', options)[1](value)
      return null
    }
    const router = { refresh: () => (refreshed += 1) }
    renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router }, createElement(Probe)))
  }
  const { jar } = browser('id.acme.org', ['org'])
  choose('dark')
  assert.deepEqual([jar.get('theme@acme.org').value, refreshed], ['dark', 1])
  choose('light', { refresh: false })
  assert.deepEqual([jar.get('theme@acme.org').value, refreshed], ['light', 1])
  choose(undefined, { refresh: false })
  assert.deepEqual([jar.size, refreshed], [0, 1])
})

test('cookieDomain is host or site', () => {
  assert.throws(() => createIndicators({ ...config, cookieDomain: 'acme.org' }), /must be "host" or "site"/)
})
