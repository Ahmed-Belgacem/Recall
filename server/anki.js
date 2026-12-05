import { DatabaseSync } from 'node:sqlite'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_DIR } from './config.js'

const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    t[n] = c
  }
  return t
})()

function crc32(buf) {
  let c = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}

function makeZip(files) {
  const now = new Date()
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  const local = []
  const central = []
  let offset = 0
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8')
    const crc = crc32(f.data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0, 6)
    lh.writeUInt16LE(0, 8)
    lh.writeUInt16LE(dosTime, 10)
    lh.writeUInt16LE(dosDate, 12)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(f.data.length, 18)
    lh.writeUInt32LE(f.data.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    lh.writeUInt16LE(0, 28)
    local.push(lh, nameBuf, f.data)

    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(0, 8)
    ch.writeUInt16LE(0, 10)
    ch.writeUInt16LE(dosTime, 12)
    ch.writeUInt16LE(dosDate, 14)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(f.data.length, 20)
    ch.writeUInt32LE(f.data.length, 24)
    ch.writeUInt16LE(nameBuf.length, 28)
    ch.writeUInt16LE(0, 30)
    ch.writeUInt16LE(0, 32)
    ch.writeUInt16LE(0, 34)
    ch.writeUInt16LE(0, 36)
    ch.writeUInt32LE(0, 38)
    ch.writeUInt32LE(offset, 42)
    central.push(Buffer.concat([ch, nameBuf]))
    offset += 30 + nameBuf.length + f.data.length
  }
  const cd = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...local, cd, eocd])
}

const SCHEMA_11 = `
CREATE TABLE col (
    id integer primary key,
    crt integer not null,
    mod integer not null,
    scm integer not null,
    ver integer not null,
    dty integer not null,
    usn integer not null,
    ls integer not null,
    conf text not null,
    models text not null,
    decks text not null,
    dconf text not null,
    tags text not null
);
CREATE TABLE notes (
    id integer primary key,
    guid text not null,
    mid integer not null,
    mod integer not null,
    usn integer not null,
    tags text not null,
    flds text not null,
    sfld integer not null,
    csum integer not null,
    flags integer not null,
    data text not null
);
CREATE TABLE cards (
    id integer primary key,
    nid integer not null,
    did integer not null,
    ord integer not null,
    mod integer not null,
    usn integer not null,
    type integer not null,
    queue integer not null,
    due integer not null,
    ivl integer not null,
    factor integer not null,
    reps integer not null,
    lapses integer not null,
    left integer not null,
    odue integer not null,
    odid integer not null,
    flags integer not null,
    data text not null
);
CREATE TABLE revlog (
    id integer primary key,
    cid integer not null,
    usn integer not null,
    ease integer not null,
    ivl integer not null,
    lastIvl integer not null,
    factor integer not null,
    time integer not null,
    type integer not null
);
CREATE TABLE graves (
    usn integer not null,
    oid integer not null,
    type integer not null
);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
`

const CSS = `.card {
 font-family: arial;
 font-size: 20px;
 text-align: center;
 color: black;
 background-color: white;
}
.src { color: #666; font-size: 14px; font-style: italic; }
.cloze { font-weight: bold; color: #0066cc; }
`

const LATEX_PRE = '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage[utf8]{inputenc}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n'

function field(name, ord) {
  return { name, ord, rtl: false, font: 'Arial', size: 20, media: [], sticky: false }
}

function fieldHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r?\n/g, '<br>')
}

function tagSlug(s) {
  return String(s || '').trim().replace(/[^\w\-]+/g, '_').replace(/^_|_$/g, '').slice(0, 60)
}

function deckNamePart(s) {
  return String(s || 'Deck').replace(/[":*?\\<>|]/g, '-').trim().slice(0, 100) || 'Deck'
}

const DEFAULT_CONF = {
  nextPos: 1, active: [1],
  new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 7], perDay: 20, separate: true },
  rev: { perDay: 200, fuzz: 0.05, ivlFct: 1, ease4: 1.3, bur: false, minSpace: 1, maxIvy: 36500 },
  lapse: { delays: [10], mult: 0, minInt: 1, leechFails: 8, leechAction: 0 },
  timer: 0, maxTaken: 60, usn: 0, curDeck: 1,
  newDue: [0, 0], revDue: [0, 0], curModel: 0, collapseTime: 1200,
  timeLim: 0, estTimes: true, sortType: 'noteFld', addToCur: true, dayLearnFirst: false
}

const DEFAULT_DCONF = {
  1: {
    id: 1, name: 'Default', replayq: true, timer: 0, autoplay: true, usn: -1, mod: 0,
    new: { bury: true, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 7], perDay: 20, separate: true },
    rev: { perDay: 200, fuzz: 0.05, ivlFct: 1, ease4: 1.3, bur: false, minSpace: 1, maxIvy: 36500 },
    lapse: { delays: [10], mult: 0, minInt: 1, leechFails: 8, leechAction: 1 },
    maxTaken: 60
  }
}

export function buildApkg({ topName, decks }) {
  if (!decks.length || decks.every(d => !d.cards.length)) throw new Error('No cards to export.')
  const nowSec = Math.floor(Date.now() / 1000)
  const basicId = 1700000000001
  const clozeId = 1700000000002

  const models = {
    [basicId]: {
      id: basicId, name: 'Recall Basic', type: 0, mod: nowSec, usn: -1, sortf: 0, did: null,
      tmpls: [{
        name: 'Card 1', ord: 0,
        qfmt: '{{Front}}',
        afmt: '{{FrontSide}}\n\n<hr id="answer">\n\n{{Back}}{{#Info}}<div class="src">{{Info}}</div>{{/Info}}',
        bqfmt: '', bafmt: '', did: null
      }],
      flds: [field('Front', 0), field('Back', 1), field('Info', 2)],
      css: CSS, latexPre: LATEX_PRE, latexPost: '\\end{document}',
      req: [[0, 'any', [0]]]
    },
    [clozeId]: {
      id: clozeId, name: 'Recall Cloze', type: 1, mod: nowSec, usn: -1, sortf: 0, did: null,
      tmpls: [{
        name: 'Cloze', ord: 0,
        qfmt: '{{cloze:Text}}',
        afmt: '{{cloze:Text}}<br><br>{{Back}}{{#Info}}<div class="src">{{Info}}</div>{{/Info}}',
        bqfmt: '', bafmt: '', did: null
      }],
      flds: [field('Text', 0), field('Back', 1), field('Info', 2)],
      css: CSS, latexPre: LATEX_PRE, latexPost: '\\end{document}',
      req: [[0, 'any', [0]]]
    }
  }

  const decksJson = {
    1: {
      id: 1, name: 'Default', mod: nowSec, usn: -1, lrnToday: [0, 0], revToday: [0, 0],
      newToday: [0, 0], timeToday: [0, 0], collapsed: false, browserCollapsed: false,
      desc: '', dyn: 0, conf: 1, extendNew: 0, extendRev: 0
    }
  }
  const deckIds = new Map()
  let nextDeckId = 1699000000000
  for (const d of decks) {
    if (!d.cards.length) continue
    const id = nextDeckId++
    deckIds.set(d.name, id)
    decksJson[id] = {
      id, name: `${deckNamePart(topName)}::${deckNamePart(d.name)}`, mod: nowSec, usn: -1,
      lrnToday: [0, 0], revToday: [0, 0], newToday: [0, 0], timeToday: [0, 0],
      collapsed: false, browserCollapsed: false, desc: '', dyn: 0, conf: 1, extendNew: 0, extendRev: 0
    }
  }

  const tmpPath = path.join(DATA_DIR, `export-${crypto.randomBytes(6).toString('hex')}.anki2`)
  const db = new DatabaseSync(tmpPath)
  try {
    db.exec(SCHEMA_11)
    db.prepare(`INSERT INTO col (id, crt, mod, scm, ver, dty, usn, ls, conf, models, decks, dconf, tags)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(1, nowSec - (nowSec % 86400), nowSec, nowSec, 11, 0, 0, 0,
        JSON.stringify(DEFAULT_CONF), JSON.stringify(models), JSON.stringify(decksJson),
        JSON.stringify(DEFAULT_DCONF), '{}')

    const insNote = db.prepare('INSERT INTO notes (id, guid, mid, mod, usn, tags, flds, sfld, csum, flags, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    const insCard = db.prepare('INSERT INTO cards (id, nid, did, ord, mod, usn, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')

    let idSeq = Date.now()
    for (const d of decks) {
      if (!d.cards.length) continue
      const did = deckIds.get(d.name)
      let due = 1
      for (const c of d.cards) {
        const isCloze = c.type === 'cloze'
        const mid = isCloze ? clozeId : basicId
        const info = [c.explanation ? `"<b>${fieldHtml(c.explanation)}</b>"` : '', c.source_page ? `Source page ${c.source_page}` : '']
          .filter(Boolean).join(' &middot; ')
        const flds = isCloze
          ? [fieldHtml(c.front), fieldHtml(c.back), info]
          : [fieldHtml(c.front), fieldHtml(c.back), info]
        const first = flds[0].replace(/<[^>]+>/g, '')
        const csum = parseInt(crypto.createHash('sha1').update(first).digest('hex').slice(0, 8), 16)
        const tags = [' ', [tagSlug(d.name), tagSlug(c.difficulty)].filter(Boolean).map(t => t).join(' '), ' '].join('')
        const nid = idSeq++
        insNote.run(nid, crypto.randomBytes(8).toString('hex'), mid, nowSec, -1, tags,
          flds.join('\x1f'), flds[0], csum, 0, '')
        insCard.run(idSeq++, nid, did, 0, nowSec, -1, 0, 0, due++, 0, 0, 0, 0, 0, 0, 0, 0, '')
      }
    }
  } finally {
    db.close()
  }
  const data = fs.readFileSync(tmpPath)
  fs.unlink(tmpPath, () => {})
  return makeZip([
    { name: 'collection.anki2', data },
    { name: 'media', data: Buffer.from('{}') }
  ])
}

export function buildTsv(decks) {
  const rows = ['#separator:tab', '#html:true', '#notetype column:4', '#deck column:3', '#tags column:5']
  for (const d of decks) {
    for (const c of d.cards) {
      const clean = s => String(s || '').replace(/\t/g, ' ').replace(/\r?\n/g, '<br>')
      const noteType = c.type === 'cloze' ? 'Cloze' : 'Basic'
      const tags = [tagSlug(d.name), tagSlug(c.difficulty)].filter(Boolean).join(' ')
      rows.push([clean(c.front), clean(c.back), deckNamePart(d.name), noteType, tags].join('\t'))
    }
  }
  return rows.join('\n') + '\n'
}
