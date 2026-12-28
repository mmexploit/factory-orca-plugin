// The agents, models and effort levels a person can pick for a card: what Orca finds on this computer, in the order it lists them.
import { isDirect } from './agents.js'




/** `strict`: the factory starts it itself and limits what it may do. Without models, it uses the one it is set to. */

/** `usual` is what a card gets without a pick. */


const KEEP = 10 * 60_000
export class Models {
          orca
          builder
          last                 = null
          at = 0
          asking                       = null
  constructor(orca                            , builder        ) { this.orca = orca; this.builder = builder }

  async list()                   {
    const { agent, model, effort } = this.builder, usual = { agent, model, effort }
    let error
    if (!this.last || Date.now() - this.at > KEEP) {
      this.asking ??= this.orca.agents().then((l) => {
        this.last = l.filter((a) => /^[a-z0-9][\w.-]*$/i.test(a.id)).map((a) => ({ id: a.id, name: a.name, strict: isDirect(a.id), models: arrange(a.models) })); this.at = Date.now()
      }).finally(() => { this.asking = null })
      // An older list is better than none.
      try { await this.asking } catch (e) { if (!this.last) error = (e         ).message }
    }
    const agents = this.last ?? [], models = agents.find((a) => a.id === agent)?.models ?? []
    // The factory's files may name a family, such as "haiku", which is its newest model.
    usual.model = (models.find((m) => m.id === model) ?? models.find((m) => !m.legacy && family(m.id) === model))?.id ?? model
    return { agents, usual, ...(error ? { error } : {}) }
  }
}

const VERSIONED = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/
const family = (id        ) => { const m = VERSIONED.exec(id); return m ? m[1]  + (m[4] ?? '') : null }
const version = (id        ) => { const m = VERSIONED.exec(id) ; return Number(m[2]) * 100 + Number(m[3] ?? 0) }
/** Which models are older, by the rules of Orca's picker (legacy-agent-models.ts, MIT): superseded in their family, unless they are Claude's default. */
export function arrange(raw       )          {
  const listed = raw.filter((m) => typeof m?.id === 'string' && /^[a-z0-9][\w./:@[\]-]*$/i.test(m.id)), ids = new Set(listed.map((m) => m.id)), newest = new Map                ()
  for (const { id } of listed) { const f = family(id); if (f) newest.set(f, Math.max(newest.get(f) ?? 0, version(id))) }
  return listed
    // A short name, such as "opus", beside the model it stands for is the same choice twice.
    .filter((m) => m.isDefault || !(m.resolvedModel && m.resolvedModel !== m.id && ids.has(m.resolvedModel) && family(m.resolvedModel) === m.id))
    .map((m) => {
      const f = family(m.id), efforts = (Array.isArray(m.efforts) ? m.efforts : []).filter((e     ) => /^[a-z]+$/.test(e?.value)).map((e     ) => ({ value: e.value, label: String(e.label ?? e.value) }))
      return { id: m.id, label: String(m.label ?? m.id), description: String(m.description ?? ''), isDefault: m.isDefault === true, legacy: !m.isDefault && !!f && newest.get(f)  > version(m.id), efforts, defaultEffort: efforts.some((e     ) => e.value === m.defaultEffort) ? m.defaultEffort : efforts.find((e     ) => e.value === 'medium')?.value ?? efforts[0]?.value ?? '' }
    })
}
