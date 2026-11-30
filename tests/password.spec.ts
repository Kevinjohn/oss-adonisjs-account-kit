import { test } from '@japa/runner'
import { isPasswordAllowed, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../src/password.ts'

const base = {
  minLength: 8,
  maxLength: null,
  letters: false,
  mixedCase: false,
  numbers: false,
  symbols: false,
  minScore: 0 as const,
}

test.group('password helper', () => {
  test('enforces service and policy limits by Unicode code point', ({ assert }) => {
    assert.equal(MIN_PASSWORD_LENGTH, 8)
    assert.equal(MAX_PASSWORD_LENGTH, 256)
    assert.isFalse(isPasswordAllowed('😀'.repeat(7), base))
    assert.isTrue(isPasswordAllowed('😀'.repeat(8), base))
    assert.isTrue(isPasswordAllowed('😀'.repeat(256), base))
    assert.isFalse(isPasswordAllowed('😀'.repeat(257), base))
    assert.isFalse(isPasswordAllowed(12345678, base))
    assert.isFalse(isPasswordAllowed(null, base))

    const fixedLength = { ...base, minLength: 12, maxLength: 12 }
    assert.isFalse(isPasswordAllowed('😀'.repeat(11), fixedLength))
    assert.isTrue(isPasswordAllowed('😀'.repeat(12), fixedLength))
    assert.isFalse(isPasswordAllowed('😀'.repeat(13), fixedLength))
    assert.isFalse(isPasswordAllowed('😀'.repeat(8), { ...base, minScore: 2 }))
    assert.isTrue(isPasswordAllowed('😀'.repeat(10), { ...base, minScore: 2 }))
  })

  test('password policy options and bounds are independently enforced', ({ assert }) => {
    assert.isTrue(isPasswordAllowed('a'.repeat(256), base))
    assert.isFalse(isPasswordAllowed('a'.repeat(257), base))
    assert.isFalse(isPasswordAllowed('a'.repeat(7), base))
    assert.isFalse(isPasswordAllowed('a'.repeat(11), { ...base, minLength: 12 }))
    assert.isFalse(isPasswordAllowed('a'.repeat(17), { ...base, maxLength: 16 }))
    assert.isFalse(isPasswordAllowed('12345678', { ...base, letters: true }))
    assert.isFalse(isPasswordAllowed('lowercase1', { ...base, mixedCase: true }))
    assert.isFalse(isPasswordAllowed('LettersOnly', { ...base, numbers: true }))
    assert.isFalse(isPasswordAllowed('Letters123', { ...base, symbols: true }))
    assert.isTrue(
      isPasswordAllowed('Lowercase1!', {
        ...base,
        letters: true,
        mixedCase: true,
        numbers: true,
        symbols: true,
      })
    )
    assert.isTrue(
      isPasswordAllowed('longlowercasepassphrasewithmanyletters', { ...base, minScore: 3 })
    )
    assert.isTrue(isPasswordAllowed('Password1!', { ...base, minScore: 2 }))
    assert.isFalse(isPasswordAllowed('Password1!', { ...base, minScore: 3 }))
    assert.isFalse(isPasswordAllowed('Ab1!Ab1!', { ...base, minScore: 3 }))
  })
})
