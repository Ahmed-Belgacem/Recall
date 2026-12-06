import express from 'express'
import multer from 'multer'
import path from 'node:path'
import fs from 'node:fs'
import { config, ROOT, UPLOADS_DIR, setGeminiApiKey } from './config.js'
import { db, q, nowISO, dueQueue } from './db.js'
import { extractPdfPages, buildPageContext } from './pdf.js'
import { applySchedule } from './srs.js'
import { extractTopics, generateCards } from './llm.js'
import { buildApkg, buildTsv } from './anki.js'

function sendDownload(res, buf, filename, type = 'application/octet-stream') {
  res.setHeader('Content-Type', type)
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
  res.send(buf)
}

const safeFile = s => String(s || 'export').replace(/[^\w.-]+/g, '_').slice(0, 80)

const app = express()
app.use(express.json({ limit: '2mb' }))
app.use(express.static(path.join(ROOT, 'public')))

app.get('/', (req, res) => {
  res.sendFile(path.join(ROOT, 'public', 'landing.html'))
})

app.get('/app', (req, res) => {
  res.sendFile(path.join(ROOT, 'public', 'app.html'))
})

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOADS_DIR),
    filename: (req, file, cb) => {
      const safe = (file.originalname || 'document.pdf').replace(/[^\w.\- ]+/g, '_').slice(-120)
      cb(null, `${Date.now()}-${safe}`)
    }
  }),
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (path.extname(file.originalname || '').toLowerCase() === '.pdf' || file.mimetype === 'application/pdf') return cb(null, true)
    cb(new Error('Only PDF files are supported.'))
  }
})

function fail(res, status, message) {
  res.status(status).json({ error: message })
}

const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(err => fail(res, 502, err.message))

app.get('/api/health', (req, res) => {
  res.json({ ok: true, model: config.geminiModel, hasKey: Boolean(config.geminiApiKey) })
})

app.post('/api/settings/key', (req, res) => {
  const key = String((req.body || {}).key || '').trim()
  if (!key) return fail(res, 400, 'API key is required.')
  if (key.length < 10) return fail(res, 400, 'That does not look like a valid API key.')
  setGeminiApiKey(key)
  res.json({ ok: true, hasKey: true })
})

app.post('/api/documents', upload.single('pdf'), wrap(async (req, res) => {
  if (!req.file) return fail(res, 400, 'No PDF uploaded.')
  try {
    const buf = fs.readFileSync(req.file.path)
    const { numPages, pages } = await extractPdfPages(buf)
    const title = path.basename(req.file.originalname || req.file.filename, path.extname(req.file.originalname || '.pdf')) || 'Untitled'
    const info = q.insertDocument.run(title, req.file.filename, numPages, nowISO())
    const docId = Number(info.lastInsertRowid)
    const insertMany = db.prepare('INSERT OR REPLACE INTO pages (document_id, page_num, text) VALUES (?, ?, ?)')
    for (const p of pages) insertMany.run(docId, p.page, p.text)
    fs.unlink(req.file.path, () => {})
    res.json({ id: docId, title, numPages })
  } catch (err) {
    fs.unlink(req.file.path, () => {})
    return fail(res, 400, err.message)
  }
}))

app.get('/api/documents', (req, res) => {
  res.json(q.listDocuments.all(nowISO()))
})

app.get('/api/documents/:id', (req, res) => {
  const doc = q.getDocument.get(Number(req.params.id))
  if (!doc) return fail(res, 404, 'Document not found.')
  res.json({ document: doc, topics: q.getTopics.all(Number(req.params.id)) })
})

app.post('/api/documents/:id/analyze', wrap(async (req, res) => {
  const id = Number(req.params.id)
  const doc = q.getDocument.get(id)
  if (!doc) return fail(res, 404, 'Document not found.')
  const pages = q.getPages.all(id)
  if (!pages.length) return fail(res, 400, 'This document has no extracted text.')
  let marked = buildPageContext(pages)
  if (marked.length > 600000) marked = marked.slice(0, 600000) + '\n[[TRUNCATED]]'
  const topics = await extractTopics(marked)
  q.deleteTopics.run(id)
  for (const t of topics) q.insertTopic.run(id, t.name, t.description, JSON.stringify(t.pages))
  res.json(topics)
}))

app.delete('/api/documents/:id', (req, res) => {
  q.deleteDocument.run(Number(req.params.id))
  res.json({ ok: true })
})

app.post('/api/generate', wrap(async (req, res) => {
  const { documentId, topicIds = [], types = ['qa'], level = 'balanced' } = req.body || {}
  const docId = Number(documentId)
  const doc = q.getDocument.get(docId)
  if (!doc) return fail(res, 404, 'Document not found.')
  if (!Array.isArray(types) || types.length === 0) return fail(res, 400, 'Select at least one card type.')
  if (!['concise', 'balanced', 'deep'].includes(level)) return fail(res, 400, 'Invalid detail level.')

  const allTopics = q.getTopics.all(docId)
  let chosen = allTopics.filter(t => topicIds.map(Number).includes(t.id))
  if (!chosen.length && allTopics.length) chosen = allTopics
  if (!chosen.length) return fail(res, 400, 'Run topic analysis first.')

  const allPages = q.getPages.all(docId)
  const topicUnits = chosen.map(t => ({
    name: t.name,
    description: t.description || '',
    pages: allPages.filter(p => JSON.parse(t.pages).includes(p.page_num))
  })).filter(u => u.pages.length)
  if (!topicUnits.length) return fail(res, 400, 'Selected topics reference no pages in this document.')

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive'
  })
  const send = obj => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`) } catch {} }
  const ac = new AbortController()
  res.on('close', () => { if (!res.writableEnded) ac.abort() })

  const ts = nowISO()
  let saved = 0
  const deckFor = new Map()
  const ensureDeck = name => {
    const clean = String(name || '').trim().slice(0, 120) || 'Ungrouped'
    if (deckFor.has(clean)) return deckFor.get(clean)
    let deck = q.findDeck.get(docId, clean)
    if (!deck) q.insertDeck.run(docId, clean, ts, docId)
    deck = q.findDeck.get(docId, clean)
    deckFor.set(clean, deck.id)
    return deck.id
  }
  try {
    const { failedBatches } = await generateCards({
      topicUnits,
      types,
      level,
      signal: ac.signal,
      onUpdate: ({ done, total, cards, failed }) => {
        for (const c of cards) {
          const deckId = ensureDeck(c.topic)
          q.insertCard.run(docId, deckId, c.type, c.topic, c.front, c.back, c.explanation, c.source_page, c.difficulty || '', ts, ts)
          saved++
        }
        send({ type: 'progress', done, total, saved, failed: Boolean(failed) })
      }
    })
    send({ type: 'done', count: saved, failedBatches })
  } catch (err) {
    send({ type: 'error', message: err.message })
  }
  res.end()
}))

app.get('/api/documents/:id/decks', (req, res) => {
  const docId = Number(req.params.id)
  if (!q.getDocument.get(docId)) return fail(res, 404, 'Document not found.')
  res.json(q.listDecks.all(docId))
})

app.patch('/api/documents/:id/decks', wrap((req, res) => {
  const docId = Number(req.params.id)
  if (!q.getDocument.get(docId)) return fail(res, 404, 'Document not found.')
  const ids = (req.body || {}).deckIds
  if (!Array.isArray(ids) || !ids.length) return fail(res, 400, 'deckIds array is required.')
  for (let i = 0; i < ids.length; i++) q.updateDeckPosition.run(i + 1, Number(ids[i]), docId)
  res.json({ ok: true })
}))

app.get('/api/decks/:id', (req, res) => {
  const deck = q.getDeck.get(Number(req.params.id))
  if (!deck) return fail(res, 404, 'Deck not found.')
  res.json(deck)
})

app.get('/api/decks/:id/cards', (req, res) => {
  const deck = q.getDeck.get(Number(req.params.id))
  if (!deck) return fail(res, 404, 'Deck not found.')
  res.json(q.deckCards.all(deck.id))
})

app.get('/api/decks/:id/export/apkg', (req, res) => {
  const deck = q.getDeck.get(Number(req.params.id))
  if (!deck) return fail(res, 404, 'Deck not found.')
  const cards = q.deckCards.all(deck.id)
  if (!cards.length) return fail(res, 400, 'This deck has no cards to export.')
  const doc = q.getDocument.get(deck.document_id)
  const buf = buildApkg({ topName: doc.title, decks: [{ name: deck.name, cards }] })
  sendDownload(res, buf, `${safeFile(doc.title)}-${safeFile(deck.name)}.apkg`)
})

app.get('/api/documents/:id/export/apkg', (req, res) => {
  const docId = Number(req.params.id)
  const doc = q.getDocument.get(docId)
  if (!doc) return fail(res, 404, 'Document not found.')
  const decks = q.listDecks.all(docId).map(d => ({ name: d.name, cards: q.deckCards.all(d.id) }))
  if (!decks.some(d => d.cards.length)) return fail(res, 400, 'This document has no cards to export.')
  const buf = buildApkg({ topName: doc.title, decks })
  sendDownload(res, buf, `${safeFile(doc.title)}.apkg`)
})

app.get('/api/documents/:id/export/tsv', (req, res) => {
  const docId = Number(req.params.id)
  const doc = q.getDocument.get(docId)
  if (!doc) return fail(res, 404, 'Document not found.')
  const decks = q.listDecks.all(docId).map(d => ({ name: d.name, cards: q.deckCards.all(d.id) }))
  if (!decks.some(d => d.cards.length)) return fail(res, 400, 'This document has no cards to export.')
  sendDownload(res, Buffer.from('\ufeff' + buildTsv(decks), 'utf8'), `${safeFile(doc.title)}.txt`, 'text/plain; charset=utf-8')
})

app.get('/api/review/queue', (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50))
  const documentId = Number(req.query.documentId) || null
  const excludeDecks = String(req.query.excludeDecks || '')
    .split(',').map(Number).filter(n => Number.isInteger(n) && n > 0)
  const rows = dueQueue({ limit, documentId, excludeDecks })
  res.json(rows)
})

app.post('/api/cards/:id/review', (req, res) => {
  const card = q.getCard.get(Number(req.params.id))
  if (!card) return fail(res, 404, 'Card not found.')
  const next = applySchedule(card, String((req.body || {}).rating || '').toLowerCase())
  q.updateCardSchedule.run(next.ease, next.interval, next.reps, next.lapses, next.state, next.due, next.last_review, card.id)
  q.logReview.run(card.id, String((req.body || {}).rating).toLowerCase(), nowISO())
  res.json({ ...card, ...next })
})

app.get('/api/cards', (req, res) => {
  const docId = Number(req.query.documentId)
  if (!docId) return fail(res, 400, 'documentId is required.')
  const search = String(req.query.search || '').trim()
  if (search) {
    const like = `%${search}%`
    res.json(q.searchCards.all(docId, like, like, like))
  } else {
    res.json(q.listCards.all(docId))
  }
})

app.patch('/api/cards/:id', (req, res) => {
  const card = q.getCard.get(Number(req.params.id))
  if (!card) return fail(res, 404, 'Card not found.')
  const { front, back, suspended } = req.body || {}
  if (typeof front === 'string' && front.trim()) q.updateCardContent.run(front.trim(), back != null ? back.trim() : card.back, card.id)
  else if (typeof back === 'string') q.updateCardContent.run(card.front, back.trim(), card.id)
  if (suspended !== undefined) q.setSuspended.run(suspended ? 1 : 0, card.id)
  res.json(q.getCard.get(card.id))
})

app.delete('/api/cards/:id', (req, res) => {
  q.deleteCard.run(Number(req.params.id))
  res.json({ ok: true })
})

app.get('/api/stats', (req, res) => {
  const now = new Date()
  const weekAgo = new Date(now.getTime() - 7 * 864e5).toISOString()
  const monthAgo = new Date(now.getTime() - 30 * 864e5).toISOString()
  const totals = q.statsTotals.get(now.toISOString()) || {}
  const reviewed = q.statsReviewed7.get(weekAgo) || {}
  const acc = q.statsAccuracy30.get(monthAgo) || {}
  res.json({
    total: totals.total || 0,
    due: totals.due || 0,
    fresh: totals.fresh || 0,
    reviewedLast7: reviewed.n || 0,
    accuracy30: acc.n ? Math.round(((acc.good || 0) / acc.n) * 100) : null
  })
})

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next()
  res.sendFile(path.join(ROOT, 'public', 'landing.html'))
})

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)
  fail(res, err.status || 500, err.message || 'Server error')
})

app.listen(config.port, () => {
  console.log(`Recall flashcards running at http://localhost:${config.port}`)
  console.log(`Model: ${config.geminiModel} | API key: ${config.geminiApiKey ? 'configured' : 'MISSING - add GEMINI_API_KEY to .env'}`)
})
