import type { AccountUser, Trx } from '@kevinjohn/adonisjs-account-kit'

/** Adds the user's application roles to their account export. */
export async function exportAccountData(user: AccountUser, trx: Trx) {
  const rows: Array<{ role: string }> = await trx
    .from('role_assignments')
    .select('role')
    .where('user_id', user.id)
  return { roles: rows.map((row) => row.role) }
}
