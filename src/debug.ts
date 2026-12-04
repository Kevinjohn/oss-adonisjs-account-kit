import { debuglog } from 'node:util'

export const debugTransaction = debuglog('account-kit:transaction')
export const debugVerificationResend = debuglog('account-kit:verification-resend')
export const debugLoginThrottle = debuglog('account-kit:login-throttle')
export const debugBreachedPassword = debuglog('account-kit:breached-password')
