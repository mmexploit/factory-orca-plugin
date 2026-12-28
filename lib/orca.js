// The only file that knows Orca. It makes worktrees and terminals; what runs in them is ours.
import { exec } from './exec.js'



/** blocked: it waits for a person in its terminal. unknown: not every agent tells Orca what it does. gone: its terminal is closed. */

















const quote = (s        ) => `'${s.replaceAll("'", `'\\''`)}'`

export class Orca                       {
          bin
  constructor(bin = process.env.ORCA_BIN ?? (process.platform === 'darwin' ? '/Applications/Orca.app/Contents/Resources/bin/orca' : 'orca-ide')) { this.bin = bin }
          async call(...args          )               {
    const r = JSON.parse(await exec(this.bin, [...args, '--json']))
    if (!r.ok) throw new Error(`Orca: ${r.error?.message ?? 'unknown error'}`)
    return r.result
  }
  async createWorktree(repo        , name        , base        ) {
    const { worktree: w } = await this.call('worktree', 'create', `--repo=path:${repo}`, `--name=${name}`, `--base-branch=${base}`, '--no-parent', '--setup=inherit')
    return { path: w.path          , branch: (w.branch          ).replace('refs/heads/', '') }
  }
  async runInTerminal(worktree        , title        , argv          ) {
    const { terminal } = await this.call('terminal', 'create', `--worktree=path:${worktree}`, `--title=${title}`, `--command=exec ${argv.map(quote).join(' ')}`)
    return terminal.handle
  }
  async closeTerminal(handle        ) { await this.call('terminal', 'close', `--terminal=${handle}`) }
  async agents() {
    const [{ agents }, listed] = await Promise.all([this.call('agent', 'installed'), this.call('agent', 'models').catch((e       ) => e)])
    if (!Array.isArray(agents)) throw new Error('Orca lists no agents')
    return agents.map(({ id, name })         => {
      const m = Array.isArray(listed) ? listed.find((x) => x.agent === id) : { error: listed.message }
      return { id, name: name ?? id, models: Array.isArray(m?.models) ? m.models : [], ...(m?.error ? { error: String(m.error) } : {}) }
    })
  }
  async startAgent(worktree        , { agent, model, effort, prompt }                                                                  ) {
    const { outcome: o } = await this.call('agent', 'launch', `--agent=${agent}`, `--worktree=path:${worktree}`, '--surface=terminal', ...(model ? [`--model=${model}`] : []), ...(model && effort ? [`--effort=${effort}`] : []), `--prompt=${prompt}`)
    if (o?.kind !== 'terminal' || !o.handle) throw new Error(`Orca did not start ${agent} in a terminal`)
    return { terminal: o.handle          , pane: String(o.paneKey ?? '') }
  }
  async agentState(worktree        , { terminal, pane }                                    )                      {
    const { agents } = await this.call('agent', 'list', `--worktree=path:${worktree}`), a = (agents         ).find((x) => x.paneKey === pane)
    if (a) return { state: a.state === 'waiting' ? 'blocked' : ['working', 'blocked', 'done'].includes(a.state) ? a.state : 'unknown', said: String(a.lastAssistantMessage ?? '') }
    const open = await this.call('terminal', 'show', `--terminal=${terminal}`).then((r) => !r.terminal?.orphaned, () => false)
    return { state: open ? 'unknown' : 'gone', said: '' }
  }
  async openTab(worktree        , url        ) {
    const at = `--worktree=path:${worktree}`, { tabs } = await this.call('tab', 'list', at)
    const open = tabs.find((t) => t.url === url)
    // The card's own window, in front. Orca's other commands leave the page behind the browser, or behind another window of Orca.
    await this.call('open', '--new-window', at)
    await (open ? this.call('tab', 'switch', `--page=${open.browserPageId}`, at, '--focus') : this.call('tab', 'create', at, `--url=${url}`, '--focus'))
  }
}
