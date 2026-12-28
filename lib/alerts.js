// What waits for a person right now. It is worked out from the board each time, so nobody misses anything while they are away,
// and nobody hears about something that is settled already.
import { yoloCovered } from './board.js'


import { QUESTION } from './engine.js'



/** What `user` has to do on a board: answer, approve or review. Only the person who approved a card is asked. */
export function needs(b       , board        , user        , def            , at = Date.now())         {
  const covered = yoloCovered(b), out         = []
  for (const t of b.tasks) {
    const f = t.factory
    if (!f || t.state === 'done') continue
    const add = (what        , title        ) => out.push({ id: `${f.uid}:${what}`, board, task: t.id, title: `${t.id} ${title}`, text: t.title })
    if (f.paused && t.state !== 'review' && (f.approvedBy ?? t.who) === user && Date.parse(f.paused) > at && !out.some((n) => n.until === f.paused)) out.push({ id: `paused:${f.paused}`, board, task: null, title: 'Your agent subscription is used up', text: 'Your cards go on by themselves once it is available again.', until: f.paused })
    if (f.approvedBy !== user) continue
    if (t.state === 'doing' && f.status === 'waiting') {
      const asked = t.notes.findLastIndex((n) => n.by !== 'human' && n.text.startsWith(QUESTION))
      if (!t.notes.slice(asked + 1).some((n) => n.by === 'human' && n.who === user)) add(`question:${t.notes[asked]?.at ?? ''}`, 'waits for your answer')
    } else if (t.state === 'doing' && f.status === 'running' && f.blocked) add(`blocked:${f.blocked}`, 'needs you in its terminal in Orca')
    else if (covered.has(t)) continue // YOLO approves and accepts these itself.
    else if (t.state === 'doing' && f.status === 'gate') add(`gate:${f.gate}`, `needs your approval: ${def.stages.get(f.stage )?.label ?? f.stage}`)
    // Resolving conflicts takes a card out of review and back. That is no news, so only a new approval counts as another round.
    else if (t.state === 'review') add(`review:${f.approvedAt ?? ''}`, 'is ready for your review')
  }
  return out
}
