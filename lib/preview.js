// Runs the app a card is about, from the card's own worktree, so people can look at the work before they accept it.
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { findCard, now, Refused } from './board.js'






const RUNNER = path.join(import.meta.dirname, '../runner/preview.sh')
const START_MINUTES = 5, HOURS = 8, PORTS = 200
const read = (f        ) => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
const alive = (pid        ) => { try { process.kill(pid, 0); return true } catch { return false } }
const sleep = (ms        ) => new Promise((r) => setTimeout(r, ms))
/** Work on it can be looked at only while it is under way or waits for a review. */
const shown = (t       ) => t?.state === 'doing' || t?.state === 'review'

export class Previews {
          config
          store
          rows
          orca
          firstPort
          timer
          busy = false
          line                   = Promise.resolve()
  constructor(config        , store        , rows             , orca            , firstPort = 5200) {
    this.rows = rows; this.firstPort = firstPort; this.config = config; this.store = store; this.orca = orca }

  run(ms = 1000) { this.timer = setInterval(() => { if (!this.busy) { this.busy = true; void this.inTurn(() => this.tick()).catch((e) => console.error(`[${now()}] previews: ${e.message}`)).finally(() => { this.busy = false }) } }, ms) }
  end() { clearInterval(this.timer) }
  /** One change at a time, so two people cannot start the same preview twice. */
          inTurn   (fn                  )             { const p = this.line.then(fn); this.line = p.catch(() => {}); return p }

  start(board        , uid        , who        ) { return this.inTurn(() => this.launch(board, uid, who)) }
  stop(board        , uid        , who        ) { return this.inTurn(async () => { const row = this.rows.preview(uid); if (row) await this.kill(row); await this.show(board, uid, null, who, 'preview-stopped') }) }
  /** Shows the app in Orca's own browser, next to the card's code. */
  async open(board        , uid        ) {
    const url = findCard(this.store.board(board), uid)?.factory?.preview?.url, tree = this.worktree(uid)
    if (!url || !tree) throw new Refused('The preview is not running')
    await this.orca.openTab(tree, url)
  }

          worktree(uid        ) { return this.store.runsOf(uid).find((r) => r.branch && r.worktree && fs.existsSync(r.worktree))?.worktree ?? null }
          async show(board        , uid        , p                , who = 'factory', kind         ) {
    await this.store.update(board, (b) => {
      const t = findCard(b, uid)
      if (!t?.factory) return { events: [] }
      if (p) t.factory.preview = p; else delete t.factory.preview
      return { events: kind ? [{ who, task: t.id, kind }] : [] }
    })
  }
          async launch(board        , uid        , who        ) {
    const command = this.config.boards.find((b) => b.name === board)?.preview, t = findCard(this.store.board(board), uid), tree = this.worktree(uid)
    if (!command) throw new Refused('This project has no preview command')
    if (!t || !shown(t) || !tree) throw new Refused('There is no work to show yet')
    const old = this.rows.preview(uid)
    if (old) await this.kill(old)
    const others = this.rows.previews(), most = this.config.limits.previews
    if (others.length >= most) throw new Refused(`${others.length} previews are running, which is the most at once. Stop one first: ${others.map((p) => findCard(this.store.board(p.board), p.card)?.id).filter(Boolean).join(', ')}`)
    fs.mkdirSync(path.join(this.config.dataDir, 'previews'), { recursive: true })
    const dir = fs.mkdtempSync(path.join(this.config.dataDir, 'previews', `${board}-${t.id}-`)), port = await freePort(this.firstPort, new Set(others.map((p) => p.port)))
    fs.writeFileSync(path.join(dir, 'command'), command.replaceAll('{port}', String(port))); fs.writeFileSync(path.join(dir, 'port'), String(port))
    try {
      const terminal = await this.orca.runInTerminal(tree, `${t.id} Preview`, ['/bin/bash', RUNNER, dir])
      this.rows.addPreview({ card: uid, board, dir, port, terminal, started_at: now() })
      await this.show(board, uid, { status: 'starting', at: now() }, who, 'preview-started')
    } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); await this.show(board, uid, { status: 'failed', at: now(), error: `It could not start: ${(e         ).message}` }) }
  }
          async kill(row            ) {
    const pid = Number(read(path.join(row.dir, 'pid'))), was = pid > 0 && !fs.existsSync(path.join(row.dir, 'exit')) && alive(pid)
    await this.orca.closeTerminal(row.terminal).catch(() => { /* already closed */ })
    // Some servers outlive their terminal, and would keep the port.
    for (let i = 0; was && i < 20 && group(pid, 0); i++) await sleep(100)
    if (was && group(pid, 0)) { group(pid, 'SIGTERM'); await sleep(500); group(pid, 'SIGKILL') }
    this.rows.removePreview(row.card); fs.rmSync(row.dir, { recursive: true, force: true })
  }

          async tick() {
    for (const row of this.rows.previews()) {
      const known = this.config.boards.some((b) => b.name === row.board), t = known ? findCard(this.store.board(row.board), row.card) : undefined, age = (Date.now() - Date.parse(row.started_at)) / 60_000
      if (!shown(t) || age > HOURS * 60) { await this.kill(row); if (known) await this.show(row.board, row.card, null); continue }
      const status = t .factory .preview?.status, pid = Number(read(path.join(row.dir, 'pid'))), ended = fs.existsSync(path.join(row.dir, 'exit')) || (pid ? !alive(pid) : age > 1)
      const url = `http://localhost:${row.port}/`
      if (ended || (status === 'starting' && age > START_MINUTES)) {
        const out = read(path.join(row.dir, 'out')).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim().slice(-800)
        await this.kill(row)
        await this.show(row.board, row.card, { status: 'failed', at: now(), error: `${ended ? 'The app ended' : `The app did not answer on port ${row.port} within ${START_MINUTES} minutes`}.${out ? `\n\n${out}` : ''}` })
      } else if (status !== 'running' && await answers(url)) await this.show(row.board, row.card, { status: 'running', at: now(), url })
    }
    for (const b of this.config.boards) for (const t of this.store.board(b.name).tasks) {
      // A failed one has nothing running, only its message.
      if (t.factory?.preview && !shown(t)) await this.show(b.name, t.factory.uid, null)
    }
  }
}

function group(pid        , signal                    ) { try { process.kill(-pid, signal); return true } catch { return false } }
async function answers(url        ) { try { const r = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'manual' }); await r.body?.cancel(); return true } catch { return false } }
async function freePort(first        , taken             ) {
  const free = (port        , host        ) => new Promise         ((r) => { const s = net.createServer(); s.once('error', (e                       ) => r(e.code !== 'EADDRINUSE')); s.listen({ port, host, exclusive: true }, () => s.close(() => r(true))) })
  for (let p = first; p < first + PORTS; p++) if (!taken.has(p) && await free(p, '127.0.0.1') && await free(p, '::')) return p
  throw new Refused('No port is free for a preview')
}
