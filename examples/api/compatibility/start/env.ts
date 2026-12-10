import { Env } from '@adonisjs/core/env'

/** Stand-in that `configure` adds its environment validations to; the fixture never loads it. */
export default await Env.create(new URL('../', import.meta.url), {})
