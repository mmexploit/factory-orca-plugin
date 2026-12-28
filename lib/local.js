// What the Orca plugin needs besides the runner: the projects on this computer, and a board of one's own for work without a team.
import fs from 'node:fs'

import path from 'node:path'

import { catchUp } from './events.js'
import { exec } from './exec.js'
import { createServer } from './server.js'
import { Store } from './store.js'
import { unpackDefinition } from './workflow.js'

export { github } from './github.js'
export { Orca } from './orca.js'
export { run } from './runner.js'


/** Orca's projects that belong to a GitHub repository. */
export async function projects(found                                  )                     {
  const all = await Promise.all(found.map(async (p)                          => {
    const git = (...a          ) => exec('git', ['-C', p.path, ...a], undefined, 5000).catch(() => '')
    const github = /github\.com[:/](.+?)(?:\.git)?$/.exec(await git('remote', 'get-url', 'origin'))?.[1]?.toLowerCase()
    if (!github) return null
    return { path: p.path, name: p.name, github, baseBranch: (await git('symbolic-ref', '--short', 'refs/remotes/origin/HEAD')).replace(/^origin\//, '') || 'main', ...suggest(p.path) }
  }))
  return all.filter((p) => !!p).filter((p, i, l) => l.findIndex((x) => x.github === p.github) === i)
}
export function suggest(dir        ) {
  let scripts                          = {}
  try { scripts = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts ?? {} } catch { return { check: '', preview: '' } }
  const pm = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']].find(([f]) => fs.existsSync(path.join(dir, f )))?.[1] ?? 'npm'
  const has = (s        ) => typeof scripts[s] === 'string' && !/no test specified/.test(scripts[s]), start = ['dev', 'start'].find(has)
  // A new workspace has no dependencies yet.
  const first = ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'package-lock.json'].some((f) => fs.existsSync(path.join(dir, f))) ? `${pm} install && ` : ''
  return { check: has('test') ? `${first}${pm} ${pm === 'bun' ? 'run ' : ''}test` : '', preview: start ? `${first}${pm} run ${start}` : '' }
}
/** What Claude may run without asking: the parts of the check. */
export const allowed = (check        ) => check.split('&&').map((c) => c.trim()).filter(Boolean).flatMap((c) => [c, `${c} *`])

/** The name `gh` is signed in with. */
export const whoami = async () => { const who = await exec('gh', ['api', 'user', '--jq', '.login'], undefined, 15_000); if (!who) throw new Error('No name'); return who }
export const present = (program        ) => exec(program, ['--version'], undefined, 10_000).then(() => true, () => false)


export const LIMITS                   = { total: 2, perPerson: 1, implementMinutes: 60, crashRetries: 1, checkRetries: 2, startDelaySeconds: 6, reviewRounds: 2, previews: 3 }
/** Board names come from repositories: short, and never one the board uses itself. */
export function boardName(github        , taken          ) {
  const base = github.split('/').at(-1) .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project', free = (n        ) => !taken.includes(n) && !['api', 'app', 'hooks', 'oauth2'].includes(n)
  for (let i = 1; ; i++) { const n = i === 1 ? base : `${base}-${i}`; if (free(n)) return n }
}
/** Runs a board for one person, reachable from this computer only. The work is done by a runner, as for a team. */
export async function ownBoard(own     , dataDir        , log                        )                                                                                                                                                           {
  const def = unpackDefinition(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'workflow.json'), 'utf8')))
  const config         = { port: own.port, user: own.user, accounts: [], dataDir, factory: '', limits: LIMITS, boards: own.boards.map((b) => ({ ...b, repo: '' })) }
  const store = new Store(path.join(dataDir, 'factory.db'))
  for (const b of config.boards) store.ensureBoard(b.name, b.title)
  const server              = createServer(config, store, def)
  try { await new Promise      ((ok, no) => { server.once('error', no); server.listen(own.port, '127.0.0.1', ok) }) } catch (e) { store.close(); throw e }
  let looked = 0, open = true
  const look = () => { if (performance.now() - looked < 30_000 && looked) return; looked = performance.now(); catchUp(config, store).catch((e       ) => { if (open) log(`GitHub: ${e.message}`) }) }
  look()
  return {
    look, code: () => `http://localhost:${own.port}/#${store.addKey(own.user, 'Orca on this computer')}`,
    close: () => new Promise((r) => { open = false; server.close(() => { store.close(); r() }); server.closeAllConnections() }),
  }
}
