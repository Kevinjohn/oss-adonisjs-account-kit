import type { HttpContext } from '@adonisjs/core/http'

/** Example application data for verified accounts. */
export default class ReportsController {
  async index({ response }: HttpContext) {
    return response.ok({ reports: [] })
  }
}
