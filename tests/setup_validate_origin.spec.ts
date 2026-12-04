import { test } from '@japa/runner'
import { requireTrustedOrigin } from '../src/action_urls.ts'
import { addOriginDiagnostics } from '../src/setup/diagnostics.ts'
import type { SetupDiagnostic } from '../src/setup/types.ts'

function check(variable: string, value: string | undefined, production = false) {
  const diagnostics: SetupDiagnostic[] = []
  addOriginDiagnostics(diagnostics, 'field', variable, {
    production,
    env: value === undefined ? {} : { [variable]: value },
  })
  return diagnostics
}

test.group('setup origin validation', () => {
  test('rejects a variable name that is not an environment variable', ({ assert }) => {
    const diagnostics = check('https://app.example.test', 'ignored')
    assert.lengthOf(diagnostics, 1)
    assert.equal(diagnostics[0].severity, 'error')
    assert.match(diagnostics[0].message, /uppercase environment variable name/)
  })

  test('accepts HTTPS anywhere and HTTP on loopback outside production', ({ assert }) => {
    assert.deepEqual(check('APP_URL', 'https://app.example.test', true), [])
    assert.deepEqual(check('APP_URL', 'http://localhost:3333'), [])
    assert.deepEqual(check('APP_URL', 'http://127.0.0.1'), [])
    assert.deepEqual(check('APP_URL', 'http://[::1]:3333'), [])
  })

  test('rejects HTTP on a non-loopback host outside production', ({ assert }) => {
    const diagnostics = check('APP_URL', 'http://app.example.test')
    assert.lengthOf(diagnostics, 1)
    assert.match(
      diagnostics[0].message,
      /APP_URL: HTTP is restricted to loopback development origins/
    )
  })

  test('rejects HTTP in production even on loopback', ({ assert }) => {
    const diagnostics = check('APP_URL', 'http://localhost', true)
    assert.lengthOf(diagnostics, 1)
    assert.match(diagnostics[0].message, /APP_URL: public production origins require HTTPS/)
  })

  test('reports the message the runtime origin check throws', ({ assert }) => {
    for (const [value, production] of [
      ['https://user:secret@app.example.test', false],
      ['https://app.example.test/?next=1', false],
      ['https://app.example.test/#top', false],
      ['ftp://app.example.test', false],
      ['not a url', false],
      ['http://app.example.test', false],
      ['http://localhost', true],
    ] as const) {
      let expected = ''
      try {
        requireTrustedOrigin(value, production ? 'production' : 'development')
      } catch (error) {
        expected = (error as Error).message.replace('account_kit: ', '')
      }
      assert.isNotEmpty(expected, value)
      const diagnostics = check('APP_URL', value, production)
      assert.lengthOf(diagnostics, 1, value)
      assert.equal(diagnostics[0].severity, 'error', value)
      assert.equal(diagnostics[0].message, `APP_URL: ${expected}`, value)
      assert.notInclude(diagnostics[0].message, 'secret', value)
    }
  })

  test('names the reason an origin is rejected without echoing the value', ({ assert }) => {
    for (const [value, reason] of [
      ['https://user:secret@app.example.test', 'it must not include credentials'],
      ['https://app.example.test/?next=secret', 'it must not include a query'],
      ['https://app.example.test/#secret', 'it must not include a fragment'],
      ['ftp://secret.example.test', 'it must use http or https'],
      ['secret value', 'it is not an absolute URL'],
    ] as const) {
      const diagnostics = check('APP_URL', value)
      assert.lengthOf(diagnostics, 1, value)
      assert.equal(diagnostics[0].message, `APP_URL: invalid configured origin: ${reason}`, value)
      assert.notInclude(diagnostics[0].message, 'secret', value)
    }
  })

  test('a resolved value takes precedence over the process environment', ({ assert }) => {
    const diagnostics: SetupDiagnostic[] = []
    addOriginDiagnostics(diagnostics, 'field', 'APP_URL', {
      production: true,
      env: { APP_URL: 'https://from-process.example.test' },
      resolvedValue: 'http://from-file.example.test',
    })
    assert.lengthOf(diagnostics, 1)
    assert.match(diagnostics[0].message, /public production origins require HTTPS/)
    addOriginDiagnostics(diagnostics, 'field', 'APP_URL', {
      production: true,
      env: { APP_URL: 'http://x.test' },
      resolvedValue: null,
    })
    assert.lengthOf(diagnostics, 2)
    assert.equal(diagnostics[1].severity, 'action')
    assert.match(diagnostics[1].message, /APP_URL must be set/)
  })
})
