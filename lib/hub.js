// The board's side of the runners: computers that do the work for the person who connected them.
// A runner is trusted with its own person's cards and nothing else, so each change it sends is checked here.

import { findCard, parseBoard, Refused, yoloCovered } from './board.js'


import { packDefinition } from './workflow.js'

import { teamOf } from './events.js'

import { memberOf } from './login.js'






/** The newest boards, and the runs that changed since the runner last asked. */

/** What a runner is told as it happens: that the boards changed, or that somebody wants something from it. */








const RUN_FIELDS = new Set(['status', 'worktree', 'branch', 'start', 'terminal', 'session', 'result', 'usage', 'error', 'prompt', 'ended_at', 'log'])
const STATUS              = ['running', 'publish', 'ok', 'asked', 'failed', 'stopped', 'limited']

export class Hub {
          config
          store
          def
          live = new Map              ()
  /** Answers to the latest changes, by the runner's own number for each: one sent twice counts once. */
          done = new Map                 ()
  constructor(config        , store       , def            ) { this.config = config; this.store = store; this.def = def }

  /** Whose agents can work on a board: people served by this computer, and people with a runner. */
  accounts(board        ) { return [...this.config.accounts, ...this.rows().filter((r) => serves(r, board)).map((r) => r.user)] }
  /** People whose computer is not connected now, so their cards wait. */
  away() { return this.people().filter((u) => !this.live.has(u)) }
  /** People whose work is done on a computer of their own. */
  people() { return this.rows().map((r) => r.user) }
  /** Whether this person's computer can show a card's app. */
  previews(user        , board        ) { const r = this.runnerOf(user); return !!r && (JSON.parse(r.boards)                 ).some((b) => b.name === board && b.preview) }
  runnerOf(user        ) { return this.rows().find((r) => r.user === user) }
          rows() { return this.store.runners().filter((r) => memberOf(teamOf(this.config), r.user) && !memberOf(this.config.accounts, r.user)) }

  /** A runner says what it has. It is told how this team works. */
  hello(user        , key        , h       )          {
    if (memberOf(this.config.accounts, user)) throw new Refused(`The computer of the board already works for ${user}. Take that name out of "accounts" there first`)
    if (typeof h?.id !== 'string' || !/^[\w-]{8,64}$/.test(h.id) || !Array.isArray(h.boards) || !Array.isArray(h.catalog?.agents)) throw new Refused('This runner does not fit this board. Update both to the same version')
    const on = this.live.get(user)
    if (on && on.id !== h.id) throw new Refused(`Another computer works for ${user} now: ${this.runnerOf(user)?.name}. Stop the runner there first`)
    for (const b of h.boards) if (!this.config.boards.some((x) => x.name === b.name)) throw new Refused(`There is no board "${b.name}" here. There is: ${this.config.boards.map((x) => x.name).join(', ')}`)
    this.store.setRunner({ user, key, id: h.id, name: String(h.name ?? '').slice(0, 60) || 'a computer', boards: JSON.stringify(h.boards.map((b) => ({ name: b.name, preview: b.preview === true }))), catalog: JSON.stringify(h.catalog) })
    return { user, definition: packDefinition(this.def), limits: this.config.limits, boards: this.config.boards.map((b) => ({ name: b.name, title: b.title, github: b.github ?? null, baseBranch: b.baseBranch })) }
  }
  connect(user        , key        , id        , res                     , head            ) {
    if (this.runnerOf(user)?.id !== id) throw new Refused('Say hello first')
    this.live.get(user)?.res.end(); head()
    const l       = { user, id, key, res, last: '' }
    this.live.set(user, l); this.tell(l)
    res.on('close', () => { if (this.live.get(user) === l) this.live.delete(user) })
  }
  /** Ends the connection made with a key that was cancelled, and forgets the computer. */
  cancel(key        ) {
    for (const l of this.live.values()) if (l.key === key) l.res.end()
    this.store.removeRunner(key)
  }
  changed() { this.live.forEach((l) => this.tell(l)) }
  beat() { this.live.forEach((l) => l.res.write(':\n\n')) }
  /** Passes a wish on to the computer that has the card's work. */
  signal(user        , s        ) {
    const l = this.live.get(user)
    if (!l) throw new Refused(`${user}'s computer is not connected now`)
    l.res.write(`data: ${JSON.stringify(s)}\n\n`)
  }
          boardsOf(user        ) { const r = this.runnerOf(user); return this.config.boards.map((b) => b.name).filter((n) => r && serves(r, n)) }
          tell(l      ) {
    const s         = { etags: Object.fromEntries(this.boardsOf(l.user).map((n) => [n, this.store.read(n) .etag])), pauses: this.store.pausesOf(l.user) }, text = JSON.stringify(s)
    if (text !== l.last) { l.last = text; l.res.write(`data: ${text}\n\n`) }
  }
  state(user        , since        )        {
    const names = this.boardsOf(user), runs = this.store.runsSince(since, names)
    return {
      boards: Object.fromEntries(names.map((n) => [n, this.store.read(n) .doc])), rev: runs.at(-1)?.rev ?? since, pauses: this.store.pausesOf(user),
      // Of other people's runs only the results matter to the next one.
      runs: runs.map((r) => (r.account === user ? { ...r, log: null } : { ...r, log: null, prompt: '', session: null, usage: null, reply: null })),
    }
  }
  /** Null means that the board changed meanwhile, and the runner has to look again. */
  write(user        , id        , op         , w       )          {
    const on = this.live.get(user)
    if (this.runnerOf(user)?.id !== id || (on && on.id !== id)) throw new Refused('Another computer works for you now')
    if (typeof op !== 'string' || !op) throw new Refused('A change needs a number')
    const k = `${id} ${op}`
    if (this.done.has(k)) return this.done.get(k)
    const r = this.apply(user, w)
    if (r !== null) this.done.set(k, r)
    if (this.done.size > 1000) this.done.delete(this.done.keys().next().value )
    return r
  }
          apply(user        , w       )          {
    const names = this.boardsOf(user)
    if (w.kind === 'update') {
      if (!names.includes(w.board)) throw new Refused('Not a board of this runner')
      if (this.store.read(w.board) .etag !== w.etag) return null
      const next = parseBoard(w.doc), events = checkEvents(w.events, user, teamOf(this.config))
      this.store.update(w.board, (b) => { checkRunner(b, next, user); return { board: next, events } })
      return { etag: this.store.read(w.board) .etag }
    }
    if (w.kind === 'add-run') {
      const r = w.run, t = names.includes(r?.board) ? findCard(this.store.board(r.board), r.card) : undefined
      if (!t || memberOf([user], r.account) === undefined || !mine(t, user)) throw new Refused('Not a card of this runner')
      if (this.store.activeRuns().some((x) => x.card === r.card)) throw new Refused(`${t.id} is being worked on already`)
      return this.store.addRun({ board: r.board, card: r.card, task: t.id, stage: String(r.stage), worker: String(r.worker), agent: String(r.agent), model: String(r.model ?? ''), account: user, attempt: Number(r.attempt) || 1, dir: String(r.dir), prompt: String(r.prompt), reply: r.reply == null ? null : String(r.reply) })
    }
    if (w.kind === 'set-run') {
      const r = this.store.run(Number(w.id)), patch = w.patch ?? {}
      if (r?.account !== user) throw new Refused('Not a run of this runner')
      for (const [k, v] of Object.entries(patch)) if (!RUN_FIELDS.has(k) || (v !== null && typeof v !== 'string') || (k === 'status' && !STATUS.includes(v             ))) throw new Refused(`A runner cannot set "${k}"`)
      return this.store.setRun(r.id, patch)
    }
    if (w.kind === 'pause') {
      if (typeof w.agent !== 'string' || !Date.parse(w.until)) throw new Refused('Expected an agent and a time')
      this.store.pause(user, w.agent, w.until); this.changed(); return {}
    }
    throw new Refused('Unknown change')
  }
}

const serves = (r           , board        ) => (JSON.parse(r.boards)                 ).some((b) => b.name === board)
/** Work runs for the person who approved it. Before that, triage reads the card for whoever wrote it. */
const mine = (t      , user        ) => (t.factory?.approvedBy ? t.factory.approvedBy === user : t.state === 'proposed' && memberOf([user], t.who) !== undefined)
function checkEvents(events         , user        , team          )          {
  if (!Array.isArray(events)) throw new Refused('Expected events')
  return events.map((e       ) => {
    if (typeof e?.who !== 'string' || typeof e.kind !== 'string' || (memberOf(team, e.who) && e.who !== user)) throw new Refused('A runner cannot speak for somebody else')
    return { who: e.who, task: typeof e.task === 'string' ? e.task : null, kind: e.kind, ...(e.detail === undefined ? {} : { detail: e.detail }) }
  })
}
const MOVES = new Set(['todo>doing', 'doing>review', 'doing>done', 'review>doing', 'done>doing'])
/** Fields of a card that only people decide. */
const FIXED                        = ['uid', 'approvedBy', 'approvedAt', 'agent', 'model', 'effort', 'released', 'issue', 'parent']
const same = (a         , b         ) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** Refuses whatever a person has to do: approve, answer, pass a gate, or change what a card asks for. */
export function checkRunner(was       , next       , user        ) {
  const no = (what        )        => { throw new Refused(`A runner cannot ${what}`) }
  if (next.title !== was.title || was.groups.some((g) => !next.groups.some((x) => same(x, g)))) no('change the board itself')
  const covered = yoloCovered(was), before = new Map(was.tasks.map((t) => [t.factory?.uid ?? t.id, t])), old = new Set(was.tasks.map((t) => t.id))
  for (const t of next.tasks) {
    const o = before.get(t.factory?.uid ?? t.id)
    if (!o) {
      // A map or a split hands out new cards. Those that start at once belong to a card this person approved.
      const f = t.factory, from = f?.parent ? findCard(was, f.parent) : undefined
      if (!f || old.has(t.id) || t.notes.length || (t.who && t.who !== user)) no('add this card')
      if (f .approvedBy || t.state !== 'proposed') { if (f .approvedBy !== user || t.state !== 'todo' || from?.factory?.approvedBy !== user) no('approve a card') }
      continue
    }
    before.delete(t.factory?.uid ?? t.id)
    if (same(t, o)) continue
    if (!mine(o, user)) no(`change ${o.id}, which is not yours`)
    const f = t.factory , g = o.factory
    for (const k of ['id', 'title', 'desc', 'deps', 'who', 'by', 'at', 'yolo', 'yolo_before']         ) if (!same(t[k], o[k])) no(`change what ${o.id} asks for`)
    if (FIXED.some((k) => !same(f[k], g[k])) || (g.route && f.route !== g.route)) no(`change what was decided on ${o.id}`)
    if (!same(t.notes.slice(0, o.notes.length), o.notes) || t.notes.slice(o.notes.length).some((n) => n.by === 'human' || n.who)) no('write a note for a person')
    if (t.state !== o.state && !(g.approvedBy && MOVES.has(`${o.state}>${t.state}`))) no(`move ${o.id} from ${o.state} to ${t.state}`)
    if (g.status === 'gate' && !same(f, { ...g, blocked: f.blocked, preview: f.preview }) && !covered.has(o)) no(`pass the approval ${o.id} waits for`)
  }
  if (before.size) no('delete a card')
}
