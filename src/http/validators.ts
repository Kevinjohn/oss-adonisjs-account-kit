import vine from '@vinejs/vine'
import {
  invitationPageSize,
  invitationRoleLength,
  invitationScopeLength,
} from '../invitation_input.ts'
import { countPasswordCodePoints, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../password.ts'

const email = () => vine.string().trim().toLowerCase().email().maxLength(254)
const passwordLength = vine.createRule(
  (value, _, field) => {
    if (typeof value !== 'string') return
    const length = countPasswordCodePoints(value)
    if (length < MIN_PASSWORD_LENGTH)
      field.report(
        'The {{ field }} field must have at least {{ min }} characters',
        'minLength',
        field,
        {
          min: MIN_PASSWORD_LENGTH,
        }
      )
    if (length > MAX_PASSWORD_LENGTH)
      field.report(
        'The {{ field }} field must not be greater than {{ max }} characters',
        'maxLength',
        field,
        {
          max: MAX_PASSWORD_LENGTH,
        }
      )
  },
  {
    toJSONSchema(schema) {
      schema.minLength = MIN_PASSWORD_LENGTH
      schema.maxLength = MAX_PASSWORD_LENGTH
    },
  }
)
const password = () => vine.string().use(passwordLength())
const registrationData = () => vine.record(vine.any()).optional()
const proofFields = () => ({
  currentPassword: vine.string().minLength(1).optional(),
  recentProof: vine.string().minLength(1).optional(),
})

export const loginValidator = vine.compile(vine.object({ email: email(), password: vine.string() }))
export const signupValidator = vine.compile(
  vine.object({
    email: email(),
    password: password(),
    passwordConfirmation: vine.string().sameAs('password'),
    registrationData: registrationData(),
  })
)
export const proofTokenValidator = vine.compile(vine.object({ token: vine.string().minLength(1) }))
export const passwordResetRequestValidator = vine.compile(vine.object({ email: email() }))
export const magicLinkRequestValidator = vine.compile(
  vine.object({ email: email(), clientChallenge: vine.string().optional() })
)
export const magicLinkCompleteValidator = vine.compile(
  vine.object({ token: vine.string().minLength(1), verifier: vine.string().optional() })
)
export const newPasswordValidator = vine.compile(
  vine.object({
    token: vine.string().minLength(1),
    password: password(),
    passwordConfirmation: vine.string().sameAs('password'),
  })
)
export const passwordChangeValidator = vine.compile(
  vine.object({
    ...proofFields(),
    newPassword: password(),
    newPasswordConfirmation: vine.string().sameAs('newPassword'),
  })
)
export const profileUpdateValidator = vine.compile(
  vine.object({
    ...proofFields(),
    email: email().optional(),
    registrationData: registrationData(),
  })
)
const scope = () =>
  vine
    .string()
    .minLength(invitationScopeLength.minLength)
    .maxLength(invitationScopeLength.maxLength)
    .optional()
export const invitationSendValidator = vine.compile(
  vine.object({
    email: email(),
    role: vine
      .string()
      .trim()
      .minLength(invitationRoleLength.minLength)
      .maxLength(invitationRoleLength.maxLength),
    scope: scope(),
  })
)
export const invitationAcceptValidator = vine.compile(
  vine.object({
    token: vine.string().minLength(1),
    password: password(),
    passwordConfirmation: vine.string().sameAs('password'),
    registrationData: registrationData(),
  })
)
export const invitationListValidator = vine.compile(
  vine.object({
    limit: vine
      .number()
      .withoutDecimals()
      .min(invitationPageSize.minimum)
      .max(invitationPageSize.maximum)
      .optional(),
    cursor: vine.string().optional(),
    scope: scope(),
  })
)

export const socialBeginValidator = vine.compile(
  vine.object({
    intent: vine.string().optional(),
    purpose: vine.string().optional(),
    proof: vine.string().optional(),
    clientChallenge: vine.string().optional(),
  })
)
export const socialConfirmationValidator = vine.compile(
  vine.object({
    verificationToken: vine.string().minLength(1),
    clientChallenge: vine.string().optional(),
  })
)
export const socialCallbackValidator = vine.compile(
  vine.object({
    state: vine.string().minLength(1),
    code: vine.string().optional(),
    intent: vine.string().optional(),
  })
)
export const socialRegistrationValidator = vine.compile(
  vine.object({
    continuation: vine.string().minLength(1),
    email: email().optional(),
    registrationData: vine.any().optional(),
  })
)
export const socialTokenValidator = vine.compile(
  vine.object({
    code: vine.string().minLength(1),
    verifier: vine.string().minLength(43).maxLength(128),
  })
)
export const socialPasswordProofValidator = vine.compile(
  vine.object({ password: vine.string().minLength(1), purpose: vine.string().minLength(1) })
)
export const socialUnlinkValidator = vine.compile(
  vine.object({ proof: vine.string().minLength(1) })
)
export const accountProofValidator = vine.compile(vine.object(proofFields()))
