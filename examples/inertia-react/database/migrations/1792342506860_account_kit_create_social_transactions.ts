import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'social_transactions'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      table.string('hash', 64).notNullable().unique()
      table.string('provider', 64).notNullable()
      table.string('intent', 16).collate('utf8mb4_0900_bin').notNullable()
      table
        .string('purpose', 32)
        .collate('utf8mb4_0900_bin')
        .nullable()
        .checkIn(
          [
            'social_link',
            'social_unlink',
            'password_change',
            'email_change',
            'account_export',
            'account_delete',
          ],
          'social_transactions_purpose_check'
        )
      table.string('client_challenge', 43).notNullable()
      table.string('verification_hash', 64).nullable()
      table.string('proof_hash', 64).nullable()
      table.string('credential_revision', 40).nullable()
      table
        .integer('user_id')
        .unsigned()
        .nullable()
        .references('id')
        .inTable('users')
        .onDelete('CASCADE')
      table.string('provider_user_id', 255).collate('utf8mb4_0900_bin').nullable()
      table.string('email', 254).nullable()
      table.boolean('email_verified').nullable()
      table.string('name', 255).nullable()
      table.string('nickname', 255).nullable()
      table.string('avatar_url', 2048).nullable()
      table.check(
        [
          '(',
          "(intent = 'login' AND user_id IS NULL AND purpose IS NULL AND verification_hash IS NULL AND proof_hash IS NULL AND credential_revision IS NULL)",
          "OR (intent = 'link' AND user_id IS NOT NULL AND purpose IS NULL AND verification_hash IS NULL AND credential_revision IS NULL)",
          "OR (intent = 'reauth' AND user_id IS NOT NULL AND purpose IS NOT NULL AND verification_hash IS NULL AND proof_hash IS NULL)",
          "OR (intent = 'confirm' AND user_id IS NOT NULL AND purpose IS NULL AND verification_hash IS NOT NULL AND proof_hash IS NULL AND credential_revision IS NULL)",
          "OR (intent = 'registration' AND user_id IS NULL AND purpose IS NULL AND verification_hash IS NULL AND proof_hash IS NULL AND credential_revision IS NULL)",
          ') AND (',
          "(intent = 'registration' AND provider_user_id IS NOT NULL AND provider_user_id <> ''",
          'AND email_verified IS NOT NULL AND email_verified IN (FALSE, TRUE)',
          'AND (email_verified = FALSE OR email IS NOT NULL))',
          "OR (intent <> 'registration' AND provider_user_id IS NULL AND email IS NULL AND email_verified IS NULL",
          'AND name IS NULL AND nickname IS NULL AND avatar_url IS NULL)',
          ')',
        ].join(' '),
        [],
        'social_transactions_state_check'
      )
      table.timestamp('expires_at', { useTz: true, precision: 3 }).notNullable()
      table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
