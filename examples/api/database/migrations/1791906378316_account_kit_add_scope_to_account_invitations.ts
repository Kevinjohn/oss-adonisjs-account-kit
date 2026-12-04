import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'account_invitations'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('scope', 255).notNullable().defaultTo('')
      table.dropUnique(['email'])
      table.unique(['email', 'scope'])
    })
  }

  // Rolling back fails while an address has pending invitations in more than one scope. The email
  // index is added before the (email, scope) index is dropped, so on a database whose DDL does not
  // roll back (MySQL) a failed rollback still leaves invitations unique per scope. A migration
  // generated before this order was fixed may have dropped the (email, scope) index when its
  // rollback failed: add that index back first, then keep one pending invitation per address
  // before rolling back again.
  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.unique(['email'])
      table.dropUnique(['email', 'scope'])
      table.dropColumn('scope')
    })
  }
}
