import { stripVTControlCharacters } from 'node:util'

export function assertPasswordResetRoutes(routes: string) {
  const prefix = '/account-kit/auth/password-reset'
  const mounted = stripVTControlCharacters(routes)
    .split('\n')
    .map((line) => line.trim().split(/\s+/, 2))
    .filter(([, path]) => path?.startsWith('/account-kit/'))
  const expected = [prefix, `${prefix}/inspect`, `${prefix}/complete`]
  if (
    mounted.length !== expected.length ||
    !expected.every((path) =>
      mounted.some(([method, route]) => method === 'POST' && route === path)
    )
  ) {
    throw new Error('Expected only the three password-reset routes beneath /account-kit')
  }
}
