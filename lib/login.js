// Who is asking. nginx and oauth2-proxy sign people in with GitHub and pass the name on. Agents run on the same server and
// could send that name too, so it only counts together with a secret that nginx adds.
import { createHmac, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'



/** A team member, somebody who is signed in but not in the team, or nobody. */



export function secretFrom(file        ) {
  const s = fs.readFileSync(file, 'utf8').trim()
  if (s.length < 32) throw new Error(`${file} needs a secret of at least 32 characters`)
  return s
}
const same = (a        , b        ) => { const h = (s        ) => createHmac('sha256', 'compare').update(s).digest(); return timingSafeEqual(h(a), h(b)) }

/** GitHub logins ignore case. Returns the name as the team list writes it. */
export const memberOf = (list          , login         ) => (typeof login === 'string' ? list.find((x) => x.toLowerCase() === login.toLowerCase()) : undefined)

export function identifier(config        )           {
  if (!config.login) return () => ({ user: config.user })
  const secret = secretFrom(config.login.secretFile), team = config.login.team
  return (req) => {
    const name = req.headers['x-factory-user'], proof = req.headers['x-factory-secret']
    if (typeof name !== 'string' || !name || typeof proof !== 'string' || !same(proof, secret)) return null
    const user = memberOf(team, name)
    return user ? { user } : { stranger: name }
  }
}
/** Whether GitHub signed this message. */
export function signedByGitHub(secret        , body        , signature         ) {
  return typeof signature === 'string' && same(signature, `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`)
}
