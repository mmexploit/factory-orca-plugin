// Git and GitHub. The service does this itself: agents never push.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { exec } from './exec.js'

// The agent can write in the worktree, so no hook or signing helper found there may run here.
const git = (cwd        , ...args          ) => exec('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], cwd)
// "@name" in text from an agent or a card must not notify anybody on GitHub.
const quiet = (s        ) => s.replace(/@(?=[\w-])/g, '@\u200b')
































const fetch = (cwd        , b        ) => git(cwd, 'fetch', '--quiet', 'origin', `+refs/heads/${b}:refs/remotes/origin/${b}`)
const unmergedFiles = async (cwd        ) => (await git(cwd, 'diff', '--name-only', '-z', '--diff-filter=U')).split('\0').filter(Boolean)

/** Runs git with an index of its own that holds the worktree as it is, so the real index stays untouched. */
async function withFiles   (cwd        , fn                                                             ) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-index-')), env = { GIT_INDEX_FILE: path.join(dir, 'index') }
  const run = (...args          ) => exec('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], cwd, undefined, env)
  try { await run('read-tree', 'HEAD'); await run('add', '-A'); return await fn(run) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

export const github           = {
  async fetchBase(repo, base) { await git(repo, 'fetch', '--quiet', 'origin', base); return `origin/${base}` },
  async snapshot(repo, commit, dir) { await git(repo, 'worktree', 'add', '--quiet', '--detach', dir, commit) },
  async discard(repo, dir) {
    if (!path.basename(dir).startsWith('factory-read-')) throw new Error(`${dir} is not a temporary copy`)
    fs.rmSync(dir, { recursive: true, force: true })
    await git(repo, 'worktree', 'prune')
  },
  async prepare(worktree, branches) {
    for (const b of branches) {
      await fetch(worktree, b)
      try { await git(worktree, 'merge', '--quiet', '--no-edit', `origin/${b}`) } catch (e) {
        await git(worktree, 'merge', '--abort').catch(() => { /* nothing to abort */ })
        throw new Error(`the unmerged work this builds on does not fit together (${b}). Merge its pull request first. ${e instanceof Error ? e.message : ''}`)
      }
    }
    return git(worktree, 'rev-parse', 'HEAD')
  },
  async conflicts(repo, a, b) {
    await fetch(repo, a); await fetch(repo, b)
    try { await git(repo, 'merge-tree', '--write-tree', `origin/${a}`, `origin/${b}`); return false } catch (e) {
      if ((e                      ).code === 1) return true
      throw e
    }
  },
  async mergeIn(worktree, branch) {
    await fetch(worktree, branch)
    try { await git(worktree, 'merge', '--quiet', '--no-edit', `origin/${branch}`); return [] } catch (e) {
      const files = await unmergedFiles(worktree)
      if (!files.length) throw e
      return files
    }
  },
  async forkPoint(worktree, base) { return git(worktree, 'merge-base', `origin/${base}`, 'HEAD') },
  async isClean(worktree) { return !(await git(worktree, 'status', '--porcelain')) },
  async stamp(worktree) {
    return { ref: await git(worktree, 'symbolic-ref', '-q', 'HEAD'), head: await git(worktree, 'rev-parse', 'HEAD'), tree: await withFiles(worktree, (run) => run('write-tree')) }
  },
  async restore(worktree, to) {
    const ref = await git(worktree, 'symbolic-ref', '-q', 'HEAD').catch(() => ''), head = await git(worktree, 'rev-parse', 'HEAD')
    const moved = ref !== to.ref || head !== to.head
    if (moved) {
      await git(worktree, 'symbolic-ref', 'HEAD', to.ref)
      await git(worktree, 'reset', '--quiet', '--soft', to.head)
    }
    const changed = await withFiles(worktree, async (run) => {
      if (await run('write-tree') === to.tree) return false
      await run('restore', `--source=${to.tree}`, '--worktree', '--', ':/'); return true
    })
    return moved || changed
  },
  async unresolved(worktree) {
    return (await unmergedFiles(worktree)).filter((f) => { try { return /^(<{7}|>{7}) /m.test(fs.readFileSync(path.join(worktree, f), 'utf8')) } catch { return false } })
  },
  async hasWork(worktree, start) { return !(await this.isClean(worktree)) || Number(await git(worktree, 'rev-list', '--count', `${start}..HEAD`)) > 0 },
  async commit(worktree, start, message) {
    await git(worktree, 'add', '-A')
    if (await git(worktree, 'status', '--porcelain')) await git(worktree, 'commit', '--quiet', '-m', message)
    return this.hasWork(worktree, start)
  },
  async publish(worktree, branch, base, title, body) {
    await git(worktree, 'push', '--quiet', '--set-upstream', 'origin', `HEAD:refs/heads/${branch}`)
    const found = JSON.parse(await exec('gh', ['pr', 'list', '--head', branch, '--state', 'open', '--json', 'url'], worktree))
    if (found[0]) return found[0].url
    return exec('gh', ['pr', 'create', '--head', branch, '--base', base, '--title', quiet(title), '--body', quiet(body)], worktree)
  },
  async openBranch(repo, pr) {
    const p = JSON.parse(await exec('gh', ['pr', 'view', pr, '--json', 'state,headRefName'], repo))
    return p.state === 'OPEN' ? p.headRefName : null
  },
}
