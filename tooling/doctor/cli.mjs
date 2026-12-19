#!/usr/bin/env node
import { runDoctor, UsageError, usage } from './doctor.mjs'
import { ProbeUrlError } from './probes.mjs'

try {
  const { exitCode, output } = await runDoctor(process.argv.slice(2))
  process.stdout.write(output)
  process.exitCode = exitCode
} catch (error) {
  // These messages are fixed text; parseArgs errors quote only option names.
  const known =
    error instanceof UsageError ||
    error instanceof ProbeUrlError ||
    String(error?.code).startsWith('ERR_PARSE_ARGS')
  process.stderr.write(
    `${known ? error.message : 'The doctor could not finish.'}\n\n${usage}`,
  )
  process.exitCode = 2
}
