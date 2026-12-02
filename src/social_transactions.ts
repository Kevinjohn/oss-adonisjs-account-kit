// The stored OAuth states and the registration continuation they can produce.
import { isClientChallenge } from './client_challenge.ts'
import { consumeRows } from './consume_rows.ts'
import { E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID } from './errors.ts'
import { isSensitivePurpose } from './social_enums.ts'
import { isSocialProviderName } from './social_providers.ts'
import { readSqlTimestamp } from './social_shared.ts'
import { hashToken, isTokenShaped } from './tokens.ts'
import type { SensitivePurpose, SocialProviderName, Trx, UserId } from './types.ts'

interface StoredState {
  provider: SocialProviderName
  client_challenge: string
  created_at: string | Date
}

export type SocialTransaction = StoredState &
  (
    | { intent: 'login'; user_id: null }
    | { intent: 'link'; user_id: UserId; proof_hash: string | null }
    | {
        intent: 'reauth'
        user_id: UserId
        purpose: SensitivePurpose
        credential_revision: string | null
      }
    | { intent: 'confirm'; user_id: UserId; verification_hash: string }
    | {
        intent: 'registration'
        user_id: null
        provider_user_id: string
        email: string | null
        email_verified: boolean
        name: string | null
        nickname: string | null
        avatar_url: string | null
      }
  )

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

/** Decode the intent and required columns, including rows from schemas predating the CHECK. */
export function readSocialTransaction(row: Record<string, unknown> | undefined): SocialTransaction {
  if (
    !row ||
    !isSocialProviderName(row.provider) ||
    !isClientChallenge(row.client_challenge) ||
    !(typeof row.created_at === 'string' || row.created_at instanceof Date)
  )
    throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
  const common = {
    provider: row.provider,
    client_challenge: row.client_challenge,
    created_at: row.created_at,
  }
  const userId = row.user_id
  const hasUser = typeof userId === 'string' || typeof userId === 'number'
  const hasNoProfile = [
    row.provider_user_id,
    row.email,
    row.email_verified,
    row.name,
    row.nickname,
    row.avatar_url,
  ].every((value) => value === null)
  const {
    intent,
    purpose,
    proof_hash: proofHash,
    verification_hash: verificationHash,
    credential_revision: credentialRevision,
  } = row
  switch (intent) {
    case 'login':
      if (
        userId === null &&
        hasNoProfile &&
        purpose === null &&
        proofHash === null &&
        verificationHash === null &&
        credentialRevision === null
      )
        return { ...common, intent, user_id: null }
      break
    case 'link':
      if (
        hasUser &&
        hasNoProfile &&
        purpose === null &&
        nullableString(proofHash) &&
        verificationHash === null &&
        credentialRevision === null
      )
        return { ...common, intent, user_id: userId, proof_hash: proofHash }
      break
    case 'reauth':
      if (
        hasUser &&
        hasNoProfile &&
        isSensitivePurpose(purpose) &&
        proofHash === null &&
        verificationHash === null &&
        nullableString(credentialRevision)
      )
        return {
          ...common,
          intent,
          user_id: userId,
          purpose,
          credential_revision: credentialRevision,
        }
      break
    case 'confirm':
      if (
        hasUser &&
        hasNoProfile &&
        purpose === null &&
        proofHash === null &&
        typeof verificationHash === 'string' &&
        credentialRevision === null
      )
        return { ...common, intent, user_id: userId, verification_hash: verificationHash }
      break
    case 'registration': {
      const {
        provider_user_id: subject,
        email,
        email_verified: emailVerified,
        name,
        nickname,
        avatar_url: avatarUrl,
      } = row
      const verified = emailVerified === true || emailVerified === 1
      if (
        userId === null &&
        purpose === null &&
        proofHash === null &&
        verificationHash === null &&
        credentialRevision === null &&
        typeof subject === 'string' &&
        subject.length > 0 &&
        nullableString(email) &&
        (verified ? email !== null : emailVerified === false || emailVerified === 0) &&
        nullableString(name) &&
        nullableString(nickname) &&
        nullableString(avatarUrl)
      )
        return {
          ...common,
          intent,
          user_id: null,
          provider_user_id: subject,
          email,
          email_verified: verified,
          name,
          nickname,
          avatar_url: avatarUrl,
        }
      break
    }
  }
  throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
}

export async function consumeState(trx: Trx, state: string): Promise<SocialTransaction> {
  if (!isTokenShaped(state)) throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
  const rows = await consumeRows<Record<string, unknown>>(
    trx,
    'social_transactions',
    { hash: hashToken(state) },
    readSqlTimestamp(trx)
  )
  if (rows.length !== 1) throw new E_ACCOUNT_KIT_SOCIAL_TRANSACTION_INVALID()
  return readSocialTransaction(rows[0])
}
