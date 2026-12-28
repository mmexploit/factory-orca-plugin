// What happens on GitHub and matters to the board. Webhooks bring it; after a pause it is looked up once.
import { addIssue, checkConflicts, settle } from './board.js'

import { exec } from './exec.js'
import { memberOf } from './login.js'


export const LABEL = 'factory'

export const teamOf = (c        ) => c.login?.team ?? [c.user]

/** Handles one webhook and says what it did. Doing it twice changes nothing. */
export function onEvent(config        , store       , event        , p      )         {
  const b = config.boards.find((x) => x.github && x.github === String(p.repository?.full_name ?? '').toLowerCase())
  if (!b) return 'not a repository of this factory'
  if (event === 'issues' && p.action === 'labeled' && p.label?.name === LABEL) {
    // Anyone can write an issue. Only a team member's label makes it a card, and a person still approves the card.
    const who = memberOf(teamOf(config), p.sender?.login)
    if (!who) return 'label by someone outside the team'
    return take(store, b, p.issue, who) ? 'card added' : 'already on the board'
  }
  if (event === 'pull_request' && p.action === 'closed') {
    store.update(b.name, (x) => settle(x, String(p.pull_request?.html_url), p.pull_request?.merged === true, String(p.sender?.login ?? 'github')))
    return 'pull request settled'
  }
  if (event === 'push' && p.ref === `refs/heads/${b.baseBranch}`) {
    store.update(b.name, (x) => { checkConflicts(x); return { events: [{ who: String(p.sender?.login ?? 'github'), task: null, kind: 'conflict-check' }] } })
    return 'checking for conflicts'
  }
  return 'nothing to do'
}
function take(store       , b             , issue      , who        ) {
  let added = false
  store.update(b.name, (x) => { const r = addIssue(x, { url: String(issue.html_url), title: String(issue.title ?? ''), body: String(issue.body ?? '') }, who); added = r.events.length > 0; return r })
  return added
}

/** What was missed while the factory was off. Runs once at the start; there is no polling. */
export async function catchUp(config        , store       , gh = async (...a          ) => JSON.parse(await exec('gh', a))       ) {
  for (const b of config.boards.filter((x) => x.github)) {
    for (const t of store.board(b.name).tasks) if (t.factory?.pr && !t.factory.settled) {
      const pr = await gh('pr', 'view', t.factory.pr, '--json', 'state')
      if (pr.state !== 'OPEN') store.update(b.name, (x) => settle(x, t.factory .pr , pr.state === 'MERGED', 'github'))
    }
    for (const issue of await gh('api', `repos/${b.github}/issues?state=open&labels=${LABEL}&per_page=100`)          ) {
      if (issue.pull_request || store.board(b.name).tasks.some((t) => t.factory?.issue === issue.html_url)) continue
      const past = await gh('api', `repos/${b.github}/issues/${issue.number}/events?per_page=100`)
      const who = memberOf(teamOf(config), past.findLast((e) => e.event === 'labeled' && e.label?.name === LABEL)?.actor?.login)
      if (who) take(store, b, issue, who)
    }
    store.update(b.name, (x) => { checkConflicts(x); return { events: [] } })
  }
}
