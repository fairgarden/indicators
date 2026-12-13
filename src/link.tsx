'use client'

import NextLink from 'next/link'
import { useParams, usePathname, useRouter } from 'next/navigation'
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type MouseEvent,
} from 'react'
import { ONE_YEAR, type IndicatorsConfig, type NormalizedValue } from './config.ts'
import { decodeTenant, linkHref, splitLocale, type Href } from './hrefs.ts'
import type {
  CurrentLocale,
  CurrentTenant,
  Flags,
  Indicators,
  Locale,
  PrefKey,
  Prefs,
  PrefValue,
  Resolved,
} from './indicators.ts'

/**
 * Links and hooks that know which locale the page is in.
 *
 * The locale is a route param — `useParams().locale`, from the path the
 * request was rewritten to — so nothing has to be provided from a layout.
 * The config comes from the app's own `lib/indicators.ts`, which makes this
 * a factory: build the pieces once, in a client module, and export them.
 *
 * ```ts
 * // lib/link.ts
 * 'use client'
 * import { createNavigation } from '@fairgarden/indicators/link'
 * import { mountPrefix } from '@fairgarden/monolith/link'
 * import { indicators } from '@fairgarden/id/lib/indicators'
 *
 * export const { Link, useHref, useIndicators, usePref } = createNavigation(indicators, {
 *   mount: mountPrefix('@fairgarden/id'),
 * })
 * ```
 *
 * A locale the user picks — a `Link` with a `locale` prop they follow, or a
 * call to `useSetLocale` — is remembered in the locale cookie, which is what
 * the proxy at the site root reads before the browser's own list.
 */

export interface NavigationOptions {
  /**
   * The prefix the app is mounted at inside a monolith, applied after the
   * locale, and after the tenant on a preview host: `/settings` in French
   * becomes `/fr/settings`, then `/id/fr/settings`. Pass
   * `mountPrefix(packageName)` from `@fairgarden/monolith/link`; it is `''`
   * when the app runs on its own.
   */
  mount?: string
  /**
   * The path a cookie written through `usePref` is scoped to. Defaults to
   * `/`, so a preference set in one app of a monolith holds in all of them.
   */
  cookiePath?: string
}

type NextLinkProps = ComponentProps<typeof NextLink>

export type LinkProps<C extends IndicatorsConfig> = Omit<NextLinkProps, 'locale'> & {
  /**
   * Link into another locale. Defaults to the one the page is in. Given
   * explicitly, following the link also remembers the locale as the user's
   * choice, unless `remember` is false.
   */
  locale?: Locale<C>
  /**
   * Whether following a link with a `locale` records that locale as the
   * user's preference. Defaults to true: a link the user picks a language
   * with is a choice. Set false for a link that merely crosses locales — to
   * a page that exists in one locale only, say — which is not.
   */
  remember?: boolean
}

/** What `useIndicators` gives: `Resolved`, with a tenant that may be missing. */
export type ClientResolved<C extends IndicatorsConfig> = Omit<Resolved<C>, 'tenant'> & {
  tenant: CurrentTenant<C> | undefined
}

export interface Navigation<C extends IndicatorsConfig> {
  /**
   * A `next/link` whose hrefs carry the locale, the tenant on a preview
   * host, and the mount when there is one.
   */
  Link: (props: LinkProps<C>) => React.JSX.Element
  /**
   * The locale the page is in, or the default outside the locale tree;
   * undefined for a site in one language.
   */
  useLocale: () => CurrentLocale<C>
  /**
   * A function that moves to the current page in another locale, and
   * remembers the choice in the locale cookie, so the site root sends the
   * user there next time.
   */
  useSetLocale: () => (locale: Locale<C>) => void
  /**
   * The locale the user chose, from the locale cookie, whatever locale the
   * page is in: `null` when they never chose one, so a page can ask.
   * Undefined on the server and while hydrating, where nobody can say yet.
   */
  useChosenLocale: () => Locale<C> | null | undefined
  /**
   * The tenant, locale, preferences and flags the page was rendered for.
   * Outside the tenant tree — a preview's root, a global not-found page —
   * there is no tenant, and `tenant` is undefined.
   */
  useIndicators: () => ClientResolved<C>
  /**
   * A function building the href `Link` would, for `router.push` and
   * anywhere else a path ends up as a string.
   */
  useHref: () => <T extends Href>(href: T, locale?: Locale<C>) => T
  /**
   * A preference and a setter for it. Setting writes the cookie; for a
   * preference in the path it then refreshes the route, so the next render
   * is the matching variant, and for one expressed through a stylesheet it
   * fetches that stylesheet again, so the change shows without a reload.
   * `undefined` clears it. Only for a cookie-backed preference.
   *
   * A preference in the path is known on the server and on the first
   * render. One expressed through a stylesheet is read from the cookie
   * after mounting, so it is `undefined` on the server and until then.
   *
   * With `refresh: false`, setting one in the path only writes the cookie,
   * and the value is the cookie's: for one the page can show by itself, such
   * as a theme on `<html>`. The matching variant is another copy of the page,
   * which replaces this one along with what someone has typed in it.
   */
  usePref: <K extends PrefKey<C>>(
    key: K,
    options?: { refresh?: boolean }
  ) => [PrefValue<C, K> | undefined, (value: PrefValue<C, K> | undefined) => void]
}

const readCookie = (name: string): string | undefined => {
  if (typeof document === 'undefined') return undefined
  for (const part of document.cookie.split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return decodeURIComponent(rest.join('='))
  }
  return undefined
}

/** The value name a raw cookie stands for, by the indicator's patterns. */
const nameOf = (values: NormalizedValue[], raw: string | undefined): string | undefined =>
  raw === undefined
    ? undefined
    : values.find((value) => new RegExp(`^(?:${value.pattern})$`).test(raw))?.name

/**
 * Fetch a stylesheet again, so a changed cookie shows without a reload: a
 * fresh link after the current ones, and the earlier fresh ones removed once
 * it has loaded. The first link is the layout's and stays; the fresh one
 * comes later in the document, so what it sets wins.
 */
const reloadStylesheet = (key: string): void => {
  if (typeof document === 'undefined') return
  const links = [
    ...document.querySelectorAll<HTMLLinkElement>(
      `link[rel="stylesheet"][data-indicators-stylesheet="${key}"]`
    ),
  ]
  const last = links[links.length - 1]
  if (!last) return

  const fresh = document.createElement('link')
  fresh.rel = 'stylesheet'
  fresh.dataset.indicatorsStylesheet = key
  const url = new URL(last.href)
  url.searchParams.set('v', String(Date.now()))
  fresh.href = url.toString()
  fresh.addEventListener('load', () => {
    for (const old of links.slice(1)) old.remove()
  })
  last.after(fresh)
}

const PROBE = 'indicators_probe'

/** The site of each host asked about, since asking writes a cookie. */
const sites = new Map<string, string | undefined>()

/**
 * The domain a cookie has to name to reach the whole site: the widest one the
 * browser lets this page set, which is its registrable domain. Only the
 * browser knows which domains are public suffixes, and a list of them is too
 * much to ship, so this asks it: `co.uk` is refused and `acme.co.uk` is not.
 * Undefined where there is none to name, as on `localhost` or an IP address.
 * The server works it out in `cookies.ts`.
 */
const siteDomain = (): string | undefined => {
  if (typeof location === 'undefined') return undefined
  const { hostname } = location
  if (sites.has(hostname)) return sites.get(hostname)
  let found: string | undefined
  const labels = hostname.split('.')
  if (!/^[\d.]+$/.test(hostname) && !hostname.includes(':')) {
    // From two labels up: one alone is a top-level domain.
    for (let count = 2; count <= labels.length && found === undefined; count++) {
      const domain = labels.slice(-count).join('.')
      document.cookie = `${PROBE}=1; Domain=${domain}; Path=/; SameSite=Lax`
      if (readCookie(PROBE) === undefined) continue
      document.cookie = `${PROBE}=; Domain=${domain}; Path=/; Max-Age=0; SameSite=Lax`
      found = domain
    }
  }
  sites.set(hostname, found)
  return found
}

/** What to call when this page writes a cookie: the hooks that read one. */
const cookieListeners = new Set<() => void>()
const onCookieWritten = (listener: () => void): (() => void) => {
  cookieListeners.add(listener)
  return () => cookieListeners.delete(listener)
}

const writeCookie = (
  name: string,
  value: string | undefined,
  maxAge: number,
  path: string,
  reach: 'host' | 'site'
): void => {
  if (typeof document === 'undefined') return
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : ''
  const domain = reach === 'site' ? siteDomain() : undefined
  if (domain !== undefined) {
    // One written for this host alone, before the app shared its cookies,
    // would be sent beside the new one, and win.
    document.cookie = `${name}=; Path=${path}; Max-Age=0; SameSite=Lax${secure}`
  }
  const age = value === undefined ? 0 : maxAge
  const on = domain === undefined ? '' : `; Domain=${domain}`
  document.cookie = `${name}=${value === undefined ? '' : encodeURIComponent(value)}${on}; Path=${path}; Max-Age=${age}; SameSite=Lax${secure}`
  for (const listener of cookieListeners) listener()
}

export const createNavigation = <C extends IndicatorsConfig>(
  indicators: Indicators<C>,
  options: NavigationOptions = {}
): Navigation<C> => {
  const { config } = indicators
  const mount = options.mount ?? ''
  const cookiePath = options.cookiePath ?? '/'
  const asString = (value: string | string[] | undefined): string | undefined =>
    typeof value === 'string' ? value : undefined

  const useLocale = (): CurrentLocale<C> => {
    const params = useParams<Record<string, string | string[]>>()
    const locale = params?.locale
    return (indicators.isLocale(locale) ? locale : indicators.defaultLocale) as CurrentLocale<C>
  }

  const useIndicators = (): ClientResolved<C> => {
    const params = useParams<Record<string, string | string[]>>()
    return useMemo(() => {
      const locale = params?.locale
      return {
        tenant: (config.tenant ? decodeTenant(params?.tenant)?.host : undefined) as
          | CurrentTenant<C>
          | undefined,
        locale: (indicators.isLocale(locale)
          ? locale
          : indicators.defaultLocale) as CurrentLocale<C>,
        prefs: (indicators.prefs.decode(asString(params?.prefs)) ?? {}) as Prefs<C>,
        flags: (indicators.flags.decode(asString(params?.flags)) ?? {}) as Flags<C>,
      }
    }, [params])
  }

  const useHref = () => {
    const current = useLocale()
    // As the route has it: marked when it came from the path, on a preview
    // host, which is when links have to carry it.
    const tenant = asString(useParams<Record<string, string | string[]>>()?.tenant)
    return useCallback(
      <T extends Href>(href: T, locale: Locale<C> | undefined = current): T =>
        linkHref(config, href, { locale, tenantSegment: tenant, mount }),
      [current, tenant]
    )
  }

  /** Record a locale the user chose, when the config keeps a cookie for it. */
  const rememberLocale = (locale: Locale<C>): void => {
    if (config.localeCookie) writeCookie(config.localeCookie, locale, ONE_YEAR, cookiePath, config.cookieDomain)
  }

  const chosenLocale = (): Locale<C> | null => {
    const chosen = config.localeCookie ? readCookie(config.localeCookie) : undefined
    return indicators.isLocale(chosen) ? chosen : null
  }
  const useChosenLocale = (): Locale<C> | null | undefined =>
    useSyncExternalStore<Locale<C> | null | undefined>(onCookieWritten, chosenLocale, () => undefined)

  const Link = ({ href, locale, remember = true, onClick, ...props }: LinkProps<C>) => {
    const toHref = useHref()
    const choose = useCallback(
      (event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event)
        if (locale !== undefined && !event.defaultPrevented) rememberLocale(locale)
      },
      [locale, onClick]
    )
    return (
      <NextLink
        href={toHref(href, locale)}
        onClick={locale === undefined || !remember ? onClick : choose}
        {...props}
      />
    )
  }
  Link.displayName = 'IndicatorsLink'

  const useSetLocale = () => {
    const router = useRouter()
    const pathname = usePathname()
    const toHref = useHref()
    const tenant = asString(useParams<Record<string, string | string[]>>()?.tenant)
    return useCallback(
      (locale: Locale<C>) => {
        if (config.locales.length === 0) {
          throw new Error('useSetLocale: this site has no locales.')
        }
        rememberLocale(locale)
        // `usePathname` is the public URL: the mount, the tenant on a
        // preview host, the locale prefix if any, and the page. Keep the
        // page, and let the href carry the rest.
        const current = pathname ?? '/'
        const unmounted =
          mount && (current === mount || current.startsWith(`${mount}/`))
            ? current.slice(mount.length) || '/'
            : current
        const { pathname: page } = splitLocale(config, unmounted, tenant)
        const rest = typeof location === 'undefined' ? '' : `${location.search}${location.hash}`
        router.push(toHref(`${page}${rest}`, locale))
      },
      [pathname, router, toHref, tenant]
    )
  }

  const usePref = <K extends PrefKey<C>>(
    key: K,
    { refresh = true }: { refresh?: boolean } = {}
  ): [PrefValue<C, K> | undefined, (value: PrefValue<C, K> | undefined) => void] => {
    const { prefs } = useIndicators()
    const router = useRouter()
    const inPath = config.prefs.find((candidate) => candidate.key === key)
    const sheet = config.stylesheets.find(
      (candidate) => candidate.kind === 'prefs' && candidate.key === key
    )
    const indicator = sheet ?? inPath

    // A stylesheet preference is not in the params; the cookie is all there is.
    const [fromCookie, setFromCookie] = useState<string | undefined>(undefined)
    useEffect(() => {
      if (sheet) setFromCookie(nameOf(sheet.values, readCookie(sheet.source.key)))
    }, [sheet])

    const inParams = (prefs as Record<string, string | undefined>)[key]
    // The cookie chose the variant, so they start the same, and only a choice made here parts them.
    const chosen = useSyncExternalStore(
      onCookieWritten,
      () => (inPath?.source.type === 'cookie' ? nameOf(inPath.values, readCookie(inPath.source.key)) : inParams),
      () => inParams
    )

    const set = useCallback(
      (value: PrefValue<C, K> | undefined) => {
        if (!indicator || indicator.source.type !== 'cookie') {
          throw new Error(
            `usePref(${JSON.stringify(key)}): only a cookie-backed preference can be set from the client.`
          )
        }
        writeCookie(
          indicator.source.key,
          value as string | undefined,
          indicator.maxAge,
          cookiePath,
          config.cookieDomain
        )
        if (sheet) {
          setFromCookie(value as string | undefined)
          reloadStylesheet(sheet.key)
        } else if (refresh) {
          router.refresh()
        }
      },
      [indicator, sheet, key, refresh, router]
    )

    const current = sheet ? fromCookie : refresh ? inParams : chosen
    return [current as PrefValue<C, K> | undefined, set]
  }

  return { Link, useLocale, useSetLocale, useChosenLocale, useIndicators, useHref, usePref }
}

/** Just the `Link`, for an app that wants nothing else from `createNavigation`. */
export const createLink = <C extends IndicatorsConfig>(
  indicators: Indicators<C>,
  options: NavigationOptions = {}
): Navigation<C>['Link'] => createNavigation(indicators, options).Link
