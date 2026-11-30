import { test } from '@japa/runner'
import { commonPasswordHashes, longCommonPasswordHashes } from '../src/common_password_hashes.ts'

test('bundles the original corpus and at least 3,000 distinct long-password digests', ({
  assert,
}) => {
  const digestBytes = 16
  const seen = new Set<string>()
  let records = 0
  for (const [table, minimum] of [
    [commonPasswordHashes, 10_000],
    [longCommonPasswordHashes, 3_000],
  ] as const) {
    const digests = Buffer.from(table, 'base64')
    assert.equal(digests.length % digestBytes, 0)
    assert.isAtLeast(digests.length / digestBytes, minimum)
    records += digests.length / digestBytes
    let previous = ''
    for (let offset = 0; offset < digests.length; offset += digestBytes) {
      const digest = digests.toString('hex', offset, offset + digestBytes)
      assert.isTrue(previous < digest, 'records are sorted and unique within each table')
      seen.add(digest)
      previous = digest
    }
  }
  assert.equal(seen.size, records)
})
