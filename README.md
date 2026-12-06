# Recall

A local, RemNote-style flashcard app. Upload a PDF, pick the topics you care about,
choose card types (Q/A, Cloze, Concept) and a level of detail, then review the
generated cards with SM-2 spaced repetition. Every card carries an explanation
quoted verbatim from the source PDF with its page number.

## Screenshots

![Screenshot 1](ss/1.png)

![Screenshot 2](ss/2.png)

![Screenshot 3](ss/3.png)

![Screenshot 4](ss/4.png)

## Setup

1. Install dependencies (Node 22.5+ required):

   ```
   npm install
   ```

2. Create a `.env` file in this folder (see `.env.example`):

   ```
   GEMINI_API_KEY=your_key_here
   GEMINI_MODEL=gemini-2.5-flash
   PORT=3000
   ```

   Get a free API key at https://aistudio.google.com/apikey

3. Start the app:

   ```
   npm start
   ```

4. Open http://localhost:3000

## How it works

- **Upload** - PDF text is extracted page-by-page locally (unpdf). Nothing leaves your machine except the text sent to Gemini for topic detection and card generation.
- **Topics** - The model scans the document and proposes study-worthy topics with their page ranges. Re-run analysis anytime from the Generate tab.
- **Generation** - Select topics, toggle card types (Q/A, Cloze deletion, Concept/definition) and a detail level. There is no fixed card count: the model works in parallel batches until it has exhausted the meaningful material, never repeating itself, and cards are saved and appear in the UI as soon as each batch lands. All cards are written in the document's own language, follow evidence-based quality rules (atomic knowledge, unambiguous answers, understanding over trivia), and each carries an easy/medium/hard difficulty tag plus a verbatim explanation quoted from the PDF with its source page. Set `GEMINI_CONCURRENCY` in `.env` to control how many requests run in parallel (default 6; lower it if your API tier rate-limits you).
- **Review** - Anki-style SM-2 scheduler with Again / Hard / Good / Easy (keyboard `1`-`4`, `Space` to flip). "Again" resurfaces the card later in the session; new cards start at 1 day (Good) or 4 days (Easy). Cards are organized into decks by topic; hit **Learn** on any deck in the Browse tab for instant shuffled practice - grading there never touches the scheduler.
- **Browse** - Search, edit, suspend or delete cards; filter by type and difficulty at a glance.

## Notes

- Scanned/image-only PDFs are rejected (no OCR).
- Model defaults to `gemini-2.5-flash`; change `GEMINI_MODEL` in `.env`.
- Data lives in `data/app.db` (SQLite via Node's built-in driver - no native deps).

## Scripts

- `node scripts/sample-pdf.mjs` - writes `data/sample.pdf`, a tiny 3-page demo PDF for testing.
