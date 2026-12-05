/* eslint-disable @unicorn/no-await-expression-member -- Keep raw response assertions beside their requests. */
import User from '#models/user'
import {
  ProofSession,
  capturedFlashes,
  destination,
  families,
  form,
  origin,
  password,
  proofFor,
  protectedResponse,
  safeCapturedFeedback,
} from '#tests/helpers/browser_proof_response_headers'
import database from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import { appendFileSync } from 'node:fs'
import { setupAccountDatabase } from '../helpers/account_database.js'

test.group('standalone React proof response boundary', (group) => {
  group.each.setup(setupAccountDatabase)

  for (const family of families) {
    for (const inertia of [false, true]) {
      const representation = inertia ? 'Inertia' : 'HTML'
      const fallback = family === 'reset-password' ? '/forgot-password' : '/login'

      test(`${family} ${representation}: valid GET, successful POST and consumed recovery`, async ({
        assert,
        db,
      }) => {
        const proof = await proofFor(family)
        const session = new ProofSession(inertia)
        await session.prime()
        const read = await session.request(proof.path)
        assert.equal(read.status, 200)
        protectedResponse(assert, read)
        await db.assertHas(proof.table, { hash: proof.hash })
        if (inertia)
          assert.equal(((await read.json()) as { props: { valid: boolean } }).props.valid, true)
        else assert.include(await read.text(), '"valid":true')
        const complete = await session.request(`${proof.path}?token=${proof.token}`, { form })
        protectedResponse(assert, complete)
        const signedOut = await destination(assert, session, complete, '/login')
        const signedOutBody = await signedOut.text()
        assert.notInclude(signedOutBody, proof.token)
        assert.notInclude(signedOutBody, password)
        await db.assertMissing(proof.table, { hash: proof.hash })
        if (family === 'confirm-email')
          assert.equal((await User.findOrFail(proof.user.id)).email, 'changed@example.test')
        else
          assert.equal((await User.verifyCredentials(proof.user.email, password)).id, proof.user.id)
        const consumed = await session.request(proof.path)
        assert.equal(consumed.status, 200)
        protectedResponse(assert, consumed)
        if (inertia)
          assert.equal(
            ((await consumed.json()) as { props: { valid: boolean } }).props.valid,
            false
          )
        const replay = await session.request(proof.path, { form })
        protectedResponse(assert, replay)
        const replayed = await destination(assert, session, replay, fallback)
        assert.include(await replayed.text(), 'This link is invalid')
      })

      for (const expired of [false, true]) {
        test(`${family} ${representation}: ${expired ? 'expired' : 'malformed'} GET and POST`, async ({
          assert,
          db,
        }) => {
          const proof = await proofFor(family, expired)
          const path = expired ? proof.path : `/${family}/not-a-proof`
          const session = new ProofSession(inertia)
          await session.prime()
          const read = await session.request(path)
          protectedResponse(assert, read)
          assert.equal(read.status, 200)
          if (inertia)
            assert.equal(((await read.json()) as { props: { valid: boolean } }).props.valid, false)
          else assert.include(await read.text(), '"valid":false')
          const failed = await session.request(`${path}?token=${proof.token}`, {
            form,
            referer: 'https://untrusted.example/steal',
          })
          protectedResponse(assert, failed)
          const followed = await destination(assert, session, failed, fallback)
          const feedback = await followed.text()
          assert.include(feedback, 'This link is invalid')
          assert.notInclude(feedback, proof.token)
          await db.assertHas(proof.table, { hash: proof.hash })
        })
      }

      for (const variant of ['encoded', 'trailing-slash', 'encoded-separator'] as const) {
        test(`${family} ${representation}: ${variant} canonical recovery`, async ({
          assert,
          db,
        }) => {
          const proof = await proofFor(family)
          const session = new ProofSession(inertia)
          await session.prime()
          const encodedToken = `%${proof.token.charCodeAt(0).toString(16)}${proof.token.slice(1)}`
          const path =
            variant === 'encoded'
              ? `/${family}/${encodedToken}`
              : variant === 'trailing-slash'
                ? `${proof.path}/`
                : `/${family}/${proof.token}%2Fextra`
          const rejected = await session.request(`${path}?token=${proof.token}`, {
            form,
            csrf: false,
            referer: 'https://untrusted.example/steal',
          })
          protectedResponse(assert, rejected)
          const recovered = await destination(
            assert,
            session,
            rejected,
            variant === 'encoded-separator' ? fallback : proof.path
          )
          const feedback = await recovered.text()
          assert.include(feedback, 'The form expired.')
          assert.notInclude(feedback, password)
          await db.assertHas(proof.table, { hash: proof.hash })
        })
      }

      test(`${family} ${representation}: invalid proof CSRF rejection uses fixed recovery`, async ({
        assert,
      }) => {
        const session = new ProofSession(inertia)
        await session.prime()
        const rejected = await session.request(`/${family}/not-a-proof`, {
          form,
          csrf: false,
          referer: 'https://untrusted.example/steal',
        })
        protectedResponse(assert, rejected)
        const recovered = await destination(assert, session, rejected, fallback)
        const feedback = await recovered.text()
        assert.include(feedback, 'The form expired.')
        assert.notInclude(feedback, password)
      })

      test(`${family} ${representation}: genuine malformed body rejection precedes CSRF`, async ({
        assert,
        db,
      }) => {
        const proof = await proofFor(family)
        const session = new ProofSession(inertia)
        await session.prime()
        const rejected = await session.request(proof.path, { malformed: true, csrf: false })
        assert.equal(rejected.status, 400)
        protectedResponse(assert, rejected)
        assert.isNull(rejected.headers.get('location'))
        const retried = await session.request(proof.path)
        assert.equal(retried.status, 200)
        protectedResponse(assert, retried)
        await db.assertHas(proof.table, { hash: proof.hash })
      })

      for (const referer of [undefined, 'https://untrusted.example/steal']) {
        test(`${family} ${representation}: genuine CSRF recovery with ${referer ? 'hostile' : 'absent'} Referer`, async ({
          assert,
          db,
        }) => {
          const proof = await proofFor(family)
          const session = new ProofSession(inertia)
          await session.prime()
          const rejected = await session.request(`${proof.path}?token=${proof.token}`, {
            form,
            csrf: false,
            referer,
          })
          protectedResponse(assert, rejected)
          const recovered = await destination(assert, session, rejected, proof.path)
          const feedback = await recovered.text()
          assert.include(feedback, 'The form expired.')
          assert.notInclude(feedback, password)
          await db.assertHas(proof.table, { hash: proof.hash })
          const corrected = await session.request(proof.path, { form })
          protectedResponse(assert, corrected)
          await destination(assert, session, corrected, '/login')
          await db.assertMissing(proof.table, { hash: proof.hash })
          if (family === 'confirm-email')
            assert.equal((await User.findOrFail(proof.user.id)).email, 'changed@example.test')
          else
            assert.equal(
              (await User.verifyCredentials(proof.user.email, password)).id,
              proof.user.id
            )
        })
      }

      if (family !== 'confirm-email') {
        for (const state of ['malformed', 'expired', 'consumed'] as const) {
          test(`${family} ${representation}: ${state} proof validation has visible renewal feedback`, async ({
            assert,
            db,
          }) => {
            const proof = await proofFor(family, state === 'expired')
            if (state === 'consumed')
              await database.from(proof.table).where('hash', proof.hash).delete()
            const path = state === 'malformed' ? `/${family}/not-a-proof` : proof.path
            const before = await database.from('users').where('id', proof.user.id).first()
            const session = new ProofSession(inertia)
            await session.prime()
            const observed = await capturedFlashes(() =>
              session.request(`${path}?token=${proof.token}`, {
                form: { password, passwordConfirmation: 'MismatchedSecret123!' },
                referer: 'https://untrusted.example/steal',
              })
            )
            const rejected = observed.result
            assert.include(observed.flashes.join(), 'passwordConfirmation')
            protectedResponse(assert, rejected)
            safeCapturedFeedback(assert, observed.flashes, 'This link is invalid or has expired.', [
              proof.token,
              password,
              'MismatchedSecret123!',
            ])
            const recovered = await destination(assert, session, rejected, fallback)
            const feedback = await recovered.text()
            assert.include(feedback, 'This link is invalid or has expired.')
            for (const secret of [proof.token, password, 'MismatchedSecret123!'])
              assert.notInclude(feedback, secret)
            assert.deepEqual(
              await database.from('users').where('id', proof.user.id).first(),
              before
            )
            if (state === 'consumed') await db.assertMissing(proof.table, { hash: proof.hash })
            else await db.assertHas(proof.table, { hash: proof.hash })
          })
        }

        for (const referer of [undefined, 'https://untrusted.example/steal']) {
          test(`${family} ${representation}: validation and correction with ${referer ? 'hostile' : 'absent'} Referer`, async ({
            assert,
            db,
          }) => {
            const proof = await proofFor(family)
            const session = new ProofSession(inertia)
            await session.prime()
            const rejected = await session.request(`${proof.path}?token=${proof.token}`, {
              form: { password, passwordConfirmation: 'MismatchedSecret123!' },
              referer,
            })
            protectedResponse(assert, rejected)
            const recovered = await destination(assert, session, rejected, proof.path)
            const feedback = await recovered.text()
            assert.include(feedback, 'passwordConfirmation')
            assert.notInclude(feedback, 'This link is invalid or has expired.')
            assert.notInclude(feedback, password)
            assert.notInclude(feedback, 'MismatchedSecret123!')
            await db.assertHas(proof.table, { hash: proof.hash })
            const corrected = await session.request(proof.path, { form })
            protectedResponse(assert, corrected)
            await destination(assert, session, corrected, '/login')
            assert.equal(
              (await User.verifyCredentials(proof.user.email, password)).id,
              proof.user.id
            )
          })
        }
      }
    }
  }

  for (const recoveryFamily of ['reset-password', 'verify-email'] as const) {
    test(`${recoveryFamily}: expired validation renders renewal feedback in the browser`, async ({
      visit,
      assert,
      db,
    }) => {
      const proof = await proofFor(recoveryFamily)

      const page = await visit(proof.path)
      await database
        .from(proof.table)
        .where('hash', proof.hash)
        .update({ expires_at: new Date(Date.now() - 1000).toISOString() })
      await page
        .getByLabel(recoveryFamily === 'reset-password' ? 'New password' : 'Password', {
          exact: true,
        })
        .fill(password)
      await page
        .getByLabel(
          recoveryFamily === 'reset-password' ? 'Confirm new password' : 'Confirm password'
        )
        .fill('MismatchedSecret123!')
      await page
        .getByRole('button', {
          name: recoveryFamily === 'reset-password' ? 'Reset password' : 'Confirm email',
          exact: true,
        })
        .click()
      await page.waitForURL(recoveryFamily === 'reset-password' ? '**/forgot-password' : '**/login')
      await page
        .getByText('This link is invalid or has expired.', { exact: true })
        .waitFor({ state: 'visible' })
      assert.equal(new URL(page.url()).search, '')
      assert.equal(
        (await User.verifyCredentials(proof.user.email, 'OldPass123!')).id,
        proof.user.id
      )
      await db.assertHas(proof.table, { hash: proof.hash })
    })
  }

  for (const family of families) {
    test(`${family}: browser correction, identity and same-origin referrer protection`, async ({
      visit,
      assert,
    }) => {
      const proof = await proofFor(family)
      const other = await User.create({
        fullName: 'Other Browser User',
        email: 'other@example.test',
        password: 'OldPass123!',
      })
      const page = await visit('/login')
      await page.getByLabel('Email').fill(other.email)
      await page.getByLabel('Password', { exact: true }).fill('OldPass123!')
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      await page.waitForURL('**/dashboard')
      const response = await page.goto(new URL(proof.path, origin).href)
      assert.equal(response!.headers()['cache-control'], 'no-store')
      assert.equal(response!.headers()['referrer-policy'], 'no-referrer')
      const followOn = page.waitForRequest(
        (request) => new URL(request.url()).pathname === '/dashboard'
      )
      const current = await page.evaluate(async () => {
        const dashboard = await fetch('/dashboard', { headers: { 'x-inertia': 'true' } })
        return (await dashboard.json()) as { props: { user: { id: number } } }
      })
      assert.equal(current.props.user.id, other.id)
      const referrer = (await followOn).headers()['referer']
      assert.equal(referrer ?? '', '')
      if (process.env.PROOF_HEADER_EVIDENCE)
        appendFileSync(
          process.env.PROOF_HEADER_EVIDENCE,
          JSON.stringify({
            browser: true,
            family,
            referrer: referrer ?? null,
            existingUserId: current.props.user.id,
            proofOwnerId: proof.user.id,
          }) + '\n'
        )
      assert.equal((await User.findOrFail(other.id)).email, other.email)
      if (family !== 'confirm-email') {
        const passwordLabel = family === 'reset-password' ? 'New password' : 'Password'
        const confirmationLabel =
          family === 'reset-password' ? 'Confirm new password' : 'Confirm password'
        const button = family === 'reset-password' ? 'Reset password' : 'Confirm email'
        await page.getByLabel(passwordLabel, { exact: true }).fill(password)
        await page.getByLabel(confirmationLabel).fill('MismatchedSecret123!')
        const invalidResponse = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === 'POST' &&
            new URL(candidate.url()).pathname === proof.path
        )
        await page.getByRole('button', { name: button, exact: true }).click()
        const invalid = await invalidResponse
        assert.include([302, 303], invalid.status())
        assert.equal(invalid.headers()['referrer-policy'], 'no-referrer')
        assert.equal(invalid.headers()['cache-control'], 'no-store')
        await page.locator('#passwordConfirmation[aria-invalid="true"]').waitFor()
        assert.equal(new URL(page.url()).pathname, proof.path)
        assert.equal(await page.getByLabel(passwordLabel, { exact: true }).inputValue(), '')
        assert.equal(await page.getByLabel(confirmationLabel).inputValue(), '')
        await page.getByLabel(passwordLabel, { exact: true }).fill(password)
        await page.getByLabel(confirmationLabel).fill(password)
        await page.getByRole('button', { name: button, exact: true }).click()
      } else {
        await page.getByRole('button', { name: 'Confirm email change', exact: true }).click()
      }
      await page.waitForURL('**/login')
      await page.goto(new URL('/dashboard', origin).href)
      await page.waitForURL('**/login')
      assert.equal((await User.verifyCredentials(other.email, 'OldPass123!')).id, other.id)
    })
  }
})
