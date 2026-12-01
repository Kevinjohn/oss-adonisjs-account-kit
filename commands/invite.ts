import { BaseCommand, args, flags } from '@adonisjs/core/ace'
import { invitationRoleLength, invitationScopeLength } from '../src/invitation_input.ts'
import { AccountKit } from '../src/account_kit.ts'
import type { OperatorInviteResult } from '../src/types.ts'
import {
  completeOperatorCommand,
  issuedOperatorOutcome,
  operatorFailure,
  reportOperatorOutcome,
  type OperatorOutcome,
} from './operator_output.ts'

/** Operator invitation: no actor authorization, replaces the pending invitation for this address and scope. */
export default class InviteAccount extends BaseCommand {
  static commandName = 'account-kit:invite'
  static description =
    'Invite an email address as an operator, replacing the pending invitation for the same address and scope'
  static options = { startApp: true }

  @args.string({ description: 'Email address to invite' })
  declare email: string

  @flags.string({
    description: `Role stored on the invitation (${invitationRoleLength.minLength}-${invitationRoleLength.maxLength} characters)`,
    required: true,
  })
  declare role: string

  @flags.string({
    description: `Team or workspace the invitation is for (${invitationScopeLength.minLength}-${invitationScopeLength.maxLength} characters)`,
  })
  declare scope?: string

  @flags.boolean({ description: 'Print the acceptance link instead of emailing it' })
  declare print: boolean

  declare result: OperatorInviteResult | undefined
  #outcome: OperatorOutcome = { kind: 'pending' }

  get failure(): string | null {
    return operatorFailure(this.#outcome)
  }

  /** @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed. */
  async run(): Promise<OperatorInviteResult> {
    const kit = await this.app.container.make(AccountKit)
    const result = await kit.operator.invite({
      email: this.email,
      role: this.role,
      scope: this.scope,
      deliver: this.print ? 'print' : 'send',
    })
    this.#outcome = issuedOperatorOutcome(result)
    reportOperatorOutcome(
      this,
      this.#outcome,
      {
        id: result.invitation.id,
        email: result.invitation.email,
        role: result.invitation.role,
        scope: result.invitation.scope,
        expiresAt: result.invitation.expiresAt.toISO(),
      },
      'Invitation'
    )
    return result
  }

  completed(): boolean {
    const failure = completeOperatorCommand(this, this.#outcome)
    if (!failure) return false
    this.#outcome = failure
    return true
  }
}
