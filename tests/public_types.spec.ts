import { test } from '@japa/runner'
import type * as Http from '../src/http/main.ts'
import type { SessionUserProviderContract } from '@adonisjs/auth/types/session'
import type * as Auth from '../src/auth/main.ts'
import type * as AuthTypes from '../src/types_auth.ts'
import type * as AccountKit from '../index.ts'
import type * as Commands from '../src/define_commands.ts'
import type * as Types from '../src/types.ts'
import type * as Transaction from '../src/transaction/main.ts'

test('exposes account mail and link types through the central types entry point', ({
  expectTypeOf,
}) => {
  expectTypeOf<Types.ActionUrlOptions>().toEqualTypeOf<AccountKit.ActionUrlOptions>()
  expectTypeOf<Types.RenderedAccountMessage>().toEqualTypeOf<AccountKit.RenderedAccountMessage>()
  expectTypeOf<Types.MailNotificationOptions>().toEqualTypeOf<AccountKit.MailNotificationOptions>()
  expectTypeOf<Types.NotificationReadinessInput>().toEqualTypeOf<AccountKit.NotificationReadinessInput>()
})

test('shares central types with the command and transaction entry points', ({ expectTypeOf }) => {
  expectTypeOf<Types.AccountKitCommandsLoader>().toEqualTypeOf<Commands.AccountKitCommandsLoader>()
  expectTypeOf<Types.DialectSource>().toEqualTypeOf<Transaction.DialectSource>()
})

test('shares managed HTTP route, guard, OpenAPI and endpoint types with the HTTP entry point', ({
  expectTypeOf,
}) => {
  expectTypeOf<Types.ManagedRoute>().toEqualTypeOf<Http.ManagedRoute>()
  expectTypeOf<Types.ExistingRoute>().toEqualTypeOf<Http.ExistingRoute>()
  expectTypeOf<Types.ManagedOpenApiInput>().toEqualTypeOf<Http.ManagedOpenApiInput>()
  expectTypeOf<Types.OpenApiDocument>().toEqualTypeOf<Http.OpenApiDocument>()
  expectTypeOf<Types.ManagedRoutesOptions<Types.ManagedTokenCredential>>().toEqualTypeOf<
    Http.ManagedRoutesOptions<Http.ManagedTokenCredential>
  >()
  expectTypeOf<Types.ManagedSessionConfiguration>().toEqualTypeOf<Http.ManagedSessionConfiguration>()
  expectTypeOf<Types.ManagedRequestBody<'account.invitation.send'>>().toEqualTypeOf<
    Http.ManagedRequestBody<'account.invitation.send'>
  >()
  expectTypeOf<Types.ManagedQuery<'account.invitation.list'>>().toEqualTypeOf<
    Http.ManagedQuery<'account.invitation.list'>
  >()
  expectTypeOf<Types.ManagedSuccessBody<'account.invitation.list'>>().toEqualTypeOf<
    Http.ManagedSuccessBody<'account.invitation.list'>
  >()
  expectTypeOf<Types.ManagedErrorBody>().toEqualTypeOf<Http.ManagedErrorBody>()
  expectTypeOf<Types.ManagedMessage>().toEqualTypeOf<Http.ManagedMessage>()
})

test('shares the optional session guard type with the auth entry point', ({ expectTypeOf }) => {
  expectTypeOf<
    AuthTypes.AccountKitSessionGuard<SessionUserProviderContract<unknown>>
  >().toEqualTypeOf<Auth.AccountKitSessionGuard<SessionUserProviderContract<unknown>>>()
})

test('types every managed success body including private signup and committed 202 recovery paths', ({
  expectTypeOf,
}) => {
  type Committed = Types.ManagedCommittedSuccess

  // Private signup 202 `{ message }` and committed 202 `{ committed: true }`.
  expectTypeOf<{ message: string }>().toExtend<Types.ManagedSuccessBody<'auth.signup'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.signup'>>()

  // Non-GET writes and the callback GET all include `ManagedCommittedSuccess`.
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.login'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.passwordReset.request'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.passwordReset.complete'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.magicLink.request'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.magicLink.complete'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.emailVerification.complete'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.invitation.accept'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.emailChange.complete'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.credential.revoke'>>()
  expectTypeOf<undefined>().toExtend<Types.ManagedSuccessBody<'account.credential.revoke'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.profile.update'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.password.change'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.emailVerification.send'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.invitation.send'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.invitation.resend'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.invitation.revoke'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.oauth.redirect'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.oauth.callback'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.oauth.complete'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.oauth.registration'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.oauth.confirmation'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'auth.oauth.token'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.socialProof.password'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.socialIdentities.unlink'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.sessions.revoke'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.sessions.revokeOthers'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.sessions.revokeAll'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.data.export'>>()
  expectTypeOf<Committed>().toExtend<Types.ManagedSuccessBody<'account.delete'>>()

  // Read-only GET endpoints never return `ManagedCommittedSuccess`.
  expectTypeOf<Committed>().not.toExtend<Types.ManagedSuccessBody<'auth.csrf'>>()
  expectTypeOf<Committed>().not.toExtend<Types.ManagedSuccessBody<'auth.passwordReset.inspect'>>()
  expectTypeOf<Committed>().not.toExtend<Types.ManagedSuccessBody<'auth.magicLink.inspect'>>()
  expectTypeOf<Committed>().not.toExtend<
    Types.ManagedSuccessBody<'auth.emailVerification.inspect'>
  >()
  expectTypeOf<Committed>().not.toExtend<Types.ManagedSuccessBody<'auth.invitation.inspect'>>()
  expectTypeOf<Committed>().not.toExtend<Types.ManagedSuccessBody<'auth.emailChange.inspect'>>()
  expectTypeOf<Committed>().not.toExtend<Types.ManagedSuccessBody<'account.profile.show'>>()
  expectTypeOf<Committed>().not.toExtend<Types.ManagedSuccessBody<'account.invitation.list'>>()
  expectTypeOf<Committed>().not.toExtend<Types.ManagedSuccessBody<'auth.methods'>>()
  expectTypeOf<Committed>().not.toExtend<
    Types.ManagedSuccessBody<'account.socialIdentities.list'>
  >()
  expectTypeOf<Committed>().not.toExtend<Types.ManagedSuccessBody<'account.sessions.list'>>()
})

test('types managed error bodies for rule violations, JSON:API pointers and committed failures', ({
  expectTypeOf,
}) => {
  // Plain JSON and JSON:API bodies produced by `sendRuleViolationResponse`.
  expectTypeOf<{
    errors: [{ field: string; rule: string; message: string }]
  }>().toExtend<Types.ManagedErrorBody>()
  expectTypeOf<{
    errors: [{ code: string; title: string; source: { pointer: string } }]
  }>().toExtend<Types.ManagedErrorBody>()

  // Mapped `AccountErrorResponse['body']` (including `committed: true`) is assignable.
  expectTypeOf<Types.AccountErrorResponse['body']>().toExtend<Types.ManagedErrorBody>()
  expectTypeOf<{
    errors: [{ code: string; message: string; committed: true }]
  }>().toExtend<Types.ManagedErrorBody>()
  expectTypeOf<{
    errors: [{ code: string; title: string; committed: true }]
  }>().toExtend<Types.ManagedErrorBody>()

  // Consumer narrowing across all three entry shapes compiles cleanly.
  const summarize = (entry: Types.ManagedErrorBody['errors'][number]): string => {
    if ('title' in entry) {
      expectTypeOf(entry.code).toEqualTypeOf<string>()
      expectTypeOf(entry.title).toEqualTypeOf<string>()
      expectTypeOf(entry.committed).toEqualTypeOf<true | undefined>()
      expectTypeOf(entry.source).toEqualTypeOf<{ pointer: string } | undefined>()
      return entry.source ? `${entry.source.pointer}:${entry.title}` : entry.title
    }
    if ('rule' in entry) {
      expectTypeOf(entry.field).toEqualTypeOf<string>()
      expectTypeOf(entry.rule).toEqualTypeOf<string>()
      expectTypeOf(entry.message).toEqualTypeOf<string>()
      return `${entry.field}:${entry.rule}`
    }
    expectTypeOf(entry.code).toEqualTypeOf<string>()
    expectTypeOf(entry.message).toEqualTypeOf<string>()
    expectTypeOf(entry.committed).toEqualTypeOf<true | undefined>()
    expectTypeOf(entry.field).toEqualTypeOf<string | undefined>()
    return entry.code
  }
  expectTypeOf(summarize).returns.toEqualTypeOf<string>()
})

test('exports TokenId for access-token identifiers across public type entry points', ({
  expectTypeOf,
}) => {
  expectTypeOf<Types.TokenId>().toEqualTypeOf<AccountKit.TokenId>()
  expectTypeOf<Types.TokenId>().toEqualTypeOf<number | string>()
  expectTypeOf<Types.ManagedTokenCredential['identifier']>().toEqualTypeOf<Types.TokenId>()
  expectTypeOf<Types.CurrentAccountInput['tokenId']>().toEqualTypeOf<Types.TokenId | undefined>()
  expectTypeOf<NonNullable<Types.ChangePasswordInput['keepCurrent']>['tokenId']>().toEqualTypeOf<
    Types.TokenId | undefined
  >()
  expectTypeOf<NonNullable<Types.UpdateProfileInput['keepCurrent']>['tokenId']>().toEqualTypeOf<
    Types.TokenId | undefined
  >()
})
