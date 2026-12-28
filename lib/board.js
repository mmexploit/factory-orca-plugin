// The board's rules. The page saves whole boards, so what a person did is worked out here by comparing versions.
// The page's own code (normalize, canonical, serialize) is mirrored, so both sides write the same text.
import { createHash, randomUUID } from 'node:crypto'



export const STATES = ['proposed', 'todo', 'doing', 'review', 'done']

/** queued: its stage starts when there is room. waiting: for an answer. gate: for a person's approval of the stage's result. cards: for the cards it handed out. */

/** The card's app, once somebody asked to see it. */

/** What the factory shows on a card. Only the service writes it. */





















/** A change that breaks the board's rules. The message is shown to the person. */
export class Refused extends Error {}

const isObj = (x         )                               => typeof x === 'object' && x !== null && !Array.isArray(x)
const key = (id        ) => id.toUpperCase()
const text = (v         ) => (typeof v === 'string' ? v : '')

export const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
export const emptyBoard = (title        )        => ({ kanvas: 1, title, groups: [], tasks: [] })
export const findTask = (b       , id        ) => b.tasks.find((t) => key(t.id) === key(id))
export const findCard = (b       , uid        ) => b.tasks.find((t) => t.factory?.uid === uid)
export const isReady = (b       , t      ) => t.deps.every((d) => findTask(b, d)?.state === 'done')

/** Every task `t` waits for, however far back, nearest first. */
export function upstream(b       , t      )         {
  const seen = new Set      (), queue = [t]
  for (const x of queue) for (const d of x.deps) { const dep = findTask(b, d); if (dep && dep !== t && !seen.has(dep)) { seen.add(dep); queue.push(dep) } }
  return [...seen]
}
const open = (t      ) => t.state !== 'review' && t.state !== 'done'
/** YOLO stops before this task until a person starts it. */
export const isHeld = (t      ) => !!t.yolo_before && open(t) && !t.factory?.released
/** Tasks YOLO finishes without a review: all that a YOLO task, or one YOLO stops before, depends on. Never those tasks themselves
 *  (unless another YOLO task needs them) nor any task YOLO stops before. Mirrors yoloCoverIn in the page. */
export function yoloCovered(b       )            {
  const stops = b.tasks.filter((t) => t.yolo_before && open(t)), out = new Set      ()
  for (const t of b.tasks) if ((t.yolo && open(t)) || stops.includes(t)) for (const d of upstream(b, t)) if (!stops.includes(d)) out.add(d)
  return out
}

/** Asks for a conflict check of every pull request that may still be open. */
export function checkConflicts(b       ) {
  for (const t of b.tasks) if ((t.state === 'review' || t.state === 'done') && t.factory?.pr && !t.factory.settled) t.factory.update = true
}

export function parseBoard(source        )        {
  let raw
  try { raw = JSON.parse(source) } catch { throw new Refused('The board is not valid JSON') }
  if (!isObj(raw) || !Array.isArray(raw.tasks) || !Array.isArray(raw.groups ?? [])) throw new Refused('Expected a board with its task list')
  const groups = ((raw.groups ?? [])             ).filter(isObj).map((g) => ({ id: text(g.id), name: text(g.name) || text(g.id) }))
  const tasks = raw.tasks.filter(isObj).map((t) => {
    const out       = {
      id: text(t.id), title: text(t.title), state: (t.state || 'todo')         , group: text(t.group) || null,
      deps: Array.isArray(t.deps) ? t.deps.map(String) : [], desc: text(t.desc),
      notes: (Array.isArray(t.notes) ? t.notes : []).filter(isObj).map((n) => {
        const note       = { at: text(n.at), by: text(n.by), text: text(n.text) }
        if (text(n.who)) note.who = text(n.who)
        if (text(n.edited)) note.edited = text(n.edited)
        return note
      }),
    }
    for (const k of ['at', 'by', 'who']         ) if (text(t[k])) out[k] = text(t[k])
    if (text(t.route)) out.route = text(t.route)
    if (isObj(t.pick)) out.pick = { agent: text(t.pick.agent), model: text(t.pick.model), effort: text(t.pick.effort) }
    if (t.yolo) out.yolo = true
    if (t.yolo_before) out.yolo_before = true
    if (isObj(t.started)) out.started = { at: text(t.started.at), by: text(t.started.by) }
    if (isObj(t.factory)) out.factory = t.factory
    return out
  })
  const board        = { kanvas: 1, title: text(raw.title), groups, tasks }
  validate(board)
  return board
}

function validate(b       ) {
  const groups = new Set        (), ids = new Map              ()
  for (const g of b.groups) {
    if (!/^[A-Z][A-Z0-9]{0,5}$/.test(g.id)) throw new Refused(`Group "${g.name}" has an invalid id "${g.id}"`)
    if (groups.has(g.id)) throw new Refused(`Duplicate group id ${g.id}`)
    groups.add(g.id)
  }
  for (const t of b.tasks) {
    if (!/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(t.id)) throw new Refused(`Invalid task id "${t.id}"`)
    if (ids.has(key(t.id))) throw new Refused(`Duplicate task id ${t.id}`)
    if (!STATES.includes(t.state)) throw new Refused(`${t.id}: unknown state "${t.state}"`)
    ids.set(key(t.id), t)
  }
  const seen = new Map                       ()
  const visit = (t      ) => {
    if (seen.get(key(t.id)) === 'ok') return
    if (seen.get(key(t.id)) === 'open') throw new Refused(`${t.id} would depend on itself`)
    seen.set(key(t.id), 'open')
    for (const d of t.deps) {
      const dep = ids.get(key(d))
      if (!dep) throw new Refused(`${t.id} depends on missing task ${d}`)
      visit(dep)
    }
    seen.set(key(t.id), 'ok')
  }
  b.tasks.forEach(visit)
}

const STR_ARRAY = /\[\n\s*("(?:[^"\\\n]|\\.)*"(?:,\n\s*"(?:[^"\\\n]|\\.)*")*)\n\s*\]/g
function ordered(obj                         , keys          , keep          ) {
  const out                          = {}
  for (const k of keys) {
    const v = obj[k]
    if (keep.includes(k) || !(v == null || v === '' || (Array.isArray(v) && !v.length))) out[k] = v == null ? '' : v
  }
  for (const k of Object.keys(obj)) if (!keys.includes(k) && obj[k] !== undefined) out[k] = obj[k]
  return out
}
export function serialize(b       )         {
  const doc = {
    kanvas: 1, title: b.title, groups: b.groups.map((g) => ordered(g, ['id', 'name'], ['id', 'name'])),
    tasks: b.tasks.map((t) => {
      const o = ordered(t, ['id', 'title', 'state', 'group', 'deps', 'yolo', 'at', 'by', 'desc', 'notes', 'started', 'yolo_before'], ['id', 'title', 'state'])
      if (o.notes) o.notes = t.notes.map((n) => ordered(n, ['at', 'by', 'edited', 'text'], ['at', 'by', 'text']))
      return o
    }),
  }
  return JSON.stringify(doc, null, 2).replace(STR_ARRAY, (_, items        ) => '[' + items.replace(/,\n\s*/g, ', ') + ']') + '\n'
}
export const etagOf = (data        ) => `"${createHash('sha1').update(data).digest('hex').slice(0, 20)}"`


const MOVES                       = {
  'proposed>todo': { kind: 'approved', approves: true },
  'review>todo': { kind: 'sent-back', approves: true },
  'done>todo': { kind: 'reopened', approves: true },
  'todo>proposed': { kind: 'approval-withdrawn' },
  'doing>proposed': { kind: 'stopped' },
  'review>proposed': { kind: 'moved' }, 'done>proposed': { kind: 'moved' },
  'review>done': { kind: 'accepted' }, 'done>review': { kind: 'moved' },
  'proposed>done': { kind: 'closed' }, 'todo>done': { kind: 'closed' },
}
function refusal(t      , to       ) {
  if (to === 'doing') return `The factory starts ${t.id} itself once it is approved and nothing blocks it`
  if (t.state === 'doing') return `${t.id} is being worked on. Stop it first, or wait for it to finish`
  return `${t.id} cannot go from ${t.state} to ${to} by hand`
}


/** What a person picked for a card. Cards from before other agents could be picked name only a Claude model. */
export const pickOf = (f              )       => ({ agent: f?.agent ?? (f?.model ? 'claude' : ''), model: f?.model ?? '', effort: f?.effort ?? '' })
function checkPick(id        , p      , agents                                                                                        ) {
  if (!p.agent) { if (p.model || p.effort) throw new Refused(`${id}: a model needs its agent`); return }
  const a = agents.find((x) => x.id === p.agent), m = a?.models.find((x) => x.id === p.model)
  if (!a) throw new Refused(`${id}: Orca does not find the agent "${p.agent}" on this computer now`)
  if (p.model && !m) throw new Refused(`${id}: ${a.name} does not list the model "${p.model}" now`)
  if (m?.efforts.length ? !m.efforts.some((e) => e.value === p.effort) : p.effort) throw new Refused(`${id}: "${p.effort}" is not an effort level of ${p.model || a.name}`)
}

/** Applies a board saved by `user` on top of `current`. Fields owned by the factory are never taken from the browser. */
export function applySave(current       , incoming       , user        , at = now(), routes           = [], agents                                                                                         = [])                                    {
  const joined = yoloCovered(incoming), events          = [], old = new Map(current.tasks.map((t) => [key(t.id), t]))
  const tasks = incoming.tasks.map((sent)       => {
    const was = old.get(key(sent.id)), t       = { ...sent, notes: [] }
    old.delete(key(sent.id))
    // Notes are known by author and time, so an edited one keeps the person who wrote it.
    const known = [...(was?.notes ?? [])]
    for (const n of sent.notes) {
      let i = known.findIndex((k) => k.at === n.at && k.by === n.by && k.text === n.text)
      if (i < 0) i = known.findIndex((k) => k.at === n.at && k.by === n.by)
      const k = i < 0 ? null : known.splice(i, 1)[0]
      if (!k) { t.notes.push({ at: n.at || at, by: 'human', text: n.text, who: user }); events.push({ who: user, task: t.id, kind: 'note', detail: n.text }); continue }
      const note       = { ...k, text: n.text }
      if (k.text !== n.text) { note.edited = n.edited ?? at; events.push({ who: user, task: t.id, kind: 'note-edited', detail: { from: k.text, to: n.text } }) }
      t.notes.push(note)
    }
    for (const k of known) events.push({ who: user, task: t.id, kind: 'note-deleted', detail: k })
    delete t.started; delete t.route; delete t.pick
    const pick = sent.pick && { agent: String(sent.pick.agent ?? ''), model: String(sent.pick.model ?? ''), effort: String(sent.pick.effort ?? '') }
    if (pick) checkPick(t.id, pick, agents)
    if (sent.route && !routes.includes(sent.route)) throw new Refused(`${t.id}: "${sent.route}" is not a route of this factory`)
    if (!was) {
      // Includes a deleted task brought back with Undo: it needs a new approval.
      // One added inside a YOLO chain is approved with it.
      const approved = t.state === 'todo' && joined.has(sent)
      if (t.state !== 'done' && !approved) t.state = 'proposed'
      Object.assign(t, { at: t.at ?? at, by: 'human', who: user, factory: { uid: randomUUID(), ...(t.state !== 'done' ? { triageFrom: at } : {}), ...(approved ? { approvedBy: user, approvedAt: at, status: 'queued' } : {}) } })
      events.push({ who: user, task: t.id, kind: 'created', detail: { title: t.title, desc: t.desc } })
      if (approved) events.push({ who: user, task: t.id, kind: 'approved' })
      return t
    }
    Object.assign(t, { at: was.at, by: was.by, who: was.who, factory: { ...(was.factory ?? { uid: randomUUID() }) } })
    if (was.started) t.started = was.started
    const had = pickOf(was.factory)
    if (pick && (pick.agent !== had.agent || pick.model !== had.model || pick.effort !== had.effort)) {
      const f = t.factory
      // It runs on the approver's subscription, so nobody else makes it dearer afterwards.
      if (was.state !== 'proposed' && f.approvedBy && f.approvedBy.toLowerCase() !== user.toLowerCase()) throw new Refused(`${t.id} runs on ${f.approvedBy}'s account, so only they can change its agent or model`)
      delete f.agent; delete f.model; delete f.effort
      if (pick.agent) f.agent = pick.agent
      if (pick.model) f.model = pick.model
      if (pick.effort) f.effort = pick.effort
      const say = (p      ) => [p.agent, p.model, p.effort].filter(Boolean).join(' ') || null
      events.push({ who: user, task: t.id, kind: 'model-changed', detail: { from: say(had), to: say(pick) } })
    }
    for (const k of ['title', 'desc', 'group']         ) if (t[k] !== was[k]) events.push({ who: user, task: t.id, kind: `${k}-changed`, detail: { from: was[k], to: t[k] } })
    if (t.deps.join() !== was.deps.join()) events.push({ who: user, task: t.id, kind: 'deps-changed', detail: { from: was.deps, to: t.deps } })
    if (!!t.yolo !== !!was.yolo) events.push({ who: user, task: t.id, kind: t.yolo ? 'yolo-on' : 'yolo-off' })
    if (!!t.yolo_before !== !!was.yolo_before) events.push({ who: user, task: t.id, kind: t.yolo_before ? 'yolo-stops-before' : 'yolo-stop-removed' })
    if (t.state === 'doing' && was.state === 'todo' && isHeld(was)) {
      // The person starts it; the factory still does the starting.
      t.state = 'todo'
      Object.assign(t.factory , { approvedBy: user, approvedAt: at, status: 'queued', released: true })
      events.push({ who: user, task: t.id, kind: 'released' })
    } else if (t.state !== was.state) {
      const move = MOVES[`${was.state}>${t.state}`]
      if (!move) throw new Refused(refusal(was, t.state))
      const f = t.factory
      // The stage stays, so work that is sent back or stopped goes on where it was.
      delete f.gate; delete f.feedback; delete f.rounds
      if (move.approves) Object.assign(f, { approvedBy: user, approvedAt: at, status: 'queued' })
      else delete f.status
      if (move.approves && sent.route) {
        delete f.triageFrom
        // Another route starts over. Before any work, a document can only be the larger spec this task was split from.
        if (f.route !== sent.route && f.stage) { delete f.stage; delete f.document }
        f.route = sent.route
      }
      if (t.state === 'done') delete f.triageFrom
      if (t.state === 'proposed') { delete f.approvedBy; delete f.approvedAt; delete f.released }
      if (t.state === 'todo' || t.state === 'proposed') delete t.started
      events.push({ who: user, task: t.id, kind: move.kind, ...(move.approves && sent.route ? { detail: { route: sent.route } } : {}) })
    }
    // A changed request is triaged again, unless work on it has begun.
    if (t.state === 'proposed' && !t.factory .stage && (t.title !== was.title || t.desc !== was.desc)) { t.factory .triageFrom = at; delete t.factory .triage; delete t.factory .route }
    return t
  })
  for (const t of old.values()) events.push({ who: user, task: t.id, kind: 'deleted', detail: t })
  const board        = { kanvas: 1, title: incoming.title, groups: incoming.groups, tasks }
  validate(board)
  // A card is accepted around the time its pull request is merged, which is when others start to conflict.
  if (events.some((e) => e.kind === 'accepted')) checkConflicts(board)
  return { board, events }
}

/** A person's answer at a gate, or the factory's own under YOLO. */
export function answerGate(b       , def            , uid        , answer        , words        , who        )                      {
  const t = findCard(b, uid), f = t?.factory, stage = f?.stage ? def.stages.get(f.stage) : undefined
  if (!t || !f || t.state !== 'doing' || f.status !== 'gate' || !stage) throw new Refused('Nothing waits for approval here any more')
  const edge = stage.edges.find((e) => e.on === answer)
  if (!edge) throw new Refused('Expected "approved" or "revise"')
  if (answer === 'revise' && !words.trim()) throw new Refused('Say what should change')
  if (words.trim()) t.notes.push({ at: now(), by: 'human', who, text: words.trim() })
  if (answer === 'approved' && stage.document) f.document = f.gate
  if (answer === 'revise') f.feedback = words.trim()
  const run = f.gate; delete f.gate
  Object.assign(f, { stage: edge.stage, status: 'queued' })
  return { events: [{ who, task: t.id, kind: `gate-${answer}`, detail: { stage: stage.name, run, text: words.trim() } }] }
}

export const MAX_CARDS = 15
/** What is wrong with cards an agent wants to add, or null. `known` are the titles it may also refer to. */
export function cardProblem(cards           , known          )                {
  if (cards.length > MAX_CARDS) return `${cards.length} cards are too many; ${MAX_CARDS} is the most at once`
  const left = new Map                 ()
  for (const c of cards) {
    const name = c.title.trim()
    if (!name || !c.description.trim()) return 'A card has no title or no description'
    if (left.has(name) || known.includes(name)) return `There is already a card called "${name}"`
    left.set(name, c)
  }
  for (const c of cards) for (const a of c.after) if (!left.has(a.trim()) && !known.includes(a.trim())) return `"${c.title}" comes after "${a}", which is not a card`
  // Take away what waits for nothing, until nothing is left or the rest waits for itself.
  while (left.size) {
    const free = [...left].filter(([, c]) => !c.after.some((a) => left.has(a.trim())))
    if (!free.length) return `These cards wait for each other: ${[...left.keys()].join(', ')}`
    for (const [name] of free) left.delete(name)
  }
  return null
}
/** Puts an agent's cards on the board, in the group of the card they come from. With `start`, they carry its approval. */
export function addCards(b       , from      , cards           , by        , start         , document         , at = now()) {
  const f = from.factory
  if (!from.group) {
    let n = 1
    while (b.groups.some((g) => g.id === `M${n}`) || b.tasks.some((t) => key(t.id).startsWith(`M${n}-`))) n++
    b.groups.push({ id: `M${n}`, name: from.title }); from.group = `M${n}`
  }
  const names = new Map((f.cards ?? []).map((u) => findCard(b, u)).filter((t) => !!t).map((t) => [t.title, t.id]))
  let last = Math.max(0, ...b.tasks.map((t) => new RegExp(`^${from.group}-(\\d+)$`, 'i').exec(t.id)?.[1]).map((n) => Number(n ?? 0)))
  const added = cards.map((c)       => {
    const t       = { id: `${from.group}-${String(++last).padStart(2, '0')}`, title: c.title.trim(), state: start ? 'todo' : 'proposed', group: from.group, deps: [], desc: c.description.trim(), notes: [], at, by }
    if (f.approvedBy) t.who = f.approvedBy
    t.factory = { uid: randomUUID(), ...(start ? { parent: f.uid, approvedBy: f.approvedBy , approvedAt: at, status: 'queued', stage: c.stage , ...(f.agent ? { agent: f.agent } : {}), ...(f.model ? { model: f.model } : {}), ...(f.effort ? { effort: f.effort } : {}) } : { triageFrom: at, ...(document ? { document } : {}) }) }
    names.set(t.title, t.id); return t
  })
  cards.forEach((c, i) => { added[i] .deps = [...new Set(c.after.map((a) => names.get(a.trim()) ))] })
  b.tasks.push(...added)
  if (start) { f.cards = [...(f.cards ?? []), ...added.map((t) => t.factory .uid)]; from.deps.push(...added.map((t) => t.id)) }
  return added
}

/** A labelled GitHub issue becomes a proposal, once. */
export function addIssue(b       , issue                                              , who        , at = now())                      {
  if (b.tasks.some((t) => t.factory?.issue === issue.url)) return { events: [] }
  const n = Math.max(0, ...b.tasks.map((t) => Number(/^G-(\d+)$/i.exec(t.id)?.[1] ?? 0))) + 1
  const t       = { id: `G-${String(n).padStart(2, '0')}`, title: issue.title.trim() || 'Untitled issue', state: 'proposed', group: null, deps: [], desc: issue.body.replace(/\r\n?/g, '\n').slice(0, 20_000), notes: [], at, by: 'human', who, factory: { uid: randomUUID(), triageFrom: at, issue: issue.url } }
  b.tasks.push(t)
  return { events: [{ who, task: t.id, kind: 'created', detail: { title: t.title, desc: t.desc, issue: issue.url } }] }
}
/** A pull request was merged or closed on GitHub. Merging is the review, so the card is done. */
export function settle(b       , pr        , merged         , who        )                      {
  const t = b.tasks.find((x) => x.factory?.pr === pr), f = t?.factory
  if (!t || !f || f.settled) return { events: [] }
  // While its agent works on it, the engine finishes the card itself.
  if (t.state === 'doing') return { events: [] }
  f.settled = true; delete f.update; delete f.clean
  if (merged && t.state === 'review') { t.state = 'done'; delete f.status }
  if (merged) checkConflicts(b)
  return { events: [{ who, task: t.id, kind: merged ? 'merged' : 'pr-closed', detail: { pr } }] }
}
