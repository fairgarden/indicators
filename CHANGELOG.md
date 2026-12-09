# Changelog

## 0.1.0-alpha.2

- Update development dependencies, among them Next 16.5 and ESLint 10 ([#7](https://github.com/fairgarden/indicators/pull/7))
- Don't install a second workspace before `pnpm run` inside a distribution ([#8](https://github.com/fairgarden/indicators/pull/8))
- Commit a deduped `pnpm-lock.yaml`, so CI and releases install exactly what was resolved ([#9](https://github.com/fairgarden/indicators/pull/9))
- Add a tenant segment in front of the locale for multi-tenant apps: a rewrite puts a tenant domain's host into the path, and on preview hosts (`*.vercel.app`, `localhost` by default) the tenant is the first segment of the public path; an API's tenant goes after `/api`, so `pages/api/[tenant]/` works; `FG_TENANT` (or `tenant: 'acme.org'`) serves one tenant on every host ([#10](https://github.com/fairgarden/indicators/pull/10))
- Keep a hard flag's tree out of reach of a path the rewrites leave alone, such as `/health/en/-/-/beta/login` beside an `app/health/` route, which Next rendered beside the layout that refused it ([#10](https://github.com/fairgarden/indicators/pull/10))
- Link to a mounted app's root as the mount itself, `/id` rather than `/id/`, as `@fairgarden/monolith` does ([#10](https://github.com/fairgarden/indicators/pull/10))
