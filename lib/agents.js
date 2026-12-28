// How to start Claude and Codex headless, how any other agent hands in its result, and how to read what came out.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'










const str = { type: 'string' }
/** The transitions the agent itself chooses between. A person chooses at a gate. */
export const choices = (s       , start         ) => ((start || !s.gate) && s.edges.length > 1 ? s.edges : [])
const cardSchema = (stages          ) => {
  const properties = { title: str, description: str, after: { type: 'array', items: str }, ...(stages.length ? { stage: { type: 'string', enum: stages } } : {}) }
  return { type: 'object', additionalProperties: false, required: Object.keys(properties), properties }
}
/** What the agent has to return at the end of a stage. */
export function schemaOf(s       , start = false) {
  const next = choices(s, start).map((e) => e.stage)
  const properties = {
    outcome: { type: 'string', enum: ['succeeded', 'question', 'failed'] }, summary: str, question: str, recommendation: str,
    options: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['label', 'detail'], properties: { label: str, detail: str } } },
    ...(next.length ? { next: { type: 'string', enum: [...next, ''] } } : {}), ...(s.document ? { document: str } : {}),
    ...(s.cards ? { cards: { type: 'array', items: cardSchema(s.cards.stages) } } : {}),
  }
  // Codex wants every field named as required. Claude may leave the options out.
  return { type: 'object', additionalProperties: false, required: Object.keys(properties).filter((k) => k !== 'options' || s.worker.agent === 'codex'), properties }
}
/** A question as it stands on the card. The page offers what is under "Options" as buttons. */
export function questionText(r         ) {
  const line = (s        ) => s.replace(/\s+/g, ' ').replaceAll('*', '').trim()
  const options = (Array.isArray(r.options) ? r.options : []).filter((o) => o?.label?.trim()).map((o) => `- **${line(o.label)}**: ${line(o.detail ?? '')}`)
  return r.question.trim() + (options.length > 1 ? `\n\n**Options:**\n${options.join('\n')}` : '') + (r.recommendation ? `\n\n**Recommended:** ${r.recommendation.trim()}` : '')
}

/** Agents the factory starts itself, with exactly the access a stage needs. Orca starts all others. */
export const isDirect = (agent           ) => agent === 'claude' || agent === 'codex'
/** Where an agent that Orca started finds its task and leaves its result, in its worktree. Git ignores the folder. */
export const BOX = '.factory-run'
export const boxPrompt = (prompt        , schema        , readOnly         ) => `${prompt}

# How to hand in the result
${readOnly ? 'This stage only reads. Do not change, create or delete any file except the result: other changes are undone.\n' : ''}Nobody watches this session, so do not ask here. A question goes in the result.
As the very last thing you do, write the structured result to the file \`${BOX}/result.json\`: one JSON object, with nothing around it, that fits this JSON Schema:
${JSON.stringify(schema)}
`
/** What is wrong with a value, or null. Knows just what schemaOf uses. */
function misfit(schema      , x         , at        )                {
  if (schema.type === 'string') return typeof x !== 'string' ? `${at} must be text` : schema.enum && !schema.enum.includes(x) ? `${at} must be one of ${schema.enum.map((e        ) => JSON.stringify(e)).join(', ')}` : null
  if (schema.type === 'array') return Array.isArray(x) ? x.map((v, i) => misfit(schema.items, v, `${at}[${i}]`)).find(Boolean) ?? null : `${at} must be a list`
  if (!x || typeof x !== 'object' || Array.isArray(x)) return `${at} must be an object`
  const o = x        , missing = schema.required.find((k        ) => o[k] === undefined)
  return missing ? `${at} has no "${missing}"` : Object.keys(o).filter((k) => Object.hasOwn(schema.properties, k)).map((k) => misfit(schema.properties[k], o[k], `${at}.${k}`)).find(Boolean) ?? null
}
/** The result an agent left in a file. Fields it left out are empty, and ones nobody asked for are dropped. */
export function readResult(text        , schema        )                              {
  const { required, properties } = schema
  let x
  try { x = JSON.parse(text.trim().replace(/^```(?:json)?\n([\s\S]*)\n```$/, '$1')) } catch { return { error: 'The result is not valid JSON' } }
  if (!x || typeof x !== 'object' || Array.isArray(x)) return { error: 'The result is not a JSON object' }
  const r       = Object.fromEntries(Object.entries(x).filter(([k, v]) => Object.hasOwn(properties, k) && v != null))
  for (const k of required) if (properties[k].type === 'string' && k !== 'outcome' && k !== 'summary') r[k] ??= ''
  const wrong = misfit(schema, r, 'result')
  return wrong ? { error: `The result does not fit: ${wrong}` } : r
}

/** The command line. The prompt goes to stdin, so it never shows in the process list. */
export function command(w        , o                                                                                          )           {
  const { dir, session, allowed } = o
  if (w.agent === 'claude') {
    // Only the project's own settings, instructions and skills count, so a run is the same whoever's account it uses.
    // --setting-sources alone still loads the person's own CLAUDE.md and memory.
    const settings = { claudeMdExcludes: [`${process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude')}/**`], autoMemoryEnabled: false }
    return [o.bin ?? 'claude', '-p', ...(w.model ? ['--model', w.model] : []), ...(w.effort ? ['--effort', w.effort] : []), '--output-format', 'stream-json', '--verbose', '--setting-sources', 'project',
      '--settings', JSON.stringify(settings), '--strict-mcp-config',
      // A read-only worker can look around, and anything else is refused.
      ...(w.web ? ['--tools', 'WebSearch,WebFetch', '--permission-mode', 'dontAsk', '--allowedTools', 'WebSearch', 'WebFetch'] : w.readOnly ? ['--tools', 'Bash,Read', '--permission-mode', 'dontAsk'] : ['--tools', 'Bash,Read,Edit,Write,Skill', '--permission-mode', 'acceptEdits']), ...(allowed.length && !w.readOnly ? ['--allowedTools', ...allowed.map((x) => `Bash(${x})`)] : []),
      '--json-schema', JSON.stringify(o.schema), ...(session ? ['--resume', session] : [])]
  }
  const schema = path.join(dir, 'schema.json')
  fs.writeFileSync(schema, JSON.stringify(o.schema))
  const opts = ['--ignore-user-config', ...(w.model ? ['-m', w.model] : []), ...(w.effort ? ['-c', `model_reasoning_effort="${w.effort}"`] : []), '-c', `sandbox_mode="${w.readOnly ? 'read-only' : 'workspace-write'}"`, '--json', '--output-schema', schema]
  return [o.bin ?? 'codex', 'exec', ...(session ? ['resume', ...opts, session] : opts), '-']
}


const USED_UP = /hit your .*limit|usage limit reached|out of (usage )?credits/i
/** When a used-up account can go on. Without a usable time, it is tried again after a while. */
function until(at               , now = Date.now()) { return new Date(at && at > now ? at : now + (at ? 5 : 30) * 60_000).toISOString() }
/** Codex says it in words: "try again at 3:05 PM", or with a date in front. */
function timeIn(text        )                {
  const m = /try again at (?:(\w{3,9} \d{1,2})(?:st|nd|rd|th)?,? (\d{4}),? )?(\d{1,2}:\d{2}(?: ?[AP]M)?)/i.exec(text)
  if (!m) return null
  const t = Date.parse(`${m[1] ? `${m[1]} ${m[2]}` : new Date().toDateString()} ${m[3]}`)
  return Number.isNaN(t) ? null : m[1] || t > Date.now() ? t : t + 86_400_000
}
export function events(out        )         {
  return out.split('\n').flatMap((l) => { if (!l.startsWith('{')) return []; try { return [JSON.parse(l)        ] } catch { return [] } })
}

export function parse(agent           , out        )         {
  const ev = events(out)
  if (agent === 'claude') {
    const r = ev.findLast((e) => e.type === 'result'), rate = ev.findLast((e) => e.type === 'rate_limit_event')?.rate_limit_info
    const spent = rate?.status === 'rejected' || rate?.isUsingOverage === true, resets = Number(rate?.resetsAt) * 1000 || null
    const session = ev.find((e) => e.session_id)?.session_id ?? null
    if (!r) return { result: null, session, usage: null, error: 'The agent ended without a result', limit: spent ? until(resets) : null }
    const result = isOutcome(r.structured_output) ? r.structured_output : null
    const error = r.is_error || !result ? String(r.result ?? r.subtype ?? 'No usable result') : null
    const limit = rate?.isUsingOverage === true || (error && (spent || USED_UP.test(error))) ? until(resets) : null
    return { result, session, usage: { ...r.usage, cost_usd: r.total_cost_usd }, error, limit }
  }
  if (agent !== 'codex') {
    // The factory checked the result before it was put here.
    let r          = null
    try { r = JSON.parse(out) } catch { /* reported below */ }
    return { result: isOutcome(r) ? r : null, session: null, usage: null, error: isOutcome(r) ? null : 'The agent ended without a result', limit: null }
  }
  const last = ev.findLast((e) => e.type === 'item.completed' && e.item?.type === 'agent_message')?.item.text
  let result          = null
  try { result = JSON.parse(last) } catch { /* reported below */ }
  const failed = ev.findLast((e) => e.type === 'turn.failed' || e.type === 'error')
  const error = isOutcome(result) ? null : String(failed?.error?.message ?? failed?.message ?? 'The agent ended without a usable result')
  return {
    result: isOutcome(result) ? result : null, session: ev.find((e) => e.type === 'thread.started')?.thread_id ?? null,
    usage: ev.findLast((e) => e.type === 'turn.completed')?.usage ?? null,
    error, limit: error && USED_UP.test(error) ? until(timeIn(error)) : null,
  }
}
const isOutcome = (x     )               => !!x && ['succeeded', 'question', 'failed'].includes(x.outcome) && typeof x.summary === 'string'

/** The last things a run's agent did, from the files on the computer it works on. */
export function logOf(agent           , dir        )           {
  const read = (f        ) => { try { return fs.readFileSync(path.join(dir, f), 'utf8') } catch { return '' } }
  return (isDirect(agent) ? events(read('out')).flatMap(activity) : read('said').split('\n').filter(Boolean)).slice(-12)
}
/** One readable line per thing the agent did, for the terminal and the card. */
export function activity(e      )           {
  const short = (s         ) => { const l = String(s ?? '').replace(/\s+/g, ' ').trim(); return l.length > 160 ? l.slice(0, 157) + '...' : l }
  if (e.type === 'assistant') {
    return (e.message?.content ?? []).flatMap((c      ) => {
      if (c.type === 'text' && c.text.trim()) return [short(c.text)]
      if (c.type !== 'tool_use' || c.name === 'StructuredOutput') return []
      const i = c.input ?? {}
      return [`${c.name}: ${short(i.command ?? (i.file_path ? path.basename(i.file_path) : i.pattern ?? i.description ?? ''))}`]
    })
  }
  if (e.type === 'item.completed') {
    const i = e.item ?? {}
    if (i.type === 'command_execution') return [`Run: ${short(i.command)}`]
    if (i.type === 'file_change') return [`Edit: ${(i.changes ?? []).map((c      ) => path.basename(c.path)).join(', ')}`]
    if (i.type === 'agent_message' && !i.text.startsWith('{')) return [short(i.text)]
  }
  return []
}
