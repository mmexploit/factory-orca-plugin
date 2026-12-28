import fs from 'node:fs'
import path from 'node:path'

/** An agent by the name Orca gives it, such as "claude", "codex" or "opencode". */



























export function loadConfig(file        )         {
  if (!fs.existsSync(file)) throw new Error(`${file} is missing. Copy factory.example.json to it and fill it in.`)
  const c = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const k of ['port', 'user', 'dataDir', 'limits', 'boards']         ) if (c[k] == null) throw new Error(`${file}: "${k}" is missing`)
  for (const k of ['agent', 'agents']) if (k in c) throw new Error(`${file}: "${k}" is no longer used. Agents and models are set in the factory folder.`)
  for (const b of c.boards) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(b.name) || ['api', 'app', 'hooks', 'oauth2'].includes(b.name)) throw new Error(`${file}: invalid board name "${b.name}"`)
    // A board whose work is all done on other computers needs no checkout here.
    if (!b.repo && b.github && c.accounts?.length === 0) { b.github = b.github.toLowerCase(); continue }
    if (!path.isAbsolute(b.repo) || !fs.existsSync(path.join(b.repo, '.git'))) throw new Error(`${file}: ${b.repo} is not the absolute path of a Git checkout`)
  }
  c.limits.reviewRounds ??= 2; c.limits.previews ??= 3
  c.factory = path.resolve(path.dirname(file), c.factory ?? 'factory')
  c.accounts ??= [c.user]
  // The app is work nobody reviewed yet. On a server it needs an address apart from the board's, which does not exist yet.
  if (c.login && c.boards.some((b) => b.preview)) throw new Error(`${file}: "preview" only works on your own computer for now, not together with "login"`)
  const at = (f        ) => path.resolve(path.dirname(file), f)
  if (c.webhook) c.webhook.secretFile = at(c.webhook.secretFile)
  if (c.login) {
    if (!/^[a-z0-9.-]+$/.test(c.login.host ?? '') || !c.login.secretFile || !c.login.team?.length) throw new Error(`${file}: "login" needs a host name, a secretFile and a team`)
    c.login.secretFile = at(c.login.secretFile)
    for (const a of c.accounts) if (!c.login.team.includes(a)) throw new Error(`${file}: account "${a}" is not in the team`)
  }
  c.dataDir = path.resolve(path.dirname(file), c.dataDir)
  return c
}

/** What a runner knows by itself. Everything else it learns from the board. */

/** Commands are only taken from here: the board cannot name one to run on this computer. */
export function loadRunnerConfig(file        )               {
  if (!fs.existsSync(file)) throw new Error(`${file} is missing. Copy runner.example.json to it and fill it in.`)
  const c = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Array.isArray(c.boards) || !c.boards.length) throw new Error(`${file}: "boards" is missing`)
  for (const b of c.boards) if (typeof b.name !== 'string' || !path.isAbsolute(b.repo ?? '') || !fs.existsSync(path.join(b.repo, '.git'))) throw new Error(`${file}: board "${b.name}" needs "repo", the absolute path of a Git checkout`)
  return { ...c, dataDir: path.resolve(path.dirname(file), c.dataDir ?? 'runner-data') }
}
