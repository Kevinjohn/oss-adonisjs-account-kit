import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import {
  isSensitivePurpose,
  isSocialBeginIntent,
  isSocialIntent,
  sensitivePurposes,
  socialIntents,
} from '../src/social_enums.ts'

const junk = ['', 'Login', 'other', undefined, null, 1, {}, ['login']]

test.group('Social intents and purposes', () => {
  test('intent guard accepts every listed intent and rejects anything else', ({ assert }) => {
    assert.deepEqual([...socialIntents], ['login', 'link', 'reauth', 'confirm'])
    for (const value of socialIntents) assert.isTrue(isSocialIntent(value))
    for (const value of junk) assert.isFalse(isSocialIntent(value))
  })

  test('begin-intent guard is the intent list without confirm', ({ assert }) => {
    for (const value of ['login', 'link', 'reauth']) assert.isTrue(isSocialBeginIntent(value))
    assert.isFalse(isSocialBeginIntent('confirm'))
    for (const value of junk) assert.isFalse(isSocialBeginIntent(value))
  })

  test('purpose guard accepts every listed purpose and rejects anything else', ({ assert }) => {
    assert.deepEqual(
      [...sensitivePurposes],
      [
        'social_link',
        'social_unlink',
        'password_change',
        'email_change',
        'account_export',
        'account_delete',
      ]
    )
    for (const value of sensitivePurposes) assert.isTrue(isSensitivePurpose(value))
    for (const value of [...junk, 'login']) assert.isFalse(isSensitivePurpose(value))
  })

  test('migration templates restate exactly the purpose and intent lists', async ({ assert }) => {
    const stub = (name: string) =>
      readFile(new URL(`../stubs/make/migration/${name}.stub`, import.meta.url), 'utf8')
    const checkedPurposes = (source: string, constraint: string) => {
      const list = new RegExp(`checkIn\\(\\[([^\\]]*)\\],\\s*'${constraint}'`).exec(source)?.[1]
      return [...(list ?? '').matchAll(/'([a-z_]+)'/g)].map(([, value]) => value)
    }
    const proofs = await stub('create_social_sensitive_proofs')
    const transactions = await stub('create_social_transactions')
    assert.deepEqual(checkedPurposes(proofs, 'social_sensitive_proofs_purpose_check'), [
      ...sensitivePurposes,
    ])
    assert.deepEqual(checkedPurposes(transactions, 'social_transactions_purpose_check'), [
      ...sensitivePurposes,
    ])
    // `registration` is stored only: a callback writes it and no client starts it.
    const stateIntents = new Set(
      [...transactions.matchAll(/intent = '([a-z]+)'/g)].map(([, value]) => value)
    )
    assert.sameMembers([...stateIntents], [...socialIntents, 'registration'])
  })
})
