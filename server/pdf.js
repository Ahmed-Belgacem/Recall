import { extractText, getDocumentProxy } from 'unpdf'

export async function extractPdfPages(buffer) {
  const pdf = await getDocumentProxy(new Uint8Array(buffer))
  const { totalPages, text } = await extractText(pdf, { mergePages: false })
  const pages = (Array.isArray(text) ? text : [text])
    .map((t, i) => ({ page: i + 1, text: String(t || '').replace(/\u0000/g, '').trim() }))
  const totalChars = pages.reduce((s, p) => s + p.text.length, 0)
  if (totalChars < 40) {
    throw new Error('No extractable text found in this PDF. It may be a scanned document requiring OCR.')
  }
  return { numPages: totalPages, pages }
}

export function buildPageContext(pages) {
  return pages.map(p => `[[PAGE ${p.page ?? p.page_num}]]\n${p.text}`).join('\n\n')
}
