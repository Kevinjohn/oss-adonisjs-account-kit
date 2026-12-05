import { randomUUID } from 'node:crypto'
import app from '@adonisjs/core/services/app'
import { Database } from '@adonisjs/lucid/database'
import { notifications } from '#services/account_kit_notifications'

const table = 'account_kit_outbox'
const claimLeaseMs = 5 * 60_000
const deliveryFailed = 'delivery_failed'

/**
 * Sends one committed credential-change notice within the claim lease. The receiver must
 * deduplicate by operation ID, including retries after a worker stops after sending.
 */
export type DeliverCredentialNotice = (
  operationId: string,
  operation: string,
  recipient: string
) => Promise<void>

type PendingNotice = {
  id: number
  operation_id: string
  operation: string
  recipient_email: string
  last_error: string | null
}

type NoticeClaim = { kind: 'claimed'; value: string } | { kind: 'skipped' }

/** The fixed-width deadline sorts chronologically. A claim plus its UUID fits in 64 characters. */
function claimPrefix(deadline: number): string {
  return `claim:${String(deadline).padStart(16, '0')}:`
}

async function claimNotice(db: Database, notice: PendingNotice): Promise<NoticeClaim> {
  const value = claimPrefix(Date.now() + claimLeaseMs) + randomUUID()
  const pending = db.from(table).where('id', notice.id).whereNull('sent_at')
  if (notice.last_error === null) pending.whereNull('last_error')
  else pending.where('last_error', notice.last_error)

  const updated = await pending.update({ last_error: value })
  if (Number(updated) === 1) return { kind: 'claimed', value }
  return { kind: 'skipped' }
}

/** The example's in-memory delivery, with its simulated worker interruption for tests. */
async function deliverToNotifications(operationId: string, operation: string, recipient: string) {
  await notifications.deliverCredentialNotice(operationId, operation, recipient)
  if (notifications.crashAfterOutboxSend) {
    notifications.crashAfterOutboxSend = false
    throw new Error('simulated worker interruption after idempotent delivery')
  }
}

/** Deliver committed credential-change notices and keep failed work pending for retry. */
export async function dispatchAccountKitOutbox(
  limit = 100,
  deliver: DeliverCredentialNotice = deliverToNotifications
): Promise<number> {
  const db = await app.container.make(Database)
  const expiredBefore = claimPrefix(Date.now() + 1)
  const pending: PendingNotice[] = await db
    .from(table)
    .whereNull('sent_at')
    .where((eligible) =>
      eligible
        .whereNull('last_error')
        .orWhere('last_error', deliveryFailed)
        .orWhere((claim) =>
          claim.where('last_error', 'like', 'claim:%').where('last_error', '<', expiredBefore)
        )
    )
    .orderBy('id', 'asc')
    .limit(limit)

  let delivered = 0
  for (const row of pending) {
    const claim = await claimNotice(db, row)
    if (claim.kind === 'skipped') continue

    // The claim is committed before the transport is called. Only its owner settles the row.
    const owned = () =>
      db.from(table).where('id', row.id).whereNull('sent_at').where('last_error', claim.value)
    try {
      await deliver(row.operation_id, row.operation, row.recipient_email)
    } catch (error) {
      await owned().update({
        attempts: db.raw('attempts + 1'),
        last_error: deliveryFailed,
      })
      throw new Error('Account-kit outbox delivery failed', { cause: error })
    }
    const updated = await owned().update({ sent_at: new Date(), last_error: null })
    delivered += Number(updated)
  }
  return delivered
}
