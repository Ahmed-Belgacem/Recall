import { config } from './config.js'
import { buildPageContext } from './pdf.js'

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models'

const topicsSchema = {
  type: 'object',
  properties: {
    topics: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          pages: { type: 'array', items: { type: 'integer' } }
        },
        required: ['name', 'description', 'pages']
      }
    }
  },
  required: ['topics']
}

const cardsSchema = {
  type: 'object',
  properties: {
    cards: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['qa', 'cloze', 'concept'] },
          difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
          topic: { type: 'string' },
          front: { type: 'string' },
          back: { type: 'string' },
          explanation: { type: 'string' },
          source_page: { type: 'integer' }
        },
        required: ['type', 'difficulty', 'topic', 'front', 'back', 'explanation', 'source_page']
      }
    }
  },
  required: ['cards']
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function geminiJSON(prompt, schema, { signal, attempts = 3 } = {}) {
  if (!config.geminiApiKey) {
    throw new Error('GEMINI_API_KEY is not set. Add it to the .env file in the project root (get a key at https://aistudio.google.com/apikey).')
  }
  const body = JSON.stringify({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.6,
      responseMimeType: 'application/json',
      responseSchema: schema,
      thinkingConfig: { thinkingLevel: 'low' }
    }
  })
  let lastErr
  for (let i = 0; i < attempts; i++) {
    if (signal?.aborted) throw lastErr || Object.assign(new Error('Aborted'), { name: 'AbortError' })
    let res
    try {
      const timeout = AbortSignal.timeout(150000)
      res = await fetch(`${BASE}/${config.geminiModel}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiApiKey },
        body,
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout
      })
    } catch (err) {
      if (signal?.aborted) throw err
      lastErr = new Error(`Could not reach Gemini API: ${err.message}`)
      await sleep(1500 * (i + 1))
      continue
    }
    if (!res.ok) {
      const errBody = await res.text().catch(() => '')
      const retryable = (res.status === 503 || res.status === 500) && i < attempts - 1
      const rateLimited = res.status === 429
      if (retryable) {
        await sleep(2000 * (i + 1))
        continue
      }
      if (rateLimited) {
        if (i >= attempts - 1) throw new Error('Gemini rate limit hit. Wait a minute and try again, or lower the number of selected topics.')
        await sleep(12000 * (i + 1))
        continue
      }
      if (res.status === 400 && /API key/i.test(errBody)) throw new Error('Gemini rejected the API key. Check GEMINI_API_KEY in your .env file.')
      if (res.status === 404) throw new Error(`Model "${config.geminiModel}" is not available to your account. Set GEMINI_MODEL to another model (e.g. gemini-3.6-flash or gemini-flash-latest) in .env.`)
      throw new Error(`Gemini API error ${res.status}: ${errBody.slice(0, 300)}`)
    }
    const data = await res.json()
    const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || ''
    if (!text) throw new Error('Gemini returned an empty response.')
    try {
      return JSON.parse(text)
    } catch {
      return JSON.parse(text.replace(/^```json\s*|```\s*$/g, '').trim())
    }
  }
  throw lastErr || new Error('Gemini request failed after retries.')
}

export async function extractTopics(markedText) {
  const prompt = `You are analyzing a document to plan flashcard study. The text below contains page markers like [[PAGE 12]].

Identify the distinct study-worthy topics or sections covered. Rules:
- Topics are meaningful units a student would want to drill (concepts, chapters, themes, processes).
- Typically 4 to 12 topics; skip filler such as title pages, tables of contents and references.
- For each topic give a short name (max 6 words), a one-line description of what it covers, and the page numbers where it appears.
- Page numbers must be integers matching the [[PAGE n]] markers.
- You MUST return at least one topic.

Document:
${markedText}`

  for (let i = 0; i < 2; i++) {
    const out = await geminiJSON(prompt, topicsSchema)
    const list = (out.topics || [])
      .filter(t => t && Array.isArray(t.pages) && t.pages.length > 0)
      .map(t => ({
        name: String(t.name).slice(0, 120),
        description: String(t.description || '').slice(0, 300),
        pages: [...new Set(t.pages.map(n => Math.max(1, Number(n) || 0)).filter(Boolean))]
      }))
    if (list.length) return list
  }
  throw new Error('The model did not identify any topics. Try re-running the analysis.')
}

const LEVEL_HINTS = {
  concise: 'Only the most fundamental facts and definitions. Plain simple language. Skip minor details.',
  balanced: 'Core facts plus important relationships, mechanisms and clarifications.',
  deep: 'Cover the material thoroughly: mechanisms, examples, comparisons, edge cases, quantitative details and nuances.'
}

const BATCH_FOCUS = [
  'This batch: fundamental definitions, key terms, core facts and essential concepts.',
  'This batch: mechanisms, processes, cause-effect relationships, and comparisons between concepts.',
  'This batch: applications, worked implications, edge cases, exceptions, quantitative specifics and cross-topic connections.'
]

function basePrompt({ context, topicNames, types, level, roundIndex }) {
  return `You are an expert flashcard author applying evidence-based learning science: active recall, retrieval practice, desirable difficulties, and the minimal information principle. Your cards will be used to TEST RETENTION, so they must strengthen memory, not merely restate text.

Source material extracted from a PDF (pages marked [[PAGE n]]):
${context}

Topic(s) to cover: ${topicNames.join('; ')}

LANGUAGE: Detect the language of the source material and write EVERY field (topic, front, back, explanation) in that SAME LANGUAGE. Never translate into another language and never mix languages.

Card types allowed: ${types.join(', ')}
- "qa": front is a specific question, back is a precise short answer.
- "cloze": front is one sentence with deletion markup like {{c1::answer}}, back briefly states what was hidden.
- "concept": front is a term or concept name only, back is its clear definition.

Detail level: ${level} - ${LEVEL_HINTS[level] || LEVEL_HINTS.balanced}
${BATCH_FOCUS[roundIndex % BATCH_FOCUS.length]}

Quality rules:
- Atomic: exactly one fact, definition or relationship per card. Split multi-part ideas across several cards.
- Test understanding, not trivia: prefer why/how/what-happens-if questions, cause-effect and application over pure restatement where appropriate.
- Every question has exactly one unambiguous correct answer. No opinions, no yes/no questions.
- cloze: delete the key term(s) only, never filler words; usually one deletion per card; sentence must be self-sufficient.
- Cards must be self-contained and understandable without access to the PDF.
- "difficulty": honestly rate each card "easy" (direct recall), "medium" (understanding) or "hard" (application/integration). Aim for roughly one third of each.
- "explanation" MUST be a verbatim excerpt copied EXACTLY from the source material above that supports the answer (the passage it derives from), 1 to 4 sentences. Never paraphrase, never invent.
- "source_page" is the integer page number where that excerpt appears.
- Cover the topic(s) thoroughly and proportionally.
Return JSON only.`
}

const GROUP_CHAR_BUDGET = 60000
const MAX_ROUNDS_PER_GROUP = 2
const ROUND_SIZE = 25

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length)
  let i = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++
      out[idx] = await fn(items[idx], idx)
    }
  }))
  return out
}

function buildGroups(topicUnits) {
  const groups = []
  for (const t of topicUnits) {
    const pages = t.pages.filter(p => String(p.text || '').trim())
    if (!pages.length) continue
    const parts = []
    let cur = []
    let size = 0
    for (const p of pages) {
      cur.push(p)
      size += p.text.length
      if (size >= GROUP_CHAR_BUDGET) { parts.push(cur); cur = []; size = 0 }
    }
    if (cur.length) parts.push(cur)
    parts.forEach((pp, i) => groups.push({
      topicNames: t.name + (parts.length > 1 ? ` (part ${i + 1}/${parts.length})` : ''),
      context: buildPageContext(pp)
    }))
  }
  return groups
}

const dedupeKey = s => String(s).toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 90)

function normalizeCards(out, types, fallbackTopic) {
  const cards = []
  for (const c of (out.cards || [])) {
    if (!c || !c.front || !c.back) continue
    cards.push({
      type: types.includes(c.type) ? c.type : 'qa',
      difficulty: ['easy', 'medium', 'hard'].includes(c.difficulty) ? c.difficulty : 'medium',
      topic: String(c.topic || fallbackTopic).slice(0, 120),
      front: String(c.front).trim().slice(0, 2000),
      back: String(c.back).trim().slice(0, 2000),
      explanation: String(c.explanation || '').trim(),
      source_page: Math.max(1, Number(c.source_page) || 1)
    })
  }
  return cards
}

export async function generateCards({ topicUnits, types, level, signal, onUpdate }) {
  const groups = buildGroups(topicUnits)
  if (!groups.length) throw new Error('The selected topics have no extractable text.')
  const roundsPerGroup = level === 'concise' ? 1 : MAX_ROUNDS_PER_GROUP

  const tasks = []
  for (let gi = 0; gi < groups.length; gi++) {
    for (let r = 0; r < roundsPerGroup; r++) tasks.push({ group: groups[gi], r })
  }
  const total = tasks.length

  const runTask = async task => {
    if (signal?.aborted) return null
    const t0 = Date.now()
    const prompt = basePrompt({ context: task.group.context, topicNames: [task.group.topicNames], types, level, roundIndex: task.r })
      + `\nCreate UP TO ${ROUND_SIZE} NEW cards covering this material${task.r > 0 ? ', focusing on what other passes of this material are unlikely to have covered' : ''}. If the meaningful material at this detail level is exhausted, return fewer cards rather than inventing low-value ones.`
    const out = await geminiJSON(prompt, cardsSchema, { signal })
    const cards = normalizeCards(out, types, task.group.topicNames)
    console.log(`[gen] ${task.group.topicNames} pass ${task.r + 1}: ${cards.length} cards in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
    return cards
  }

  const seen = new Set()
  const errors = []
  let done = 0

  await mapLimit(tasks, config.geminiConcurrency, async task => {
    try {
      const cards = await runTask(task)
      done++
      const fresh = []
      for (const c of (cards || [])) {
        const k = dedupeKey(c.front)
        if (!k || seen.has(k)) continue
        seen.add(k)
        fresh.push(c)
      }
      onUpdate?.({ done, total, cards: fresh })
    } catch (err) {
      done++
      if (signal?.aborted && err.name === 'AbortError') errors.push(err.message)
      else errors.push(err.message || String(err))
      onUpdate?.({ done, total, cards: [], failed: true })
    }
  })

  if (signal?.aborted) throw new Error('Generation cancelled.')
  if (!seen.size) throw new Error(errors[0] || 'The model did not produce any cards. Try again or widen the topic selection.')
  return { failedBatches: errors.length }
}
