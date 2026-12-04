import { getCommittedResult } from './transaction.ts'
import { E_ACCOUNT_KIT_DELIVERY, E_ACCOUNT_KIT_POST_COMMIT, isCommittedFailure } from './errors.ts'
import type { LifecycleNotification, ResolvedConfig } from './types.ts'

export interface PostCommitEffect {
  kind: 'delivery' | 'observer'
  run: () => Promise<void> | undefined
}

/** Attempt independent follow-ups in order without replaying a committed transaction. */
export async function postCommit(message: string, effects: PostCommitEffect[]): Promise<void> {
  const failures: unknown[] = []
  let observerFailed = false
  for (const effect of effects) {
    try {
      await effect.run()
    } catch (cause) {
      failures.push(cause)
      observerFailed ||= effect.kind === 'observer'
    }
  }
  if (failures.length === 0) return
  const cause = failures.length === 1 ? failures[0] : failures
  if (observerFailed) throw new E_ACCOUNT_KIT_POST_COMMIT(message, { cause })
  throw new E_ACCOUNT_KIT_DELIVERY(message, { cause })
}

/** Send a notification after commit; a failure surfaces as E_ACCOUNT_KIT_DELIVERY. */
export async function deliver(message: string, send: () => Promise<void>): Promise<void> {
  try {
    await send()
  } catch (cause) {
    throw new E_ACCOUNT_KIT_DELIVERY(message, { cause })
  }
}

const observer = (run: PostCommitEffect['run']): PostCommitEffect => ({ kind: 'observer', run })

/** Report a lifecycle event after commit; a failing hook surfaces as E_ACCOUNT_KIT_POST_COMMIT. */
export function createLifecycleEffect(
  config: Pick<ResolvedConfig, 'onLifecycleNotification'>,
  event: LifecycleNotification
): PostCommitEffect {
  return observer(() => config.onLifecycleNotification?.(event))
}

/**
 * Await a package transaction; a committed fault still yields its result.
 *
 * @throws {AggregateError} If transaction work and cleanup fail before a commit is confirmed.
 */
export async function settleCommitted<T>(
  pending: Promise<T>
): Promise<{ value: T; fault?: InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT> }> {
  try {
    return { value: await pending }
  } catch (error) {
    const saved = getCommittedResult<T>(error)
    if (!saved) throw error
    return { value: saved.value, fault: error as InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT> }
  }
}

/** Run follow-ups, then rethrow a committed fault combined with any follow-up failure. */
export async function finishCommitted(
  fault: InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT> | undefined,
  message: string,
  followUps: () => Promise<void>,
  outcome?: InstanceType<typeof E_ACCOUNT_KIT_POST_COMMIT>['outcome']
): Promise<void> {
  try {
    await followUps()
  } catch (error) {
    if (!fault) {
      if (!outcome || !isCommittedFailure(error)) throw error
      const Failure =
        error instanceof E_ACCOUNT_KIT_DELIVERY ? E_ACCOUNT_KIT_DELIVERY : E_ACCOUNT_KIT_POST_COMMIT
      throw new Failure(error.message, { cause: error.cause, outcome })
    }
    throw new E_ACCOUNT_KIT_POST_COMMIT(message, {
      cause: [fault.cause, (error as Error).cause ?? error],
      outcome,
    })
  }
  if (fault)
    throw outcome
      ? new E_ACCOUNT_KIT_POST_COMMIT(fault.message, { cause: fault.cause, outcome })
      : fault
}
