import { test } from '@japa/runner'
import { assertRecipeTestResult } from '../../bin/helpers/recipe/test_result.ts'
import { assertPasswordResetRoutes } from '../../bin/helpers/recipe/routes.ts'

const counts = { total: 2, passed: 2, failed: 0, regression: 0, skipped: 0, todo: 0 }
const summary = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ aggregates: counts, failedTestsTitles: [], hasError: false, ...overrides })

test('recipe results accept a single passing Japa summary among runner output', ({ assert }) => {
  assert.doesNotThrow(() =>
    assertRecipeTestResult(`booting\n{"event":"suite:start"}\n${summary()}\n`)
  )
})

test('recipe results require one complete summary with no reported errors', ({ assert }) => {
  assert.throws(() => assertRecipeTestResult('no tests selected'), /one Japa summary/)
  assert.throws(() => assertRecipeTestResult(`${summary()}\n${summary()}`), /one Japa summary/)
  assert.throws(() => assertRecipeTestResult('{"aggregates":'), SyntaxError)
  for (const output of [
    summary({ aggregates: { passed: 1, total: 1 } }),
    summary({ hasError: true }),
    summary({ failedTestsTitles: ['failed'] }),
  ]) {
    assert.throws(() => assertRecipeTestResult(output), /every test passing/)
  }
})

test('recipe results reject empty, inconsistent, skipped, pending and failed runs', ({
  assert,
}) => {
  for (const changes of [
    { total: 0, passed: 0 },
    { total: 0 },
    { total: 1.5, passed: 1.5 },
    { passed: 0, skipped: 2 },
    { passed: 1, skipped: 1 },
    { passed: 1, todo: 1 },
    { passed: 1, failed: 1 },
    { regression: 1 },
  ]) {
    const output = summary({ aggregates: { ...counts, ...changes } })
    assert.throws(() => assertRecipeTestResult(output), /every test passing/)
  }
})

test('the API starter must mount exactly the three password-reset paths', ({ assert }) => {
  const request = 'POST   /account-kit/auth/password-reset'
  const routes = [request, `${request}/inspect`, `${request}/complete`]
  assert.doesNotThrow(() =>
    assertPasswordResetRoutes(['POST   /api/v1/auth/login', ...routes].join('\n'))
  )
  for (const invalid of [
    routes.slice(1),
    [...routes, 'POST   /account-kit/other'],
    [request, request, request],
    [request, routes[1], routes[2].replace('POST', 'GET')],
    [request, routes[1], `${request}/unexpected`],
  ]) {
    assert.throws(
      () => assertPasswordResetRoutes(invalid.join('\n')),
      /three password-reset routes/
    )
  }
})
