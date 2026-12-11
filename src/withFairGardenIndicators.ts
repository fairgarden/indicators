import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { NextConfig } from 'next'
import {
  DEFAULT_STYLESHEET,
  normalizeHardFlags,
  stylesheetFile,
  type HardFlags,
  type IndicatorsConfig,
  type NormalizedConfig,
  type NormalizedHardFlag,
} from './config.ts'
import type { Indicators } from './indicators.ts'
import {
  clientHintHeaders,
  hardFlagRewrites,
  indicatorsRedirects,
  indicatorsRewrites,
  translatedPageRewrites,
  stylesheetHeaders,
  stylesheetPreloadHeaders,
  type Exclusions,
  type Rewrite,
  type RewriteOptions,
} from './routes.ts'

export interface PluginOptions {
  /**
   * The app directory. Defaults to the directory of the `next.config` that
   * called this — not the working directory, since a monolith loads an app's
   * config from its own directory.
   */
  root?: string
  /**
   * Whether to look at `public/` and the top of the route tree for paths to
   * leave alone. Defaults to true. Turn it off to name every excluded path in
   * the config instead.
   */
  detectExclusions?: boolean
  /**
   * Flags that become a route segment after `[flags]` when a cookie or
   * header matches, gating a whole route tree:
   *
   * ```ts
   * withFairGardenIndicators(nextConfig, indicators, {
   *   hardFlags: { beta: { values: [process.env.BETA_COOKIE ?? ''] } },
   * })
   * ```
   *
   * `app/[locale]/[prefs]/[flags]/beta/login/page.tsx` is then served for
   * `/login` when the `beta` cookie holds that value, and `/login` is
   * served for everyone else — as it is for a beta user on a page with no
   * beta version. A public path starting with `/beta` is never served.
   * Here rather than in the config so the value stays out of the browser.
   */
  hardFlags?: HardFlags
  /**
   * Whether every page names the app's global stylesheets in a `Link`
   * preload header, which a CDN can send ahead of the page as 103 Early
   * Hints. Defaults to true; nothing is added without one. A stylesheet
   * declared `global: false` is never preloaded, and nor is one that reads
   * a client hint the browser sends only when asked: on a first visit the
   * 103 arrives before the `Accept-CH` that asks, and would preload the
   * default.
   *
   * A page is any path outside `exclude` — `_next`, `api` and the rest,
   * and what `detectExclusions` finds — whose last segment has no
   * extension. Of the `headers` entries that match, Next keeps the last
   * value for each header, so a `Link` the app's own `headers` set on a
   * page replaces this one; list the stylesheets in it too, or turn this
   * off. The preload headers React adds while rendering are appended, and
   * are unaffected.
   */
  preloadStylesheets?: boolean
  /**
   * Whether pages ask the browser, with `Accept-CH`, for the client hints
   * the indicators and hard flags read — `Device-Memory`, `Sec-CH-UA-Arch`
   * and the like, which a browser sends only when asked. Defaults to true;
   * nothing is added when none is read.
   *
   * A stylesheet gets the hint from the first page on, but the path needs
   * it on the page's own request, which the first visit cannot carry.
   * `'critical'` also names the hints the path reads in `Critical-CH`, so
   * the browser retries that first request with them: one more round trip,
   * once per visitor.
   *
   * On the same pages as `preloadStylesheets`, and ahead of the app's own
   * headers, so an `Accept-CH` the app sets on a page replaces this one.
   */
  clientHints?: boolean | 'critical'
}

type Phases = { beforeFiles: Rewrite[]; afterFiles: Rewrite[]; fallback: Rewrite[] }
type Rewrites = Awaited<ReturnType<NonNullable<NextConfig['rewrites']>>>
type Redirects = Awaited<ReturnType<NonNullable<NextConfig['redirects']>>>
type Headers = Awaited<ReturnType<NonNullable<NextConfig['headers']>>>

const REPORTED_ENV = '__FG_INDICATORS_STYLESHEETS_REPORTED'

/**
 * Say so when the files a stylesheet indicator is rewritten to are not in
 * `public/`. A missing one is a 404 for the stylesheet and a theme that
 * quietly never applies, which is worth a line at build time. Next reads the
 * config in the main process and again in a build worker, which inherits
 * the environment, so the marker keeps it to one report.
 */
const reportMissingStylesheets = (root: string, config: NormalizedConfig): void => {
  const missing: string[] = []
  for (const sheet of config.stylesheets) {
    const names = [...sheet.values.map((value) => value.name), DEFAULT_STYLESHEET]
    for (const name of names) {
      const file = path.join(root, 'public', stylesheetFile(sheet, name))
      if (!existsSync(file)) missing.push(path.relative(root, file))
    }
  }
  if (missing.length === 0) return
  const seen = (process.env[REPORTED_ENV] ?? '').split(path.delimiter)
  if (seen.includes(root)) return
  process.env[REPORTED_ENV] = [...seen.filter(Boolean), root].join(path.delimiter)
  process.stderr.write(
    `These stylesheets are rewritten to files that are not in public/:\n${missing
      .map((file) => `  - ${file}`)
      .join('\n')}\n`
  )
}

/** Metadata files Next names in a tag on the page, numbered or not: `icon1.png`. */
const IMAGE_METADATA = /^(?:icon|apple-icon|opengraph-image|twitter-image)\d*$/

/**
 * Write a report to stderr once per app. Next reads the config in the main
 * process and again in a build worker, which inherits the environment, so a
 * marker there keeps it to one.
 */
const reportOnce = (marker: string, root: string, text: string): void => {
  const seen = (process.env[marker] ?? '').split(path.delimiter)
  if (seen.includes(root)) return
  process.env[marker] = [...seen.filter(Boolean), root].join(path.delimiter)
  process.stderr.write(text)
}

const appDirOf = (root: string): string | undefined =>
  [path.join(root, 'app'), path.join(root, 'src', 'app')].find(
    (candidate) => entriesOf(candidate).length > 0
  )

/** A route group or a parallel slot, which adds nothing to the path. */
const transparent = (name: string): boolean => name.startsWith('(') || name.startsWith('@')

/**
 * Say so when an image metadata file sits inside the tree where its URL is
 * not a public one. Next writes the URL into the page from the route's
 * params, which is the internal path — `/host~acme.org/opengraph-image.png`,
 * or `/en/opengraph-image.png` with segments after the locale, where the
 * rewrites put `/en/-/-/` — and no public URL reaches that, so the tag
 * points nowhere. Only a tree that is the locale alone gives such a file a
 * public URL. The tree is followed by the config's segments, in order.
 */
const reportSegmentMetadata = (root: string, config: NormalizedConfig): void => {
  const appDir = appDirOf(root)
  const { segments } = config
  if (!appDir || segments.length === 0) return
  if (segments.length === 1 && segments[0] === 'locale') return
  const found: string[] = []
  const walk = (dir: string, next: number): void => {
    for (const entry of entriesOf(dir)) {
      if (entry.name.startsWith('_') || entry.name === 'node_modules') continue
      const full = path.join(dir, entry.name)
      if (entry.directory) {
        if (transparent(entry.name)) walk(full, next)
        else if (next < segments.length && entry.name === `[${segments[next]}]`) walk(full, next + 1)
        // Beside the tree a file is served at its own path.
        else if (next > 0) walk(full, next)
      } else if (next > 0 && IMAGE_METADATA.test(stem(entry.name))) {
        found.push(path.relative(root, full))
      }
    }
  }
  walk(appDir, 0)
  if (found.length === 0) return
  reportOnce(
    '__FG_INDICATORS_METADATA_REPORTED',
    root,
    `These metadata images sit inside the tree, so the URL Next writes into the page is not served:\n${found
      .sort()
      .map((file) => `  - ${file}`)
      .join('\n')}\n` +
      'Put one every page shares at the top of app/. For one per tenant, serve it from a route ' +
      'handler beside the segments and name it in generateMetadata; see Tenants in the docs.\n'
  )
}

/** The path segments of every route file under a directory, groups and slots left out. */
const routeFiles = (
  dir: string,
  isRoute: (name: string) => boolean,
  prefix: string[] = []
): Array<{ file: string; segments: string[] }> =>
  entriesOf(dir).flatMap((entry) => {
    if (entry.name.startsWith('_') || entry.name === 'node_modules') return []
    const full = path.join(dir, entry.name)
    if (entry.directory) {
      return routeFiles(full, isRoute, transparent(entry.name) ? prefix : [...prefix, entry.name])
    }
    if (!isRoute(entry.name)) return []
    const name = stem(entry.name)
    // In `pages/` the file is a segment of its own, unless it is `index`.
    const own = name === 'page' || name === 'route' || name === 'index' ? [] : [name]
    return [{ file: full, segments: [...prefix, ...own] }]
  })

const SOURCE = /\.(?:[cm]?[jt]sx?|mdx)$/

/**
 * Say so when a folder named after a locale sits where translated pages go,
 * straight below the tree's segments, and `pagesTranslated` does not list
 * that locale: it is then an ordinary route, served in every locale under a
 * path that names the locale, `/de/fr/overview`.
 */
const reportTranslationFolders = (root: string, config: NormalizedConfig): void => {
  const appDir = appDirOf(root)
  if (!appDir || !config.segments.includes('locale')) return
  const tree = config.segments.map((segment) => `[${segment}]`)
  const found = new Map<string, string>()
  for (const { file, segments } of routeFiles(appDir, (name) => /^(?:page|route)\./.test(name) && SOURCE.test(name))) {
    if (segments.length <= tree.length || tree.some((segment, at) => segments[at] !== segment)) continue
    const folder = segments[tree.length]
    if (!config.locales.includes(folder) || config.pagesTranslated.includes(folder) || found.has(folder)) continue
    found.set(folder, path.relative(root, path.dirname(file)))
  }
  if (found.size === 0) return
  reportOnce(
    '__FG_INDICATORS_TRANSLATIONS_REPORTED',
    root,
    `These folders are named after a locale, where translated pages go, but pagesTranslated does not list it, ` +
      `so they are ordinary routes in every locale:\n${[...found]
        .map(([locale, dir]) => `  - ${locale}: ${dir}`)
        .join('\n')}\n` +
      'List the locale in pagesTranslated, or rename the folder. The default locale is never listed: its pages are the shared ones.\n'
  )
}

/**
 * Say so when a route beside the tree loses a path to the hard flags. In a
 * path the chain left alone, a hard flag's name where the hard segment goes
 * is pushed off its place, before dynamic routes are matched. A file or a
 * static route there is served first, but a dynamic route under such a
 * path — every API route of an app with a tenant, `app/api/[tenant]/…` —
 * cannot answer one with that name in that place.
 */
const reportStrayRoutes = (
  root: string,
  config: NormalizedConfig,
  hardFlags: NormalizedHardFlag[]
): void => {
  if (hardFlags.length === 0 || config.segments.length === 0) return
  const names = new Set(hardFlags.map((flag) => flag.key))
  const at = config.segments.length
  const dynamic = (segment: string) => segment.startsWith('[')
  const catchAll = (segment: string) => segment.startsWith('[...') || segment.startsWith('[[...')
  const first = `[${config.segments[0]}]`
  const second = config.segments[1] === undefined ? undefined : `[${config.segments[1]}]`
  const appDir = appDirOf(root)
  const routes = [
    ...(appDir ? routeFiles(appDir, (name) => /^(?:page|route)\./.test(name)) : []),
    ...routeFiles(path.join(root, 'pages'), (name) => SOURCE.test(name)),
    ...routeFiles(path.join(root, 'src', 'pages'), (name) => SOURCE.test(name)),
  ]
  const losing = routes.filter(({ segments }) => {
    // The tree itself, which the chain writes into.
    if (
      segments[0] === first &&
      (config.tenant === undefined || second === undefined || segments[1] === second)
    ) {
      return false
    }
    if (!segments.some(dynamic)) return false
    const reach = segments.findIndex(catchAll)
    if (reach !== -1 && reach <= at) return true
    const there = segments[at]
    return there !== undefined && (dynamic(there) || names.has(there))
  })
  if (losing.length === 0) return
  reportOnce(
    '__FG_INDICATORS_STRAY_REPORTED',
    root,
    `These routes sit beside the tree, and cannot answer a path whose segment ${at + 1} names a hard flag (${[
      ...names,
    ].join(', ')}), which is pushed off that place first:\n${losing
      .map(({ file }) => `  - ${path.relative(root, file)}`)
      .sort()
      .join('\n')}\n`
  )
}

/**
 * A module of `next`: the app's, which is the one that runs it, or else
 * the one this package resolves.
 */
const fromNext = <T>(root: string, id: string): T => {
  try {
    return createRequire(path.join(root, 'package.json'))(id) as T
  } catch {
    return createRequire(import.meta.url)(id) as T
  }
}

type Node = { type: string; [key: string]: unknown }

/** The value of a string literal, or of a template literal without expressions. */
const literal = (node: unknown): string | undefined => {
  const value = node as Node | undefined
  if (value?.type === 'StringLiteral') return value.value as string
  if (value?.type === 'TemplateLiteral' && (value.expressions as unknown[]).length === 0) {
    return ((value.quasis as Array<{ value: { cooked: string } }>)[0])?.value.cooked
  }
  return undefined
}

/** The property of an object expression with this key. */
const property = (node: unknown, key: string): Node | undefined => {
  const object = node as Node | undefined
  if (object?.type !== 'ObjectExpression') return undefined
  return (object.properties as Node[]).find((entry) => {
    if (entry.type !== 'ObjectProperty') return false
    const name = entry.key as Node
    return (name.type === 'Identifier' ? name.name : literal(name)) === key
  })?.value as Node | undefined
}

/**
 * Whether a proxy file is the locale proxy and its matcher keeps it off
 * preview hosts: an entry whose `missing` names the host by exactly
 * `pattern`. Undefined when the file cannot be read that plainly.
 */
const proxyKeepsOffPreviews = (
  root: string,
  source: string,
  pattern: string
): { localeProxy: boolean; keptOff: boolean } | undefined => {
  let body: Node[]
  try {
    const { parse } = fromNext<{
      parse: (code: string, options: object) => { program: { body: Node[] } }
    }>(root, 'next/dist/compiled/babel/parser')
    body = parse(source, { sourceType: 'module', plugins: ['typescript', 'jsx'] }).program.body
  } catch {
    return undefined
  }
  const localeProxy = body.some(
    (node) =>
      node.type === 'ImportDeclaration' &&
      (node.source as Node).value === '@fairgarden/indicators/proxy'
  )
  const config = body
    .filter((node) => node.type === 'ExportNamedDeclaration')
    .flatMap((node) => {
      const declaration = node.declaration as Node | null
      return declaration?.type === 'VariableDeclaration' ? (declaration.declarations as Node[]) : []
    })
    .find((declarator) => (declarator.id as Node).name === 'config')?.init
  const matcher = property(config, 'matcher')
  const entries = matcher?.type === 'ArrayExpression' ? (matcher.elements as Node[]) : matcher ? [matcher] : []
  const keptOff = entries.some((entry) => {
    const missing = property(entry, 'missing')
    return (
      missing?.type === 'ArrayExpression' &&
      (missing.elements as Node[]).some(
        (condition) =>
          literal(property(condition, 'type')) === 'host' &&
          literal(property(condition, 'value')) === pattern
      )
    )
  })
  return { localeProxy, keptOff }
}

/**
 * Say so when the locale proxy would act on a preview's root. There `/`
 * names no tenant, and a visitor sent to `/fr` lands on a tenant called
 * `fr`. Its matcher keeps it off preview hosts with a `missing` condition
 * holding `previewPattern` as it is, written out, since Next reads a
 * matcher from the source; this checks the parsed matcher has it.
 */
const reportProxyMatcher = (root: string, config: NormalizedConfig): void => {
  const pattern = config.tenant?.previewPattern
  if (!pattern || config.tenant?.single !== undefined) return
  const file = ['', 'src']
    .flatMap((dir) =>
      ['proxy', 'middleware'].flatMap((name) =>
        ['.ts', '.tsx', '.js', '.jsx', '.mjs'].map((ext) => path.join(root, dir, `${name}${ext}`))
      )
    )
    .find((candidate) => existsSync(candidate))
  if (!file) return
  const source = readFileSync(file, 'utf8')
  const read = proxyKeepsOffPreviews(root, source, pattern) ?? {
    // Without a parser, the text will do.
    localeProxy: source.includes('@fairgarden/indicators/proxy'),
    keptOff: source.includes(pattern.replaceAll('\\', '\\\\')) || source.includes(pattern),
  }
  if (!read.localeProxy || read.keptOff) return
  reportOnce(
    '__FG_INDICATORS_PROXY_REPORTED',
    root,
    `${path.relative(root, file)} negotiates the locale at the root of preview hosts too, where it names no tenant. ` +
      `Give its matcher { source: '/', missing: [{ type: 'host', value: ${JSON.stringify(pattern)} }] }.\n`
  )
}

/** Whether a rewrite sends the request out of Next, to another origin. */
const external = (rewrite: Rewrite): boolean => /^https?:\/\//i.test(rewrite.destination)

/**
 * Paths with a hard flag's name pushed off its place, one for each way a
 * path the chain left alone can start, to test the app's rewrites against.
 */
const pushedPaths = (
  config: NormalizedConfig,
  options: RewriteOptions,
  hardFlags: NormalizedHardFlag[]
): string[] => {
  const locales = new Set(config.locales)
  const depth = config.segments.length
  const sheets = config.stylesheets
    .filter((sheet) => sheet.href.indexOf('/', 1) !== -1)
    .map((sheet) => sheet.href.split('/')[1] ?? '')
  const outside = [
    ...(options.exclude ?? []),
    ...(options.excludeStems ?? []),
    ...sheets,
    ...(config.tenant ? [...config.tenant.exclude, 'api', '-'] : config.exclude),
  ]
  const inside = config.tenant
    ? [...config.exclude, ...(options.underTenant?.exclude ?? []), ...(options.underTenant?.excludeStems ?? [])]
    : []
  const fill = (count: number) => '/x'.repeat(Math.max(count, 0))
  return hardFlags.flatMap((flag) => [
    ...outside
      .filter((name) => name && !locales.has(name))
      .map((name) => `/${name}${fill(depth - 1)}/-/${flag.key}/x`),
    ...(depth > 1
      ? inside
          .filter((name) => name && !locales.has(name))
          .map((name) => `/host~example.com/${name}${fill(depth - 2)}/-/${flag.key}/x`)
      : []),
  ])
}

/**
 * Say so when a rewrite of the app's own can receive a path whose hard
 * flag's name was pushed off its place: an internal one in `afterFiles`,
 * an external one after it, or one in `fallback`. Next hands each the path
 * as the push left it, so `/api/v1/features/beta` would be proxied as
 * `/v1/features/-/beta`. Tested with Next's own matcher.
 */
const reportPushedRewrites = (
  root: string,
  config: NormalizedConfig,
  options: RewriteOptions,
  hardFlags: NormalizedHardFlag[],
  rewrites: Rewrite[]
): void => {
  if (hardFlags.length === 0 || rewrites.length === 0) return
  let getPathMatch: (source: string, options: object) => (pathname: string) => unknown
  try {
    ;({ getPathMatch } = fromNext<{ getPathMatch: typeof getPathMatch }>(
      root,
      'next/dist/shared/lib/router/utils/path-match'
    ))
  } catch {
    return
  }
  const paths = pushedPaths(config, options, hardFlags)
  const reached = rewrites.filter((rewrite) => {
    try {
      const match = getPathMatch(rewrite.source, { strict: true, removeUnnamedParams: true })
      return paths.some((pathname) => match(pathname) !== false)
    } catch {
      return false
    }
  })
  if (reached.length === 0) return
  reportOnce(
    '__FG_INDICATORS_PUSHED_REPORTED',
    root,
    `These rewrites of the app's own can receive a path with an empty segment pushed in front of a hard flag's name (${hardFlags
      .map((flag) => flag.key)
      .join(', ')}) in segment ${config.segments.length + 1}:\n${reached
      .map((rewrite) => `  - ${rewrite.source} -> ${rewrite.destination}`)
      .join('\n')}\n` +
      'An external rewrite in afterFiles that comes before the first internal one sees the path as it was.\n'
  )
}

const toPhases = (rewrites: Rewrites | undefined): Phases => {
  if (!rewrites) return { beforeFiles: [], afterFiles: [], fallback: [] }
  // A bare array is `afterFiles`, which is what Next does with one.
  if (Array.isArray(rewrites)) {
    return { beforeFiles: [], afterFiles: rewrites as Rewrite[], fallback: [] }
  }
  return {
    beforeFiles: (rewrites.beforeFiles ?? []) as Rewrite[],
    afterFiles: (rewrites.afterFiles ?? []) as Rewrite[],
    fallback: (rewrites.fallback ?? []) as Rewrite[],
  }
}

/**
 * Files at the top of `app/` that Next turns into a route of the same name
 * with some extension: `sitemap.ts` is served as `/sitemap.xml`. Matched by
 * stem so the extension does not matter.
 */
const METADATA_STEMS = [
  'favicon',
  'icon',
  'apple-icon',
  'opengraph-image',
  'twitter-image',
  'robots',
  'sitemap',
  'manifest',
]

/** Names at the top of `app/` that are conventions rather than routes. */
const CONVENTION_FILES = new Set([
  'layout',
  'page',
  'template',
  'loading',
  'error',
  'global-error',
  'not-found',
  'global-not-found',
  'default',
  'route',
  'forbidden',
  'unauthorized',
])

const stem = (name: string): string => name.replace(/\.[^.]+$/, '')

const entriesOf = (dir: string): Array<{ name: string; directory: boolean }> => {
  try {
    return readdirSync(dir, { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      directory: entry.isDirectory(),
    }))
  } catch {
    return []
  }
}

/** The routes and metadata files at the top of a route directory, outside its segments. */
const routesIn = (dir: string, underSegment: boolean): Required<Exclusions> => {
  const exclude: string[] = []
  const excludeStems: string[] = []
  for (const entry of entriesOf(dir)) {
    if (entry.name.startsWith('[') || entry.name.startsWith('(') || entry.name.startsWith('@')) {
      continue
    }
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue

    if (entry.directory) {
      if (underSegment) exclude.push(entry.name)
      continue
    }

    const base = stem(entry.name)
    if (CONVENTION_FILES.has(base)) continue
    // A numbered image is served at its own name: `icon1.png`.
    if (METADATA_STEMS.includes(base) || IMAGE_METADATA.test(base)) excludeStems.push(base)
  }
  return { exclude, excludeStems }
}

/**
 * Paths a look at the app says must never be rewritten.
 *
 * Everything in `public/` is served at its own name, and so is a metadata
 * file at the top of `app/`. When the routes live under a segment, so is
 * every directory at the top of `app/` that is not one: an `api/`
 * directory, a health check. Without a segment those directories are the
 * routes themselves, so they are left in. A route group or a parallel slot
 * could hold anything, so those are left to the config's `exclude`.
 *
 * With a tenant, all of that is served without one, and the same look at
 * `app/[tenant]/` finds what is served under the tenant but without a
 * locale, in `underTenant`.
 */
export const detectExclusions = (
  root: string,
  /** Whether the routes sit under a segment. */
  underSegment = true,
  /** Whether the first segment is the tenant, and the routes under it sit under another. */
  tenant?: { underSegment: boolean }
): Required<Exclusions> & Pick<RewriteOptions, 'underTenant'> => {
  const exclude: string[] = []

  for (const entry of entriesOf(path.join(root, 'public'))) {
    exclude.push(entry.name)
  }

  const appDir = [path.join(root, 'app'), path.join(root, 'src', 'app')].find(
    (candidate) => entriesOf(candidate).length > 0
  )
  const top = routesIn(appDir ?? '', underSegment)
  exclude.push(...top.exclude)
  const found = { exclude: [...new Set(exclude)], excludeStems: [...new Set(top.excludeStems)] }
  if (!tenant) return found

  const inner = routesIn(appDir ? path.join(appDir, '[tenant]') : '', tenant.underSegment)
  return {
    ...found,
    underTenant: {
      exclude: [...new Set(inner.exclude)],
      excludeStems: [...new Set(inner.excludeStems)],
    },
  }
}

/**
 * The directory of the config that called this, found the way
 * `@fairgarden/monolith` finds it: a monolith loads each app's config from
 * the monolith's own directory, so the working directory would be wrong.
 */
const callerDirectory = (): string | undefined => {
  const original = Error.prepareStackTrace
  try {
    Error.prepareStackTrace = (_, stack) => stack
    const stack = new Error().stack as unknown as NodeJS.CallSite[]
    for (const frame of stack ?? []) {
      const file = frame.getFileName?.()
      if (!file || file.includes('node_modules') || !file.includes('next.config')) continue
      return path.dirname(file.replace(/^file:\/\//, ''))
    }
  } catch {
    return undefined
  } finally {
    Error.prepareStackTrace = original
  }
  return undefined
}

const call = async <T>(value: (() => T | Promise<T>) | undefined): Promise<T | undefined> =>
  value ? await value() : undefined

/**
 * Add the rewrites and redirects that put the tenant, locale, preferences and
 * flags into the path, the headers that serve the stylesheet indicators, and
 * the one that asks for the client hints they read.
 *
 * ```ts
 * // next.config.ts
 * import { withFairGardenIndicators } from '@fairgarden/indicators/withFairGardenIndicators'
 * import { indicators } from './lib/indicators.ts'
 *
 * export default withFairGardenIndicators(nextConfig, indicators)
 * ```
 *
 * The app's own rewrites run first, so a path they produce is localized
 * like any other; its redirects also come first. Nothing else in the config
 * is touched, and nothing is put in `env`, so the result merges into a
 * monolith like any app's config.
 *
 * An entry point of its own because it reads the file system, which the
 * package's main entry — imported by client modules too — must not.
 */
export const withFairGardenIndicators = <C extends IndicatorsConfig>(
  nextConfig: NextConfig = {},
  indicators: Indicators<C>,
  options: PluginOptions = {}
): NextConfig => {
  const root = options.root ?? callerDirectory() ?? process.cwd()
  const { segments, tenant } = indicators.config
  const detected: RewriteOptions =
    options.detectExclusions === false
      ? {}
      : detectExclusions(
          root,
          segments.length > 0,
          tenant ? { underSegment: segments.length > 1 } : undefined
        )
  const hardFlags = normalizeHardFlags(options.hardFlags, indicators.config)
  const hard = hardFlagRewrites(indicators.config, hardFlags, detected)
  const translated = translatedPageRewrites(indicators.config, hardFlags, detected)
  if (options.detectExclusions !== false) {
    reportTranslationFolders(root, indicators.config)
    reportMissingStylesheets(root, indicators.config)
    reportSegmentMetadata(root, indicators.config)
    reportStrayRoutes(root, indicators.config, hardFlags)
    reportProxyMatcher(root, indicators.config)
  }
  const clientHints = options.clientHints ?? true

  // Next's router predicts a page's route tree from the URLs it has seen,
  // segment for segment. A tree that is the locale alone, with the default
  // locale out of its URLs, teaches it a wrong rule: `/fr` is the home page
  // with `[locale]` = `fr`, so `/guides` would be the home page with
  // `[locale]` = `guides`, and the prefetch for that 404s. With more
  // segments, or every locale in the URL, no URL teaches a wrong rule.
  const unpredictable =
    segments.length === 1 && segments[0] === 'locale' && indicators.config.localePrefix === 'as-needed'

  return {
    ...nextConfig,
    ...(unpredictable
      ? {
          experimental: {
            ...nextConfig.experimental,
            optimisticRouting: nextConfig.experimental?.optimisticRouting ?? false,
          },
        }
      : {}),
    headers: async () =>
      [
        // Ahead of the app's own, so a `Link` or `Accept-CH` it sets on a
        // page wins.
        ...(options.preloadStylesheets === false
          ? []
          : stylesheetPreloadHeaders(indicators.config, detected)),
        ...(clientHints === false
          ? []
          : clientHintHeaders(indicators.config, hardFlags, {
              ...detected,
              critical: clientHints === 'critical',
            })),
        ...((await call(nextConfig.headers)) ?? []),
        ...stylesheetHeaders(indicators.config),
      ] as Headers,
    rewrites: async () => {
      const own = toPhases(await call(nextConfig.rewrites))
      // The push goes ahead of the app's first internal rewrite, which could
      // otherwise carry a stray path into a gated route. An external one
      // before that sends the request away from Next, where nothing gated
      // renders, so it may see the path as it was.
      const firstInternal = own.afterFiles.findIndex((rewrite) => !external(rewrite))
      const split = firstInternal === -1 ? own.afterFiles.length : firstInternal
      const after = own.afterFiles.slice(split)
      if (hard.afterFiles.length > 0) {
        reportPushedRewrites(root, indicators.config, detected, hardFlags, [...after, ...own.fallback])
      }
      return {
        ...own,
        beforeFiles: [
          ...own.beforeFiles,
          ...indicatorsRewrites(indicators.config, detected),
          // A translation folder named in the public path is pushed off its
          // place before the hard flags see the path, and the folder goes in
          // after their segments.
          ...translated.quarantine,
          ...hard.beforeFiles,
          ...translated.inject,
        ],
        afterFiles: [...own.afterFiles.slice(0, split), ...hard.afterFiles, ...after],
        fallback: [...own.fallback, ...translated.fallback(hard.fallback)],
      }
    },
    redirects: async () => [
      ...((await call(nextConfig.redirects)) ?? []),
      ...indicatorsRedirects(indicators.config, detected),
    ] as Redirects,
  }
}
