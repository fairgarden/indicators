import {
  DEFAULT_STYLESHEET,
  escapeRegExp,
  stylesheetFile,
  TENANT_MARKERS,
  type NormalizedConfig,
  type NormalizedHardFlag,
  type NormalizedIndicator,
  type NormalizedStylesheet,
  type NormalizedValue,
  type Segment,
} from './config.ts'
import { EMPTY_SEGMENT, PAIR_SEPARATOR, VALUE_SEPARATOR } from './segments.ts'

/**
 * The rewrites that turn a public URL, plus the request's cookies and
 * headers, into the path Next actually renders:
 *
 *     /login  +  cookie theme=dark  +  x-vercel-ip-timezone: America/New_York
 *     -> /en/theme~dark/tz~EST/login
 *
 * They go in `beforeFiles`, which is the one phase where Next keeps applying
 * rewrites after one matches — each one sees the path the previous ones
 * produced. That is what lets this be a chain of small steps rather than one
 * rewrite per combination:
 *
 *  0. with a tenant, the host goes in front of the path — or, on a preview
 *     host, the tenant already there is marked as taken from the path — and
 *     every later step works on what follows it
 *  1. a path without a locale gets the default one
 *  2. an empty segment is inserted after the locale for each of the
 *     preferences and flags segments the tree has
 *  3. each value of each preference, when its cookie or header matches,
 *     appends `.key~value` to the preferences segment; then flags likewise
 *  4. a segment still starting with the empty marker has it stripped
 *
 * Keys are visited in sorted order and each value's rewrite refuses to fire
 * when its key is already in the segment, so the result is always the
 * canonical form `segments.ts` describes. The number of rewrites grows with
 * the number of values, not with the number of combinations.
 *
 * An indicator expressed through a stylesheet takes no part in this: its
 * rewrites map the stylesheet's URL to a file, and come first.
 */

/** The shape Next accepts for `has` and `missing`. */
export type Has =
  | { type: 'cookie' | 'header' | 'query'; key: string; value?: string }
  | { type: 'host'; key?: undefined; value: string }

export interface Rewrite {
  source: string
  destination: string
  has?: Has[]
  missing?: Has[]
}

export interface Redirect {
  source: string
  destination: string
  permanent: boolean
  has?: Has[]
  missing?: Has[]
}

export interface Header {
  source: string
  headers: Array<{ key: string; value: string }>
  has?: Has[]
  missing?: Has[]
}

export interface Exclusions {
  /**
   * Further top-level paths to leave alone, found by looking at the app: the
   * files in `public/`, the routes that sit outside the locale tree.
   */
  exclude?: readonly string[]
  /**
   * Top-level names to leave alone whatever their extension, for metadata
   * routes such as `sitemap` that Next serves as `sitemap.xml` from
   * `sitemap.ts`.
   */
  excludeStems?: readonly string[]
}

export interface RewriteOptions extends Exclusions {
  /**
   * With a tenant segment, the same for the paths just after it: what sits
   * at the top of `app/[tenant]/` beside the next segment. `exclude` and
   * `excludeStems` are then the paths served without a tenant.
   */
  underTenant?: Exclusions
}

const alternation = (values: readonly string[]): string => values.map(escapeRegExp).join('|')

/**
 * A value's pattern as a `has` value. Next anchors it as `^…$`, which binds
 * only the outer alternatives of `AT|BE|DE`, so `DEU` would match; the
 * group makes it the whole value, as the config promises.
 */
const whole = (value: NormalizedValue): string => `(?:${value.pattern})`

/** `:locale(en|fr)` — a segment that is one of the locales. */
const localeParam = (config: NormalizedConfig): string =>
  `:locale(${alternation(config.locales)})`

const hasSegment = (config: NormalizedConfig, segment: Segment): boolean =>
  config.segments.includes(segment)

/** The first segment of a public path: what the locale rewrite keys on. */
const firstSegment = (pathname: string): string => pathname.split('/')[1] ?? ''

/**
 * The tenant segment as the tenant step leaves it, behind one of
 * `TENANT_MARKERS`, as a source and a destination; empty without a tenant.
 * The marker anchors every later step: a path the tenant step left alone —
 * `/_next/…`, a file in `public/`, `/health/…` — never starts with one.
 */
const tenantPath = (config: NormalizedConfig): { source: string; destination: string } =>
  config.tenant
    ? {
        source: `/:tenant((?:${Object.values(TENANT_MARKERS).map(escapeRegExp).join('|')})[^/]+)`,
        destination: '/:tenant',
      }
    : { source: '', destination: '' }

/**
 * A tenant at the front of a public path, as a preview host has it: any
 * first segment that is not served without a tenant.
 */
const publicTenant = (
  config: NormalizedConfig,
  options: RewriteOptions
): { source: string; destination: string } => ({
  source: `/:tenant((?!${excluded(config, options, 'outside')})[^/]+)`,
  destination: '/:tenant',
})

/**
 * The path up to and including the last indicator segment, as a source and
 * as a destination, with a segment's param given a custom pattern:
 * `/:locale(en|fr)/:prefs(...)/:flags`. The base every later step hangs
 * its `/:path*` off.
 *
 * With locales, `:locale(en|fr)` anchors every source: a path Next serves
 * itself, or a file in `public/`, does not start with one. Without, the
 * first segment's param carries the same lookahead the locale step uses,
 * so `/_next/static/x.js` is never mistaken for two indicator segments. A
 * tenant goes in front, anchored by its marker.
 */
const segmentPath = (
  config: NormalizedConfig,
  options: RewriteOptions,
  patterns: Partial<Record<'prefs' | 'flags', string>> = {},
  /** Off for a source that something else anchors, such as the marker a cleanup looks for. */
  anchored = true,
  /** The locales the locale segment may hold: all of them, or fewer, as `pagesTranslated` needs. */
  locales: readonly string[] = config.locales
): { source: string; destination: string } => {
  const tenant = tenantPath(config)
  let source = tenant.source
  let destination = tenant.destination
  let first = true
  for (const segment of config.segments) {
    if (segment === 'tenant') continue
    if (segment === 'locale') {
      source += `/:locale(${alternation(locales)})`
      destination += '/:locale'
    } else {
      const anchor = first && anchored ? `(?!${excluded(config, options, 'inside')})` : ''
      const pattern = patterns[segment]
      const custom = pattern ? pattern.slice(1, -1) : ''
      source += anchor || custom ? `/:${segment}(${anchor}${custom || '[^/]+'})` : `/:${segment}`
      destination += `/:${segment}`
    }
    first = false
  }
  return { source, destination }
}

interface Names {
  names: string[]
  /** Metadata routes Next serves under their name with an extension. */
  stems: string[]
  /** Stylesheets at the root, served beside their files: `theme.css`, `theme.dark.css`. */
  sheets: string[]
}

const merge = (...lists: Partial<Names>[]): Names => {
  const all = (key: keyof Names) =>
    [...new Set(lists.flatMap((list) => list[key] ?? []))].filter((entry) => entry !== '')
  return { names: all('names'), stems: all('stems'), sheets: all('sheets') }
}

/** The extensions Next serves a metadata file with. */
const METADATA_EXTENSIONS = 'ico|png|jpe?g|gif|svg|xml|txt|json|webmanifest'

/**
 * Where a path is left alone.
 *
 * Without a tenant there is one place, the top of the public path, and
 * everything is left alone there. With one there are two: `outside` is
 * what is served without a tenant — Next's own paths, the files in
 * `public/`, the stylesheets, routes beside `app/[tenant]/` — and `inside`
 * what follows the tenant without a locale, such as `api`. A public path on
 * a tenant's own domain may start with either, which is `public`.
 */
type Where = 'outside' | 'inside' | 'public'

/**
 * What `excluded` is asked about. `rewrite`: what the chain leaves alone,
 * or has localized already, so a path starting with a locale is in it.
 * `page`: what is no page, which leaves out what only the rewrites need — a
 * path starting with a locale is a page, and so is `/theme` beside
 * `/theme.css`, whose files have an extension. `stray`: what the chain
 * leaves alone and never puts segments into, so not a locale.
 */
type Purpose = 'rewrite' | 'page' | 'stray'

/**
 * A negative lookahead for everything a path may start with, at `where`,
 * and still not be localized. Each entry has to be a whole segment: `en`
 * must not exclude `/entries`.
 */
const excluded = (
  config: NormalizedConfig,
  options: RewriteOptions,
  where: Where,
  purpose: Purpose = 'rewrite'
): string => {
  // A stylesheet and the files it is rewritten to: the directory when it is
  // in one, otherwise its name whatever the extension, since `/theme.css`
  // is served beside `/theme.dark.css`.
  const sheets = purpose === 'page' ? [] : config.stylesheets
  const inDirectory = sheets.filter((sheet) => sheet.href.indexOf('/', 1) !== -1)
  const atRoot = sheets.filter((sheet) => sheet.href.indexOf('/', 1) === -1)

  const files: Partial<Names> = {
    names: [...(options.exclude ?? []), ...inDirectory.map((sheet) => firstSegment(sheet.href))],
    stems: [...(options.excludeStems ?? [])],
    sheets: atRoot.map((sheet) => sheet.base.slice(1)),
  }
  const routes: Partial<Names> = {
    names: [...(purpose === 'rewrite' ? config.locales : []), ...config.exclude],
  }

  let found: Names
  if (!config.tenant) {
    found = merge(files, routes)
  } else {
    // `api` too: its tenant comes after it, so it never starts a tenant's path.
    const outside = merge(files, { names: [...config.tenant.exclude, API] })
    const inside = merge(routes, {
      names: [...(options.underTenant?.exclude ?? [])],
      stems: [...(options.underTenant?.excludeStems ?? [])],
    })
    found = where === 'outside' ? outside : where === 'inside' ? inside : merge(outside, inside)
  }

  // With a tenant, a preview's first segment is a hostname, and
  // `icon.example.com` is a tenant, not an icon: a file is its name with
  // the extensions it is served with, or a directory of that name.
  const strict = config.tenant !== undefined
  const loose = (stem: string) => `${escapeRegExp(stem)}(?:\\.[^/]*)?(?:/|$)`
  return [
    ...found.names.map((name) => `${escapeRegExp(name)}(?:/|$)`),
    ...found.stems.map((stem) =>
      strict ? `${escapeRegExp(stem)}(?:\\.(?:${METADATA_EXTENSIONS}))?(?:/|$)` : loose(stem)
    ),
    ...found.sheets.map((stem) =>
      strict ? `${escapeRegExp(stem)}(?:\\.[^/.]+)?\\.css(?:/|$)` : loose(stem)
    ),
  ].join('|')
}

/**
 * With a tenant, where an API is served: the tenant goes after it,
 * `/api/acme.org/orders`, since the Pages Router serves an API route only
 * from `pages/api/`. So `pages/api/[tenant]/` and `app/api/[tenant]/` both
 * work, unless `tenant.exclude` names it, which serves it without a tenant.
 */
const API = 'api'

/**
 * A condition on the request's host being a preview one, or nothing when
 * none are — nor when one tenant is served on every host, previews included.
 */
const previewHost = (config: NormalizedConfig): Has[] =>
  config.tenant?.previewPattern && config.tenant.single === undefined
    ? [{ type: 'host', value: config.tenant.previewPattern }]
    : []

/**
 * Step 0, with a tenant: give every path one, behind its marker.
 *
 * On a preview host the tenant is the first segment of the public path
 * already, and gets `path~`: `/acme.org/login` becomes `/path~acme.org/login`.
 * On any other host the host is the tenant, put in front of the path behind
 * `host~`; a path that names another tenant there gets the locale after it
 * like any other path, and matches nothing. The two are cached apart, since
 * links carry the tenant on a preview and leave it out on its own domain.
 *
 * Only these steps write a marker, every later step needs one, and `read`
 * refuses a segment without one. So a path left alone here — `/_next/…`, a
 * file in `public/`, `/health/…` beside `app/[tenant]/` — can never reach
 * a tenant's pages, however it goes on. A request with no host at all gets
 * the empty segment instead, which is no tenant, so an internal path cannot
 * be asked for without one either.
 *
 * An API gets its tenant after `/api`: `/api/orders` on a tenant's domain
 * and `/acme.org/api/orders` on a preview, the same public paths a page
 * would have, become `/api/host~acme.org/orders` and
 * `/api/path~acme.org/orders`. A path that already starts with `/api` on a
 * preview, or without a host, gets the empty segment for its tenant.
 *
 * With a single tenant there is no condition at all: every path on every
 * host gets that tenant, as a tenant's own domain would.
 *
 * The path step comes before the root's, whose result would match it.
 */
export const tenantRewrites = (config: NormalizedConfig, options: RewriteOptions = {}): Rewrite[] => {
  if (!config.tenant) return []
  const { single } = config.tenant

  // A name served without a tenant that looked like a marked one would
  // reach the tenant's pages as it is.
  for (const name of [...(options.exclude ?? []), ...config.tenant.exclude]) {
    if (Object.values(TENANT_MARKERS).some((marker) => name.startsWith(marker))) {
      throw new Error(`${JSON.stringify(name)} is served without a tenant, but would be taken for one.`)
    }
  }

  const outside = excluded(config, options, 'outside')
  const preview = previewHost(config)
  const own: Pick<Rewrite, 'has' | 'missing'> =
    single === undefined
      ? {
          // A trailing dot names the same host: `acme.org.` is `acme.org`.
          has: [{ type: 'host', value: '(?<tenant>.+?)\\.?' }],
          ...(preview.length > 0 ? { missing: preview } : {}),
        }
      : {}
  // A hostname has no character a destination would read as anything else.
  const tenant = `/${TENANT_MARKERS.host}${single ?? ':tenant'}`
  const fromPath = publicTenant(config, options)
  const api = !config.tenant.exclude.includes(API)
  const hostless: Has[] = [{ type: 'host', value: '.+' }]

  return [
    ...(preview.length > 0
      ? [
          ...(api
            ? [
                // Only below `/api`: `/api` alone names no tenant, and a `has` on
                // the host whose destination used no param would hand Next the
                // host to put in the query.
                { source: `/${API}/:path+`, has: preview, destination: `/${API}/${EMPTY_SEGMENT}/:path+` },
                {
                  source: `${fromPath.source}/${API}/:path*`,
                  has: preview,
                  destination: `/${API}/${TENANT_MARKERS.path}:tenant/:path*`,
                },
              ]
            : []),
          {
            source: `${fromPath.source}/:path*`,
            has: preview,
            destination: `/${TENANT_MARKERS.path}:tenant/:path*`,
          },
        ]
      : []),
    ...(api ? [{ source: `/${API}/:path*`, ...own, destination: `/${API}${tenant}/:path*` }] : []),
    { source: `/:path((?!${outside}).+)`, ...own, destination: `${tenant}/:path` },
    { source: '/', ...own, destination: tenant },
    ...(single === undefined
      ? [
          ...(api
            ? [{ source: `/${API}/:path*`, missing: hostless, destination: `/${API}/${EMPTY_SEGMENT}/:path*` }]
            : []),
          {
            source: `/:path((?!${outside}).+)`,
            missing: hostless,
            destination: `/${EMPTY_SEGMENT}/:path`,
          },
        ]
      : []),
  ]
}

/**
 * Steps 1 and 2: a locale for every path, then the empty segments. Without
 * locales, the empty segments go in front of every path the locale step
 * would have localized, and the root gets them alone. With a tenant, all of
 * it happens after the tenant, and its root is the root.
 */
export const localeRewrites = (config: NormalizedConfig, options: RewriteOptions = {}): Rewrite[] => {
  const empty = `/${EMPTY_SEGMENT}`.repeat(
    config.segments.filter((segment) => segment === 'prefs' || segment === 'flags').length
  )
  const tenant = tenantPath(config)
  const root = tenant.source || '/'
  const inside = excluded(config, options, 'inside')

  // The path step first: the root's result would match it otherwise, and
  // the empty segments would be inserted twice. (With a locale, a localized
  // root cannot match the path step, so the order there is free.)
  if (!hasSegment(config, 'locale')) {
    if (empty === '') return []
    return [
      {
        source: `${tenant.source}/:path((?!${inside}).+)`,
        destination: `${tenant.destination}${empty}/:path`,
      },
      { source: root, destination: `${tenant.destination}${empty}` },
    ]
  }

  const rewrites: Rewrite[] = [
    { source: root, destination: `${tenant.destination}/${config.defaultLocale}` },
    {
      source: `${tenant.source}/:path((?!${inside}).+)`,
      destination: `${tenant.destination}/${config.defaultLocale}/:path`,
    },
  ]

  if (empty !== '') {
    rewrites.push({
      source: `${tenant.source}/${localeParam(config)}/:path*`,
      destination: `${tenant.destination}/:locale${empty}/:path*`,
    })
  }

  return rewrites
}

/**
 * Step 3 for one kind of indicator, then step 4.
 *
 * The guard on the segment, `(?!(?:[^/]*\.)?key~)`, is what makes a key's
 * rewrites exclusive: once one value has matched, the rest see the key in
 * the segment and stand down. It looks only within the segment, so a `.`
 * further along the path cannot confuse it.
 */
export const indicatorRewrites = (
  config: NormalizedConfig,
  kind: 'prefs' | 'flags',
  options: RewriteOptions = {}
): Rewrite[] => {
  const indicators: NormalizedIndicator[] = config[kind]
  if (indicators.length === 0 || !hasSegment(config, kind)) return []

  const rewrites: Rewrite[] = []

  for (const indicator of indicators) {
    const guard = `(?!(?:[^/]*${escapeRegExp(PAIR_SEPARATOR)})?${escapeRegExp(indicator.key)}${escapeRegExp(VALUE_SEPARATOR)})`
    const base = segmentPath(config, options, { [kind]: `(${guard}[^/]+)` })

    for (const value of indicator.values) {
      const pair = `${indicator.key}${VALUE_SEPARATOR}${value.name}`
      rewrites.push({
        source: `${base.source}/:path*`,
        has: [{ type: indicator.source.type, key: indicator.source.key, value: whole(value) }],
        destination: `${base.destination.replace(
          `:${kind}`,
          `:${kind}${PAIR_SEPARATOR}${pair}`
        )}/:path*`,
      })
    }
  }

  // Strip the marker the values were appended to. The separator is escaped:
  // a bare `.` before a param is a prefix to path-to-regexp, which then
  // keeps dots out of the param, and a segment with two pairs has one.
  // The marker anchors this one on its own, so the segments go unpatterned.
  const marker = `${EMPTY_SEGMENT}${escapeRegExp(PAIR_SEPARATOR)}`
  const cleanup = segmentPath(config, options, {}, false)
  rewrites.push({
    source: `${cleanup.source.replace(`:${kind}`, `${marker}:${kind}`)}/:path*`,
    destination: `${cleanup.destination}/:path*`,
  })

  return rewrites
}

/**
 * An indicator expressed through a stylesheet: its URL is rewritten to the
 * file for the first value whose cookie or header matches, or to the
 * default. Nothing runs for it — the files are static, and the `headers`
 * entry below is what keeps the browser asking.
 */
export const stylesheetRewrites = (config: NormalizedConfig): Rewrite[] =>
  config.stylesheets.flatMap((sheet: NormalizedStylesheet): Rewrite[] => [
    ...sheet.values.map(
      (value): Rewrite => ({
        source: sheet.href,
        has: [{ type: sheet.source.type, key: sheet.source.key, value: whole(value) }],
        destination: stylesheetFile(sheet, value.name),
      })
    ),
    // Reached only when no value matched: a match rewrote the path away.
    { source: sheet.href, destination: stylesheetFile(sheet, DEFAULT_STYLESHEET) },
  ])

/**
 * The response depends on a cookie or header, so no cache in front may keep
 * it, and the browser has to ask again on every page — which is a 304 while
 * nothing changed, and a new file when the value did. A stale copy is only
 * the wrong theme, so it may stand in when the server cannot answer.
 */
export const stylesheetHeaders = (config: NormalizedConfig): Header[] =>
  config.stylesheets.map((sheet) => ({
    source: sheet.href,
    headers: [
      { key: 'Cache-Control', value: 'private, no-cache, stale-if-error=86400' },
    ],
  }))

/**
 * `headers` sources matching every page: any path that does not start with
 * what the locale rewrite leaves alone for a route's sake — `_next`, `api`,
 * `.well-known`, `exclude`, what the plugin found in the app — and whose
 * last segment has no extension. A path starting with a locale is one, and
 * so is the root; the extension is what rules out a stylesheet's files.
 *
 * With a tenant, a preview host has pages of another shape — the tenant,
 * whose hostname has dots, then the same as above — so it gets a source of
 * its own, and each says which hosts it is for.
 */
const pageSources = (
  config: NormalizedConfig,
  options: RewriteOptions
): Array<Pick<Header, 'source' | 'has' | 'missing'>> => {
  const page = '(?:[^/]*/)*[^/.]*'
  if (!config.tenant) {
    return [{ source: `/:path((?!${excluded(config, options, 'outside', 'page')})${page})` }]
  }
  const preview = previewHost(config)
  const own = {
    source: `/:path((?!${excluded(config, options, 'public', 'page')})${page})`,
    ...(preview.length > 0 ? { missing: preview } : {}),
  }
  if (preview.length === 0) return [own]
  // Not as a page: a hostname has dots, so the extension cannot tell a
  // stylesheet from a tenant there, and the stylesheets have to be named.
  const outside = excluded(config, options, 'outside')
  const inside = excluded(config, options, 'inside', 'page')
  return [own, { source: `/:path((?!${outside})[^/]+(?:/(?!${inside})${page})?)`, has: preview }]
}

/**
 * Headers a browser sends only once a page has asked for them with
 * `Accept-CH`: every `Sec-CH-` header, and the older hints without the
 * prefix. The three a browser sends unasked (`Sec-CH-UA`, `-Mobile`,
 * `-Platform`) may be asked for all the same.
 */
const CLIENT_HINT = /^(?:sec-ch-.+|device-memory|dpr|viewport-width|width|rtt|downlink|ect)$/

/** The client hints a browser sends before any page has asked for them. */
const UNASKED_HINTS = new Set(['sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform'])

/**
 * A `Link` header on every page naming its stylesheets. The request is a
 * 304 on nearly every page, and the page cannot render before it, so
 * starting it early is most of its cost. On its own the header gains
 * little, since Next sends the `<head>` with the headers and the browser
 * finds the `<link>` in it straight away; it pays off when a CDN turns it
 * into 103 Early Hints, sent before the page is ready.
 */
export const stylesheetPreloadHeaders = (
  config: NormalizedConfig,
  options: RewriteOptions = {}
): Header[] => {
  // A stylesheet only some pages link would be preloaded, unused, on the
  // rest; and one `Link` per set of pages would not survive two sets
  // matching the same path, since Next keeps the last value. One that reads
  // a hint the browser sends only when asked is left out too: on a first
  // visit the 103 arrives before the `Accept-CH` that asks, so the preload
  // would fetch the default, and the page's link would use it.
  const preloaded = config.stylesheets.filter(
    ({ global, source }) =>
      global &&
      !(source.type === 'header' && CLIENT_HINT.test(source.key) && !UNASKED_HINTS.has(source.key))
  )
  if (preloaded.length === 0) return []
  const value = preloaded
    .map((sheet) => `<${sheet.href}>; rel=preload; as=style`)
    .join(', ')
  return pageSources(config, options).map((pages) => ({
    ...pages,
    headers: [{ key: 'Link', value }],
  }))
}

export interface ClientHintOptions extends RewriteOptions {
  /**
   * Also name, in `Critical-CH`, the hints the path depends on, so a
   * browser that did not send one retries the request with it.
   */
  critical?: boolean
}

/**
 * `Accept-CH` on every page, naming each client hint an indicator or a hard
 * flag reads, so the browser sends it from then on.
 *
 * The request for the first page a visitor opens cannot carry a hint the
 * browser has not been asked for yet; every request that page makes does,
 * and so does every request after. A stylesheet is one of the first, so it
 * gets the hint from the first page. A segment of the path needs it on the
 * page's own request, which is what `Critical-CH` is for: the browser
 * retries that request with the hint, at the cost of a round trip, once.
 * Only the hints the path reads go in it; a stylesheet has no need.
 */
export const clientHintHeaders = (
  config: NormalizedConfig,
  hardFlags: NormalizedHardFlag[] = [],
  options: ClientHintOptions = {}
): Header[] => {
  const hints = (sources: Array<{ source: { type: string; key: string } }>): string[] => [
    ...new Set(
      sources
        .filter(({ source }) => source.type === 'header' && CLIENT_HINT.test(source.key))
        .map(({ source }) => source.key)
    ),
  ]
  const inPath = hints([...config.prefs, ...config.flags, ...hardFlags])
  const all = hints([...config.prefs, ...config.flags, ...hardFlags, ...config.stylesheets])
  if (all.length === 0) return []

  const critical = options.critical ? inPath : []
  const headers = [
    { key: 'Accept-CH', value: all.sort().join(', ') },
    ...(critical.length > 0 ? [{ key: 'Critical-CH', value: critical.sort().join(', ') }] : []),
  ]
  return pageSources(config, options).map((pages) => ({ ...pages, headers }))
}

/** The whole chain, in the order it has to run. */
export const indicatorsRewrites = (
  config: NormalizedConfig,
  options: RewriteOptions = {}
): Rewrite[] => [
  ...stylesheetRewrites(config),
  ...tenantRewrites(config, options),
  ...localeRewrites(config, options),
  ...indicatorRewrites(config, 'prefs', options),
  ...indicatorRewrites(config, 'flags', options),
]

export interface HardFlagRewrites {
  /** After the chain: quarantine, then one injection per flag. */
  beforeFiles: Rewrite[]
  /**
   * For a path the chain left alone that no file or static route served: a
   * hard flag's name where the hard segment goes is pushed off its place.
   */
  afterFiles: Rewrite[]
  /** One strip per flag, for a path that has no version under it. */
  fallback: Rewrite[]
}

/**
 * The rewrites for hard flags — see `HardFlagDefinition`.
 *
 * Three parts, and the first is the one that matters for safety. The chain
 * puts the empty segments straight after the locale, so whatever a public
 * path starts with lands exactly where a hard segment goes: a request for
 * `/beta/login` would otherwise become `/en/-/-/beta/login` and be served
 * the beta page with no cookie at all. So a path whose first segment names
 * a hard flag is quarantined first, by pushing an empty segment in front of
 * it, where it matches nothing. Only then does each flag whose cookie or
 * header matches inject its segment, straight after the last indicator
 * segment; visiting the flags in reverse order leaves the segments sorted.
 *
 * The strips go in `fallback`, which Next applies only once no route
 * matched, checking again after each: a beta user asking for a page with no
 * beta version gets the ordinary one. Not `afterFiles`, which runs before
 * dynamic routes are matched and would strip the segment from everything.
 * Flags are stripped last first, so with several hard flags a page that
 * exists only under a later one is not found for a user who also has an
 * earlier one.
 *
 * A strip has to allow for the earlier segments being there or not. In a
 * source that is `:h0(beta)?`; in a destination it is `:h0*`, because Next
 * reads a destination as a URL before compiling it and a `?` there starts
 * the query string.
 */
export const hardFlagRewrites = (
  config: NormalizedConfig,
  hardFlags: NormalizedHardFlag[],
  options: RewriteOptions = {}
): HardFlagRewrites => {
  if (hardFlags.length === 0) return { beforeFiles: [], afterFiles: [], fallback: [] }

  // A name that is also a path left alone — a file in `public/`, an
  // excluded route — could not be quarantined without breaking that path.
  // With a tenant, only what is left alone after it: nothing served without
  // one ever reaches a hard segment.
  const reserved = new Set([
    ...config.exclude,
    ...((config.tenant ? options.underTenant?.exclude : options.exclude) ?? []),
  ])
  for (const flag of hardFlags) {
    if (reserved.has(flag.key)) {
      throw new Error(
        `hardFlags key ${JSON.stringify(flag.key)} is also a path that is never rewritten ` +
          '(excluded, or in public/); a hard flag needs a name of its own.'
      )
    }
  }

  const base = segmentPath(config, options)
  const has = (flag: NormalizedHardFlag): Has[] => [
    { type: flag.source.type, key: flag.source.key, value: `(?:${flag.patterns.join('|')})` },
  ]
  const optional = (before: NormalizedHardFlag[]) => ({
    source: before.map((earlier, at) => `/:h${at}(${escapeRegExp(earlier.key)})?`).join(''),
    destination: before.map((_, at) => `/:h${at}*`).join(''),
  })

  const quarantine: Rewrite = {
    source: `${base.source}/:hard(${alternation(hardFlags.map((flag) => flag.key))})/:path*`,
    destination: `${base.destination}/${EMPTY_SEGMENT}/:hard/:path*`,
  }

  // With no segment at all, a hard segment goes at the front of every path
  // the locale step would have localized, and of the root, and comes off
  // the same way. `/:path*` alone would take `/_next` too, and `/:path*` as
  // a whole destination compiles to nothing for the root. The root comes
  // second, since its result would match the path step.
  if (base.source === '') {
    const guarded = `/:path((?!${excluded(config, options, 'outside')}).+)`
    const inject = [...hardFlags].reverse().flatMap((flag): Rewrite[] => [
      { source: guarded, has: has(flag), destination: `/${flag.key}/:path` },
      { source: '/', has: has(flag), destination: `/${flag.key}` },
    ])
    const fallback = hardFlags
      .flatMap((flag, index): Rewrite[] => {
        const before = optional(hardFlags.slice(0, index))
        const kept = before.destination === '' ? '/' : before.destination
        return [
          { source: `${before.source}/${flag.key}`, destination: kept },
          { source: `${before.source}/${flag.key}/:path+`, destination: `${before.destination}/:path+` },
        ]
      })
      .reverse()
    return { beforeFiles: [quarantine, ...inject], afterFiles: [], fallback }
  }

  // A path the chain left alone — a file in `public/`, a route beside the
  // tree; with a tenant, one with no host, or one beside `[locale]` such as
  // `/.well-known` — is never rewritten into the tree, but Next still
  // matches it against the tree's routes: `/health/en/-/-/beta/login` is
  // the beta login for a locale, or a tenant, called `health`. `read`
  // refuses that, but Next renders a page alongside the layout that refuses
  // it and sends what the page rendered. So in such a path the hard segment
  // gets an empty one pushed in front of it, where the quarantine pushes
  // one, which no gated route matches and which moves nothing before it.
  //
  // In `afterFiles`, so a file or a static route under the same path wins;
  // only a dynamic one there loses, which the plugin reports.
  const names = alternation(hardFlags.map((flag) => flag.key))
  const stray = (
    prefix: { source: string; destination: string },
    leftAlone: string,
    depth: number
  ): Rewrite => {
    const between = Array.from({ length: depth - 1 }, (_, at) => `/:s${at}`).join('')
    return {
      source: `${prefix.source}/:first((?=${leftAlone})[^/]+)${between}/:hard(${names})/:path*`,
      destination: `${prefix.destination}/:first${between}/${EMPTY_SEGMENT}/:hard/:path*`,
    }
  }
  const afterFiles = [
    stray(
      { source: '', destination: '' },
      [
        excluded(config, options, 'outside', 'stray'),
        ...(config.tenant ? [`${escapeRegExp(EMPTY_SEGMENT)}(?:/|$)`] : []),
      ].join('|'),
      config.segments.length
    ),
    ...(config.tenant && config.segments.length > 1
      ? [stray(tenantPath(config), excluded(config, options, 'inside', 'stray'), config.segments.length - 1)]
      : []),
  ]

  const inject = [...hardFlags].reverse().map(
    (flag): Rewrite => ({
      source: `${base.source}/:path*`,
      has: has(flag),
      destination: `${base.destination}/${flag.key}/:path*`,
    })
  )

  const fallback = hardFlags
    .map((flag, index): Rewrite => {
      const before = optional(hardFlags.slice(0, index))
      return {
        source: `${base.source}${before.source}/${flag.key}/:path*`,
        destination: `${base.destination}${before.destination}/:path*`,
      }
    })
    .reverse()

  return { beforeFiles: [quarantine, ...inject], afterFiles, fallback }
}

export interface TranslatedPageRewrites {
  /**
   * In `beforeFiles`, before the hard flags': a public path whose segment
   * after the locale names a translation folder gets an empty segment in
   * front of it, where it matches nothing, so `/de/fr/overview` cannot serve
   * the French page in German.
   */
  quarantine: Rewrite[]
  /**
   * In `beforeFiles`, after the hard flags' own: for a locale that has
   * translated pages, its folder goes in after the last indicator segment
   * and any hard segments, `/fr/-/-/beta/fr/login`.
   */
  inject: Rewrite[]
  /**
   * The `fallback` rewrites, given the hard flags' strips (last flag first):
   * the folder comes off, then for each flag its segment comes off and the
   * folder goes back, the folder comes off again, and the flag's own strip
   * serves the other locales. A French beta user asking for `/login` is so
   * served the first of beta in French, beta, French, and the shared page.
   */
  fallback: (hardFallback: Rewrite[]) => Rewrite[]
}

/**
 * The rewrites for `pagesTranslated` — see `IndicatorsConfig.pagesTranslated`.
 *
 * A translated page sits in a folder named after its locale, below the
 * locale segment: its internal path names the locale twice,
 * `/fr/-/-/fr/overview`. Every request in a listed locale gets the folder,
 * and the folder comes off in `fallback`, which Next applies only once no
 * route matched: a page without a translation takes that second pass, a
 * page with one does not, and the locales not listed, the default among
 * them, never get the folder at all. The folder has to name the locale it is
 * in, so each listed locale has its own strip.
 */
export const translatedPageRewrites = (
  config: NormalizedConfig,
  hardFlags: NormalizedHardFlag[] = [],
  options: RewriteOptions = {}
): TranslatedPageRewrites => {
  const translated = config.pagesTranslated
  if (translated.length === 0) return { quarantine: [], inject: [], fallback: (hard) => hard }

  // The hard segments, each there or not: `:h0(beta)?` in a source, `:h0*`
  // in a destination, as `hardFlagRewrites` has them.
  const optional = (flags: NormalizedHardFlag[]) => ({
    source: flags.map((flag, at) => `/:h${at}(${escapeRegExp(flag.key)})?`).join(''),
    destination: flags.map((_, at) => `/:h${at}*`).join(''),
  })
  const hard = optional(hardFlags)

  const base = segmentPath(config, options)
  const quarantine: Rewrite = {
    source: `${base.source}/:translated(${alternation(translated)})/:path*`,
    destination: `${base.destination}/${EMPTY_SEGMENT}/:translated/:path*`,
  }

  const into = segmentPath(config, options, {}, true, translated)
  const inject: Rewrite = {
    source: `${into.source}${hard.source}/:path*`,
    destination: `${into.destination}${hard.destination}/:locale/:path*`,
  }

  const bases = translated.map((locale) => ({ locale, base: segmentPath(config, options, {}, true, [locale]) }))
  const stripFolder: Rewrite[] = bases.map(({ locale, base: one }) => ({
    source: `${one.source}${hard.source}/${locale}/:path*`,
    destination: `${one.destination}${hard.destination}/:path*`,
  }))

  const fallback = (hardFallback: Rewrite[]): Rewrite[] => [
    ...stripFolder,
    // `hardFallback` strips the last flag first; so does this.
    ...[...hardFlags].reverse().flatMap((flag, at): Rewrite[] => {
      const before = optional(hardFlags.slice(0, hardFlags.indexOf(flag)))
      const restore = bases.map(({ locale, base: one }) => ({
        source: `${one.source}${before.source}/${flag.key}/:path*`,
        destination: `${one.destination}${before.destination}/${locale}/:path*`,
      }))
      return [...restore, ...stripFolder, hardFallback[at]]
    }),
  ]

  return { quarantine: [quarantine], inject: [inject], fallback }
}

/**
 * Canonical URLs for the default locale.
 *
 * With `as-needed`, `/en/login` is the same page as `/login`, so it redirects
 * there for good. With `always`, an unprefixed path redirects to the default
 * locale — temporarily, since which locale it lands on is a matter of
 * detection, which is the site root's job and not something to cache. The
 * root itself is left to the proxy either way; without one, the rewrites
 * serve the default locale there.
 *
 * Redirects see the public path, which with a tenant has one shape on a
 * tenant's own domain and another on a preview host, where the tenant comes
 * first: each shape gets its own, conditioned on the host.
 */
export const indicatorsRedirects = (
  config: NormalizedConfig,
  options: RewriteOptions = {}
): Redirect[] => {
  const { defaultLocale } = config
  if (defaultLocale === undefined) return []

  const preview = previewHost(config)
  const shapes: Array<{
    tenant: { source: string; destination: string }
    where: Where
    condition: Pick<Redirect, 'has' | 'missing'>
  }> = [
    {
      tenant: { source: '', destination: '' },
      where: config.tenant ? 'public' : 'outside',
      condition: config.tenant && preview.length > 0 ? { missing: preview } : {},
    },
    ...(config.tenant && preview.length > 0
      ? [{ tenant: publicTenant(config, options), where: 'inside' as const, condition: { has: preview } }]
      : []),
  ]

  // A translated page's folder named in the public path: `/fr/fr/overview`
  // is `/fr/overview`, whatever `localePrefix` says.
  const translated = shapes.flatMap(({ tenant, condition }): Redirect[] =>
    config.pagesTranslated.flatMap((locale): Redirect[] => [
      {
        source: `${tenant.source}/${locale}/${locale}`,
        ...condition,
        destination: `${tenant.destination}/${locale}`,
        permanent: true,
      },
      {
        source: `${tenant.source}/${locale}/${locale}/:path*`,
        ...condition,
        destination: `${tenant.destination}/${locale}/:path*`,
        permanent: true,
      },
    ])
  )

  // The locale the user chose, followed on every page they arrive at from
  // outside the site: a shared link, a bookmark, an address typed in. A page
  // load the site's own pages started goes where its link points, as the
  // router's requests do: a link into another locale may be followed before
  // it can write the cookie, from a new tab, before hydration or without
  // scripts, and redirecting it back would leave the reader no way out.
  const cookie = config.followLocaleCookie ? config.localeCookie : undefined
  const asNeeded = config.localePrefix === 'as-needed'
  const followed = cookie
    ? shapes.flatMap(({ tenant, where, condition }) =>
        config.locales.flatMap((locale): Redirect[] => {
          const when = {
            has: [
              ...(condition.has ?? []),
              { type: 'cookie' as const, key: cookie, value: escapeRegExp(locale) },
              { type: 'header' as const, key: 'sec-fetch-dest', value: '(?:document|iframe)' },
            ],
            missing: [
              ...(condition.missing ?? []),
              { type: 'header' as const, key: 'sec-fetch-site', value: 'same-origin' },
            ],
          }
          // Its pages' prefix: none for the default, as needed.
          const prefix = locale === defaultLocale && asNeeded ? '' : `/${locale}`
          const others = config.locales.filter(
            (other) => other !== locale && !(other === defaultLocale && asNeeded)
          )
          const redirects: Redirect[] = []
          if (others.length > 0) {
            redirects.push(
              {
                source: `${tenant.source}/:other(${alternation(others)})`,
                ...when,
                destination: `${tenant.destination}${prefix}` || '/',
                permanent: false,
              },
              {
                source: `${tenant.source}/:other(${alternation(others)})/:path*`,
                ...when,
                destination: `${tenant.destination}${prefix}/:path*`,
                permanent: false,
              }
            )
          }
          // The default locale's pages have no prefix: any other path.
          if (prefix !== '' && asNeeded) {
            redirects.push(
              {
                source: tenant.source || '/',
                ...when,
                destination: `${tenant.destination}${prefix}`,
                permanent: false,
              },
              {
                source: `${tenant.source}/:path((?!${excluded(config, options, where)}).+)`,
                ...when,
                destination: `${tenant.destination}${prefix}/:path`,
                permanent: false,
              }
            )
          }
          return redirects
        })
      )
    : []

  return [...translated, ...followed, ...shapes.flatMap(({ tenant, where, condition }): Redirect[] => {
    if (config.localePrefix === 'always') {
      return [
        {
          source: `${tenant.source}/:path((?!${excluded(config, options, where)}).+)`,
          ...condition,
          destination: `${tenant.destination}/${defaultLocale}/:path`,
          permanent: false,
        },
      ]
    }
    return [
      {
        source: `${tenant.source}/${defaultLocale}`,
        ...condition,
        destination: tenant.destination || '/',
        permanent: true,
      },
      {
        source: `${tenant.source}/${defaultLocale}/:path*`,
        ...condition,
        destination: `${tenant.destination}/:path*`,
        permanent: true,
      },
    ]
  })]
}
