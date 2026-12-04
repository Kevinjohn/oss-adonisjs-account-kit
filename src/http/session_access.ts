/** Access to the request's AdonisJS session, where managed session flows keep server-side state. */
import type { HttpContext } from '@adonisjs/core/http'
import { InvalidArgumentsException } from '@adonisjs/core/exceptions'

/** The part of `ctx.session` the managed flows read and write. */
export interface RequestSession {
  get(key: string): unknown
  put(key: string, value: unknown): void
  forget(key: string): void
}

/** The request's session, or `undefined` when session middleware is not installed. */
export function getOptionalSession(context: HttpContext): RequestSession | undefined {
  const value = (context as HttpContext & { session?: RequestSession }).session
  return value &&
    typeof value.get === 'function' &&
    typeof value.put === 'function' &&
    typeof value.forget === 'function'
    ? value
    : undefined
}

/** The request's session; throws `message` when session middleware is not installed. */
export function requireSession(context: HttpContext, message: string): RequestSession {
  const value = (context as HttpContext & { session?: RequestSession }).session
  if (!value?.get || !value.put || !value.forget) throw new InvalidArgumentsException(message)
  return value
}
