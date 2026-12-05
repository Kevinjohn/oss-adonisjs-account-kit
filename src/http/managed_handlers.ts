import type {} from '@adonisjs/core/providers/vinejs_provider'
import { managedSocialHandlers } from './social.ts'
import { authenticationHandlers } from './handlers_authentication.ts'
import { emailPasswordManagementHandlers } from './handlers_email_password_management.ts'
import { emailVerificationHandlers } from './handlers_email_verification.ts'
import { accountDataHandlers } from './handlers_account_data.ts'
import { invitationHandlers } from './handlers_invitations.ts'
import { magicLinkHandlers } from './handlers_magic_link.ts'
import { passwordResetHandlers } from './handlers_password_reset.ts'
import { registrationHandlers } from './handlers_registration.ts'
import { sessionManagementHandlers } from './handlers_session_management.ts'
import type { ManagedEndpointName } from './routes.ts'
import type { ManagedHandler } from './managed_types.ts'

/** One handler per endpoint: a route added to routes.ts without a handler does not compile. */
export const managedHandlers: Record<ManagedEndpointName, ManagedHandler> = {
  ...authenticationHandlers,
  ...registrationHandlers,
  ...passwordResetHandlers,
  ...magicLinkHandlers,
  ...emailVerificationHandlers,
  ...emailPasswordManagementHandlers,
  ...invitationHandlers,
  ...managedSocialHandlers,
  ...sessionManagementHandlers,
  ...accountDataHandlers,
}
