// Lets the board's own page run in an Orca tab. The tab has no network, so the page's requests go to the plugin's worker, which
// passes them on. Loaded before the page; `factoryHost` is what the page asks for where a browser would have an address.
(() => {
  'use strict'
  orca.document?.get().catch(() => {}) // Orca expects an editor to read its file; this one holds nothing.
  const realFetch = window.fetch.bind(window), root = document.documentElement
  const ask = (name, input = {}, signal) => orca.plugin.request(name, input, { timeoutMs: 30000, signal })
  const store = { get: () => { try { return localStorage.getItem('factory:board') } catch { return null } }, set: (x) => { try { localStorage.setItem('factory:board', x) } catch { /* not kept */ } } }
  const reply = (status, body = '', etag = null) => new Response(status === 204 || status === 304 ? null : body, { status, headers: { 'Content-Type': 'application/json', ...(etag ? { ETag: etag } : {}) } })

  const through = async (text, stream) => new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(stream)).arrayBuffer())
  const unzip = async (b64) => new TextDecoder().decode(await through(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), new DecompressionStream('gzip')))
  const zip = async (text) => { const b = await through(text, new CompressionStream('gzip')); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s) }
  const PART = 20000 // a character takes up to 3 bytes
  async function send(path, { method = 'GET', headers, body, signal } = {}) {
    let r
    try {
      // Orca takes at most 64 KiB in one message from a tab, so a longer text goes compressed and in parts.
      let sent = {}
      if (typeof body === 'string' && body.length <= PART) sent = { body }
      else if (typeof body === 'string') {
        const all = await zip(body), upload = crypto.randomUUID()
        for (let i = 0; i < all.length; i += PART) await ask('part', { upload, text: all.slice(i, i + PART) }, signal ?? undefined)
        sent = { upload }
      }
      r = await ask('request', { path, method, headers: Object.fromEntries(new Headers(headers)), ...sent }, signal ?? undefined)
    } catch (e) {
      if (method === 'GET') throw e // the page shows that the board is out of reach, and tries again
      console.warn(`Factory: ${method} ${path}: ${e.message}`)
      return reply(503, JSON.stringify({ error: e.message }))
    }
    if (r.status === 401) connectForm('This connection was cancelled. Paste a new code to connect again.')
    return reply(r.status, r.gzip ? await unzip(r.body) : r.body, r.etag)
  }

  let solo = false
  // The first board, or the one shown last time, once the plugin is connected.
  const ready = (async () => {
    for (let i = 0; ; i++) try { const s = await ask('status'); solo = s.solo; if (!s.origin) return false; break } catch (e) { if (i >= 10) throw e; await new Promise((r) => setTimeout(r, 500)) }
    const r = await send('/api/boards')
    if (!r.ok) return false
    const names = (await r.json()).boards.map((b) => b.name)
    host.board = names.includes(store.get()) ? store.get() : names[0]
    return true
  })()
  ready.catch(() => {})

  window.fetch = async (url, opts = {}) => {
    const u = String(url)
    if (!/^\/|^api\//.test(u)) return realFetch(url, opts)
    if (!(await ready)) return reply(401, '{"error":"Not connected"}')
    if (opts.body && typeof opts.body !== 'string') return reply(501, '{"error":"Images are not supported yet"}')
    return send(u.startsWith('/') ? u : `/${host.board}/${u}`, opts)
  }

  const dark = Object.defineProperty(new EventTarget(), 'matches', { get: () => root.classList.contains('dark') })
  orca.on('theme', () => dark.dispatchEvent(new Event('change')))
  // Before the page draws anything, so it does not flash in the other theme.
  const host = window.factoryHost = {
    board: '', dark,
    open(name) { host.board = name; store.set(name) },
    async disconnect() { try { await ask('disconnect') } catch { /* asked again below */ } start(solo ? 'Your board is off. Its cards are kept for the next time.' : 'Orca is disconnected from the board.') },
    work: () => projects(solo, true),
    async failed() {
      let why = ''
      try { if (await ready) why = 'The board did not load.' } catch (e) { why = `Cannot reach the board. ${e.message}` }
      if (showing()) return
      if (!why) return start()
      card('Your factory', status(why), el('div', { className: 'row' }, el('button', { className: 'primary', textContent: 'Try again', onclick: () => location.reload() }), el('button', { textContent: 'Set up again', onclick: () => host.disconnect() })))
    },
  }

  // --- Setting up: on one's own or with a team, and what this computer works on ---

  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null)); return e }
  const showing = () => document.getElementById('factory-setup')
  function card(title, ...kids) {
    const w = document.getElementById('welcome')
    if (!document.getElementById('factory-style')) document.head.append(el('style', { id: 'factory-style', textContent: `
      #welcome:has(#factory-setup) { align-items: flex-start; overflow: auto; } #factory-setup { margin: auto; max-width: 540px; }
      #factory-setup input:not([type=checkbox]) { width: 100%; } #factory-setup [role=status]:empty { display: none; } #factory-setup input[type=checkbox] { flex: none; }
      .fs-pick { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; width: 100%; height: auto; padding: 14px 16px; text-align: left; white-space: normal; }
      .fs-pick span, .fs-row small { color: var(--muted); font-weight: 400; }
      .fs-rows { display: flex; flex-direction: column; border: 1px solid var(--border); border-radius: 8px; max-height: 46vh; overflow: auto; }
      .fs-row { padding: 10px 12px; } .fs-row + .fs-row { border-top: 1px solid var(--border); }
      .fs-row > label { display: flex; gap: 10px; align-items: baseline; cursor: pointer; } .fs-row > label > span { display: flex; flex-direction: column; min-width: 0; overflow-wrap: anywhere; }
      .fs-more { display: flex; flex-direction: column; gap: 8px; padding: 10px 0 2px 24px; } .fs-more[hidden] { display: none; } .fs-more label { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; }` }))
    const c = el('div', { className: 'welcome-card', id: 'factory-setup' }, el('h1', { textContent: title }), ...kids)
    c.addEventListener('keydown', (e) => e.stopPropagation()) // the board behind has shortcuts
    w.replaceChildren(c); w.hidden = false
    return c
  }
  const status = (text = '') => { const p = el('p', { textContent: text }); p.setAttribute('role', 'status'); return p }
  const close = () => { const w = document.getElementById('welcome'); w.hidden = true; w.replaceChildren() }

  function start(why) {
    const pick = (title, text, onclick) => el('button', { className: 'fs-pick', onclick }, el('b', { textContent: title }), el('span', { textContent: text }))
    card('Set up your factory', why ? status(why) : null,
      pick('On my own', 'A board on this computer. Your agents do the work.', () => projects(true)),
      pick('With my team', 'One board for everybody. You need a code from it.', () => connectForm()))
      .querySelector('.fs-pick').focus()
  }
  function connectForm(why) {
    if (document.getElementById('factory-code') || !document.getElementById('welcome')) return
    const code = el('input', { id: 'factory-code', type: 'password', placeholder: 'https://…/#fk_…', autocomplete: 'off', ariaLabel: 'Connection code' }), says = status(why), go = el('button', { className: 'primary', textContent: 'Connect' })
    const connect = async () => {
      go.disabled = true; says.textContent = 'Connecting…'
      try { await ask('connect', { code: code.value }); await projects(false) } catch (e) { says.textContent = e.message; go.disabled = false }
    }
    go.addEventListener('click', connect); code.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect() })
    card('Connect to your team', el('p', { textContent: 'Open the board in your browser, choose Connect Orca… in the menu under the board\'s name, and paste the code here.' }), code, el('div', { className: 'row' }, go, el('button', { textContent: 'Back', onclick: () => start() })), says)
    code.focus()
  }
  /** `later` when it was opened from the board's menu, so the board is already there. */
  async function projects(solo, later = false) {
    const leave = later ? close : solo ? () => start() : () => location.reload()
    card('Your projects', status('Looking for your projects…'))
    let s
    try { s = await ask('setup') } catch (e) { return void card('Your projects', status(e.message), el('div', { className: 'row' }, el('button', { className: 'primary', textContent: 'Try again', onclick: () => projects(solo, later) }), el('button', { textContent: later ? 'Close' : 'Back', onclick: later ? close : () => start() }))) }
    const says = status(s.problem && later ? `Your computer is not working on cards: ${s.problem}` : '')
    const rows = (solo ? s.projects.map((p) => ({ title: p.name, github: p.github, here: p })) : s.boards.map((b) => ({ title: b.title || b.name, github: b.github, here: s.projects.find((p) => p.github === b.github) }))).map(({ title, github, here }) => {
      const box = el('input', { type: 'checkbox', checked: !!here && (here.on || (!solo && !later)), disabled: !here }), check = el('input', { value: here?.check ?? '', placeholder: 'npm test', spellcheck: false }), preview = el('input', { value: here?.preview ?? '', placeholder: 'npm run dev', spellcheck: false })
      const more = el('div', { className: 'fs-more', hidden: !box.checked }, el('label', {}, 'Must pass before a pull request (optional)', check), el('label', {}, 'Starts the app for a preview (optional)', preview))
      box.addEventListener('change', () => { more.hidden = !box.checked; says.textContent = '' })
      return { box, value: () => ({ github, check: check.value, preview: preview.value }), node: el('div', { className: 'fs-row' }, el('label', {}, box, el('span', {}, el('b', { textContent: title }), el('small', { textContent: here ? here.path : github ? `Not on this computer. Add ${github} to Orca first.` : 'The board does not say which GitHub repository this is.' }))), more) }
    })
    const go = el('button', { className: 'primary', textContent: later ? 'Save' : solo ? 'Create my board' : 'Start' })
    go.addEventListener('click', async () => {
      const picked = rows.filter((r) => r.box.checked).map((r) => r.value())
      if (solo && !picked.length) { says.textContent = 'Choose at least one project.'; return }
      go.disabled = true; says.textContent = solo && !later ? 'Creating your board…' : 'Saving…'
      try { await ask('work', { solo, projects: picked }); if (later) close(); else location.reload() } catch (e) { says.textContent = e.message; go.disabled = false }
    })
    const missing = [s.gh ? null : 'GitHub\'s command line (gh)', s.claude ? null : 'Claude Code'].filter(Boolean)
    card(solo && !later ? 'Choose your projects' : 'Work on this computer',
      el('p', { textContent: solo ? 'Each project gets a board. Your own agents do the work, here on this computer.' : 'Your own agents work on the cards you approve, here on this computer. Leave a project out to only look at its board.' }),
      missing.length ? el('p', { textContent: `Not found on this computer: ${missing.join(' and ')}. Cards need ${missing.length > 1 ? 'them' : 'it'}.` }) : null,
      rows.length ? el('div', { className: 'fs-rows' }, ...rows.map((r) => r.node)) : el('p', { textContent: 'Orca has no project from GitHub yet. Add one in Orca, then try again.' }),
      el('div', { className: 'row' }, rows.length ? go : el('button', { className: 'primary', textContent: 'Try again', onclick: () => projects(solo, later) }), el('button', { textContent: later ? 'Cancel' : solo ? 'Back' : 'Only look at the board', onclick: leave })), says)
  }

  // Links open in the browser; Orca asks first.
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element && e.target.closest('a[href]')
    if (!a || !/^(https?:|mailto:)/i.test(a.getAttribute('href'))) return
    e.preventDefault(); orca.shell.openExternal(a.href)
  }, true)
})()
