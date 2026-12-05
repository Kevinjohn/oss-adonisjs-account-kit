import type { BaseCommand } from '@adonisjs/core/ace'
import {
  E_ACCOUNT_KIT,
  E_ACCOUNT_KIT_CAPABILITY_DISABLED,
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_POST_COMMIT,
} from '../src/errors.ts'
import type { OperatorFault } from '../src/types.ts'

export const BEARER_WARNING =
  'The printed link is a bearer secret: anyone holding it can use it until it expires. Share it only over a trusted channel.'

/** Write a warning to stderr so stdout stays parseable. */
export function writeWarning(command: BaseCommand, message: string): void {
  command.logger.logError(command.logger.prepareWarning(message))
}

const FAILURE_MESSAGES: Record<string, string> = {
  E_ACCOUNT_KIT_CAPABILITY_DISABLED: 'Check that the required capability is enabled',
  E_ACCOUNT_KIT_DELIVERY: 'The change committed but delivery failed',
  E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED: 'An account already uses that email address',
  E_ACCOUNT_KIT_INVALID_INPUT: 'Check the command arguments and options',
  E_ACCOUNT_KIT_OPERATOR: 'Operator command failed. Check configuration',
  E_ACCOUNT_KIT_POST_COMMIT: 'The change committed but a follow-up failed',
  E_ACCOUNT_KIT_USER_NOT_FOUND: 'No account uses that email address',
}

type Issuance = { kind: 'printed'; url: string } | { kind: 'sent' }

type Issued = {
  kind: 'issued'
  issuance: Issuance
  followUp: { code: string; fault: OperatorFault } | null
}

type Failed = { kind: 'failed'; code: string }

export type OperatorOutcome = { kind: 'pending' } | Issued | Failed

export function operatorFailure(outcome: OperatorOutcome): string | null {
  switch (outcome.kind) {
    case 'pending':
      return null
    case 'failed':
      return outcome.code
    case 'issued':
      return outcome.followUp?.code ?? null
  }
}

/** Report an Ace runtime failure once, leaving the original thrown value on the command. */
export function completeOperatorCommand(
  command: BaseCommand,
  outcome: OperatorOutcome
): Failed | undefined {
  // Ace sets the exit code even when the thrown value is falsy.
  if (command.exitCode === 0 || outcome.kind !== 'pending') return
  const error: unknown = command.error
  const code =
    error instanceof E_ACCOUNT_KIT || error instanceof E_ACCOUNT_KIT_CAPABILITY_DISABLED
      ? error.code
      : 'E_ACCOUNT_KIT_OPERATOR'
  const diagnosticCode = Object.hasOwn(FAILURE_MESSAGES, code) ? code : 'E_ACCOUNT_KIT_OPERATOR'
  command.logger.error(`${diagnosticCode}: ${FAILURE_MESSAGES[diagnosticCode]}`)
  return { kind: 'failed', code }
}

/** The returned URL selects print mode. A committed result can also carry a follow-up fault. */
export function issuedOperatorOutcome(result: { url?: string; fault?: OperatorFault }): Issued {
  const { url, fault } = result
  return {
    kind: 'issued',
    issuance: url === undefined ? { kind: 'sent' } : { kind: 'printed', url },
    followUp: fault
      ? {
          code:
            fault.name === E_ACCOUNT_KIT_DELIVERY.name
              ? E_ACCOUNT_KIT_DELIVERY.code
              : E_ACCOUNT_KIT_POST_COMMIT.code,
          fault,
        }
      : null,
  }
}

/** Write a single JSON result, retaining even a printed URL when a follow-up fails. */
export function reportOperatorOutcome(
  command: BaseCommand,
  outcome: Issued,
  fields: Record<string, unknown>,
  faultLabel: string,
  warnings: string[] = []
): void {
  const { issuance, followUp } = outcome
  if (issuance.kind === 'printed') writeWarning(command, BEARER_WARNING)
  for (const warning of warnings) writeWarning(command, warning)
  command.logger.log(
    JSON.stringify({
      result: issuance.kind,
      ...fields,
      ...(issuance.kind === 'printed' ? { url: issuance.url } : {}),
      ...(followUp ? { fault: followUp.fault } : {}),
    })
  )
  if (!followUp) return
  command.logger.error(
    `${followUp.code}: ${faultLabel} committed but a follow-up failed: ${followUp.fault.message}`
  )
  command.exitCode = 1
}
