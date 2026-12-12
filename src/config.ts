/**
 * What an app declares, and the normalized form everything else works from.
 *
 * Up to four things go into the path, in this order: the tenant, the locale,
 * the preferences and the flags. Tenant and locale are segments of their
 * own. Preferences and flags are
 * each one segment holding `key~value` pairs — see `segments.ts` for the
 * encoding — and both are described the same way; they differ in where they
 * come from by default (a cookie for a preference, a header for a flag) and
 * in what they mean (a choice the user made, against a fact about the
 * request).
 */

/**
 * The values a preference or flag may take.
 *
 * An array lists them literally: the cookie or header has to equal one. A
 * record maps each name to a regular expression that the raw value has to
 * match in full, so several raw values can be lumped under one name — every
 * city in a timezone, say — which is what keeps the number of variants down.
 */
export type Values = readonly string[] | Readonly<Record<string, string>>

export interface IndicatorDefinition {
  values: Values
  /**
   * Express this indicator through a stylesheet instead of a path segment.
   *
   * The value is the public URL of the stylesheet a layout links to. A
   * request for it is rewritten, by the same cookie or header match, to a
   * sibling file named after it and the value — `/theme.css` becomes
   * `/theme.dark.css` — or to `.default.css` when nothing matches, and it
   * is served `private, no-cache` so the browser revalidates it on every
   * page. The files are the app's, under `public/`, and are usually one
   * line: `:root { color-scheme: dark; --theme: dark }`.
   *
   * The indicator then does not multiply the pages: it is left out of the
   * segment, of `generateStaticParams` and of what `read` returns. For a
   * site with many heavy pages that is the point.
   */
  stylesheet?: string
  /** Read from this cookie. The default source for a preference, named after it. */
  cookie?: string
  /** Read from this header. The default source for a flag, named after it. */
  header?: string
  /** Read from this query parameter. */
  query?: string
  /**
   * Which of the values `generateStaticParams` prerenders: all of them
   * (`true`, the default), none (`false`), or the names of the common ones.
   * A variant left out is still served — Next renders it on its first
   * request and caches it from then on — so a company in New York lists its
   * own timezone here and lets the rest be rendered on demand.
   */
  prerender?: boolean | readonly string[]
  /**
   * How long a cookie written through `usePref` lives, in seconds. Defaults
   * to a year. Only meaningful for a cookie-backed indicator.
   */
  maxAge?: number
  /**
   * Whether every page links the stylesheet. Defaults to true: the root
   * layout's `<Stylesheets>` links it and the plugin preloads it. `false`
   * leaves it to the pages that use it, each rendering `<Stylesheets
   * only={[key]}>`, so the rest never ask for it. Only meaningful with a
   * `stylesheet`.
   *
   * Once a page has linked it, React keeps it in the `<head>` for the rest
   * of the visit, so its rules should reach only what that page renders:
   * `.downloads [data-os]`, not `[data-os]`.
   */
  global?: boolean
}

export type Definitions = Readonly<Record<string, IndicatorDefinition>>

export type Segment = 'tenant' | 'locale' | 'prefs' | 'flags'

/**
 * One app serving many sites, each on a domain of its own, with the
 * tenant's hostname as the first segment of the path:
 *
 *     acme.org/login                          ->  /host~acme.org/en/-/-/login
 *     my-app-git-x.vercel.app/acme.org/login  ->  /path~acme.org/en/-/-/login
 *
 * On a tenant's own domain a rewrite puts the host into the path. A preview
 * deployment has no tenant domains, so there the tenant is the first segment
 * of the public path instead, and links carry it. The marker says which, so
 * the two are cached apart; see `TENANT_MARKERS`.
 *
 * Deployed for one site, the same tree serves a `single` tenant on every
 * host, previews included, and nothing goes in the path.
 */
export interface TenantDefinition {
  /**
   * Serve one tenant only, on every host: the same `app/[tenant]/` tree,
   * deployed for a single site. Every host is that tenant — a preview too,
   * so nothing goes in the path — and its pages are always prerendered.
   * `tenant: 'acme.org'` is short for `tenant: { single: 'acme.org' }`.
   * A deployment sets `FG_TENANT=acme.org` instead, which does the same
   * without a change to the code.
   */
  single?: string
  /**
   * Hosts that serve every tenant, each under its hostname in the path:
   * previews and local development. Every other host is a tenant's own
   * domain. A `*` stands for one label, so `*.vercel.app` matches
   * `my-app-git-x.vercel.app`. Defaults to `PREVIEW_HOSTS`; spread it to
   * add to it. Unused with `single`, where every host is the one tenant.
   */
  previewHosts?: readonly string[]
  /**
   * The hostnames `generateStaticParams` prerenders. Defaults to none: a
   * tenant's pages render on their first request and are cached from then
   * on. Only on its own domain; a preview renders on demand. With `single`,
   * that tenant alone, whatever this says.
   *
   * Like the rest of this config, the list is in the browser bundle, so
   * every tenant's visitors can read it: list only tenants anyone may know.
   */
  prerender?: readonly string[]
  /**
   * Top-level paths served without a tenant, besides `_next`: files in
   * `public/` and routes outside `app/[tenant]/`, which the plugin finds by
   * itself unless told not to look. The config's `exclude` names paths
   * under the tenant instead.
   *
   * `api` is neither: its tenant comes after it, `/api/acme.org/orders`,
   * which is where the Pages Router has to serve it from, so an API lives
   * in `app/api/[tenant]/` or `pages/api/[tenant]/`. Name it here for an API
   * that is the same for every tenant.
   */
  exclude?: readonly string[]
}

export interface IndicatorsConfig {
  /**
   * Which segments the route tree has. By default all three when there are
   * locales, and the other two when there are none, after the tenant when
   * there is one; a site that expresses its preferences through stylesheets
   * can do with fewer:
   *
   *     segments: ['locale']      ->  app/[locale]/...
   *     segments: []              ->  app/...
   *     segments: ['tenant']      ->  app/[tenant]/...
   *
   * An indicator without a `stylesheet` needs its segment, and so do the
   * locales and the tenant.
   */
  segments?: readonly Segment[]
  /**
   * Serve many sites, one per domain, from this app — see
   * `TenantDefinition`. `true` takes the defaults; a hostname serves that
   * one tenant only.
   */
  tenant?: boolean | string | TenantDefinition
  /**
   * Every locale the app serves, as it appears in the path: `en`, `fr-CA`.
   * Leave it out for a site in one language: there is then no locale
   * segment, nothing to negotiate at the root, and links are left as they
   * are.
   */
  locales?: readonly string[]
  /** The locale served when the path names none. Must be one of `locales`. */
  defaultLocale?: string
  /**
   * `as-needed` keeps the default locale out of public URLs, so `/login` is
   * the default locale's login page and `/fr/login` is French. `always` gives
   * every locale a prefix. Defaults to `as-needed`.
   */
  localePrefix?: 'as-needed' | 'always'
  /**
   * A cookie remembering a locale the user chose. The proxy reads it at the
   * site root before `Accept-Language`; a `Link` with a `locale` prop and
   * `useSetLocale` write it. Consulted nowhere else, so a public URL always
   * means one locale, unless `followLocaleCookie` says to follow it on every
   * page. Defaults to `locale`; `false` for none.
   */
  localeCookie?: string | false
  /**
   * Follow the locale cookie on every page, not only the root: a page someone
   * arrives at from outside the site, in another locale than the one they
   * chose, redirects to that one's. A link shared in English opens in French
   * for someone who chose French.
   *
   * A choice is a stronger signal than `Accept-Language`, which only ever
   * decides the root: elsewhere a browser's language is worth a suggestion,
   * such as a banner offering the page in it, and following that suggestion
   * is a choice. Only page loads from outside redirect (`Sec-Fetch-Dest`
   * `document`, `Sec-Fetch-Site` not `same-origin`): a link on the site goes
   * where it points, even opened in a new tab or before it could write the
   * cookie, and the router's requests are left alone. Browsers send neither
   * header to a plain-`http` host other than `localhost`, where the cookie is
   * never followed. Defaults to false.
   */
  followLocaleCookie?: boolean
  /**
   * How far a cookie this app writes, for the locale or a preference, reaches.
   * `host`, the default: the host it was written on alone. `site`: the whole
   * site, its registrable domain and every subdomain, so a language chosen on
   * `id.example.org` holds on `example.org` and `events.example.org` too.
   *
   * A public suffix is never shared: on `my-app.vercel.app` the site is that
   * host, and the same goes for `localhost` and an IP address. Tenants that
   * are subdomains of one domain are one site, and share what is chosen.
   */
  cookieDomain?: 'host' | 'site'
  /**
   * Locales whose pages may have a translation of their own, apart from the
   * shared pages under `[locale]`: a folder named after the locale, directly
   * below the last indicator segment, holds the pages translated into it. A
   * `(translated)` route group around the folders keeps them apart from the
   * app's routes, and adds nothing to the URL.
   *
   *     app/[locale]/overview/page.mdx                   every locale, in the default's language
   *     app/[locale]/(translated)/fr/overview/page.mdx   French
   *
   * `/fr/overview` is served the French page, and `/fr/guides`, which has
   * none, the shared one. A page with a translation is found by the first
   * routing pass; one without takes a second, in Next's `fallback`, so only
   * the locales listed here pay for it. The default locale's pages are the
   * shared ones, so it is never listed and never looks. `/fr/fr/overview`
   * redirects to `/fr/overview`, and another locale cannot reach the French
   * folder. Off by default.
   */
  pagesTranslated?: readonly string[]
  /** Choices the user has made, read from cookies unless told otherwise. */
  prefs?: Definitions
  /** Facts about the request, read from headers unless told otherwise. */
  flags?: Definitions
  /**
   * Top-level paths that are never localized, besides `_next`, `api` and
   * `.well-known`, which never are. An OIDC endpoint served at `/oidc`, say.
   * With a tenant, the paths just after it: `/oidc` on a tenant's domain is
   * served from `app/[tenant]/oidc/`.
   */
  exclude?: readonly string[]
}

export type SourceType = 'cookie' | 'header' | 'query'

/**
 * A flag that becomes a route segment of its own, after the flags segment,
 * when its cookie or header matches: `/en/-/-/beta/login`, served by
 * `app/[locale]/[prefs]/[flags]/beta/login/page.tsx`.
 *
 * Given to `withFairGardenIndicators` rather than `createIndicators`,
 * because the app's indicators module is bundled for the browser and a
 * value that gates a route is usually a secret. The matching happens in the
 * rewrites, which only the server sees.
 */
export interface HardFlagDefinition {
  /** Raw values that switch the flag on: literals, or patterns matched in full. */
  values: Values
  /** Read from this cookie. The default, named after the flag. */
  cookie?: string
  /** Read from this header. */
  header?: string
  /** Read from this query parameter. */
  query?: string
}

export type HardFlags = Readonly<Record<string, HardFlagDefinition>>

export interface NormalizedHardFlag {
  /** The route segment, which is also the name. */
  key: string
  source: { type: SourceType; key: string }
  /** Regular expressions the raw value has to match in full; any will do. */
  patterns: string[]
}

export interface NormalizedValue {
  /** What appears in the path. */
  name: string
  /** A regular expression the raw cookie or header has to match in full. */
  pattern: string
}

export interface NormalizedIndicator {
  key: string
  kind: 'prefs' | 'flags'
  source: { type: SourceType; key: string }
  values: NormalizedValue[]
  /** The names of the values `generateStaticParams` includes. */
  prerender: string[]
  maxAge: number
}

/** An indicator expressed through a stylesheet — see `IndicatorDefinition`. */
export interface NormalizedStylesheet {
  key: string
  kind: 'prefs' | 'flags'
  source: { type: SourceType; key: string }
  values: NormalizedValue[]
  /** The public URL a layout links to. */
  href: string
  /** `href` without its `.css`: what the files it is rewritten to are named after. */
  base: string
  maxAge: number
  /** Linked on every page, rather than by the pages that use it. */
  global: boolean
}

export interface NormalizedTenant {
  /** The one tenant every host serves, or undefined when each host is its own. */
  single: string | undefined
  /** The preview hosts as given, wildcards and all. */
  previewHosts: string[]
  /**
   * A regular expression any of them matches in full, grouped, so it can be
   * a `has` or `missing` value as it is: Next anchors a value as `^…$`,
   * which would bind only the outer alternatives of a bare `a|b`. Empty
   * when there are none.
   */
  previewPattern: string
  /** The hostnames `generateStaticParams` includes. */
  prerender: string[]
  /** Top-level paths served without a tenant, `_next` included. */
  exclude: string[]
}

export interface NormalizedConfig {
  /** The segments the tree has, in path order: `tenant`, then `locale`, when there are. */
  segments: Segment[]
  /** Undefined for an app that serves one site. */
  tenant: NormalizedTenant | undefined
  /** Empty for a site in one language, which then has no locale segment. */
  locales: string[]
  defaultLocale: string | undefined
  localePrefix: 'as-needed' | 'always'
  localeCookie: string | undefined
  /** Whether every page redirects to the locale in the cookie, not only the root. */
  followLocaleCookie: boolean
  /** Whether the cookies reach the host alone, or its whole site. */
  cookieDomain: 'host' | 'site'
  /** Locales with a folder of translated pages; never the default. Empty by default. */
  pagesTranslated: string[]
  /** Sorted by key, which is the order they take in the path. */
  prefs: NormalizedIndicator[]
  /** Sorted by key, which is the order they take in the path. */
  flags: NormalizedIndicator[]
  /** Indicators expressed through a stylesheet, sorted by key. */
  stylesheets: NormalizedStylesheet[]
  /** Top-level paths left alone, the built-in ones included. */
  exclude: string[]
}

/** The file a stylesheet indicator is rewritten to for one of its values. */
export const stylesheetFile = (sheet: NormalizedStylesheet, value: string): string =>
  `${sheet.base}.${value}.css`

/** The file it is rewritten to when nothing matches. */
export const DEFAULT_STYLESHEET = 'default'

/** Paths Next serves itself, or that never belong to a locale. */
export const ALWAYS_EXCLUDED = ['_next', 'api', '.well-known'] as const

/** Paths never served under a tenant: Next's own. */
export const TENANT_EXCLUDED = ['_next'] as const

/**
 * Where a tenant is the first segment of the public path: local development
 * (`portless` serves an app at `name.localhost`) and Vercel, whose preview
 * deployments, and the production deployment's own address, are all
 * `*.vercel.app`.
 */
export const PREVIEW_HOSTS = ['localhost', '*.localhost', '127.0.0.1', '[::1]', '*.vercel.app'] as const

/**
 * What a tenant segment starts with. `host~` where the public URL leaves the
 * tenant out — a tenant's own domain, or the one tenant a deployment serves
 * — and `path~` where it is the first segment of the public path, on a
 * preview, so that links carry it there and the two are cached apart.
 *
 * Only the rewrites write a marker, and `read` refuses a segment without
 * one, so a path the rewrites leave alone — `/health/…` beside
 * `app/[tenant]/` — never reaches a tenant's pages. Nothing percent-encodes
 * `~`.
 */
export const TENANT_MARKERS = { host: 'host~', path: 'path~' } as const

/**
 * The environment variable that deploys an app with a tenant segment for
 * one tenant, as `tenant.single` does, without a change to its code.
 */
export const TENANT_ENV = 'FG_TENANT'

/**
 * `FG_TENANT`, where there is an environment to read. Only the server needs
 * it — the rewrites and `generateStaticParams` — so a browser bundle, which
 * never has it, is not missing anything: links follow the route's segment.
 */
const tenantFromEnvironment = (): string | undefined => {
  const value = typeof process === 'undefined' ? undefined : process.env?.FG_TENANT
  return value === '' ? undefined : value
}

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const HOSTNAME = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`)
const HOST_PATTERN = new RegExp(`^(?:\\*|${LABEL})(?:\\.(?:\\*|${LABEL}))*$|^\\[[0-9a-f:.]+\\]$`)

/**
 * Whether a value is a hostname as Next hands it to a `has` condition:
 * lowercase, without a port, without a trailing dot. Anything else is not
 * the canonical form of a tenant.
 */
export const isHostname = (value: unknown): value is string =>
  typeof value === 'string' && HOSTNAME.test(value)

/** A preview host as a regular expression: a `*` is one label, anything else literal. */
const hostPattern = (host: string): string =>
  // Next cuts the host at its first colon before a condition sees it, so of
  // an IPv6 literal such as `[::1]:3000` all it has is `[`.
  host.startsWith('[')
    ? '\\['
    : host
        .split('.')
        .map((label) => (label === '*' ? '[a-z0-9-]+' : escapeRegExp(label)))
        .join('\\.')

/** How long a locale or preference cookie lives, in seconds. */
export const ONE_YEAR = 60 * 60 * 24 * 365

/**
 * A key or a value has to survive as-is in a path segment and in a
 * directory name, must never be percent-encoded, and must not contain the
 * characters the segment encoding uses. That leaves letters, digits, `_`
 * and `-`: `America/New_York` becomes `America_New_York`.
 */
const KEY = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const VALUE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const LOCALE = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/

/** Every segment, in path order. */
const SEGMENTS: readonly Segment[] = ['tenant', 'locale', 'prefs', 'flags']

/** Same escaping Next applies to literal route parts. */
export const escapeRegExp = (value: string): string =>
  value.replace(/[|\\{}()[\]^$+*?.-]/g, '\\$&')

/** Code unit order, which is what the path uses; not locale-aware on purpose. */
export const compareKeys = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0

const normalizeValues = (kind: string, key: string, values: Values): NormalizedValue[] => {
  const entries: Array<[string, string]> = Array.isArray(values)
    ? (values as readonly string[]).map((value) => [value, escapeRegExp(value)])
    : Object.entries(values as Readonly<Record<string, string>>)

  if (entries.length === 0) {
    throw new Error(`${kind}.${key} lists no values; an indicator needs at least one.`)
  }

  const seen = new Set<string>()
  return entries.map(([name, pattern]) => {
    if (!VALUE.test(name)) {
      throw new Error(
        `${kind}.${key} has the value ${JSON.stringify(name)}, which cannot go in a path. ` +
          'Use letters, digits, "_" and "-", starting with a letter or digit.'
      )
    }
    if (seen.has(name)) throw new Error(`${kind}.${key} lists ${JSON.stringify(name)} twice.`)
    seen.add(name)
    if (typeof pattern !== 'string') {
      throw new Error(`${kind}.${key}.${name} must map to a regular expression string.`)
    }
    try {
      new RegExp(`^(?:${pattern})$`)
    } catch (cause) {
      throw new Error(`${kind}.${key}.${name} is not a valid regular expression: ${pattern}`, {
        cause,
      })
    }
    return { name, pattern }
  })
}

/** A hard flag's source, with the same rules as an indicator's. */
const normalizeSource = (
  kind: string,
  key: string,
  definition: { cookie?: string; header?: string; query?: string },
  fallback: SourceType
): { type: SourceType; key: string } => {
  const sources = (['cookie', 'header', 'query'] as const).filter(
    (type) => definition[type] !== undefined
  )
  if (sources.length > 1) {
    throw new Error(`${kind}.${key} names more than one source (${sources.join(', ')}); pick one.`)
  }
  const type: SourceType = sources[0] ?? fallback
  const sourceKey = definition[type] ?? key
  if (typeof sourceKey !== 'string' || sourceKey === '') {
    throw new Error(`${kind}.${key}.${type} must be a non-empty string.`)
  }
  // Headers are case-insensitive and Node lowercases them; Next reads the
  // `has` key lowercased too, so store it that way.
  return { type, key: type === 'header' ? sourceKey.toLowerCase() : sourceKey }
}

const HREF = /^\/[^?#]*\.css$/

const normalizeIndicators = (
  kind: 'prefs' | 'flags',
  definitions: Definitions | undefined
): { segment: NormalizedIndicator[]; stylesheets: NormalizedStylesheet[] } => {
  const segment: NormalizedIndicator[] = []
  const stylesheets: NormalizedStylesheet[] = []

  for (const [key, definition] of Object.entries(definitions ?? {})) {
    const indicator = normalizeIndicator(kind, key, definition)
    if (definition.global !== undefined && typeof definition.global !== 'boolean') {
      throw new Error(`${kind}.${key}.global must be true or false.`)
    }
    if (definition.stylesheet === undefined) {
      if (definition.global !== undefined) {
        throw new Error(`${kind}.${key}.global says where a stylesheet is linked, and it has none.`)
      }
      segment.push(indicator)
      continue
    }
    const href = definition.stylesheet
    if (typeof href !== 'string' || !HREF.test(href)) {
      throw new Error(`${kind}.${key}.stylesheet must be a path ending in .css, such as "/theme.css".`)
    }
    stylesheets.push({
      key,
      kind,
      source: indicator.source,
      values: indicator.values,
      href,
      base: href.slice(0, -'.css'.length),
      maxAge: indicator.maxAge,
      global: definition.global ?? true,
    })
  }

  return {
    segment: segment.sort((a, b) => compareKeys(a.key, b.key)),
    stylesheets: stylesheets.sort((a, b) => compareKeys(a.key, b.key)),
  }
}

const normalizeIndicator = (
  kind: 'prefs' | 'flags',
  key: string,
  definition: IndicatorDefinition
): NormalizedIndicator => {
  if (!KEY.test(key)) {
    throw new Error(
      `${kind} key ${JSON.stringify(key)} cannot go in a path. Use letters, digits, ` +
        '"_" and "-", starting with a letter or digit.'
    )
  }
  if (!definition || typeof definition !== 'object') {
    throw new Error(`${kind}.${key} must be an object with "values".`)
  }

  const values = normalizeValues(kind, key, definition.values)
  const wanted = definition.prerender ?? true
  let prerender: string[]
  if (wanted === true) {
    prerender = values.map((value) => value.name)
  } else if (wanted === false) {
    prerender = []
  } else if (Array.isArray(wanted)) {
    for (const name of wanted) {
      if (!values.some((value) => value.name === name)) {
        throw new Error(`${kind}.${key}.prerender names ${JSON.stringify(name)}, which is not a value.`)
      }
    }
    prerender = values.filter((value) => wanted.includes(value.name)).map((value) => value.name)
  } else {
    throw new Error(`${kind}.${key}.prerender must be true, false or a list of values.`)
  }

  return {
    key,
    kind,
    source: normalizeSource(kind, key, definition, kind === 'prefs' ? 'cookie' : 'header'),
    values,
    prerender,
    maxAge: definition.maxAge ?? ONE_YEAR,
  }
}

/**
 * Check the hard flags given to the plugin. A name is a route segment, so
 * it follows the rules of a key, and it must not be a locale, which is what
 * the segment before it holds.
 */
export const normalizeHardFlags = (
  definitions: HardFlags | undefined,
  config: NormalizedConfig
): NormalizedHardFlag[] =>
  Object.entries(definitions ?? {})
    .map(([key, definition]): NormalizedHardFlag => {
      if (!KEY.test(key)) {
        throw new Error(
          `hardFlags key ${JSON.stringify(key)} cannot be a route segment. Use letters, digits, ` +
            '"_" and "-", starting with a letter or digit.'
        )
      }
      if (config.locales.includes(key)) {
        throw new Error(`hardFlags key ${JSON.stringify(key)} is also a locale.`)
      }
      if (!definition || typeof definition !== 'object') {
        throw new Error(`hardFlags.${key} must be an object with "values".`)
      }
      return {
        key,
        source: normalizeSource('hardFlags', key, definition, 'cookie'),
        patterns: normalizeValues('hardFlags', key, definition.values).map(
          (value) => value.pattern
        ),
      }
    })
    .sort((a, b) => compareKeys(a.key, b.key))

/** A list from the config, refused when it is anything else: a string would be spread into its characters. */
const list = <T>(name: string, value: readonly T[] | undefined): T[] => {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`${name} must be a list.`)
  return [...value]
}

const singleSegments = (name: string, entries: readonly string[]): void => {
  for (const entry of entries) {
    if (typeof entry !== 'string' || entry === '' || entry.includes('/')) {
      throw new Error(
        `${name} entry ${JSON.stringify(entry)} must be a single path segment, such as "oidc".`
      )
    }
  }
}

const normalizeTenant = (tenant: IndicatorsConfig['tenant']): NormalizedTenant | undefined => {
  if (tenant === undefined || tenant === false) return undefined
  if (
    tenant !== true &&
    typeof tenant !== 'string' &&
    (!tenant || typeof tenant !== 'object' || Array.isArray(tenant))
  ) {
    throw new Error('tenant must be true, false, a hostname or an object.')
  }
  const definition: TenantDefinition =
    tenant === true ? {} : typeof tenant === 'string' ? { single: tenant } : tenant

  if (definition.single !== undefined && !isHostname(definition.single)) {
    throw new Error(`tenant.single ${JSON.stringify(definition.single)} is not a lowercase hostname.`)
  }
  const deployed = tenantFromEnvironment()
  if (deployed !== undefined && !isHostname(deployed)) {
    throw new Error(`${TENANT_ENV} ${JSON.stringify(deployed)} is not a lowercase hostname.`)
  }
  if (deployed !== undefined && definition.single !== undefined && deployed !== definition.single) {
    throw new Error(
      `${TENANT_ENV} is ${JSON.stringify(deployed)}, but tenant.single is ${JSON.stringify(definition.single)}.`
    )
  }
  const single = definition.single ?? deployed

  const previewHosts =
    definition.previewHosts === undefined
      ? [...PREVIEW_HOSTS]
      : list('tenant.previewHosts', definition.previewHosts)
  for (const host of previewHosts) {
    if (typeof host !== 'string' || !HOST_PATTERN.test(host)) {
      throw new Error(
        `tenant.previewHosts has ${JSON.stringify(host)}, which is not a lowercase hostname. ` +
          'A "*" may stand for one label, as in "*.vercel.app"; leave the port out.'
      )
    }
  }

  const prerender = list('tenant.prerender', definition.prerender)
  for (const host of prerender) {
    if (!isHostname(host)) {
      throw new Error(
        `tenant.prerender has ${JSON.stringify(host)}, which is not a lowercase hostname.`
      )
    }
  }

  const exclude = [...TENANT_EXCLUDED, ...list('tenant.exclude', definition.exclude)]
  singleSegments('tenant.exclude', exclude)

  return {
    single,
    previewHosts,
    previewPattern:
      // A trailing dot names the same host, as on a tenant's own domain.
      previewHosts.length === 0 ? '' : `(?:(?:${previewHosts.map(hostPattern).join('|')})\\.?)`,
    // The one tenant is always built ahead, and no other: no host serves one.
    prerender: single === undefined ? [...new Set(prerender)] : [single],
    exclude: [...new Set(exclude)],
  }
}

/** Check a config and fill in its defaults. Throws on anything that would misroute. */
export const normalizeConfig = (config: IndicatorsConfig): NormalizedConfig => {
  if (!config || typeof config !== 'object') throw new Error('createIndicators needs a config.')

  const tenant = normalizeTenant(config.tenant)

  const hasLocales = config.locales !== undefined
  const locales = list('locales', config.locales)
  if (hasLocales && locales.length === 0) {
    throw new Error('locales must list at least one locale, or be left out.')
  }
  for (const locale of locales) {
    if (typeof locale !== 'string' || !LOCALE.test(locale)) {
      throw new Error(`${JSON.stringify(locale)} is not usable as a locale segment.`)
    }
  }
  if (new Set(locales.map((locale) => locale.toLowerCase())).size !== locales.length) {
    throw new Error('locales lists the same locale twice.')
  }
  if (hasLocales && (config.defaultLocale === undefined || !locales.includes(config.defaultLocale))) {
    throw new Error(
      `defaultLocale ${JSON.stringify(config.defaultLocale)} is not one of the locales.`
    )
  }
  if (!hasLocales && config.defaultLocale !== undefined) {
    throw new Error('defaultLocale is given, but there are no locales.')
  }
  if (
    config.localePrefix !== undefined &&
    config.localePrefix !== 'as-needed' &&
    config.localePrefix !== 'always'
  ) {
    throw new Error(`localePrefix must be "as-needed" or "always".`)
  }

  const localeCookie =
    !hasLocales || config.localeCookie === false
      ? undefined
      : (config.localeCookie ?? 'locale')
  if (localeCookie !== undefined && (typeof localeCookie !== 'string' || localeCookie === '')) {
    throw new Error('localeCookie must be a cookie name, or false.')
  }
  if (config.followLocaleCookie !== undefined && typeof config.followLocaleCookie !== 'boolean') {
    throw new Error('followLocaleCookie must be true or false.')
  }
  if (config.followLocaleCookie && localeCookie === undefined) {
    throw new Error('followLocaleCookie follows the locale cookie, and there is none: give localeCookie a name, and locales.')
  }

  if (config.cookieDomain !== undefined && config.cookieDomain !== 'host' && config.cookieDomain !== 'site') {
    throw new Error('cookieDomain must be "host" or "site".')
  }

  const wanted = [
    ...(config.segments ?? [
      ...(tenant ? ['tenant'] : []),
      ...(hasLocales ? ['locale', 'prefs', 'flags'] : ['prefs', 'flags']),
    ]),
  ]
  for (const segment of wanted) {
    if (!SEGMENTS.includes(segment as Segment)) {
      throw new Error(
        `segments may hold "tenant", "locale", "prefs" and "flags", not ${JSON.stringify(segment)}.`
      )
    }
  }
  if (hasLocales && !wanted.includes('locale')) {
    throw new Error('locales are given, but segments leaves the locale segment out.')
  }
  if (!hasLocales && wanted.includes('locale')) {
    throw new Error('segments has a locale segment, but no locales are given.')
  }
  if (tenant && !wanted.includes('tenant')) {
    throw new Error('tenant is given, but segments leaves the tenant segment out.')
  }
  if (!tenant && wanted.includes('tenant')) {
    throw new Error('segments has a tenant segment, but tenant is not given.')
  }
  const segments: Segment[] = SEGMENTS.filter((segment) => wanted.includes(segment))

  const pagesTranslated = list('pagesTranslated', config.pagesTranslated)
  for (const locale of pagesTranslated) {
    if (!locales.includes(locale)) {
      throw new Error(`pagesTranslated lists ${JSON.stringify(locale)}, which is not one of the locales.`)
    }
    if (locale === config.defaultLocale) {
      throw new Error(
        `pagesTranslated lists the default locale, ${JSON.stringify(locale)}: its pages are the shared ones, ` +
          'which the other locales fall back to.'
      )
    }
  }
  if (new Set(pagesTranslated).size !== pagesTranslated.length) {
    throw new Error('pagesTranslated lists the same locale twice.')
  }

  const prefs = normalizeIndicators('prefs', config.prefs)
  const flags = normalizeIndicators('flags', config.flags)
  for (const [kind, list] of [['prefs', prefs.segment], ['flags', flags.segment]] as const) {
    if (list.length > 0 && !segments.includes(kind)) {
      throw new Error(
        `${kind}.${list[0].key} goes in the ${kind} segment, which segments leaves out. ` +
          `Add "${kind}" to segments, or give it a stylesheet.`
      )
    }
  }

  const exclude = [...ALWAYS_EXCLUDED, ...list('exclude', config.exclude)]
  singleSegments('exclude', exclude)
  for (const locale of locales) {
    if (exclude.includes(locale)) {
      throw new Error(`${JSON.stringify(locale)} is both a locale and excluded.`)
    }
    // On a tenant's domain a public path starts with the locale.
    if (tenant?.exclude.includes(locale)) {
      throw new Error(`${JSON.stringify(locale)} is both a locale and in tenant.exclude.`)
    }
  }
  for (const entry of tenant?.exclude ?? []) {
    if (Object.values(TENANT_MARKERS).some((marker) => entry.startsWith(marker))) {
      throw new Error(`tenant.exclude entry ${JSON.stringify(entry)} would be taken for a tenant.`)
    }
  }

  const stylesheets = [...prefs.stylesheets, ...flags.stylesheets].sort((a, b) =>
    compareKeys(a.key, b.key)
  )
  const seen = new Set<string>()
  const keys = new Set<string>()
  for (const sheet of stylesheets) {
    if (seen.has(sheet.href)) {
      throw new Error(`Two indicators share the stylesheet ${sheet.href}; each needs its own.`)
    }
    seen.add(sheet.href)
    // `<Stylesheets only>` and `usePref` name a stylesheet by its key alone.
    if (keys.has(sheet.key)) {
      throw new Error(
        `prefs.${sheet.key} and flags.${sheet.key} both have a stylesheet, which is named by its key alone; rename one.`
      )
    }
    keys.add(sheet.key)
    // Its rewrites run before the locale steps, and a locale directory would
    // then have the empty segments pushed into the file it was rewritten to.
    const directory = sheet.href.split('/')[1] ?? ''
    if (locales.includes(directory)) {
      throw new Error(`${sheet.kind}.${sheet.key}.stylesheet is under /${directory}, which is a locale.`)
    }
  }

  return {
    segments,
    tenant,
    locales,
    defaultLocale: config.defaultLocale,
    localePrefix: config.localePrefix ?? 'as-needed',
    localeCookie,
    followLocaleCookie: config.followLocaleCookie ?? false,
    cookieDomain: config.cookieDomain ?? 'host',
    pagesTranslated,
    prefs: prefs.segment,
    flags: flags.segment,
    stylesheets,
    exclude: [...new Set(exclude)],
  }
}
