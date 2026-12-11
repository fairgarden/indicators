import { isHostname, TENANT_MARKERS, type NormalizedConfig } from './config.ts'

/**
 * The shape of a `next/link` href, without depending on Next to say so.
 * `pathname` is nullable because Next's own `UrlObject` allows it.
 */
export type Href = string | { pathname?: string | null | undefined }

/** Where a path's query or fragment starts, or its length when it has neither. */
const pathEnd = (href: string): number => {
  const query = href.indexOf('?')
  const hash = href.indexOf('#')
  if (query === -1) return hash === -1 ? href.length : hash
  if (hash === -1) return query
  return Math.min(query, hash)
}

const firstSegment = (pathname: string): string => pathname.split('/')[1] ?? ''

/**
 * The locale a public path starts with, if any, and the path without it.
 * Given the page's tenant segment, a tenant in front of the path, as on a
 * preview, is taken off first.
 */
export const splitLocale = (
  config: NormalizedConfig,
  pathname: string,
  /** The page's `tenant` param, as the route has it. */
  tenantSegment?: unknown
): { locale: string | undefined; pathname: string } => {
  const tenant = config.tenant ? decodeTenant(tenantSegment) : undefined
  if (tenant?.inPath) {
    const prefix = `/${tenant.host}`
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      pathname = pathname.slice(prefix.length) || '/'
    }
  }
  const segment = firstSegment(pathname)
  const locale = config.locales.find((candidate) => candidate === segment)
  if (!locale) return { locale: undefined, pathname }
  let rest = pathname.slice(locale.length + 1)
  // A translated page's internal path names its locale twice,
  // `/fr/fr/overview`, as a prerendered page's pathname has it. No public
  // path does, since that one redirects, so the folder comes off too.
  if (config.pagesTranslated.includes(locale) && firstSegment(rest) === locale) {
    rest = rest.slice(locale.length + 1)
  }
  return { locale, pathname: rest === '' ? '/' : rest }
}

/**
 * Move an app-relative path into a locale.
 *
 * Only paths rooted at `/` are the app's. Absolute and protocol-relative
 * URLs, fragments and relative paths are left alone, as is a path that
 * already starts with a locale or with an excluded segment such as `/api`,
 * or with one served without a tenant. The default locale gets no prefix
 * unless `localePrefix` is `always`.
 */
export const localizePath = (
  config: NormalizedConfig,
  href: string,
  locale: string | undefined
): string => {
  if (!href.startsWith('/') || href.startsWith('//')) return href
  // A site in one language has nothing to add.
  if (locale === undefined || config.locales.length === 0) return href

  const end = pathEnd(href)
  const pathname = href.slice(0, end)
  const rest = href.slice(end)
  const segment = firstSegment(pathname)

  if (config.locales.includes(segment)) return href
  if (config.exclude.includes(segment)) return href
  if (config.tenant?.exclude.includes(segment)) return href
  if (locale === config.defaultLocale && config.localePrefix === 'as-needed') return href

  return `/${locale}${pathname === '/' ? '' : pathname}${rest}`
}

/** `localizePath` for whatever a `next/link` accepts. */
export const localizeHref = <T extends Href>(
  config: NormalizedConfig,
  href: T,
  locale: string | undefined
): T => {
  if (typeof href === 'string') return localizePath(config, href, locale) as T
  if (href && typeof href === 'object' && typeof href.pathname === 'string') {
    return { ...href, pathname: localizePath(config, href.pathname, locale) } as T
  }
  return href
}

export interface Tenant {
  /** The tenant's hostname. */
  host: string
  /** Whether it was the first segment of the public path, as on a preview host. */
  inPath: boolean
}

/**
 * What a tenant segment names, or undefined when it is not one: a lowercase
 * hostname behind one of `TENANT_MARKERS`, which only the rewrites write.
 * A segment without one — a path they left alone, or the empty segment a
 * request without a host gets — is not.
 */
export const decodeTenant = (segment: unknown): Tenant | undefined => {
  if (typeof segment !== 'string') return undefined
  const inPath = segment.startsWith(TENANT_MARKERS.path)
  if (!inPath && !segment.startsWith(TENANT_MARKERS.host)) return undefined
  const host = segment.slice((inPath ? TENANT_MARKERS.path : TENANT_MARKERS.host).length)
  return isHostname(host) ? { host, inPath } : undefined
}

/**
 * Move an app-relative path under the tenant of the page it is on, when
 * that tenant came from the path: on a preview host every link carries it,
 * and on a tenant's own domain none does. A path served without a tenant —
 * `_next`, the config's `tenant.exclude` — stays where it is, and so does
 * anything not rooted at `/`.
 */
export const tenantPath = (
  config: NormalizedConfig,
  href: string,
  /** The page's `tenant` param, as the route has it. */
  segment: unknown
): string => {
  const tenant = config.tenant ? decodeTenant(segment) : undefined
  if (!tenant?.inPath) return href
  if (!href.startsWith('/') || href.startsWith('//')) return href
  if (config.tenant?.exclude.includes(firstSegment(href.slice(0, pathEnd(href))))) return href
  return mountHref(href, `/${tenant.host}`)
}

/** `tenantPath` for whatever a `next/link` accepts. */
export const tenantHref = <T extends Href>(
  config: NormalizedConfig,
  href: T,
  segment: unknown
): T => {
  if (typeof href === 'string') return tenantPath(config, href, segment) as T
  if (href && typeof href === 'object' && typeof href.pathname === 'string') {
    return { ...href, pathname: tenantPath(config, href.pathname, segment) } as T
  }
  return href
}

/**
 * Move a path under the prefix an app is mounted at, by the same rule
 * `prefixHref` in `@fairgarden/monolith/link` applies: only paths rooted at
 * `/`, never twice, and a lookalike is not the prefix.
 */
export const mountHref = <T extends Href>(href: T, mount: string): T => {
  if (!mount) return href

  if (typeof href === 'string') {
    if (!href.startsWith('/') || href.startsWith('//')) return href
    if (href === mount || href.startsWith(`${mount}/`)) return href
    const end = pathEnd(href)
    // `/id` followed by a query is already mounted; `/idx` is not.
    if (href.slice(0, end) === mount) return href
    // The root is the mount itself, as with `basePath`: `/id`, not `/id/`.
    if (end === 1) return `${mount}${href.slice(1)}` as T
    return `${mount}${href}` as T
  }

  if (href && typeof href === 'object' && typeof href.pathname === 'string') {
    return { ...href, pathname: mountHref(href.pathname, mount) } as T
  }

  return href
}

/** A path without a prefix it starts with — the prefix alone is the root — or as it is. */
const unprefix = (href: string, prefix: string): string => {
  if (!prefix || !href.startsWith(prefix)) return href
  const rest = href.slice(prefix.length)
  if (rest === '') return '/'
  if (rest.startsWith('/')) return rest
  if (rest.startsWith('?') || rest.startsWith('#')) return `/${rest}`
  return href
}

/**
 * The href a link on a page uses, as `Link` builds it: the locale, then the
 * tenant where it is in the path, then the mount.
 *
 * An href taken from the current URL — `usePathname()`, say — has the mount
 * and the tenant in it already, and a locale after them, so both are taken
 * off first and put back after: `/acme.org/fr/list` stays itself instead
 * of becoming `/acme.org/fr/acme.org/fr/list`.
 *
 * So an href that starts with the mount, or with the page's tenant on a
 * preview, is taken to have them already: in an app mounted at `/id`, a
 * page at `/id/x` cannot be linked to by its path alone, as it could not
 * be in the default locale before. A tenant is a hostname, with dots, which
 * no page is named after.
 */
export const linkHref = <T extends Href>(
  config: NormalizedConfig,
  href: T,
  options: { locale: string | undefined; tenantSegment?: unknown; mount?: string }
): T => {
  const mount = options.mount ?? ''
  const tenant = config.tenant ? decodeTenant(options.tenantSegment) : undefined
  const inner = (path: string): string => {
    let bare = unprefix(path, mount)
    if (tenant?.inPath) bare = unprefix(bare, `/${tenant.host}`)
    return mountHref(
      tenantPath(config, localizePath(config, bare, options.locale), options.tenantSegment),
      mount
    )
  }
  if (typeof href === 'string') return inner(href) as T
  if (href && typeof href === 'object' && typeof href.pathname === 'string') {
    return { ...href, pathname: inner(href.pathname) } as T
  }
  return href
}
