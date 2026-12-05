import { test } from '@japa/runner'
import { RuntimeException, type Exception } from '@adonisjs/core/exceptions'
import {
  E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED,
  E_ACCOUNT_KIT,
  E_ACCOUNT_KIT_ADAPTER_CONTRACT,
  E_ACCOUNT_KIT_AUTHORIZATION,
  E_ACCOUNT_KIT_CAPABILITY_DISABLED,
  E_ACCOUNT_KIT_DELIVERY,
  E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED,
  E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED,
  E_ACCOUNT_KIT_INDIRECT_ENVIRONMENT_VALUE,
  E_INVALID_CREDENTIALS,
  E_ACCOUNT_KIT_INVALID_CONFIGURATION,
  E_ACCOUNT_KIT_INVALID_INPUT,
  E_ACCOUNT_KIT_INVALID_PROVIDERS_FLAG,
  E_ACCOUNT_KIT_INVALID_SETUP_SOURCE,
  E_ACCOUNT_KIT_INVALID_TOKEN,
  E_ACCOUNT_KIT_INVITATION_PENDING,
  E_ACCOUNT_KIT_NO_PASSWORD,
  E_ACCOUNT_KIT_POST_COMMIT,
  E_ACCOUNT_KIT_SELECTED_ENVIRONMENT_VALUE,
  E_ACCOUNT_KIT_THROTTLED,
  E_ACCOUNT_KIT_UNSUPPORTED_CONFIG_SHAPE,
  E_ACCOUNT_KIT_UNSUPPORTED_PROVIDERS_CONFIGURATION,
} from '../src/errors.ts'

test.group('account kit errors', () => {
  test('inspection denial has one generic public identity without an authorization cause', ({
    assert,
  }) => {
    const error = new E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED()
    assert.equal(error.code, 'E_ACCOUNT_KIT_ACCOUNT_ACCESS_DENIED')
    assert.equal(error.status, 403)
    assert.equal(error.message, 'Account access denied')
    assert.instanceOf(error, E_ACCOUNT_KIT)
    assert.notInstanceOf(error, E_ACCOUNT_KIT_AUTHORIZATION)
    assert.isUndefined(error.cause)
  })
  test('configuration exceptions take a cause and no code or status', ({
    assert,
    expectTypeOf,
  }) => {
    const cause = new Error('bad configuration value')
    const error = new E_ACCOUNT_KIT_INVALID_CONFIGURATION('users', 'Invalid adapter', { cause })

    assert.equal(error.code, 'E_ACCOUNT_KIT_INVALID_CONFIGURATION')
    assert.equal(error.status, 500)
    assert.equal(error.cause, cause)
    expectTypeOf<
      ConstructorParameters<typeof E_ACCOUNT_KIT_INVALID_CONFIGURATION>[2]
    >().toEqualTypeOf<{ cause?: unknown } | undefined>()
  })

  test('setup exceptions keep their code and status when a caller passes extra options', ({
    assert,
  }) => {
    const override = { code: 'E_OTHER', status: 200 }
    const setupErrors = [
      { ErrorType: E_ACCOUNT_KIT_UNSUPPORTED_PROVIDERS_CONFIGURATION, message: 'not static' },
      { ErrorType: E_ACCOUNT_KIT_UNSUPPORTED_CONFIG_SHAPE, message: 'not static' },
      { ErrorType: E_ACCOUNT_KIT_INVALID_PROVIDERS_FLAG, message: 'unsupported provider' },
      { ErrorType: E_ACCOUNT_KIT_SELECTED_ENVIRONMENT_VALUE, message: 'ambiguous' },
      { ErrorType: E_ACCOUNT_KIT_INVALID_SETUP_SOURCE, message: undefined },
      { ErrorType: E_ACCOUNT_KIT_INDIRECT_ENVIRONMENT_VALUE, message: undefined },
    ]
    for (const { ErrorType, message } of setupErrors) {
      const error: Exception = Reflect.construct(ErrorType, [message, override])
      assert.equal(error.code, ErrorType.code, ErrorType.name)
      assert.equal(error.status, 500, ErrorType.name)
      assert.equal(error.message, message ?? ErrorType.message, ErrorType.name)
    }
  })

  test('class statuses are the documented HTTP contract', ({ assert }) => {
    assert.equal(new E_INVALID_CREDENTIALS().status, 401)
    assert.equal(new E_ACCOUNT_KIT_INVALID_TOKEN().status, 400)
  })
  test('exposes stable class names and codes, retry timing, and causes', async ({ assert }) => {
    const errorTypes = [
      E_ACCOUNT_KIT_INVALID_INPUT,
      E_ACCOUNT_KIT_INVALID_TOKEN,
      E_ACCOUNT_KIT_AUTHORIZATION,
      E_ACCOUNT_KIT_IDENTITY_NOT_CONFIRMED,
      E_ACCOUNT_KIT_NO_PASSWORD,
      E_ACCOUNT_KIT_EMAIL_ALREADY_REGISTERED,
      E_ACCOUNT_KIT_INVITATION_PENDING,
      E_ACCOUNT_KIT_DELIVERY,
      E_ACCOUNT_KIT_POST_COMMIT,
      E_ACCOUNT_KIT_ADAPTER_CONTRACT,
    ]
    assert.isTrue(new E_ACCOUNT_KIT('base').code === 'E_ACCOUNT_KIT')
    for (const ErrorType of errorTypes) {
      const error = new ErrorType('operation failed')
      assert.instanceOf(error, E_ACCOUNT_KIT)
      assert.equal(error.name, ErrorType.name)
      assert.equal(error.code, ErrorType.code)
    }
    assert.equal(new E_ACCOUNT_KIT_THROTTLED(17).retryAfterSeconds, 17)
    const cause = new Error('callback failed')
    assert.equal(new E_ACCOUNT_KIT_DELIVERY('delivery failed', { cause }).cause, cause)
    assert.equal(new E_ACCOUNT_KIT_THROTTLED(17, { cause }).cause, cause)
  })
  test('exposes the translation identifier from the public error code', ({ assert }) => {
    assert.equal(new E_ACCOUNT_KIT_THROTTLED(1).identifier, 'errors.E_ACCOUNT_KIT_THROTTLED')

    class CustomThrottledError extends E_ACCOUNT_KIT_THROTTLED {
      static code = 'E_CUSTOM_THROTTLED'
    }

    assert.equal(new CustomThrottledError(1).identifier, 'errors.E_CUSTOM_THROTTLED')
  })

  test('capability disabled exception extends RuntimeException with a cause-only options constructor', ({
    assert,
    expectTypeOf,
  }) => {
    const cause = new Error('disabled in config')
    const error = new E_ACCOUNT_KIT_CAPABILITY_DISABLED('registration is disabled', { cause })
    assert.instanceOf(error, RuntimeException)
    assert.notInstanceOf(error, E_ACCOUNT_KIT)
    assert.equal(error.name, 'CapabilityDisabledException')
    assert.equal(error.code, 'E_ACCOUNT_KIT_CAPABILITY_DISABLED')
    assert.equal(error.status, 500)
    assert.equal(error.identifier, 'errors.E_ACCOUNT_KIT_CAPABILITY_DISABLED')
    assert.equal(error.message, 'registration is disabled')
    assert.equal(error.cause, cause)
    expectTypeOf<
      ConstructorParameters<typeof E_ACCOUNT_KIT_CAPABILITY_DISABLED>[1]
    >().toEqualTypeOf<ErrorOptions | undefined>()

    const overridden: Exception = Reflect.construct(E_ACCOUNT_KIT_CAPABILITY_DISABLED, [
      undefined,
      { code: 'E_OTHER', status: 200 },
    ])
    assert.equal(overridden.code, 'E_ACCOUNT_KIT_CAPABILITY_DISABLED')
    assert.equal(overridden.status, 500)
    assert.equal(overridden.message, 'CapabilityDisabledException')
  })
})
