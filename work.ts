// The work done on this computer: a board of one's own for work without a team, and the runner that works on the cards this
// person approves. The code behind both is the factory's own, in lib/ (see build.mjs). Nothing here runs until it is chosen.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type * as Local from '../src/local.ts'

type Connection = { origin: string; key: string }
type Board = { name: string; title: string; github: string | null }
/** A project this computer works on. Its commands are typed or confirmed by the person here; a board cannot name one. */
type Chosen = { github: string; path: string; check: string; preview: string }
/** `boards` keeps every project that ever had a board, so each finds its cards again. */
type Solo = { on: boolean; user: string; port: number; boards: Local.Own['boards'] }

const AGAIN = 60_000
const fail = (code: string, message: string) => Object.assign(new Error(message), { code })
const says = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500)
const until = (signal: AbortSignal, ms?: number) => new Promise<void>((r) => {
  if (signal.aborted) return r()
  const t = ms === undefined ? undefined : setTimeout(r, ms)
  signal.addEventListener('abort', () => { clearTimeout(t); r() }, { once: true })
})
const freePort = (port: number): Promise<number> => new Promise((ok, no) => {
  const s = net.createServer().once('error', () => (port < 4800 ? freePort(port + 1).then(ok, no) : no(new Error('No free port for the board')))).listen(port, '127.0.0.1', () => s.close(() => ok(port)))
})

export function localWork(orca: OrcaWorkerApi, on: {
  cli: string | null; connection: () => Promise<Connection | null>; boards: (c: Connection) => Promise<Board[]>
  /** Uses the code of the own board from now on. */ connect: (code: string) => Promise<void>
  /** Something to say changed. */ changed: () => void
}) {
  const home = path.join(os.homedir(), '.factory-board')
  const lib = (): Promise<typeof Local> => import(new URL('./lib/local.js', import.meta.url).href).catch((e) => { throw fail('action_failed', `The plugin is not complete: ${says(e)}. From a checkout, run node orca/build.mjs`) })
  const get = async <T>(key: string) => (await orca.host.call('storage.get', { key })).value as T | null
  const set = (key: string, value: unknown) => (value === null ? orca.host.call('storage.delete', { key }) : orca.host.call('storage.set', { key, value: value as never }))

  let stop = new AbortController(), last: Promise<void> = Promise.resolve(), up: Promise<void> = Promise.resolve()
  let own: Awaited<ReturnType<typeof Local.ownBoard>> | null = null, problem = '', working: string[] = []
  const tell = (p: string, w: string[] = []) => { if (p && p !== problem) orca.log(`work: ${p}`); problem = p; working = w; on.changed() }

  /** Starts what was chosen, after ending what ran before. */
  function restart() {
    stop.abort(); const { signal } = (stop = new AbortController()), before = last
    let ready!: () => void; up = new Promise((r) => { ready = r })
    last = before.then(() => go(signal, ready)).catch((e) => tell(says(e))).finally(ready)
    return up
  }
  async function go(signal: AbortSignal, ready: () => void) {
    tell('')
    const solo = await get<Solo>('solo'), chosen = (await get<Chosen[]>('work')) ?? []
    if (signal.aborted) return
    try {
      // After a restart the port can still be taken for a moment, which is not worth a mention.
      for (let tries = 0; solo?.on && !own && !signal.aborted; tries++) {
        // The runner below needs the board's code, so that comes first.
        try { own = await (await lib()).ownBoard({ ...solo, boards: solo.boards.filter((b) => chosen.some((c) => c.github === b.github)) }, path.join(home, 'solo'), orca.log); if (!(await on.connection())) await on.connect(own.code()); tell('') } catch (e) {
          if ((e as { code?: string }).code === 'EADDRINUSE' && tries < 10) { await until(signal, 300); continue }
          tell(`Your board did not start: ${says(e)}`); ready(); await until(signal, 5000)
        }
      }
      ready()
      while (chosen.length && !signal.aborted) {
        try { await work(chosen, signal); if (!signal.aborted) tell('The board ended the connection') } catch (e) {
          if (signal.aborted) return
          tell(says(e))
          // A cancelled code does not come back by itself.
          if ((e as { status?: number }).status === 401) break
        }
        await until(signal, AGAIN)
      }
      if (own) await until(signal)
    } finally { const b = own; own = null; await b?.close() }
  }
  async function work(chosen: Chosen[], signal: AbortSignal) {
    const l = await lib(), c = await on.connection()
    if (!c) throw new Error('Not connected to a board')
    const boards = (await on.boards(c)).flatMap((b) => { const p = chosen.find((x) => x.github === b.github); return p ? [{ name: b.name, repo: p.path, ...(p.check ? { check: p.check, allowedCommands: l.allowed(p.check) } : {}), ...(p.preview ? { preview: p.preview } : {}) }] : [] })
    if (!boards.length) throw new Error('The board no longer has a project you work on')
    const r = await l.run({ dataDir: path.join(home, 'runner', new URL(c.origin).host.replace(':', '-')), boards }, `${c.origin}/#${c.key}`, on.cli ? new l.Orca(on.cli) : new l.Orca(), l.github, orca.log, signal)
    tell('', boards.map((b) => b.name))
    await r.ended
  }

  // --- What the setup screen asks for ---

  const found = async () => (await lib()).projects((await orca.host.call('project.list')).projects.filter((p) => p.kind === 'git' && !p.hidden && (!p.hostId || p.hostId === 'local')))
  const command = (x: unknown) => { const s = typeof x === 'string' ? x.trim() : ''; if (s.length > 500 || /[\r\n]/.test(s)) throw fail('invalid_params', 'A command is one line of at most 500 characters'); return s }

  orca.panels.handle('setup', async () => {
    const [solo, chosen, c, here, l] = await Promise.all([get<Solo>('solo'), get<Chosen[]>('work'), on.connection(), found(), lib()])
    const [gh, claude] = await Promise.all(['gh', 'claude'].map((p) => l.present(p)))
    const boards = c && !solo?.on ? await on.boards(c).catch((e) => { throw fail('action_failed', `Cannot reach the board: ${says(e)}`) }) : null
    const projects = here.map((p) => { const was = chosen?.find((x) => x.github === p.github); return { github: p.github, name: p.name, path: p.path, on: !!was, check: was?.check ?? p.check, preview: was?.preview ?? p.preview } })
    return { origin: c?.origin ?? null, solo: !!solo?.on, projects, boards, gh: !!gh, claude: !!claude, working, problem }
  })
  /** Saves which projects this computer works on. With `solo`, for a board of one's own. */
  orca.panels.handle('work', async (input) => {
    const { solo: alone, projects } = (input ?? {}) as { solo?: unknown; projects?: unknown }
    if (!Array.isArray(projects)) throw fail('invalid_params', 'Expected a list of projects')
    let solo = await get<Solo>('solo'); const here = await found(), l = await lib()
    const picked = projects.map((x: { github?: unknown; check?: unknown; preview?: unknown }) => {
      const p = here.find((y) => y.github === x?.github); if (!p) throw fail('invalid_params', `Orca has no project for ${String(x?.github)}`)
      return { p, chosen: { github: p.github, path: p.path, check: command(x.check), preview: command(x.preview) } satisfies Chosen }
    })
    if (!alone && !(await on.connection())) throw fail('action_failed', 'Connect to a board first')
    if (alone && !solo?.on && await on.connection()) throw fail('action_failed', 'Disconnect from your team\'s board first')
    if (alone || solo?.on) {
      if (!picked.length) throw fail('invalid_params', 'Choose at least one project')
      const user = solo?.user ?? await l.whoami().catch(() => { throw fail('action_failed', 'GitHub\'s command line is not signed in. Run "gh auth login" in a terminal, then try again') })
      const boards = [...(solo?.boards ?? [])]
      for (const { p } of picked) {
        const was = boards.find((b) => b.github === p.github)
        if (was) was.baseBranch = p.baseBranch
        else boards.push({ name: l.boardName(p.github, boards.map((b) => b.name)), title: p.name, github: p.github, baseBranch: p.baseBranch })
      }
      solo = { on: true, user, port: solo?.port ?? await freePort(4710), boards }
      await set('solo', solo)
    }
    await set('work', picked.length ? picked.map((x) => x.chosen) : null)
    await restart()
    if (solo?.on && !own) throw fail('action_failed', problem || 'Your board did not start')
    return {}
  })

  return {
    solo: async () => !!(await get<Solo>('solo'))?.on,
    restart, up: () => up, problem: () => problem,
    stop: () => stop.abort(),
    /** Merges and closed pull requests of an own board, which GitHub cannot tell it about. Asked for when a person looks. */
    look: () => own?.look(),
    async forget() { const solo = await get<Solo>('solo'); if (solo?.on) await set('solo', { ...solo, on: false }); await set('work', null); void restart() },
  }
}
