import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { emptyBoard, etagOf, parseBoard, serialize, now } from './board.js'




/** running: the agent works. publish: it finished, and its pull request is being made. The rest are final. */









/** A person's own computer that works for them. */


/** Lets a program act as the person who made it, such as their Orca. */


/** A browser that takes alerts for a person. */

const NEXT = '(SELECT COALESCE(MAX(rev), 0) + 1 FROM runs)'
const hash = (secret        ) => createHash('sha256').update(secret).digest('hex')

export class Store                                {
          db
  /** Called after every saved change of a board. */          listeners = new Set            ()
  constructor(file        ) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS boards (name TEXT PRIMARY KEY, doc TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, at TEXT NOT NULL, board TEXT NOT NULL, task TEXT, who TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT);
      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY, board TEXT NOT NULL, card TEXT NOT NULL, task TEXT NOT NULL, stage TEXT NOT NULL, agent TEXT NOT NULL, model TEXT NOT NULL,
        account TEXT NOT NULL, status TEXT NOT NULL, attempt INTEGER NOT NULL, dir TEXT NOT NULL, prompt TEXT NOT NULL,
        worktree TEXT, branch TEXT, terminal TEXT, session TEXT, result TEXT, usage TEXT, error TEXT, started_at TEXT NOT NULL, ended_at TEXT);
      CREATE TABLE IF NOT EXISTS pauses (account TEXT NOT NULL, agent TEXT NOT NULL, until TEXT NOT NULL, PRIMARY KEY (account, agent));
      CREATE TABLE IF NOT EXISTS keys (id INTEGER PRIMARY KEY, user TEXT NOT NULL, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, used_at TEXT);
      CREATE TABLE IF NOT EXISTS devices (id INTEGER PRIMARY KEY, user TEXT NOT NULL, name TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL, gone INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS told (id INTEGER PRIMARY KEY, user TEXT NOT NULL, need TEXT NOT NULL, UNIQUE (user, need));
      CREATE TABLE IF NOT EXISTS previews (card TEXT PRIMARY KEY, board TEXT NOT NULL, dir TEXT NOT NULL, port INTEGER NOT NULL, terminal TEXT NOT NULL, started_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runners (user TEXT PRIMARY KEY, key INTEGER NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, boards TEXT NOT NULL, catalog TEXT NOT NULL, seen_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS runs_card ON runs (card, id);
      CREATE INDEX IF NOT EXISTS runs_status ON runs (status);`)
    const columns = this.db.prepare('PRAGMA table_info(runs)').all()
    if (!columns.some((c) => c.name === 'log')) this.db.exec('ALTER TABLE runs ADD COLUMN log TEXT')
    if (!columns.some((c) => c.name === 'rev')) this.db.exec('ALTER TABLE runs ADD COLUMN rev INTEGER NOT NULL DEFAULT 1')
    this.db.exec('CREATE INDEX IF NOT EXISTS runs_rev ON runs (rev)')
    if (!columns.some((c) => c.name === 'start')) this.db.exec('ALTER TABLE runs ADD COLUMN start TEXT')
    if (!columns.some((c) => c.name === 'reply')) this.db.exec('ALTER TABLE runs ADD COLUMN reply TEXT')
    if (!columns.some((c) => c.name === 'worker')) this.db.exec(`ALTER TABLE runs ADD COLUMN worker TEXT NOT NULL DEFAULT 'implement'`)
  }
  close() { this.db.close() }

  ensureBoard(name        , title        ) {
    this.db.prepare('INSERT OR IGNORE INTO boards (name, doc) VALUES (?, ?)').run(name, serialize(emptyBoard(title)))
  }
  /** The board as saved, with its version. */
  read(name        )                                       {
    const row = this.db.prepare('SELECT doc FROM boards WHERE name = ?').get(name)
    return row ? { doc: row.doc, etag: etagOf(row.doc) } : null
  }
  board(name        )        {
    const r = this.read(name)
    if (!r) throw new Error(`No board ${name}`)
    return parseBoard(r.doc)
  }
  /** Changes the board and records why, together or not at all. */
  update(name        , change        ) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const b = this.board(name), { board = b, events } = change(b)
      this.db.prepare('UPDATE boards SET doc = ? WHERE name = ?').run(serialize(board), name)
      const add = this.db.prepare('INSERT INTO events (at, board, task, who, kind, detail) VALUES (?, ?, ?, ?, ?, ?)')
      for (const e of events) add.run(now(), name, e.task, e.who, e.kind, e.detail === undefined ? null : JSON.stringify(e.detail))
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
    for (const f of this.listeners) f()
  }
  events(board        ) {
    return this.db.prepare('SELECT at, task, who, kind, detail FROM events WHERE board = ? ORDER BY id').all(board)
  }

  addRun(r        )      {
    const res = this.db.prepare(`INSERT INTO runs (board, card, task, stage, worker, agent, model, account, status, attempt, dir, prompt, reply, started_at, rev)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ${NEXT})`).run(r.board, r.card, r.task, r.stage, r.worker, r.agent, r.model, r.account, r.attempt, r.dir, r.prompt, r.reply, new Date().toISOString())
    return this.run(Number(res.lastInsertRowid))
  }
  run(id        ) { return this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id)                   }
  setRun(id        , patch              ) {
    const keys = Object.keys(patch)
    this.db.prepare(`UPDATE runs SET ${keys.map((k) => `${k} = ?, `).join('')}rev = ${NEXT} WHERE id = ?`).run(...keys.map((k) => patch[k] ?? null), id)
    return this.run(id)
  }
  endRun(id        , status           , error                = null) { return this.setRun(id, { status, error, ended_at: new Date().toISOString() }) }
  /** An account whose subscription is used up starts nothing until then. */
  pause(account        , agent           , until        ) { this.db.prepare('INSERT OR REPLACE INTO pauses VALUES (?, ?, ?)').run(account, agent, until) }
  pausedUntil(account        , agent           ) {
    return (this.db.prepare('SELECT until FROM pauses WHERE account = ? AND agent = ? AND until > ?').get(account, agent, new Date().toISOString())                                 )?.until ?? null
  }
  unpause(account        ) { this.db.prepare('DELETE FROM pauses WHERE account = ?').run(account) }
  /** The secret is shown once and only its hash is kept, so reading the database gives nobody a key. */
  addKey(user        , name        ) {
    const secret = `fk_${randomBytes(32).toString('base64url')}`
    this.db.prepare('INSERT INTO keys (user, name, hash, created_at) VALUES (?, ?, ?, ?)').run(user, name, hash(secret), now())
    return secret
  }
  keyOwner(secret        ) { return this.db.prepare('SELECT id, user FROM keys WHERE hash = ?').get(hash(secret))                                             }
  keysOf(user        ) { return this.db.prepare('SELECT id, name, created_at, used_at FROM keys WHERE user = ? ORDER BY id').all(user)          }
  usedKey(id        ) { this.db.prepare('UPDATE keys SET used_at = ? WHERE id = ?').run(now(), id) }
  removeKey(user        , id        ) { return this.db.prepare('DELETE FROM keys WHERE user = ? AND id = ?').run(user, id).changes > 0 }
  /** One browser belongs to one person: whoever turned its alerts on last. */
  addDevice(user        , name        , endpoint        , p256dh        , auth        ) {
    this.db.prepare('INSERT INTO devices (user, name, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET user = excluded.user, name = excluded.name, p256dh = excluded.p256dh, auth = excluded.auth, gone = 0').run(user, name, endpoint, p256dh, auth, now())
  }
  devices(user        ) { return this.db.prepare('SELECT * FROM devices WHERE user = ? ORDER BY id').all(user)             }
  deviceOwners() { return (this.db.prepare('SELECT DISTINCT user FROM devices WHERE gone = 0').all()                      ).map((x) => x.user) }
  deviceGone(id        ) { this.db.prepare('UPDATE devices SET gone = 1 WHERE id = ?').run(id) }
  removeDevice(user        , id        ) { return this.db.prepare('DELETE FROM devices WHERE user = ? AND id = ?').run(user, id).changes > 0 }
  /** What a person was alerted about already. */
  told(user        ) { return new Set((this.db.prepare('SELECT need FROM told WHERE user = ?').all(user)                      ).map((x) => x.need)) }
  tell(user        , ids          ) {
    const add = this.db.prepare('INSERT OR IGNORE INTO told (user, need) VALUES (?, ?)')
    for (const id of ids) add.run(user, id)
    this.db.prepare('DELETE FROM told WHERE user = ? AND id NOT IN (SELECT id FROM told WHERE user = ? ORDER BY id DESC LIMIT 1000)').run(user, user)
  }
  previews() { return this.db.prepare('SELECT * FROM previews ORDER BY started_at').all()                 }
  preview(card        ) { return this.db.prepare('SELECT * FROM previews WHERE card = ?').get(card)                           }
  addPreview(p            ) { this.db.prepare('INSERT INTO previews (card, board, dir, port, terminal, started_at) VALUES (?, ?, ?, ?, ?, ?)').run(p.card, p.board, p.dir, p.port, p.terminal, p.started_at) }
  removePreview(card        ) { this.db.prepare('DELETE FROM previews WHERE card = ?').run(card) }
  runsSince(rev        , boards          ) { return (this.db.prepare('SELECT * FROM runs WHERE rev > ? ORDER BY rev').all(rev)                    ).filter((r) => boards.includes(r.board)) }
  pausesOf(account        ) { return this.db.prepare('SELECT agent, until FROM pauses WHERE account = ? AND until > ? ORDER BY agent').all(account, new Date().toISOString())                                       }
  runners() { return this.db.prepare('SELECT * FROM runners ORDER BY user').all()                }
  /** One computer per person. A new one takes the place of the old. */
  setRunner(r                            ) { this.db.prepare('INSERT OR REPLACE INTO runners (user, key, id, name, boards, catalog, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(r.user, r.key, r.id, r.name, r.boards, r.catalog, now()) }
  removeRunner(key        ) { this.db.prepare('DELETE FROM runners WHERE key = ?').run(key) }
  activeRuns() { return this.db.prepare(`SELECT * FROM runs WHERE status IN ('running', 'publish') ORDER BY id`).all()                     }
  runsOf(card        ) { return this.db.prepare('SELECT * FROM runs WHERE card = ? ORDER BY id DESC').all(card)                     }
}
