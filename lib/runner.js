// A runner: does the work of one person's cards on their own computer, with their own agents. The board is somewhere else.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { logOf } from './agents.js'
import { now } from './board.js'

import { loadRunnerConfig } from './config.js'

import { unpackDefinition } from './workflow.js'
import { Engine } from './engine.js'
import { exec } from './exec.js'
import { github } from './github.js'


import { Models } from './models.js'
import { Orca } from './orca.js'

import { Previews } from './preview.js'
import { Denied, parseCode, Remote } from './remote.js'
import { Store } from './store.js'

const LOG_EVERY = 3000

/** Connects and works until stopped. `ended` settles when the board does not want this runner any more. */
export async function run(own              , code        , orca            , host          , log                         = console.log, signal              ) {
  const at = parseCode(code)
  if (!at) throw new Error('This is not a connection code. Copy all of it from the board, under Connect Orca')
  fs.mkdirSync(own.dataDir, { recursive: true })
  const idFile = path.join(own.dataDir, 'runner-id')
  if (!fs.existsSync(idFile)) fs.writeFileSync(idFile, randomUUID())
  const id = fs.readFileSync(idFile, 'utf8').trim(), remote = new Remote(at, id); remote.log = log
  // The board may be out of reach, and then this waits for it.
  signal?.addEventListener('abort', () => remote.close(), { once: true })
  const boards = own.boards.map((b) => ({ name: b.name, preview: !!b.preview }))
  // The first hello brings the workflow, which says what the usual model is.
  const usual = { agent: 'claude', model: '', effort: '' }
  const hello = async (m         )                 => ({ id, name: os.hostname().replace(/\.local$/, ''), boards, catalog: m ? await m.list() : { agents: [], usual } })
  const w          = await remote.hello(await hello())
  const def = unpackDefinition(w.definition), models = new Models(orca, def.builder), workflow = JSON.stringify(w.definition)
  const config         = {
    port: 0, user: w.user, accounts: [w.user], dataDir: own.dataDir, factory: '', limits: { ...w.limits, ...own.limits }, ...(own.bin ? { bin: own.bin } : {}),
    boards: own.boards.map((b) => { const x = w.boards.find((y) => y.name === b.name) ; return { ...b, title: x.title, baseBranch: x.baseBranch, ...(x.github ? { github: x.github } : {}) } }),
  }
  await checkRepos(config, host)
  signal?.throwIfAborted()
  const rows = new Store(path.join(own.dataDir, 'runner.db'))
  const engine = new Engine(config, def, remote, orca, host), previews = new Previews(config, remote, rows, orca)
  const failed = (board        , uid        , error        ) => remote.update(board, (b) => {
    const t = b.tasks.find((x) => x.factory?.uid === uid)
    if (t) t.factory .preview = { status: 'failed', at: now(), error }
    return { events: [] }
  })
  const wish = (p                                                                   ) => {
    const done = p.action === 'start' ? previews.start(p.board, p.uid, w.user) : p.action === 'stop' ? previews.stop(p.board, p.uid, w.user) : previews.open(p.board, p.uid)
    done.catch((e       ) => failed(p.board, p.uid, e.message)).catch((e       ) => log(`preview: ${e.message}`))
  }
  // What the agents are doing, for whoever looks at the card. The last lines follow once a run has ended.
  const sent = new Map                (); let busy = false
  const logs = setInterval(() => {
    if (busy) return
    busy = true
    void (async () => {
      const active = remote.activeRuns().filter((r) => r.account === w.user)
      for (const r of active) if (!sent.has(r.id)) sent.set(r.id, '')
      for (const [run, last] of [...sent]) {
        const r = remote.run(run), text = logOf(r.agent, r.dir).join('\n')
        if (text && text !== last) { sent.set(run, text); await remote.setRun(run, { log: text }) }
        if (!active.some((a) => a.id === run)) sent.delete(run)
      }
    })().catch((e       ) => log(`log: ${e.message}`)).finally(() => { busy = false })
  }, LOG_EVERY)
  signal?.addEventListener('abort', () => stop(), { once: true })
  let begun = false
  const begin = () => { if (!begun) { begun = true; engine.start(); previews.run(); log(`Working for ${w.user} on ${own.boards.map((b) => b.name).join(', ')}, for the board at ${at.origin}`) } }
  let over = false
  const stop = () => { if (over) return; over = true; clearInterval(logs); engine.stop(); previews.end(); remote.close(); rows.close() }
  const ended = remote.follow(() => hello(models), {
    ready: begin, wish,
    // Work under way follows the workflow it started with, so a new one needs a new start.
    welcome: (x) => { if (JSON.stringify(x.definition) !== workflow) log('The workflow of the board changed. Restart the runner to use it') },
  }).finally(stop)
  return { user: w.user, engine, remote, stop, ended }
}

async function checkRepos(config        , host          ) {
  for (const b of config.boards) {
    const origin = await exec('git', ['-C', b.repo, 'remote', 'get-url', 'origin']), repo = /github\.com[:/](.+?)(?:\.git)?$/.exec(origin)?.[1]?.toLowerCase()
    // The card's work must end up in the project it is about.
    if (b.github && repo !== b.github) throw new Error(`Board "${b.name}" is about ${b.github}, but ${b.repo} belongs to ${origin}`)
    await host.fetchBase(b.repo, b.baseBranch)
  }
}

if (import.meta.main) {
  const own = loadRunnerConfig(path.resolve(process.env.FACTORY_CONFIG ?? 'runner.local.json')), file = path.join(own.dataDir, 'connection')
  let code = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : ''
  if (!code) {
    const ask = createInterface({ input: process.stdin, output: process.stdout })
    code = (await ask.question('Connection code from the board (menu under its name, Connect Orca): ')).trim(); ask.close()
    if (!parseCode(code)) { console.error('This is not a connection code'); process.exit(1) }
    fs.mkdirSync(own.dataDir, { recursive: true }); fs.writeFileSync(file, code, { mode: 0o600 })
  }
  try {
    const r = await run(own, code, new Orca(), github)
    // Agents and previews keep running in Orca; the next start picks them up again.
    for (const s of ['SIGINT', 'SIGTERM']         ) process.on(s, () => { r.stop(); process.exit(0) })
    await r.ended
  } catch (e) {
    console.error((e         ).message)
    if (e instanceof Denied && e.status === 401) { fs.rmSync(file, { force: true }); console.error('Start the runner again with a new connection code') }
    process.exit(1)
  }
}
