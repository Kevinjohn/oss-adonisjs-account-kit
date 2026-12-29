/** Ace and pnpm can print plain text alongside Japa's NDJSON events. */
export function assertRecipeTestResult(output: string) {
  const summaries = []
  for (const line of output.split(/\r?\n/)) {
    if (!line.includes('"aggregates"')) continue
    const event = JSON.parse(line)
    if (event?.aggregates !== undefined) summaries.push(event)
  }
  if (summaries.length !== 1) throw new Error('Expected one Japa summary')
  const { aggregates, hasError, failedTestsTitles } = summaries[0]
  if (
    !Number.isSafeInteger(aggregates?.passed) ||
    aggregates.passed < 1 ||
    aggregates.total !== aggregates.passed ||
    aggregates.failed !== 0 ||
    aggregates.regression !== 0 ||
    aggregates.skipped !== 0 ||
    aggregates.todo !== 0 ||
    hasError !== false ||
    !Array.isArray(failedTestsTitles) ||
    failedTestsTitles.length !== 0
  ) {
    throw new Error('Expected a nonempty recipe run with every test passing')
  }
}
