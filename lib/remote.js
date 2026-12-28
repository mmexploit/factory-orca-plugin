// The board as a runner sees it: a copy in memory that follows the board live, and changes that go there one after another.
// A change is repeated until the board has answered, so a lost connection only makes the work wait.
import { randomUUID } from 'node:crypto'
import { etagOf, parseBoard, serialize } from './board.js'




const QUIET = 70_000 // the board gives a sign of life every 25 seconds
/** The board refused, so trying again changes nothing. */
export class Denied extends Error { status        ; constructor(status        , message        ) { super(message); this.status = status } }

/** A connection code is the board's address and this person's key. A key only travels encrypted, or within this computer. */
export function parseCode(code        )                                         {
  const u = URL.parse(code.trim()), key = /^#(fk_[\w-]{43})$/.exec(u?.hash ?? '')?.[1]
  if (!u || !key || !(u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)))) return null
  return { origin: u.origin, key }
}

export class Remote                   {
          at
          id
          docs = new Map                                       ()
          runs = new Map             ()
          rev = 0
          pauses                  = []
          line                   = Promise.resolve()
          over = new AbortController()
  /** How long to wait before trying again, at first and at most. */ pace                   = [1000, 30_000]
  log                         = console.error
  constructor(at                                 , id        ) { this.at = at; this.id = id }
  close() { this.over.abort() }

  // --- Reading ---

  board(name        ) { const b = this.docs.get(name); if (!b) throw new Error(`No board ${name}`); return parseBoard(b.doc) }
  run(id        ) { return this.runs.get(id)  }
  runsOf(card        ) { return [...this.runs.values()].filter((r) => r.card === card).sort((a, b) => b.id - a.id) }
  activeRuns() { return [...this.runs.values()].filter((r) => r.status === 'running' || r.status === 'publish').sort((a, b) => a.id - b.id) }
  pausedUntil(_account        , agent        ) { return this.pauses.find((p) => p.agent === agent && Date.parse(p.until) > Date.now())?.until ?? null }

  // --- Writing ---

  async update(name        , change        ) {
    await this.inLine(async () => {
      for (;;) {
        const was = this.docs.get(name) , b = this.board(name), { board = b, events } = change(b), doc = serialize(board)
        if (doc === was.doc && !events.length) return
        const r = await this.send({ kind: 'update', board: name, etag: was.etag, doc, events })
        if (r) { this.docs.set(name, { doc, etag: r.etag }); return }
        await this.refresh() // somebody else was faster
      }
    })
  }
  addRun(run        ) { return this.keep({ kind: 'add-run', run }) }
  setRun(id        , patch              ) { return this.keep({ kind: 'set-run', id, patch }) }
  endRun(id        , status           , error                = null) { return this.setRun(id, { status, error, ended_at: new Date().toISOString() }) }
  async pause(_account        , agent        , until        ) { await this.inLine(() => this.send({ kind: 'pause', agent, until })); this.pauses = [...this.pauses.filter((p) => p.agent !== agent), { agent, until }] }
          keep(w       ) { return this.inLine(async () => { const r = await this.send(w)       ; this.runs.set(r.id, r); return r }) }
          inLine   (fn                  )             { const p = this.line.then(fn); this.line = p.catch(() => {}); return p }

  // --- The connection ---

          async ask(path        , body          , signal              = AbortSignal.any([this.over.signal, AbortSignal.timeout(30_000)])) {
    const r = await fetch(`${this.at.origin}/app/runner/${path}`, { signal, headers: { authorization: `Bearer ${this.at.key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) })
    if (r.ok) return r
    const why = await r.json().then((x) => (x                      ).error, () => undefined)
    // A proxy answers with these while the board restarts.
    if (r.status >= 500 || r.status === 408 || r.status === 429) throw new Error(why ?? `the board answered ${r.status}`)
    throw new Denied(r.status, why ?? `the board answered ${r.status}`)
  }
          async again   (fn                  )             {
    for (let wait = this.pace[0], said = false; ; wait = Math.min(wait * 2, this.pace[1])) {
      try { return await fn() } catch (e) {
        if (e instanceof Denied || this.over.signal.aborted) throw e
        if (!said) { said = true; this.log(`Cannot reach the board: ${(e         ).message}. Trying again until it answers`) }
        await new Promise      ((r) => { const t = setTimeout(r, wait); this.over.signal.addEventListener('abort', () => { clearTimeout(t); r() }, { once: true }) })
      }
    }
  }
  /** Null when the board changed meanwhile. The number tells the board when it gets the same change twice. */
          async send(write       )                   {
    const op = randomUUID()
    try { return await this.again(async () => (await this.ask('write', { id: this.id, op, write })).json()) } catch (e) { if (e instanceof Denied && e.status === 409) return null; throw e }
  }
          async refresh() {
    const s = await this.again(async () => await (await this.ask(`state?since=${this.rev}`)).json()         )
    for (const [name, doc] of Object.entries(s.boards)) this.docs.set(name, { doc, etag: etagOf(doc) })
    for (const r of s.runs) this.runs.set(r.id, r)
    this.rev = s.rev; this.pauses = s.pauses
  }
  async hello(h       )                   { return this.again(async () => await (await this.ask('hello', h)).json()           ) }

  /** Follows the board until the runner stops. Rejects once the board does not want this runner any more. */
  async follow(hello                      , on                                                                                                                             ) {
    for (let wait         = this.pace[0], first = true; !this.over.signal.aborted; first = false) {
      const once = new AbortController(), end = () => once.abort()
      this.over.signal.addEventListener('abort', end, { once: true })
      let quiet
      try {
        // The board may have restarted with another workflow, so each connection starts from the beginning.
        const w = await this.hello(await hello()); if (!first) on.welcome?.(w)
        const r = await this.ask(`stream?id=${this.id}`, undefined, once.signal)
        await this.inLine(() => this.refresh()); on.ready?.()
        quiet = setTimeout(end, QUIET)
        let text = ''
        for await (const part of r.body .pipeThrough(new TextDecoderStream())) {
          clearTimeout(quiet); quiet = setTimeout(end, QUIET); wait = this.pace[0]; text += part
          for (let i; (i = text.indexOf('\n\n')) >= 0; text = text.slice(i + 2)) {
            if (!text.startsWith('data: ')) continue
            const s = JSON.parse(text.slice(6, i))
            if ('preview' in s) on.wish(s.preview)
            else void this.inLine(async () => { this.pauses = s.pauses; if (Object.entries(s.etags).some(([n, e]) => this.docs.get(n)?.etag !== e)) await this.refresh() }).catch(() => { /* the next connection reads everything again */ })
          }
        }
      } catch (e) {
        if (e instanceof Denied) throw e
        if (!this.over.signal.aborted) this.log(`Lost the board: ${(e         ).message}`)
      } finally { clearTimeout(quiet); this.over.signal.removeEventListener('abort', end) }
      if (!this.over.signal.aborted) { await new Promise((r) => setTimeout(r, wait)); wait = Math.min(wait * 2, this.pace[1]) }
    }
  }
}
