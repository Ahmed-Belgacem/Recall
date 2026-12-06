import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const ROOT = path.resolve(__dirname, '..')
export const DATA_DIR = path.join(ROOT, 'data')
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads')

fs.mkdirSync(UPLOADS_DIR, { recursive: true })

const envPath = path.join(ROOT, '.env')
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
    if (!m) continue
    let val = m[2]
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1)
    if (!(m[1] in process.env)) process.env[m[1]] = val
  }
}

export const config = {
  port: Number(process.env.PORT || 3000),
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  geminiConcurrency: Math.max(1, Math.min(12, Number(process.env.GEMINI_CONCURRENCY) || 6))
}

export function setGeminiApiKey(key) {
  config.geminiApiKey = String(key || '').trim()
  process.env.GEMINI_API_KEY = config.geminiApiKey

  let lines = []
  if (fs.existsSync(envPath)) lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/)
  let found = false
  const next = lines.map(line => {
    if (/^\s*GEMINI_API_KEY\s*=/.test(line)) {
      found = true
      return `GEMINI_API_KEY=${config.geminiApiKey}`
    }
    return line
  })
  if (!found) next.push(`GEMINI_API_KEY=${config.geminiApiKey}`)
  fs.writeFileSync(envPath, next.filter((l, i, arr) => !(l === '' && i === arr.length - 1)).join('\n') + '\n', 'utf8')
  return config.geminiApiKey
}
