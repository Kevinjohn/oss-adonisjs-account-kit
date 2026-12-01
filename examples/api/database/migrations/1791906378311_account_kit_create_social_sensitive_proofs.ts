import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'social_sensitive_proofs'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table.string('hash', 64).notNullable().unique()
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table
        .string('purpose', 32)
        .collate('utf8mb4_0900_bin')
        .notNullable()
        .checkIn(
          [
            'social_link',
            'social_unlink',
            'password_change',
            'email_change',
            'account_export',
            'account_delete',
          ],
          'social_sensitive_proofs_purpose_check'
        )
      table.string('credential_revision', 40).nullable()
      table.timestamp('expires_at', { useTz: true, precision: 3 }).notNullable()
      table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
      table.index(['user_id', 'purpose'])
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
