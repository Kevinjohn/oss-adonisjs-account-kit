import { compose } from '@adonisjs/core/helpers'
import { afterDelete, beforeDelete, beforeSave, beforeUpdate } from '@adonisjs/lucid/orm'
import { withSoftDeletes } from '@kevinjohn/adonisjs-lucid-soft-delete'
import LucidUser from './lucid_user.ts'

export default class SoftDeletingUser extends compose(LucidUser, withSoftDeletes) {
  static table = 'users'
  static hookCalls: string[] = []
  static observeAfterDelete?: (user: SoftDeletingUser) => Promise<void>

  @beforeDelete()
  static recordBeforeDelete() {
    this.hookCalls.push('beforeDelete')
  }

  @afterDelete()
  static async recordAfterDelete(user: SoftDeletingUser) {
    this.hookCalls.push('afterDelete')
    await this.observeAfterDelete?.(user)
  }

  @beforeSave()
  static recordSave() {
    this.hookCalls.push('beforeSave')
  }

  @beforeUpdate()
  static recordUpdate() {
    this.hookCalls.push('beforeUpdate')
  }
}
