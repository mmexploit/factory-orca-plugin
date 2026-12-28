// Shows an agent's JSON event stream as readable lines in its Orca terminal.
import { createInterface } from 'node:readline'
import { activity, events } from './agents.js'

for await (const line of createInterface({ input: process.stdin })) {
  const [e] = events(line)
  if (!e) { if (line.trim()) console.log(line); continue }
  for (const a of activity(e)) console.log(a)
  if (e.type === 'result') console.log(`== ${e.structured_output?.outcome ?? e.result ?? e.subtype}: ${e.structured_output?.summary ?? ''}`)
}
