import { getDomain } from 'tldts'
import { ONE_YEAR, type IndicatorsConfig } from './config.ts'
import type { Indicators, PrefKey } from './indicators.ts'

/**
 * The cookies `Link`, `useSetLocale` and `usePref` write, for a server to
 * write instead: after signing someone in, say, when it has just learnt the
 * language they prefer.
 *
 * An entry of its own, for the server only: it carries the public suffix list,
 * which says how far a cookie may reach. A browser knows that by itself.
 *
 * ```ts
 * for (const cookie of preferenceCookies(indicators, { locale: claims.locale }, { url: request.url })) {
 *   response.headers.append('set-cookie', serializeCookie(cookie))
 * }
 * ```
 */

export interface PreferenceCookie {
  name: string
  value: string
  /** As `cookies().set(name, value, options)` and most other setters take them. */
  options: {
    path: string
    maxAge: number
    sameSite: 'lax'
    secure: boolean
    domain?: string
  }
}

export interface PreferenceCookieOptions {
  /** The page's public URL, whose host and protocol the cookies are for. */
  url: string | URL
  /** The path they are scoped to, as `createNavigation` takes it. Defaults to `/`. */
  cookiePath?: string
}

/** What to remember. `null` forgets it, and leaving it out leaves it as it is. */
export interface ChosenPreferences<C extends IndicatorsConfig> {
  locale?: string | null
  prefs?: { [K in PrefKey<C>]?: string | null }
}

/**
 * The registrable domain of a host, which a cookie for the whole site names:
 * `acme.co.uk` for `id.acme.co.uk`. Undefined for a host no domain can be
 * named for, `localhost` or an IP address. A host under a public suffix of
 * someone's own, `my-app.vercel.app`, is a site by itself, as in a browser.
 */
export const siteDomain = (hostname: string): string | undefined =>
  getDomain(hostname, { allowPrivateDomains: true }) ?? undefined

/**
 * The cookies that remember these choices, for every one the config knows.
 * A locale or a value it does not have is left out, so what another service
 * said can be handed over as it is, and never adds a variant.
 *
 * For a whole site each comes after one that expires a cookie of its name on
 * this host alone, left from before the app shared them. Write them in order.
 * A setter that keeps one cookie for each name, as Next's `cookies()` does,
 * keeps the last, which is the one that matters, and leaves the old one be:
 * an app that had them should append the headers instead.
 */
export const preferenceCookies = <C extends IndicatorsConfig>(
  indicators: Indicators<C>,
  chosen: ChosenPreferences<C>,
  { url, cookiePath = '/' }: PreferenceCookieOptions
): PreferenceCookie[] => {
  const { config } = indicators
  const { hostname, protocol } = new URL(url)
  const domain = config.cookieDomain === 'site' ? siteDomain(hostname) : undefined
  const one = (name: string, value: string | null, maxAge: number, on?: string): PreferenceCookie => ({
    name,
    value: value ?? '',
    options: {
      path: cookiePath,
      maxAge: value === null ? 0 : maxAge,
      sameSite: 'lax',
      secure: protocol === 'https:',
      ...(on === undefined ? {} : { domain: on }),
    },
  })
  // One written for this host alone, before the app shared its cookies, would
  // be sent beside the site's, and win: it goes first, as in the browser.
  const cookie = (name: string, value: string | null, maxAge: number): PreferenceCookie[] =>
    domain === undefined ? [one(name, value, maxAge)] : [one(name, null, 0), one(name, value, maxAge, domain)]

  const cookies: PreferenceCookie[] = []
  const { locale } = chosen
  if (config.localeCookie && (locale === null || indicators.isLocale(locale))) {
    cookies.push(...cookie(config.localeCookie, locale, ONE_YEAR))
  }
  for (const [key, value] of Object.entries(chosen.prefs ?? {}) as Array<[string, string | null | undefined]>) {
    const pref = [...config.prefs, ...config.stylesheets].find(
      (candidate) => candidate.kind === 'prefs' && candidate.key === key
    )
    if (!pref || pref.source.type !== 'cookie' || value === undefined) continue
    if (value !== null && !pref.values.some(({ name }) => name === value)) continue
    cookies.push(...cookie(pref.source.key, value, pref.maxAge))
  }
  return cookies
}

/** A cookie as a `Set-Cookie` header. */
export const serializeCookie = ({ name, value, options }: PreferenceCookie): string =>
  [
    `${name}=${encodeURIComponent(value)}`,
    ...(options.domain ? [`Domain=${options.domain}`] : []),
    `Path=${options.path}`,
    `Max-Age=${options.maxAge}`,
    'SameSite=Lax',
    ...(options.secure ? ['Secure'] : []),
  ].join('; ')
