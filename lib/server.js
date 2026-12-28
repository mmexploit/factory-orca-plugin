import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { answerGate, applySave, checkConflicts, findCard, parseBoard, Refused } from './board.js'
import { logOf } from './agents.js'
import { needs } from './alerts.js'


import { onEvent, teamOf } from './events.js'
import { Hub } from './hub.js'

import { identifier, memberOf, secretFrom, signedByGitHub } from './login.js'







const PAGE = path.join(import.meta.dirname, '../board/kanvas.html')
/** What a browser fetches by itself, without anyone's sign-in. It says nothing about the team. */
const OPEN                                               = { '/icon.png': ['icon.png', 'image/png'], '/badge.png': ['badge.png', 'image/png'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'] }
const MAX_BODY = 4 * 1024 * 1024
const MAX_WRITE = 16 * 1024 * 1024 // a runner sends the whole board, or a long prompt

const MAX_HOOK = 25 * 1024 * 1024 // the most GitHub sends

export function createServer(config        , store       , def            , identify           = identifier(config), push       , previews           , models         ) {
  const hookSecret = config.webhook ? secretFrom(config.webhook.secretFile) : null
  const boards = new Map(config.boards.map((b) => [b.name, b]))
  const hub = new Hub(config, store, def)
  // Programs that listen for what waits for their person. They hear the whole list again whenever it changes.

  const listening = new Set          ()
  const tell = (l          ) => {
    const text = JSON.stringify({ user: l.user, needs: config.boards.flatMap((b) => needs(store.board(b.name), b.name, l.user, def)) })
    if (text !== l.last) { l.last = text; l.res.write(`data: ${text}\n\n`) }
  }
  let due = false
  const changed = () => { if (!due) { due = true; setImmediate(() => { due = false; if (!server.listening) return; listening.forEach(tell); hub.changed() }) } }
  store.listeners.add(changed)
  // A sign of life, so both sides notice a connection that died quietly.
  const beat = setInterval(() => { for (const l of listening) l.res.write(':\n\n'); hub.beat() }, 25_000).unref()
  /** What this person can pick: what is on the computer that does their work. */
  const catalog = async (user        )                   => {
    const own = hub.runnerOf(user), { agent, model, effort } = def.builder
    if (own) return JSON.parse(own.catalog)
    return models ? models.list() : { agents: [], usual: { agent, model, effort }, error: 'your computer is not connected' }
  }
  const server = http.createServer((req, res) => {
    const send = (code        , body = '', headers                           = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', ...headers })
      res.end(body)
    }
    const json = (code        , x         ) => send(code, JSON.stringify(x))
    const handle = async () => {
      // A foreign Host means another site's name was pointed at this computer.
      const host = req.headers.host ?? ''
      if (config.login ? host !== config.login.host : !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return json(403, { error: 'Host not allowed' })
      if (req.url === '/hooks/github') {
        // Nobody signs in here: GitHub's signature is the proof.
        if (!hookSecret) return json(404, { error: 'Not found' })
        if (req.method !== 'POST') return json(405, { error: 'Expected POST' })
        const raw = await body(req, MAX_HOOK)
        if (!signedByGitHub(hookSecret, raw, req.headers['x-hub-signature-256'])) return json(401, { error: 'Wrong signature' })
        let event
        try { event = JSON.parse(raw.toString('utf8')) } catch { return json(400, { error: 'Expected JSON; choose application/json for the webhook' }) }
        return json(200, { result: onEvent(config, store, String(req.headers['x-github-event']), event                           ) })
      }
      const open = req.method === 'GET' ? OPEN[req.url ?? ''] : undefined
      if (open) { res.writeHead(200, { 'Content-Type': open[1], 'Cache-Control': 'max-age=86400', 'X-Content-Type-Options': 'nosniff' }); return res.end(fs.readFileSync(path.join(PAGE, '..', open[0]))) }
      // Programs come in under /app/ with a key. Its owner must still be in the team.
      const app = req.url?.startsWith('/app/'), key = app ? store.keyOwner(/^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '') : undefined
      const owner = key && memberOf(teamOf(config), key.user)
      if (app && !owner) return json(401, { error: 'This connection was cancelled' })
      const url = app ? req.url .slice(4) : req.url
      if (app && req.method === 'GET' && url === '/alerts') {
        store.usedKey(key .id)
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
        const l           = { user: owner , key: key .id, res, last: '' }
        listening.add(l); res.on('close', () => listening.delete(l)); tell(l); return
      }
      if (app && req.method === 'DELETE' && url === '/connection') {
        store.removeKey(key .user, key .id)
        for (const l of listening) if (l.key === key .id) l.res.end()
        hub.cancel(key .id)
        return json(200, {})
      }
      if (app && url?.startsWith('/runner/')) {
        const u = new URL(url, 'http://x'), what = `${req.method} ${u.pathname.slice(8)}`
        if (what === 'GET stream') {
          const head = () => res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
          store.usedKey(key .id); return hub.connect(owner , key .id, u.searchParams.get('id') ?? '', res, head)
        }
        if (what === 'GET state') return json(200, hub.state(owner , Number(u.searchParams.get('since')) || 0))
        if (!['POST hello', 'POST write'].includes(what)) return json(404, { error: 'Not found' })
        if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Expected application/json' })
        let x
        try { x = JSON.parse((await body(req, MAX_WRITE)).toString('utf8')) } catch (e) { if (e instanceof Refused) throw e; x = null }
        if (!x || typeof x !== 'object') return json(400, { error: 'Expected JSON' })
        if (what === 'POST hello') return json(200, hub.hello(owner , key .id, x                    ))
        const done = hub.write(owner , String(x.id), x.op, x.write         )
        return done === null ? json(409, { error: 'The board changed meanwhile' }) : json(200, done)
      }
      const who = app ? { user: owner  } : identify(req)
      if (!who) return json(401, { error: 'Sign in first' })
      if ('stranger' in who) {
        const page = !(req.url ?? '').includes('/api/')
        return page ? send(403, stranger(who.stranger), { 'Content-Type': 'text/html; charset=utf-8' }) : json(403, { error: 'You are not in this team' })
      }
      const user = who.user
      // Another site must not act in the name of someone who is signed in here.
      const origin = req.headers.origin
      if (req.method !== 'GET' && origin && URL.parse(origin)?.host !== host) return json(403, { error: 'Request from another site' })
      const parts = decodeURIComponent(new URL(url ?? '/', 'http://x').pathname).split('/').slice(1)
      const route = `${req.method} ${parts.slice(1).join('/')}`
      if (req.method === 'GET' && parts.join('/') === '') return send(302, '', { Location: `/${config.boards[0]?.name}/` })
      if (req.method === 'GET' && parts.join('/') === 'api/boards') {
        return json(200, { kanvas: 'factory', manage: false, boards: config.boards.map((b) => ({ name: b.name, title: store.board(b.name).title, github: b.github ?? null })) })
      }
      if (parts[0] === 'api' && parts[1] === 'keys') {
        // A key cannot make or cancel keys: that takes the person.
        if (app) return json(403, { error: 'Open the board in your browser for this' })
        if (req.method === 'GET' && parts.length === 2) return json(200, { keys: store.keysOf(user) })
        if (req.method === 'POST' && parts.length === 2) {
          if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Expected application/json' })
          if (store.keysOf(user).length >= 10) throw new Refused('You have 10 connections. Cancel one first')
          return json(200, { code: `${config.login ? 'https' : 'http'}://${host}/#${store.addKey(user, `Orca, ${new Date().toISOString().slice(0, 10)}`)}` })
        }
        if (req.method === 'DELETE' && parts.length === 3) {
          const id = Number(parts[2])
          if (!store.removeKey(user, id)) return json(404, { error: 'No such connection' })
          for (const l of listening) if (l.key === id) l.res.end()
          hub.cancel(id)
          return json(200, {})
        }
      }
      if (req.method === 'GET' && parts.join('/') === 'sw.js') return send(200, fs.readFileSync(path.join(PAGE, '../sw.js'), 'utf8'), { 'Content-Type': 'text/javascript; charset=utf-8' })
      if (push && !app && parts[0] === 'api' && parts[1] === 'push') {
        const devices = () => store.devices(user).map(({ id, name, endpoint, created_at, gone }) => ({ id, name, endpoint, created_at, gone: !!gone }))
        if (req.method === 'GET' && parts.length === 2) return json(200, { key: push.key, devices: devices() })
        if (req.method === 'DELETE' && parts.length === 3) return store.removeDevice(user, Number(parts[2])) ? json(200, {}) : json(404, { error: 'No such device' })
        if (req.method === 'POST') {
          if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Expected application/json' })
          if (parts.length === 4 && parts[3] === 'test') { await push.test(user, Number(parts[2])); return json(200, {}) }
          let x
          try { x = JSON.parse((await body(req)).toString('utf8')) } catch { x = null }
          push.add(user, typeof x?.name === 'string' ? x.name : '', x?.subscription                              )
          return json(200, { devices: devices() })
        }
      }
      const name = parts[0]
      if (!boards.has(name)) return json(404, { error: `No board called ${name}` })
      if (req.method === 'GET' && parts.length === 1) return send(302, '', { Location: `/${name}/` })
      if (route === 'GET ') return send(200, fs.readFileSync(PAGE, 'utf8'), { 'Content-Type': 'text/html; charset=utf-8' })
      if (route === 'GET api/phone') return json(200, { urls: [], qr: null, manage: false })
      if (route === 'GET api/board') {
        const { doc, etag } = store.read(name)
        return req.headers['if-none-match'] === etag ? send(304, '', { ETag: etag }) : send(200, doc, { ETag: etag })
      }
      if (route === 'PUT api/board') {
        // JSON makes a browser ask first when another site sends it, and that is never allowed.
        if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Expected application/json' })
        if (!req.headers['if-match']) return json(428, { error: 'Expected If-Match; load the board first' })
        const incoming = parseBoard((await body(req)).toString('utf8'))
        const picks = incoming.tasks.some((t) => t.pick?.agent) ? (await catalog(user)).agents : []
        const before = store.read(name)
        if (req.headers['if-match'] !== before.etag) return send(409, before.doc, { ETag: before.etag })
        store.update(name, (current) => {
          const r = applySave(current, incoming, user, undefined, def.start.edges.map((e) => e.stage), picks)
          // Approved work runs on the approver's own login, never on somebody else's.
          const starts = r.events.find((e) => ['approved', 'released', 'sent-back', 'reopened'].includes(e.kind))
          const able = hub.accounts(name)
          if (starts && !memberOf(able, user)) throw new Refused(`${starts.task} would run on your agent account, and you have none connected here. ${able.length ? `Leave a note, and ask ${able.join(' or ')} to do this` : 'Connect your computer first'}`)
          return r
        })
        const { doc, etag } = store.read(name)
        return send(200, doc, { ETag: etag })
      }
      if (route === 'POST api/check') {
        if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Expected application/json' })
        store.update(name, (b) => { checkConflicts(b); return { events: [{ who: user, task: null, kind: 'conflict-check' }] } })
        return json(200, {})
      }
      if (route === 'POST api/gate') {
        if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Expected application/json' })
        let x
        try { x = JSON.parse((await body(req)).toString('utf8')) } catch { x = null }
        if (typeof x?.uid !== 'string' || typeof x.answer !== 'string' || typeof (x.text ?? '') !== 'string') return json(400, { error: 'Expected uid, answer and text' })
        const { uid, answer, run } = x, words = (x.text ?? '')
        store.update(name, (b) => {
          // The answer is for the version the person read, not for one that came in meanwhile.
          if (findCard(b, uid)?.factory?.gate !== run) throw new Refused('There is a newer version. Read it first')
          return answerGate(b, def, uid, answer, words, user)
        })
        return json(200, {})
      }
      if (route === 'POST api/preview') {
        if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Expected application/json' })
        let x
        try { x = JSON.parse((await body(req)).toString('utf8')) } catch { x = null }
        const f = typeof x?.uid === 'string' ? findCard(store.board(name), x.uid)?.factory : undefined
        if (!f || typeof x?.uid !== 'string') return json(400, { error: 'Expected the uid of a card' })
        if (f.approvedBy && !memberOf(config.accounts, f.approvedBy)) {
          // The app runs next to the work, and its address means that computer.
          if (f.approvedBy !== user) throw new Refused(`The work is on ${f.approvedBy}'s computer, so only they can show it`)
          if (x.action !== 'start' && x.action !== 'stop' && x.action !== 'open') return json(400, { error: 'Expected start, stop or open' })
          hub.signal(user, { preview: { board: name, uid: x.uid, action: x.action } }); return json(200, {})
        }
        if (!previews) return json(404, { error: 'Not found' })
        if (x.action === 'start') await previews.start(name, x.uid, user)
        else if (x.action === 'stop') await previews.stop(name, x.uid, user)
        else if (x.action === 'open') await previews.open(name, x.uid)
        else return json(400, { error: 'Expected start, stop or open' })
        return json(200, {})
      }
      if (route === 'POST api/unpause') {
        if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Expected application/json' })
        // Everyone decides for their own account only.
        store.unpause(user); store.update(name, () => ({ events: [{ who: user, task: null, kind: 'unpaused' }] }))
        return json(200, {})
      }
      if (route === 'GET api/models') return json(200, await catalog(user))
      if (route === 'GET api/factory') {
        return json(200, {
          name: def.name, user, preview: memberOf(config.accounts, user) ? !!previews && !!boards.get(name) .preview : hub.previews(user, name), accounts: hub.accounts(name), runners: hub.people(), away: hub.away(), signOut: config.login ? '/oauth2/sign_out?rd=%2F' : null, routes: def.start.edges.map((e) => ({ stage: e.stage, label: def.stages.get(e.stage) .label, when: e.when })),
          stages: Object.fromEntries([...def.stages.values()].map((s) => [s.name, { label: s.label, gate: s.gate?.prompt ?? null }])),
        })
      }
      if (req.method === 'POST' && route === 'POST api/files') return json(501, { error: 'Images are not supported yet' })
      if (req.method === 'GET' && parts[1] === 'api' && parts[2] === 'runs' && parts.length === 4) {
        const runs = store.runsOf(parts[3] ).filter((r) => r.board === name)
        const log = !runs[0] ? [] : runs[0].log ? runs[0].log.split('\n') : logOf(runs[0].agent, runs[0].dir)
        const own = runs.find((r) => r.status === 'ok' && r.result && (JSON.parse(r.result)                  )?.document)
        // A task split from a larger spec shows that spec.
        const spec = findCard(store.board(name), parts[3] )?.factory?.document, shown = own ?? (spec ? store.run(spec) : undefined)
        return json(200, { log, document: shown ? { run: shown.id, stage: shown.stage, text: (JSON.parse(shown.result )           ).document } : null, runs: runs.map((r) => ({ id: r.id, stage: r.stage, agent: r.agent, model: r.model, account: r.account, status: r.status, attempt: r.attempt, error: r.error, startedAt: r.started_at, endedAt: r.ended_at })) })
      }
      return json(404, { error: 'Not found' })
    }
    handle().catch((e) => {
      if (e instanceof Refused) return json(400, { error: e.message })
      console.error(e)
      if (!res.headersSent) json(500, { error: 'The factory hit an error; see its log' })
    })
  })
  return server.on('close', () => { clearInterval(beat); store.listeners.delete(changed) })
}

const read = (f        ) => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
async function body(req                      , max = MAX_BODY) {
  const chunks           = []
  let size = 0
  for await (const c of req) { size += c.length; if (size > max) throw new Refused('Too large'); chunks.push(c) }
  return Buffer.concat(chunks)
}
const stranger = (name        ) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Not in the team</title>
<body style="font:16px/1.5 system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem"><h1 style="font-size:1.3rem">You are not in this team</h1>
<p>You are signed in to GitHub as <b>${name.replace(/[^\w-]/g, '')}</b>, and that account cannot open this board. Ask the person who runs it to add you, or use another account.</p>
<p><a href="/oauth2/sign_out?rd=%2F">Sign out</a></p>`
