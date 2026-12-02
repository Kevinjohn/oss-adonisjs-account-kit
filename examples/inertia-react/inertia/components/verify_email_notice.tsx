import { usePage } from '@inertiajs/react'
import { Form } from '@adonisjs/inertia/react'

/**
 * New accounts are limited until they are claimed. `kit.authentication.requireActive` gates that
 * state. The notice shows whether the sign-in address still needs confirmation.
 */
export default function VerifyEmailNotice() {
  const { emailVerified } = usePage().props
  if (emailVerified) return null
  return (
    <div className="panel" style={{ padding: 16, marginBottom: 16 }}>
      <Form route="email_verifications.store">
        {({ processing }) => (
          <p style={{ display: 'flex', gap: 12, alignItems: 'center', margin: 0 }}>
            Confirm your email address with a verification link. Requests within one minute may
            reuse your current link.
            <button type="submit" className="btn btn--secondary btn--sm" disabled={processing}>
              Resend link
            </button>
          </p>
        )}
      </Form>
    </div>
  )
}
