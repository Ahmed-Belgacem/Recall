const $ = sel => document.querySelector(sel)
const view = $('#view')

const state = {
  health: null,
  stats: null,
  docs: [],
  currentDoc: null,
  currentTopics: [],
  queue: [],
  session: { total: 0, done: 0, counts: { again: 0, hard: 0, good: 0, easy: 0 } }
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data
}

function toast(msg, isError = false) {
  const el = document.createElement('div')
  el.className = 'toast' + (isError ? ' error' : '')
  el.textContent = msg
  $('#toast-root').appendChild(el)
  setTimeout(() => el.remove(), 4200)
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function friendly(err) {
  return /\b404\b|Request failed/.test(err.message)
    ? 'The running server is missing this feature - restart it (stop node, run npm start) and refresh.'
    : err.message
}

function renderCloze(text, revealed) {
  return esc(text).replace(/\{\{c\d+::(.*?)(?:::(.*?))?\}\}/g, (m, answer, hint) => {
    if (revealed) return `<span class="cloze-blank revealed">${esc(hint || answer)}</span>`
    return `<button class="cloze-blank" data-answer="${esc(answer)}" title="Click to reveal"></button>`
  })
}

function typeLabel(t) { return { qa: 'Q/A', cloze: 'Cloze', concept: 'Concept' }[t] || t }
function dueChip(card) {
  if (card.suspended) return '<span class="chip gray">suspended</span>'
  const d = new Date(card.due)
  if (d <= new Date()) return '<span class="chip red">due</span>'
  const days = Math.ceil((d - Date.now()) / 864e5)
  return `<span class="chip gray">in ${days}d</span>`
}

async function refreshSidebar() {
  try {
    state.health = await api('/api/health')
    state.stats = await api('/api/stats')
    const s = state.stats
    $('#side-stats').innerHTML =
      `<div>Cards <b>${s.total}</b></div><div>Due now <b>${s.due}</b></div>` +
      (s.accuracy30 != null ? `<div>30d accuracy <b>${s.accuracy30}%</b></div>` : '')
    const badge = $('#nav-due-badge')
    if (s.due > 0) { badge.textContent = s.due > 99 ? '99+' : s.due; badge.classList.remove('hidden') }
    else badge.classList.add('hidden')
  } catch {}
}

function setNav(name) {
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.nav === name))
}

async function loadDocs() {
  state.docs = await api('/api/documents')
}

/* ---------------- Library ---------------- */

async function renderLibrary() {
  setNav('library')
  await loadDocs()
  const noKey = state.health && !state.health.hasKey
  view.innerHTML = `
    <h1>Library</h1>
    <p class="sub">Each course you upload becomes a deck. Click one to see its cards and start learning.</p>
    ${noKey ? `
    <div class="banner" id="key-banner">
      <div style="font-weight:700;margin-bottom:6px;">Gemini API key needed</div>
      <div style="margin-bottom:10px;">Add your key to generate topics and flashcards. Get one at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>.</div>
      <div class="key-row">
        <input id="api-key-input" class="key-input" type="password" placeholder="Paste your Gemini API key" autocomplete="off" spellcheck="false">
        <button class="btn primary small" id="save-key-btn">Save key</button>
      </div>
      <div id="key-msg" class="hint" style="margin-top:8px;"></div>
    </div>` : `
    <div class="key-config card" id="key-config">
      <div class="key-config-row">
        <span class="hint">Gemini API key is configured.</span>
        <button class="btn small" id="toggle-key-btn" type="button">Change key</button>
      </div>
      <div id="key-form" class="hidden" style="margin-top:12px;">
        <div class="key-row">
          <input id="api-key-input" class="key-input" type="password" placeholder="Paste a new Gemini API key" autocomplete="off" spellcheck="false">
          <button class="btn primary small" id="save-key-btn">Save key</button>
        </div>
        <div id="key-msg" class="hint" style="margin-top:8px;"></div>
      </div>
    </div>`}
    <div class="dropzone" id="dropzone">
      <b>Drop a PDF here</b> or click to browse<br>
      <span style="font-size:13px">Text is extracted locally; topics and cards are generated with ${esc(state.health?.model || 'Gemini Flash')}</span>
    </div>
    <input type="file" id="file-input" accept="application/pdf" hidden>
    <div id="upload-status"></div>
    <div class="section-label">Decks</div>
    <div class="doc-grid" id="doc-grid"></div>
  `

  const dz = $('#dropzone')
  const fi = $('#file-input')
  dz.onclick = () => fi.click()
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('drag') }
  dz.ondragleave = () => dz.classList.remove('drag')
  dz.ondrop = e => { e.preventDefault(); dz.classList.remove('drag'); if (e.dataTransfer.files[0]) uploadPdf(e.dataTransfer.files[0]) }
  fi.onchange = () => { if (fi.files[0]) uploadPdf(fi.files[0]); fi.value = '' }

  const toggleKeyBtn = $('#toggle-key-btn')
  if (toggleKeyBtn) {
    toggleKeyBtn.onclick = () => {
      const form = $('#key-form')
      const hidden = form.classList.toggle('hidden')
      toggleKeyBtn.textContent = hidden ? 'Change key' : 'Cancel'
      if (!hidden) $('#api-key-input')?.focus()
    }
  }

  const saveKeyBtn = $('#save-key-btn')
  if (saveKeyBtn) {
    const saveKey = async () => {
      const input = $('#api-key-input')
      const msg = $('#key-msg')
      const key = input.value.trim()
      if (!key) { msg.textContent = 'Please paste an API key.'; return }
      saveKeyBtn.disabled = true
      msg.textContent = 'Saving...'
      try {
        await api('/api/settings/key', { method: 'POST', body: { key } })
        toast('API key saved')
        await refreshSidebar()
        renderLibrary()
      } catch (err) {
        msg.textContent = err.message
        saveKeyBtn.disabled = false
      }
    }
    saveKeyBtn.onclick = saveKey
    $('#api-key-input').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); saveKey() } }
  }

  renderDocGrid()
}

function renderDocGrid() {
  const grid = $('#doc-grid')
  if (!state.docs.length) {
    grid.innerHTML = `<div class="empty" style="grid-column:1/-1"><h2>No decks yet</h2><p>Upload your first course PDF above to get started.</p></div>`
    return
  }
  grid.innerHTML = ''
  for (const d of state.docs) {
    const el = document.createElement('div')
    el.className = 'card doc-card'
    el.innerHTML = `
      <div class="doc-title">${esc(d.title)}</div>
      <div class="doc-meta"><span>${d.deck_count || 0} ${d.deck_count === 1 ? 'deck' : 'decks'}</span><span>${d.card_count} cards</span></div>
      <div>${d.due_count > 0 ? `<span class="chip red">${d.due_count} due</span>` : '<span class="chip green">all reviewed</span>'}</div>
      <div class="doc-actions">
        <button class="btn small primary" data-act="open">${d.card_count > 0 ? 'View cards' : 'Open'}</button>
        <button class="btn small" data-act="review">Review</button>
        <button class="btn small danger" data-act="delete">Delete</button>
      </div>`
    el.addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act
      if (act === 'delete') { e.stopPropagation(); confirmDeleteDoc(d); return }
      if (act === 'review') { location.hash = `#/review/${d.id}`; return }
      if (act === 'open' || !act) location.hash = `#/doc/${d.id}`
    })
    grid.appendChild(el)
  }
}

function confirmDeleteDoc(d) {
  openModal(`
    <h3>Delete "${esc(d.title)}"?</h3>
    <p class="hint">This removes the document, its topics and all ${d.card_count} generated cards.</p>
    <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:20px">
      <button class="btn" id="m-cancel">Cancel</button>
      <button class="btn danger" id="m-ok">Delete</button>
    </div>`)
  $('#m-cancel').onclick = closeModal
  $('#m-ok').onclick = async () => {
    closeModal()
    await api(`/api/documents/${d.id}`, { method: 'DELETE' })
    toast('Document deleted')
    refreshSidebar()
    renderLibrary()
  }
}

async function uploadPdf(file) {
  const status = $('#upload-status')
  if (!file.name.toLowerCase().endsWith('.pdf')) { toast('Please choose a PDF file', true); return }
  status.innerHTML = `<div class="loading-line"><span class="spinner"></span>Uploading and extracting text from "${esc(file.name)}"...<br></div>`
  const fd = new FormData()
  fd.append('pdf', file)
  try {
    const res = await fetch('/api/documents', { method: 'POST', body: fd })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || 'Upload failed')
    toast(`Extracted ${data.numPages} pages`)
    location.hash = `#/doc/${data.id}`
    analyzeDocument(data.id, true)
  } catch (err) {
    status.innerHTML = ''
    toast(err.message, true)
  }
}

/* ---------------- Document page ---------------- */

async function loadDoc(id) {
  const data = await api(`/api/documents/${id}`)
  state.currentDoc = data.document
  state.currentTopics = data.topics
}

async function renderDoc(id, tab) {
  setNav('library')
  try {
    await loadDoc(id)
  } catch (err) {
    toast(err.message, true); location.hash = '#/'; return
  }
  const d = state.currentDoc
  const activeTab = tab || (d.card_count > 0 ? 'cards' : 'generate')
  view.innerHTML = `
    <h1>${esc(d.title)}</h1>
    <p class="sub">${d.deck_count || 0} ${d.deck_count === 1 ? 'deck' : 'decks'} - ${d.card_count} cards</p>
    <div class="tabs">
      <button class="tab-btn" data-tab="generate">Generate</button>
      <button class="tab-btn" data-tab="cards">Cards (${d.card_count})</button>
    </div>
    <div id="tab-content"></div>
  `
  view.querySelectorAll('.tab-btn').forEach(b => b.onclick = () => {
    view.querySelectorAll('.tab-btn').forEach(x => x.classList.toggle('active', x === b))
    b.dataset.tab === 'generate' ? renderGenTab() : renderCardsTab(d.id)
  })
  view.querySelector(`.tab-btn[data-tab="${activeTab}"]`)?.click()
  if (!view.querySelector('.tab-btn.active')) view.querySelector('[data-tab="generate"]')?.classList.add('active')
}

function renderGenTab() {
  const tc = $('#tab-content')
  const topics = state.currentTopics
  tc.innerHTML = `
    <div class="section-label">1 - Topics to include</div>
    <div id="topics-area"></div>
    <div class="section-label">2 - Card types</div>
    <div class="type-row" id="type-row">
      <button class="type-chip on" data-type="qa">Q/A</button>
      <button class="type-chip on" data-type="cloze">Cloze</button>
      <button class="type-chip on" data-type="concept">Concept</button>
    </div>
    <div class="section-label">3 - Level of detail</div>
    <div class="level-row" id="level-row">
      <button class="level-opt" data-level="concise">Concise</button>
      <button class="level-opt on" data-level="balanced">Balanced</button>
      <button class="level-opt" data-level="deep">Deep</button>
    </div>
    <div class="gen-bar">
      <span class="hint">The model decides how many cards the material warrants. Every card includes an explanation quoted directly from the PDF, in the document's language.</span>
      <button class="btn primary" id="gen-btn">Generate flashcards</button>
    </div>
  `

  const ta = $('#topics-area')
  if (!topics.length) {
    ta.innerHTML = `
      <div class="empty card" style="padding:34px 16px">
        <p style="margin:0 0 14px">Topics have not been analyzed yet.</p>
        <button class="btn primary" id="analyze-btn">Analyze document for topics</button>
      </div>`
    $('#analyze-btn').onclick = () => analyzeDocument(state.currentDoc.id, false)
  } else {
    ta.innerHTML = `
      <div style="display:flex;gap:10px;margin-bottom:10px">
        <button class="btn small" id="sel-all">Select all</button>
        <button class="btn small" id="sel-none">Clear</button>
      </div>
      <div class="topic-list">` +
      topics.map((t, i) => `
        <label class="topic-item on">
          <input type="checkbox" checked data-idx="${i}">
          <span>
            <span class="topic-name">${esc(t.name)}</span>
            <span class="topic-pages">pp. ${JSON.parse(t.pages).join(', ')}</span>
            <div class="topic-desc">${esc(t.description)}</div>
          </span>
        </label>`).join('') +
      `</div>`
    ta.querySelectorAll('.topic-item').forEach(item => {
      item.querySelector('input').addEventListener('change', () => item.classList.toggle('on'))
    })
    $('#sel-all').onclick = () => ta.querySelectorAll('.topic-item').forEach(it => { it.classList.add('on'); it.querySelector('input').checked = true })
    $('#sel-none').onclick = () => ta.querySelectorAll('.topic-item').forEach(it => { it.classList.remove('on'); it.querySelector('input').checked = false })
  }

  $('#type-row').querySelectorAll('.type-chip').forEach(ch => ch.onclick = () => ch.classList.toggle('on'))
  $('#level-row').querySelectorAll('.level-opt').forEach(b => b.onclick = () => {
    $('#level-row').querySelectorAll('.level-opt').forEach(x => x.classList.remove('on'))
    b.classList.add('on')
  })

  $('#gen-btn').onclick = async () => {
    const topicIds = [...tc.querySelectorAll('.topic-item input:checked')].map(i => Number(i.dataset.idx))
      .map(i => state.currentTopics[i].id)
    const types = [...tc.querySelectorAll('.type-chip.on')].map(c => c.dataset.type)
    const level = $('#level-row .level-opt.on')?.dataset.level || 'balanced'
    if (!types.length) { toast('Pick at least one card type', true); return }
    if (!state.currentTopics.length) { toast('Analyze the document first to pick topics', true); return }

    const btn = $('#gen-btn')
    const setLabel = html => { btn.innerHTML = '<span class="spinner" style="border-color:rgba(255,255,255,.35);border-top-color:#fff;margin-right:8px"></span>' + html }
    btn.disabled = true
    setLabel('Generating cards...')
    try {
      const res = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ documentId: state.currentDoc.id, topicIds, types, level })
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || `Request failed (${res.status})`)
      }
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = '', done = null
      for (;;) {
        const { value, done: eof } = await reader.read()
        if (eof) break
        buf += dec.decode(value, { stream: true })
        let nl
        while ((nl = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, nl)
          buf = buf.slice(nl + 2)
          const line = frame.split('\n').find(l => l.startsWith('data:'))
          if (!line) continue
          let evt
          try { evt = JSON.parse(line.slice(5)) } catch { continue }
          if (evt.type === 'progress') {
            const failNote = evt.failed ? ' (1 batch failed)' : ''
            setLabel(`Generating... ${evt.saved} cards - batch ${evt.done}/${evt.total}${failNote}`)
          } else if (evt.type === 'done') {
            done = evt
          } else if (evt.type === 'error') {
            throw new Error(evt.message)
          }
        }
      }
      if (!done || !done.count) throw new Error('Generation ended without creating any cards.')
      toast(`Created ${done.count} cards`)
      if (done.failedBatches) toast(`${done.failedBatches} batch(es) failed - some material may be under-covered; re-run generation to fill gaps`, true)
      refreshSidebar()
      renderDoc(state.currentDoc.id, 'cards')
    } catch (err) {
      toast(err.message, true)
    } finally {
      btn.disabled = false
      btn.textContent = 'Generate flashcards'
    }
  }
}

async function analyzeDocument(docId, silent) {
  openModal(`<h3>Analyzing document</h3><div class="loading-line"><span class="spinner"></span>Finding study-worthy topics with ${esc(state.health?.model || 'Gemini')}...</div>`, true)
  try {
    const topics = await api(`/api/documents/${docId}/analyze`, { method: 'POST' })
    closeModal()
    toast(`Found ${topics.length} topics`)
    if (location.hash.startsWith('#/doc/')) renderDoc(docId, 'generate')
  } catch (err) {
    closeModal()
    toast(err.message, true)
  }
}

async function renderCardsTab(docId) {
  const tc = $('#tab-content')
  tc.innerHTML = `
    <div class="search-row">
      <input id="card-search" placeholder="Search cards...">
      <button class="btn small" id="export-tsv" title="Plain text cards for manual import">.txt</button>
      <button class="btn small primary" id="export-apkg" title="Download this course as an Anki deck package (.apkg)">Export to Anki</button>
    </div>
    <div class="card-list" id="card-list"></div>`
  $('#export-apkg').onclick = () => { window.location.href = `/api/documents/${docId}/export/apkg` }
  $('#export-tsv').onclick = () => { window.location.href = `/api/documents/${docId}/export/tsv` }
  const list = $('#card-list')
  const COLLAPSE_KEY = 'recall-collapsed-decks'
  let collapsed
  try { collapsed = new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]')) }
  catch { collapsed = new Set() }
  const saveCollapsed = () => { try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed])) } catch {} }
  let allCards = []
  let lastQ = ''
  let dragEl = null

  const persistOrder = async () => {
    const order = [...list.querySelectorAll('.deck-group')]
      .map(el => Number(el.dataset.deckId)).filter(Boolean)
    try {
      await api(`/api/documents/${docId}/decks`, { method: 'PATCH', body: { deckIds: order } })
      allCards = await api(`/api/cards?documentId=${docId}`)
    } catch (err) {
      toast(friendly(err), true)
    }
    draw(lastQ)
  }

  const draw = q => {
    lastQ = q
    const rows = q ? allCards.filter(c =>
      (c.front + c.back + c.topic + (c.deck_name || '') + c.explanation).toLowerCase().includes(q)) : allCards
    list.classList.toggle('searching', Boolean(q))
    list.innerHTML = ''
    if (!rows.length) { list.innerHTML = '<div class="empty">No cards found.</div>'; return }
    const groups = new Map()
    for (const c of rows) {
      const key = c.deck_name || 'Ungrouped'
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(c)
    }
    for (const [deckName, cards] of groups) {
      const section = document.createElement('section')
      section.className = 'deck-group'
      const deckId = cards.find(c => c.deck_id)?.deck_id
      if (deckId) section.dataset.deckId = String(deckId)
      const collapseKey = deckId ? Number(deckId) : 'u:' + deckName
      const isCollapsed = !q && collapsed.has(collapseKey)
      if (isCollapsed) section.classList.add('collapsed')
      section.innerHTML =
        `<div class="deck-head"><span class="deck-name">${esc(deckName)}</span>` +
        `<span class="chip gray">${cards.length} ${cards.length === 1 ? 'card' : 'cards'}</span>` +
        `<button class="btn small" data-anki title="Download this deck for Anki (.apkg)">Anki</button>` +
        `<button class="btn small primary" data-learn>Learn</button>` +
        `<span class="deck-toggle" title="Show / hide cards">▾</span></div>`
      if (deckId) {
        section.querySelector('[data-learn]').onclick = e => {
          e.stopPropagation()
          location.hash = `#/deck/${deckId}`
        }
        section.querySelector('[data-anki]').onclick = e => {
          e.stopPropagation()
          window.location.href = `/api/decks/${deckId}/export/apkg`
        }
      } else {
        section.querySelector('[data-learn]').remove()
        section.querySelector('[data-anki]').remove()
      }

      const head = section.querySelector('.deck-head')
      head.addEventListener('click', e => {
        if (e.target.closest('[data-learn]') || e.target.closest('[data-anki]') || e.target.closest('.dnd-handle')) return
        section.classList.toggle('collapsed')
        if (section.classList.contains('collapsed')) collapsed.add(collapseKey)
        else collapsed.delete(collapseKey)
        saveCollapsed()
      })

      if (deckId && !q) {
        const handle = document.createElement('span')
        handle.className = 'dnd-handle'
        handle.title = 'Drag to reorder'
        handle.textContent = '⠿'
        head.prepend(handle)
        section.draggable = false
        handle.addEventListener('mousedown', () => { section.draggable = true })
        section.addEventListener('dragstart', e => {
          dragEl = section
          section.classList.add('dragging')
          e.dataTransfer.effectAllowed = 'move'
          try { e.dataTransfer.setData('text/plain', '') } catch {}
        })
        section.addEventListener('dragend', () => {
          section.classList.remove('dragging')
          section.draggable = false
          dragEl = null
          persistOrder()
        })
        section.addEventListener('dragover', e => {
          if (!dragEl || dragEl === section) return
          e.preventDefault()
          const r = section.getBoundingClientRect()
          const before = e.clientY < r.top + r.height / 2
          list.insertBefore(dragEl, before ? section : section.nextSibling)
        })
      }

      for (const c of cards) section.appendChild(browseCardEl(c))
      list.appendChild(section)
    }
  }
  try {
    allCards = await api(`/api/cards?documentId=${docId}`)
  } catch (err) { toast(err.message, true); return }
  draw('')
  $('#card-search').oninput = e => draw(e.target.value.trim().toLowerCase())
}

function browseCardEl(c) {
  const el = document.createElement('div')
  el.className = 'card browse-card'
  el.innerHTML = `
    <div class="browse-head">
      <span class="chip">${typeLabel(c.type)}</span>
      ${c.difficulty ? `<span class="chip diff-${c.difficulty}">${esc(c.difficulty)}</span>` : ''}
      <span class="front-preview">${renderFrontPreview(c)}</span>
      ${dueChip(c)}
      <span style="color:var(--muted);font-size:12px">#${c.id}</span>
    </div>
    <div class="browse-body">
      <div class="back-text">${renderBack(c)}</div>
      ${explanationHTML(c)}
      <div class="edit-actions" style="margin-top:14px">
        <button class="btn small" data-e>Edit</button>
        <button class="btn small" data-s>${c.suspended ? 'Unsuspend' : 'Suspend'}</button>
        <button class="btn small danger" data-d>Delete</button>
      </div>
      <div class="edit-form hidden" style="margin-top:12px">
        <textarea class="edit-area" data-f>${esc(c.front)}</textarea>
        <textarea class="edit-area" data-b>${esc(c.back)}</textarea>
        <div class="edit-actions">
          <button class="btn small primary" data-save>Save</button>
          <button class="btn small" data-cancel>Cancel</button>
        </div>
      </div>
    </div>`
  el.querySelector('.browse-head').onclick = () => el.classList.toggle('open')
  el.querySelector('[data-s]').onclick = async e => {
    e.stopPropagation()
    await api(`/api/cards/${c.id}`, { method: 'PATCH', body: { suspended: !c.suspended } })
    renderCardsTab(state.currentDoc.id)
  }
  el.querySelector('[data-d]').onclick = async e => {
    e.stopPropagation()
    await api(`/api/cards/${c.id}`, { method: 'DELETE' })
    toast('Card deleted')
    refreshSidebar()
    renderCardsTab(state.currentDoc.id)
  }
  el.querySelector('[data-e]').onclick = e => {
    e.stopPropagation()
    el.querySelector('.edit-form').classList.toggle('hidden')
  }
  el.querySelector('[data-save]').onclick = async e => {
    e.stopPropagation()
    const front = el.querySelector('[data-f]').value.trim()
    const back = el.querySelector('[data-b]').value.trim()
    if (!front || !back) { toast('Front and back cannot be empty', true); return }
    await api(`/api/cards/${c.id}`, { method: 'PATCH', body: { front, back } })
    toast('Card saved')
    renderCardsTab(state.currentDoc.id)
  }
  el.querySelector('[data-cancel]').onclick = e => {
    e.stopPropagation()
    el.querySelector('.edit-form').classList.add('hidden')
  }
  return el
}

function frontPlain(c) { return esc(c.front.length > 110 ? c.front.slice(0, 110) + '...' : c.front) }
function renderFrontPreview(c) {
  return c.type === 'cloze'
    ? esc(c.front.replace(/\{\{c\d+::(.*?)(?:::.*?)?\}\}/g, '[...]')).slice(0, 120)
    : frontPlain(c)
}
function renderBack(c) { return esc(c.back) }
function explanationHTML(c) {
  if (!c.explanation) return ''
  return `<div class="explain">"${esc(c.explanation)}"<span class="src">Source: page ${c.source_page}</span></div>`
}

/* ---------------- Review ---------------- */

async function startReview(docId, excludeDecks = []) {
  setNav('review')
  try {
    const ex = excludeDecks.length ? `&excludeDecks=${excludeDecks.join(',')}` : ''
    state.queue = await api(`/api/review/queue?limit=100${docId ? `&documentId=${docId}` : ''}${ex}`)
  } catch (err) {
    toast(err.message, true); return
  }
  if (!state.queue.length) {
    toast('No cards are due in the selected sections. Use Learn on a deck to practice anyway.')
    location.hash = '#/'
    return
  }
  state.session = { mode: 'srs', label: null, returnHash: '#/', total: state.queue.length, done: 0, counts: { again: 0, hard: 0, good: 0, easy: 0 } }
  if (docId) state.reviewDocId = docId; else state.reviewDocId = null
  nextCard()
}

async function openReviewSetup(docId) {
  setNav('review')
  try {
    let docs = state.docs.length ? state.docs : await api('/api/documents')
    docs = docId ? docs.filter(d => d.id === docId) : docs.filter(d => d.due_count > 0)
    const sections = []
    for (const d of docs) {
      const decks = (await api(`/api/documents/${d.id}/decks`)).filter(k => k.card_count > 0)
      if (decks.length) sections.push({ doc: d, decks })
    }
    if (!sections.length) {
      toast('No cards are due yet. Open a course and hit Learn on a deck to practice anyway.')
      location.hash = '#/'
      return
    }
    openModal(`
      <h3>Set up review</h3>
      <p class="hint">Uncheck the sections you want to hide from this session.</p>
      <div class="rev-setup">
        ${sections.map(s => `
          <div class="rev-doc">
            <div class="rev-doc-name">${esc(s.doc.title)}</div>
            ${s.decks.map(k => `
              <label class="rev-deck"><input type="checkbox" checked value="${k.id}">
                <span class="rev-deck-name">${esc(k.name)}</span><span class="chip gray">${k.card_count}</span>
              </label>`).join('')}
          </div>`).join('')}
      </div>
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:18px">
        <button class="btn" id="rv-cancel">Cancel</button>
        <button class="btn primary" id="rv-start">Start review</button>
      </div>`)
    $('#rv-cancel').onclick = () => { closeModal(); location.hash = '#/' }
    $('#rv-start').onclick = () => {
      const boxes = [...document.querySelectorAll('.rev-setup input[type=checkbox]')]
      const excluded = boxes.filter(b => !b.checked).map(b => Number(b.value))
      closeModal()
      startReview(docId || null, excluded)
    }
  } catch (err) {
    toast(friendly(err), true); location.hash = '#/'
  }
}

async function startPractice(deckId) {
  setNav('review')
  try {
    const deck = await api(`/api/decks/${deckId}`)
    const cards = await api(`/api/decks/${deckId}/cards`)
    if (!cards.length) {
      toast('This deck has no cards to learn yet.', true)
      location.hash = `#/doc/${deck.document_id}`
      return
    }
    state.queue = cards
    state.reviewDocId = deck.document_id
    state.session = { mode: 'practice', label: deck.name, returnHash: `#/doc/${deck.document_id}`, total: cards.length, done: 0, counts: { again: 0, hard: 0, good: 0, easy: 0 } }
    nextCard()
  } catch (err) {
    toast(err.message, true); location.hash = '#/'
  }
}

function nextCard() {
  if (!state.queue.length) return renderSummary()
  const card = state.queue[0]
  const s = state.session
  let flipped = false
  view.innerHTML = `
    <div class="review-wrap">
      <div class="review-counter"><span>${s.done}/${s.total} ${s.mode === 'practice' ? 'done' : 'reviewed'}</span>${s.label ? `<span class="chip">${esc(s.label)}</span>` : ''}<a href="${esc(s.returnHash || '#/')}" style="color:var(--accent)">End session</a></div>
      <div class="progress-track"><div class="progress-fill" style="width:${(s.done / Math.max(1, s.total)) * 100}%"></div></div>
      <div class="card flashcard" id="flashcard">
        ${card.deck_name ? `<div class="fc-deck">${esc(card.deck_name)}</div>` : ''}
        <div class="fc-front" id="fc-front">${card.type === 'cloze' ? renderCloze(card.front, false) : esc(card.front)}</div>
        <div id="fc-rest"></div>
      </div>
      <div class="grade-row" id="grade-row" style="visibility:hidden">
        <button class="grade-btn g-again" data-r="again">Again<small>1 - &lt;10 min</small></button>
        <button class="grade-btn g-hard" data-r="hard">Hard<small>2</small></button>
        <button class="grade-btn g-good" data-r="good">Good<small>3</small></button>
        <button class="grade-btn g-easy" data-r="easy">Easy<small>4</small></button>
      </div>
      <p class="hint" style="text-align:center;margin-top:14px" id="flip-hint">Space / click card to reveal</p>
    </div>`

  const fc = $('#flashcard')
  fc.querySelectorAll('.cloze-blank').forEach(b => b.onclick = e => {
    e.stopPropagation()
    b.textContent = b.dataset.answer
    b.classList.add('revealed')
    b.disabled = true
  })

  const flip = async () => {
    if (flipped) return
    flipped = true
    $('#fc-rest').innerHTML = `
      <div class="fc-divider"></div>
      <div class="fc-back">${card.type === 'cloze' ? renderCloze(card.back, true) : esc(card.back)}</div>
      ${explanationHTML(card)}`
    $('#grade-row').style.visibility = 'visible'
    $('#flip-hint').style.visibility = 'hidden'
  }
  fc.onclick = flip

  view.querySelectorAll('.grade-btn').forEach(b => b.onclick = () => grade(card, b.dataset.r))

  keyHandler = e => {
    if (e.code === 'Space') { e.preventDefault(); flip(); return }
    if (!flipped) return
    const map = { Digit1: 'again', Digit2: 'hard', Digit3: 'good', Digit4: 'easy' }
    if (map[e.code]) grade(card, map[e.code])
  }
  document.addEventListener('keydown', keyHandler)
}

let keyHandler = null

async function grade(card, rating) {
  document.removeEventListener('keydown', keyHandler)
  const s = state.session
  if (s.mode === 'practice') {
    s.counts[rating]++
    state.queue.shift()
    s.done++
    if (rating === 'again') state.queue.push(card)
    nextCard()
    return
  }
  try {
    const updated = await api(`/api/cards/${card.id}/review`, { method: 'POST', body: { rating } })
    s.counts[rating]++
    state.queue.shift()
    s.done++
    if (rating === 'again') state.queue.push({ ...updated, deck_name: card.deck_name })
    nextCard()
  } catch (err) {
    toast(err.message, true)
  }
}

function renderSummary() {
  setNav('review')
  const s = state.session
  const c = s.counts
  const practice = s.mode === 'practice'
  view.innerHTML = `
    <div class="review-wrap">
      <h1>${practice ? 'Deck complete' : 'Session complete'}</h1>
      <p class="sub">${s.label ? esc(s.label) + ' - ' : ''}${s.total} ${practice ? 'cards practiced' : 'reviews finished'}.</p>
      <div class="summary-grid">
        <div class="card stat-tile"><div class="stat-num" style="color:var(--red)">${c.again}</div><div class="stat-lbl">Again</div></div>
        <div class="card stat-tile"><div class="stat-num" style="color:var(--amber)">${c.hard}</div><div class="stat-lbl">Hard</div></div>
        <div class="card stat-tile"><div class="stat-num" style="color:var(--green)">${c.good}</div><div class="stat-lbl">Good</div></div>
        <div class="card stat-tile"><div class="stat-num" style="color:var(--blue)">${c.easy}</div><div class="stat-lbl">Easy</div></div>
      </div>
      ${practice ? '<p class="hint" style="text-align:center">Practice mode - these answers did not change your review schedule.</p>' : ''}
      <div style="display:flex;gap:10px;justify-content:center">
        <button class="btn primary" onclick="location.hash='${esc(s.returnHash || '#/')}'"${s.mode === 'practice' ? ' id="again-btn"' : ''}>${practice ? 'Back to decks' : 'Back to library'}</button>
      </div>
    </div>`
}

/* ---------------- Modal & routing ---------------- */

function openModal(html, dismissible = false) {
  const root = $('#modal-root')
  root.classList.remove('hidden')
  $('#modal-card').innerHTML = html
  root.querySelector('.modal-backdrop').onclick = dismissible ? closeModal : null
}
function closeModal() { $('#modal-root').classList.add('hidden'); $('#modal-card').innerHTML = '' }

async function route() {
  document.removeEventListener('keydown', keyHandler)
  const hash = location.hash || '#/'
  const m = hash.match(/^#\/doc\/(\d+)$/)
  const rm = hash.match(/^#\/review\/?(\d*)$/)
  const dm = hash.match(/^#\/deck\/(\d+)$/)
  if (dm) return startPractice(Number(dm[1]))
  if (rm) return openReviewSetup(rm[1] ? Number(rm[1]) : null)
  if (m) return renderDoc(Number(m[1]))
  return renderLibrary()
}

window.addEventListener('hashchange', route)

document.querySelectorAll('.nav-btn').forEach(b => b.addEventListener('click', () => {
  location.hash = b.dataset.nav === 'review' ? '#/review' : '#/'
}))

route().then(refreshSidebar)
