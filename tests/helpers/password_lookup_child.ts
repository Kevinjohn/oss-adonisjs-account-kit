import { strict as assert } from 'node:assert'
import { mock } from 'node:test'
import { commonPasswordHashes, longCommonPasswordHashes } from '../../src/common_password_hashes.ts'
import { E_ACCOUNT_KIT_COMMON_PASSWORD } from '../../src/errors.ts'

const policy = {
  minLength: 8,
  maxLength: null,
  letters: false,
  mixedCase: false,
  numbers: false,
  symbols: false,
  minScore: 0,
} as const
const inputs: string[] = []
const failure = new Error('Second table decode failed')
const from = Buffer.from
mock.method(Buffer, 'from', (...args: unknown[]) => {
  const [value, encoding] = args
  if (
    encoding === 'base64' &&
    (value === commonPasswordHashes || value === longCommonPasswordHashes)
  ) {
    inputs.push(value === commonPasswordHashes ? 'common' : 'long')
    if (inputs.length === 2) throw failure
  }
  return Reflect.apply(from, Buffer, args)
})

const { screenPasswordLocally } = await import('../../src/password_screening.ts')
assert.deepEqual(inputs, [])
screenPasswordLocally('password123', { ...policy, rejectCommon: false }, undefined, 'password')
assert.deepEqual(inputs, [])

const screen = () =>
  screenPasswordLocally('password123', { ...policy, rejectCommon: true }, undefined, 'password')
assert.throws(screen, (error) => error === failure)
assert.deepEqual(inputs, ['common', 'long'])
assert.throws(screen, E_ACCOUNT_KIT_COMMON_PASSWORD)
assert.deepEqual(inputs, ['common', 'long', 'common', 'long'])
assert.throws(screen, E_ACCOUNT_KIT_COMMON_PASSWORD)
assert.deepEqual(inputs, ['common', 'long', 'common', 'long'])
