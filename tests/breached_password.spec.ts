import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mock } from 'node:test'
import { test } from '@japa/runner'
import {
  accountErrorResponse,
  E_ACCOUNT_KIT_BREACHED_PASSWORD,
  E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE,
} from '../index.ts'
import { screenBreachedPassword } from '../src/breached_password.ts'

const password = 'synthetic-fixture-breach-ABC-123'
const digest = createHash('sha1').update(password).digest('hex').toUpperCase()
const closed = { failureMode: 'closed' } as const
const open = { failureMode: 'open' } as const

test.group('breached password screening', (group) => {
  group.each.teardown(() => mock.restoreAll())

  test('only sends a padded HTTPS range request when enabled and ignores a zero count', async ({
    assert,
  }) => {
    const transport = mock.method(
      globalThis,
      'fetch',
      async () => new Response(`${digest.slice(5)}:0\r\n${'A'.repeat(35)}:2\r\n`)
    )
    await screenBreachedPassword(password, undefined, 'password')
    assert.equal(transport.mock.callCount(), 0)
    await screenBreachedPassword(password, closed, 'password')
    assert.equal(transport.mock.callCount(), 1)
    const [url, init] = transport.mock.calls[0].arguments as unknown as Parameters<typeof fetch>
    assert.equal(url, `https://api.pwnedpasswords.com/range/${digest.slice(0, 5)}`)
    assert.deepEqual(init?.headers, { 'Add-Padding': 'true' })
    assert.equal(init?.redirect, 'error')
    assert.isUndefined(init?.body)
  })

  test('rejects a full suffix match even when fail-open is configured', async ({ assert }) => {
    mock.method(globalThis, 'fetch', async () => new Response(`${digest.slice(5)}:42`))
    await assert.rejects(
      () => screenBreachedPassword(password, open, 'newPassword'),
      E_ACCOUNT_KIT_BREACHED_PASSWORD
    )
  })

  test('applies the selected failure mode to transport, status and protocol failures', async ({
    assert,
  }) => {
    for (const reply of [
      () => {
        throw new TypeError('transport failure with private details')
      },
      () => new Response('service down', { status: 503 }),
      () => new Response(`${'A'.repeat(35)}:2`, { status: 206 }),
      () => new Response(''),
      () => new Response(`${digest.slice(5)}:0\ninvalid record`),
      () => new Response('x'.repeat(128 * 1024 + 1)),
    ]) {
      const transport = mock.method(globalThis, 'fetch', async () => reply())
      try {
        await screenBreachedPassword(password, open, 'password')
        await assert.rejects(
          () => screenBreachedPassword(password, closed, 'password'),
          E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE
        )
        assert.equal(transport.mock.callCount(), 2)
      } finally {
        transport.mock.restore()
      }
    }
  })

  test('applies the timeout while the response body is pending for either failure mode', async ({
    assert,
  }) => {
    const signals: AbortSignal[] = []
    mock.method(
      globalThis,
      'fetch',
      async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const signal = init!.signal!
        signals.push(signal)
        return new Response(
          new ReadableStream({
            start(controller) {
              signal.addEventListener('abort', () => controller.error(signal.reason), {
                once: true,
              })
            },
          })
        )
      }
    )
    // AbortSignal.timeout uses an unreferenced timer. Keep the test loop alive until it fires.
    const keepAlive = setInterval(() => {}, 1000)
    try {
      await screenBreachedPassword(password, { ...open, timeoutMs: 1 }, 'password')
      await assert.rejects(
        () => screenBreachedPassword(password, { ...closed, timeoutMs: 1 }, 'password'),
        E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE
      )
      assert.lengthOf(signals, 2)
      for (const signal of signals) assert.equal(signal.reason.name, 'TimeoutError')
    } finally {
      clearInterval(keepAlive)
    }
  })

  test('maps a field error and a retryable outage with app-owned translations and safe fallback', ({
    assert,
  }) => {
    const breach = new E_ACCOUNT_KIT_BREACHED_PASSWORD('newPassword')
    assert.deepEqual(accountErrorResponse(breach)?.body.errors, [
      {
        code: 'E_ACCOUNT_KIT_BREACHED_PASSWORD',
        message: 'Choose a password that has not appeared in a data breach.',
        field: 'newPassword',
      },
    ])
    const outage = accountErrorResponse(new E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE(), {
      i18n: {
        t: (key, _props, fallback) => {
          assert.equal(key, 'errors.E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE')
          assert.equal(fallback, 'Password screening is temporarily unavailable. Try again.')
          return 'Translated outage'
        },
      },
    })
    assert.equal(outage?.status, 503)
    assert.deepEqual(outage?.body.errors, [
      { code: 'E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE', message: 'Translated outage' },
    ])
  })
})

test.group('breached password screening diagnostics', () => {
  test('logs why screening was skipped without request details in either failure mode', ({
    assert,
  }) => {
    const helper = new URL('../src/breached_password.ts', import.meta.url)
    // Each scenario runs once fail-open (continues) and once fail-closed (throws).
    const program = `
      import assert from 'node:assert/strict'
      import { screenBreachedPassword } from ${JSON.stringify(helper.href)}
      const password = ${JSON.stringify(password)}
      const scenarios = [
        ['status', async () => new Response('service down', { status: 503 })],
        ['oversize', async () => new Response('x'.repeat(128 * 1024 + 1))],
        ['parse', async () => new Response('private body')],
        ['transport', async () => { throw new TypeError('transport failure with private details') }],
        ['timeout', (_url, init) => new Promise((_resolve, reject) =>
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))],
      ]
      const keepAlive = setInterval(() => {}, 1000)
      for (const [kind, reply] of scenarios) {
        globalThis.fetch = reply
        process.stderr.write('scenario ' + kind + '\\n')
        await screenBreachedPassword(password, { failureMode: 'open', timeoutMs: 20 }, 'password')
        await assert.rejects(
          () => screenBreachedPassword(password, { failureMode: 'closed', timeoutMs: 20 }, 'password'),
          { code: 'E_ACCOUNT_KIT_PASSWORD_SCREENING_UNAVAILABLE' }
        )
      }
      clearInterval(keepAlive)
    `
    const child = spawnSync(
      process.execPath,
      ['--import=@poppinss/ts-exec', '--input-type=module', '--eval', program],
      {
        cwd: new URL('../', import.meta.url),
        env: { ...process.env, NODE_DEBUG: 'account-kit:breached-password' },
        encoding: 'utf8',
      }
    )
    assert.equal(child.status, 0, child.stderr)
    for (const kind of ['status', 'oversize', 'parse', 'transport', 'timeout']) {
      const output = child.stderr.split(`scenario ${kind}\n`)[1].split('scenario ')[0]
      assert.lengthOf(output.split(`screening skipped (${kind})`), 3, kind)
    }
    for (const secret of [digest.slice(0, 5), 'pwnedpasswords', 'private'])
      assert.notInclude(child.stderr, secret)
  })
})
