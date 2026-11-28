import db from '@adonisjs/lucid/services/db'

/** Give the user the example's owner role. */
export async function grantOwner(user: { id: number | string }) {
  await db.table('role_assignments').insert({ user_id: user.id, role: 'owner' })
}
