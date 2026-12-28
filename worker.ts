// The plugin's side that may use the network. It passes the page's requests on to the board, and listens for what waits for
// this person. Orca keeps it running while the plugin is on, so alerts come with the board's tab closed too, and work goes on.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { OrcaWorkerApi } from 'orca/worker'
import { localWork } from './work.ts'

type Need = { id: string; board: string; task: string | null; title: string; text: string; until?: string }
type Request = { path?: unknown; method?: unknown; headers?: unknown; body?: unknown; upload?: unknown }

/** Orca opens boards as files, so there is one, in a folder that shows up as a workspace called "Factory". */
export const FILE = path.join(os.homedir(), '.factory-board', 'Factory', 'board.factory')
const QUIET = 70_000 // the board gives a sign of life every 25 seconds
const BIG = 400_000 // Orca carries up to 1 MiB in one message
const fail = (code: string, message: string) => Object.assign(new Error(message), { code })
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((r) => { const t = setTimeout(r, ms); signal.addEventListener('abort', () => { clearTimeout(t); r() }, { once: true }) })

/** A connection code is the board's address and this person's key. A key only travels encrypted, or within this computer. */
export function parseCode(code: unknown): { origin: string; key: string } | null {
  const u = typeof code === 'string' ? URL.parse(code.trim()) : null, key = /^#(fk_[\w-]{43})$/.exec(u?.hash ?? '')?.[1]
  if (!u || !key || !(u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)))) return null
  return { origin: u.origin, key }
}

/** Orca's command line sits in its resources folder, somewhere above the program that runs this. It need not be on the PATH. */
export function commandLine(from: string[]) {
  for (const f of from) for (let d = path.dirname(f); d !== path.dirname(d); d = path.dirname(d)) if (fs.existsSync(path.join(d, 'bin/orca')) && /^resources$/i.test(path.basename(d))) return path.join(d, 'bin/orca')
  return null
}

let stop: (() => void) | null = null
export function deactivate() { stop?.(); stop = null }

export default function activate(orca: OrcaWorkerApi) {
  let line = new AbortController(), waiting: Need[] = []
  let said: Parameters<typeof bar> = ['Factory', 'neutral', 'Open the factory board']
  const bar = (text: string, tone: 'neutral' | 'accent' | 'warning', tooltip: string) => {
    said = [text, tone, tooltip]
    const p = work.problem()
    orca.host.call('statusBar.update', { id: 'open', text, tone: p ? 'warning' : tone, tooltip: (p ? `Your computer is not working on cards: ${p}\n${tooltip}` : tooltip).slice(0, 256) }).catch((e) => orca.log(`status bar: ${e.message}`))
  }
  const connection = async () => parseCode((await orca.host.call('secrets.get', { key: 'connection' })).value)
  const ask = (c: { origin: string; key: string }, where: string, init: RequestInit = {}) => fetch(`${c.origin}/app${where}`, { ...init, redirect: 'error', headers: { ...init.headers, authorization: `Bearer ${c.key}` } })

  const boardsOf = async (c: { origin: string; key: string }) => {
    const r = await ask(c, '/api/boards', { signal: AbortSignal.timeout(15_000) })
    if (!r.ok) throw Object.assign(new Error(r.status === 401 ? 'This connection was cancelled' : `the board answered ${r.status}`), { status: r.status })
    return (await r.json() as { boards: { name: string; title: string; github: string | null }[] }).boards
  }
  const use = async (code: string) => {
    await orca.host.call('secrets.set', { key: 'connection', value: code })
    await orca.host.call('storage.delete', { key: 'seen' })
    void listen()
  }
  const cli = commandLine([process.argv[1] ?? '', process.execPath])
  const work = localWork(orca, { cli, connection, boards: boardsOf, connect: use, changed: () => bar(...said) })
  stop = () => { line.abort(); work.stop() }

  // --- Alerts ---

  async function heard(needs: Need[]) {
    waiting = needs
    bar(needs.length ? `Factory · ${needs.length}` : 'Factory', needs.length ? 'accent' : 'neutral', needs.length ? needs.map((n) => `${n.title}: ${n.text}`).join('\n') : 'Nothing waits for you. Open the factory board')
    const seen = (await orca.host.call('storage.get', { key: 'seen' })).value as string[] | null
    const fresh = needs.filter((n) => !seen?.includes(n.id))
    if (!fresh.length && seen) return
    // Remembered first: an alert that fails once is better than one that comes back every time.
    await orca.host.call('storage.set', { key: 'seen', value: [...(seen ?? []), ...fresh.map((n) => n.id)].slice(-1000) })
    if (!seen) return // Just connected: the status bar says what was waiting already.
    const show = (title: string, body: string) => orca.host.call('notifications.show', { title, body }).catch((e) => orca.log(`notification: ${e.message}`))
    if (fresh.length > 3) await show(`${fresh.length} cards wait for you`, fresh.map((n) => n.title).join('\n').slice(0, 300))
    else for (const n of fresh) await show(n.title, n.until ? `It is available again at ${new Date(n.until).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}. Your cards go on by themselves.` : n.text)
  }
  /** Keeps one connection to the board open, and makes a new one when it breaks. */
  async function listen() {
    line.abort(); const mine = (line = new AbortController()), { signal } = mine
    const c = await connection().catch((e) => { orca.log(`connection: ${e.message}`); return null })
    if (signal.aborted) return
    if (!c) { waiting = []; return bar('Factory', 'neutral', 'Connect Orca to your factory board') }
    for (let wait = 1000; !signal.aborted; wait = Math.min(wait * 2, 60_000)) {
      const once = new AbortController(), end = () => once.abort(); signal.addEventListener('abort', end, { once: true })
      let quiet = setTimeout(end, QUIET)
      try {
        const r = await ask(c, '/alerts', { signal: once.signal })
        if (r.status === 401) return bar('Factory', 'warning', 'This connection was cancelled. Open the board to connect again')
        if (!r.ok || !r.body) throw new Error(`the board answered ${r.status}`)
        let text = ''
        for await (const part of r.body.pipeThrough(new TextDecoderStream())) {
          clearTimeout(quiet); quiet = setTimeout(end, QUIET); wait = 1000; text += part
          for (let i; (i = text.indexOf('\n\n')) >= 0; text = text.slice(i + 2)) if (text.startsWith('data: ')) await heard(JSON.parse(text.slice(6, i)).needs)
        }
      } catch (e) { if (!signal.aborted) orca.log(`alerts: ${(e as Error).message}`) } finally { clearTimeout(quiet); signal.removeEventListener('abort', end) }
      if (signal.aborted) return
      await sleep(wait, signal)
      // A short break, such as a restart of the board, is not worth a mention.
      if (wait >= 8000 && !signal.aborted) bar('Factory', 'warning', `Cannot reach the board at ${c.origin}. Trying again`)
    }
  }

  // --- The page ---

  orca.panels.handle('status', async () => ({ origin: (await connection())?.origin ?? null, solo: await work.solo() }))
  orca.panels.handle('connect', async (input) => {
    const code = String((input as { code?: unknown } | null)?.code ?? '').trim(), c = parseCode(code)
    if (!c) throw fail('invalid_params', 'This is not a connection code. Copy all of it from the board, under Connect Orca')
    const r = await ask(c, '/api/boards', { signal: AbortSignal.timeout(15_000) }).catch(() => { throw fail('action_failed', `Cannot reach the board at ${c.origin}`) })
    if (!r.ok) throw fail('action_failed', r.status === 401 ? 'The board does not know this code. Make a new one' : `The board answered ${r.status}`)
    await use(code); void work.restart()
    return { origin: c.origin }
  })
  orca.panels.handle('disconnect', async () => {
    const c = await connection()
    await orca.host.call('secrets.delete', { key: 'connection' })
    // First, while a board of one's own still runs.
    if (c) await ask(c, '/connection', { method: 'DELETE', signal: AbortSignal.timeout(10_000) }).catch(() => { /* it can still be cancelled on the board */ })
    await work.forget(); void listen()
    return {}
  })
  // A long text arrives in parts, and the request that follows names them.
  const uploads = new Map<string, string>()
  orca.panels.handle('part', async (input) => {
    const { upload, text } = (input ?? {}) as { upload?: unknown; text?: unknown }
    if (typeof upload !== 'string' || typeof text !== 'string') throw fail('invalid_params', 'Expected a part of a text')
    const all = (uploads.get(upload) ?? '') + text
    if (all.length > 6 * 1024 * 1024) { uploads.delete(upload); throw fail('too_large', 'The board is too large to save') }
    if (!uploads.has(upload) && uploads.size >= 20) uploads.delete(uploads.keys().next().value!) // left behind by a closed tab
    uploads.set(upload, all)
    return {}
  })
  orca.panels.handle('request', async (input, { signal }) => {
    const { path: where, method, headers, body, upload } = (input ?? {}) as Request, sent = (headers ?? {}) as Record<string, string>
    // Only the board's own data, whatever the page asks for.
    if (typeof where !== 'string' || !/^\/([a-z0-9][a-z0-9-]*\/)?api\/[\w\-/]*$/.test(where)) throw fail('invalid_params', 'Not an address of the board')
    const packed = typeof upload === 'string' ? uploads.get(upload) : undefined
    if (typeof upload === 'string') { uploads.delete(upload); if (packed === undefined) throw fail('action_failed', 'Part of the text got lost. Try again') }
    await work.up()
    const c = await connection()
    if (!c) return { status: 401, etag: null, body: '{"error":"Not connected"}' }
    const go = () => ask(c, where, {
      method: String(method ?? 'GET'), signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      headers: Object.fromEntries(['content-type', 'if-match', 'if-none-match'].filter((k) => typeof sent[k] === 'string').map((k) => [k, sent[k]!])),
      ...(packed !== undefined ? { body: gunzipSync(Buffer.from(packed, 'base64')) } : typeof body === 'string' ? { body } : {}),
    })
    // A connection kept from before the board restarted fails once. Reading again changes nothing.
    const r = await go().catch((e) => { if ((method ?? 'GET') !== 'GET' || e.cause?.code !== 'ECONNRESET') throw e; return go() }).catch((e) => { throw fail('action_failed', `Cannot reach the board: ${e.message}`) })
    const text = await r.text(), big = text.length > BIG
    return { status: r.status, etag: r.headers.get('etag'), body: big ? gzipSync(text).toString('base64') : text, gzip: big }
  })

  // --- Opening the board ---

  async function openBoard() {
    work.look()
    if (!fs.existsSync(FILE)) { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, 'Open this file in Orca to see the factory board. It holds no data.\n') }
    const folder = fs.realpathSync(path.dirname(FILE))
    const home = (await orca.host.call('workspace.list')).workspaces.find((w) => (!w.hostId || w.hostId === 'local') && fs.existsSync(w.path) && fs.realpathSync(w.path) === folder)
    if (home) {
      await orca.host.call('workspace.open', { workspaceId: home.id })
      await orca.host.call('editor.open', { workspaceId: home.id, path: path.basename(FILE) })
    } else await firstOpen()
    return waiting.length ? `${waiting.length} waiting for you` : 'Factory board opened'
  }
  /** The name Orca knows the plugin by starts with the owner of its repository, or "local" when it is loaded from a folder. */
  const id = () => {
    const m = JSON.parse(fs.readFileSync(new URL('./orca-plugin.json', import.meta.url), 'utf8')) as { id: string; repository?: string }
    return `${/^https:\/\/github\.com\/([^/]+)\//.exec(m.repository ?? '')?.[1]?.toLowerCase() ?? 'local'}.${m.id}`
  }
  /** Plugins cannot add a folder to Orca, but its command line can, so the first time goes through that. */
  function firstOpen() {
    return new Promise<void>((resolve, reject) => execFile(cli ?? 'orca', ['plugin', 'open', id(), '--editor', FILE, '--json'], { timeout: 30_000 }, (e, out, err) => (e ? reject(fail('action_failed', `Could not open the board: ${(err || out || e.message).trim().slice(0, 300)}`)) : resolve())))
  }
  orca.commands.register('open', () => openBoard().catch((e) => { orca.log(`open: ${e.message}`); bar('Factory', 'warning', e.message); throw e }))
  void work.restart().then(listen)
}
