import { BaseCommand, flags } from '@adonisjs/core/ace'
import { resolveAccountKitConfig } from '../src/config_resolution.ts'
import { pruneExpiredWithScanStatus } from '../src/maintenance.ts'

export default class PruneAccountKit extends BaseCommand {
  static commandName = 'account-kit:prune'
  static description =
    'Remove expired password-reset, invitation, email-verification, magic-link, social authentication and session rows'
  static options = { startApp: true }

  @flags.number({ description: 'Maximum rows inspected in each batch (1–1000)' })
  declare batchSize?: number

  @flags.number({ description: 'Maximum batches scanned in one run (1–1000)' })
  declare maxBatches?: number

  @flags.boolean({ description: 'Count expired rows without deleting them' })
  declare dryRun: boolean

  async run(): Promise<void> {
    const db = await this.app.container.make('lucid.db')
    const config = await resolveAccountKitConfig(this.app)
    const { counts, scans } = await pruneExpiredWithScanStatus(
      db,
      {
        batchSize: this.batchSize,
        maxBatches: this.maxBatches,
        dryRun: this.dryRun,
      },
      config?.sessionManagement.absoluteExpiry
    )
    this.logger.info(this.dryRun ? 'Expired rows (dry run, nothing deleted)' : 'Pruned rows')
    const table = this.ui.table()
    table.head(['Table', 'Rows'])
    for (const { key, status } of scans) {
      const count = counts[key]
      const rows =
        status === 'unvisited'
          ? 'Not scanned'
          : status === 'partial'
            ? `${count} (partial)`
            : String(count)
      table.row([key, rows])
    }
    table.render()
  }
}
