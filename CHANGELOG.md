# Changelog

## 0.1.0-alpha.4

## 0.1.0-alpha.3

- Add `usePref(key, { refresh: false })`, which writes a preference's cookie and leaves the page as it is: for one the page shows by itself, such as a theme on `<html>`, so choosing it loses nothing someone has typed. The value is then the cookie's ([#17](https://github.com/fairgarden/indicators/pull/17))

## 0.1.0-alpha.2

- Update development dependencies, among them Next 16.5 and ESLint 10 ([#7](https://github.com/fairgarden/indicators/pull/7))
- Don't install a second workspace before `pnpm run` inside a distribution ([#8](https://github.com/fairgarden/indicators/pull/8))
- Commit a deduped `pnpm-lock.yaml`, so CI and releases install exactly what was resolved ([#9](https://github.com/fairgarden/indicators/pull/9))
- Add a tenant segment in front of the locale for multi-tenant apps: a rewrite puts a tenant domain's host into the path, and on preview hosts (`*.vercel.app`, `localhost` by default) the tenant is the first segment of the public path; an API's tenant goes after `/api`, so `pages/api/[tenant]/` works; `FG_TENANT` (or `tenant: 'acme.org'`) serves one tenant on every host ([#10](https://github.com/fairgarden/indicators/pull/10))
- Keep a hard flag's tree out of reach of a path the rewrites leave alone, such as `/health/en/-/-/beta/login` beside an `app/health/` route, which Next rendered beside the layout that refused it ([#10](https://github.com/fairgarden/indicators/pull/10))
- Link to a mounted app's root as the mount itself, `/id` rather than `/id/`, as `@fairgarden/monolith` does ([#10](https://github.com/fairgarden/indicators/pull/10))
- Negotiate the locale at the root for a page request only, never for the router's prefetches and navigations, which a French cookie redirected to `/fr` where they 404ed; `Sec-Fetch-Dest` tells them apart, since Next takes its own headers off before a proxy runs ([#11](https://github.com/fairgarden/indicators/pull/11))
- Turn off Next's route prediction (`experimental.optimisticRouting`) for a tree that is the locale alone with the default locale out of its URLs, where `/fr` taught the router that `/guides` was the home page in a locale called `guides`; an app that sets the option keeps its own ([#11](https://github.com/fairgarden/indicators/pull/11))
- Add `pagesTranslated`: a locale listed there may have pages of its own in a folder named after it, `app/[locale]/fr/overview/`, served in place of the shared page when one exists; the others fall back to the shared page in a second routing pass that only listed locales take, `/fr/fr/…` redirects to `/fr/…`, and another locale cannot reach the folder ([#11](https://github.com/fairgarden/indicators/pull/11))
- Add `followLocaleCookie`: every page follows the locale a user chose, not only the root; a page they arrive at from outside the site, in another locale, redirects to the chosen one's. A link on the site goes where it points, and the router's requests are left alone ([#11](https://github.com/fairgarden/indicators/pull/11))
- Add `translated(locale)`, a translated folder's layout: its pages in their own locale and a not-found page in any other, so the copies the build prerenders for other locales cost almost nothing ([#11](https://github.com/fairgarden/indicators/pull/11))
- Build the docs on `@fairgarden/design` 0.1.0-alpha.4 ([#12](https://github.com/fairgarden/indicators/pull/12))
- Add `cookieDomain: 'site'`: the locale and preference cookies reach the registrable domain and every subdomain, so a language chosen on `id.example.org` holds on `events.example.org`; a cookie written for the host alone before gives way ([#13](https://github.com/fairgarden/indicators/pull/13))
- Add `@fairgarden/indicators/cookies`, for a server: `preferenceCookies` writes the cookies the hooks would, leaving out any value the config does not list, each after one that expires a cookie of its name on the host alone. Needs `tldts`, for the public suffix list ([#13](https://github.com/fairgarden/indicators/pull/13))
- Add `useChosenLocale`, the locale the user chose or `null` when they never did, so a page can ask ([#13](https://github.com/fairgarden/indicators/pull/13))
- Negotiate `zh-TW` to `zh-Hant` rather than whichever Chinese comes first: among several locales of one language, the one in the script the browser's reads ([#13](https://github.com/fairgarden/indicators/pull/13))
