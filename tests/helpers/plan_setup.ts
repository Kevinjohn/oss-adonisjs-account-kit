import { parseSetupChoices } from '../../src/setup/parse.ts'
import { planParsedSetup } from '../../src/setup/plan.ts'

export async function planSetup(
  input: unknown,
  state: Parameters<typeof planParsedSetup>[1],
  options: Parameters<typeof planParsedSetup>[2] = {}
) {
  return planParsedSetup(parseSetupChoices(input), state, options)
}
