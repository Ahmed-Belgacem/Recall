import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { DATA_DIR } from './config.js'

export const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'))
db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA foreign_keys = ON')

db.exec(`
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  filename TEXT NOT NULL,
  num_pages INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pages (
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_num INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (document_id, page_num)
);
CREATE TABLE IF NOT EXISTS topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  pages TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS decks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (document_id, name)
);
CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK(type IN ('qa','cloze','concept')),
  topic TEXT DEFAULT '',
  front TEXT NOT NULL,
  back TEXT NOT NULL,
  explanation TEXT DEFAULT '',
  source_page INTEGER,
  ease REAL DEFAULT 2.5,
  interval INTEGER DEFAULT 0,
  reps INTEGER DEFAULT 0,
  lapses INTEGER DEFAULT 0,
  state TEXT DEFAULT 'new',
  due TEXT NOT NULL,
  last_review TEXT,
  suspended INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cards_due ON cards(due);
CREATE TABLE IF NOT EXISTS review_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  rating TEXT NOT NULL,
  reviewed_at TEXT NOT NULL
);
`)

try {
  db.exec(`ALTER TABLE cards ADD COLUMN difficulty TEXT DEFAULT ''`)
} catch {}

try {
  db.exec(`ALTER TABLE cards ADD COLUMN deck_id INTEGER REFERENCES decks(id) ON DELETE SET NULL`)
} catch {}

try {
  db.exec(`ALTER TABLE decks ADD COLUMN position INTEGER`)
} catch {}

// Backfill: give existing cards a deck based on their topic label.
{
  const orphans = db.prepare(`
    SELECT COUNT(*) AS n FROM cards
    WHERE deck_id IS NULL AND TRIM(COALESCE(topic, '')) != ''
      AND EXISTS (SELECT 1 FROM documents WHERE id = cards.document_id)`).get()
  if (orphans.n > 0) {
    db.prepare(`
      INSERT OR IGNORE INTO decks (document_id, name, created_at)
      SELECT DISTINCT document_id, TRIM(topic), ? FROM cards
      WHERE deck_id IS NULL AND TRIM(COALESCE(topic, '')) != ''`).run(nowISO())
    db.prepare(`
      UPDATE cards SET deck_id = (
        SELECT d.id FROM decks d WHERE d.document_id = cards.document_id AND d.name = TRIM(cards.topic)
      ) WHERE deck_id IS NULL AND TRIM(COALESCE(topic, '')) != ''`).run()
  }
}

// Backfill: initial deck positions follow creation order (per document).
{
  const unpositioned = db.prepare('SELECT COUNT(*) AS n FROM decks WHERE position IS NULL').get()
  if (unpositioned.n > 0) {
    db.prepare(`
      UPDATE decks SET position = (
        SELECT COUNT(*) FROM decks d2
        WHERE d2.document_id = decks.document_id AND d2.id <= decks.id
      ) WHERE position IS NULL`).run()
  }
}

export const q = {
  findDeck: db.prepare('SELECT id FROM decks WHERE document_id = ? AND name = ?'),
  insertDeck: db.prepare(`
    INSERT INTO decks (document_id, name, created_at, position)
    VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM decks WHERE document_id = ?))`),
  updateDeckPosition: db.prepare('UPDATE decks SET position = ? WHERE id = ? AND document_id = ?'),
  insertDocument: db.prepare('INSERT INTO documents (title, filename, num_pages, created_at) VALUES (?, ?, ?, ?)'),
  insertPage: db.prepare('INSERT OR REPLACE INTO pages (document_id, page_num, text) VALUES (?, ?, ?)'),
  getPages: db.prepare('SELECT page_num, text FROM pages WHERE document_id = ? ORDER BY page_num'),
  deleteTopics: db.prepare('DELETE FROM topics WHERE document_id = ?'),
  insertTopic: db.prepare('INSERT INTO topics (document_id, name, description, pages) VALUES (?, ?, ?, ?)'),
  getTopics: db.prepare('SELECT * FROM topics WHERE document_id = ? ORDER BY id'),
  listDocuments: db.prepare(`
    SELECT d.*,
      (SELECT COUNT(*) FROM cards c WHERE c.document_id = d.id) AS card_count,
      (SELECT COUNT(*) FROM cards c WHERE c.document_id = d.id AND c.suspended = 0 AND c.due <= ?) AS due_count,
      (SELECT COUNT(*) FROM decks k WHERE k.document_id = d.id) AS deck_count
    FROM documents d ORDER BY d.created_at DESC`),
  getDocument: db.prepare(`
    SELECT d.*,
      (SELECT COUNT(*) FROM decks k WHERE k.document_id = d.id) AS deck_count
    FROM documents d WHERE d.id = ?`),
  deleteDocument: db.prepare('DELETE FROM documents WHERE id = ?'),
  insertCard: db.prepare(`INSERT INTO cards
    (document_id, deck_id, type, topic, front, back, explanation, source_page, difficulty, due, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  listCards: db.prepare(`
    SELECT c.*, d.name AS deck_name, d.position AS deck_position FROM cards c
    LEFT JOIN decks d ON d.id = c.deck_id
    WHERE c.document_id = ? ORDER BY COALESCE(d.position, 999999), c.id ASC`),
  searchCards: db.prepare(`
    SELECT c.*, d.name AS deck_name, d.position AS deck_position FROM cards c
    LEFT JOIN decks d ON d.id = c.deck_id
    WHERE c.document_id = ? AND (c.front LIKE ? OR c.back LIKE ? OR c.topic LIKE ?)
    ORDER BY COALESCE(d.position, 999999), c.id ASC`),
  listDecks: db.prepare(`
    SELECT d.*, (SELECT COUNT(*) FROM cards c WHERE c.deck_id = d.id) AS card_count
    FROM decks d WHERE d.document_id = ? ORDER BY COALESCE(d.position, 999999), d.id ASC`),
  getDeck: db.prepare('SELECT * FROM decks WHERE id = ?'),
  deckCards: db.prepare(`
    SELECT c.*, d.name AS deck_name FROM cards c
    LEFT JOIN decks d ON d.id = c.deck_id
    WHERE c.deck_id = ? AND c.suspended = 0 ORDER BY c.id ASC`),
  getCard: db.prepare('SELECT * FROM cards WHERE id = ?'),
  updateCardSchedule: db.prepare('UPDATE cards SET ease=?, interval=?, reps=?, lapses=?, state=?, due=?, last_review=? WHERE id = ?'),
  updateCardContent: db.prepare('UPDATE cards SET front=?, back=? WHERE id = ?'),
  setSuspended: db.prepare('UPDATE cards SET suspended=? WHERE id = ?'),
  deleteCard: db.prepare('DELETE FROM cards WHERE id = ?'),
  logReview: db.prepare('INSERT INTO review_log (card_id, rating, reviewed_at) VALUES (?, ?, ?)'),
  statsTotals: db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN due <= ? THEN 1 ELSE 0 END) AS due,
      SUM(CASE WHEN state = 'new' THEN 1 ELSE 0 END) AS fresh
    FROM cards WHERE suspended = 0`),
  statsReviewed7: db.prepare("SELECT COUNT(*) AS n FROM review_log WHERE reviewed_at >= ?"),
  statsAccuracy30: db.prepare(`
    SELECT COUNT(*) AS n, SUM(CASE WHEN rating != 'again' THEN 1 ELSE 0 END) AS good
    FROM review_log WHERE reviewed_at >= ?`)
}

export function nowISO() { return new Date().toISOString() }

export function dueQueue({ limit, documentId, excludeDecks = [] }) {
  let sql = `
    SELECT c.*, d.name AS deck_name FROM cards c
    LEFT JOIN decks d ON d.id = c.deck_id
    WHERE c.suspended = 0 AND c.due <= ?`
  const params = [nowISO()]
  if (documentId) { sql += ' AND c.document_id = ?'; params.push(documentId) }
  if (excludeDecks.length) {
    sql += ` AND (c.deck_id IS NULL OR c.deck_id NOT IN (${excludeDecks.map(() => '?').join(',')}))`
    params.push(...excludeDecks)
  }
  sql += ' ORDER BY c.document_id ASC, COALESCE(d.position, 999999) ASC, c.due ASC LIMIT ?'
  params.push(limit)
  return db.prepare(sql).all(...params)
}
