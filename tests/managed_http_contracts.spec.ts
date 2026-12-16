import { test } from '@japa/runner'
import type {
  ManagedQueries,
  ManagedRequestBodies,
  ManagedSuccessBodies,
} from '../src/http/contract_types.ts'
import type { ManagedEndpointName } from '../src/http/route_types.ts'

test('declares a success body, request body and query contract for every managed endpoint', ({
  expectTypeOf,
}) => {
  expectTypeOf<Exclude<ManagedEndpointName, keyof ManagedSuccessBodies>>().toBeNever()
  expectTypeOf<Exclude<keyof ManagedSuccessBodies, ManagedEndpointName>>().toBeNever()
  expectTypeOf<Exclude<ManagedEndpointName, keyof ManagedRequestBodies>>().toBeNever()
  expectTypeOf<Exclude<keyof ManagedRequestBodies, ManagedEndpointName>>().toBeNever()
  expectTypeOf<Exclude<ManagedEndpointName, keyof ManagedQueries>>().toBeNever()
  expectTypeOf<Exclude<keyof ManagedQueries, ManagedEndpointName>>().toBeNever()
})
