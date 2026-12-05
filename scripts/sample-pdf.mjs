import fs from 'node:fs'
import path from 'node:path'

function esc(s) { return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') }

export function makePdf(pageTexts) {
  const objects = []
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  const kids = pageTexts.map((_, i) => `${3 + i * 2} 0 R`).join(' ')
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pageTexts.length} >>`
  pageTexts.forEach((text, i) => {
    const pid = 3 + i * 2
    const cid = pid + 1
    objects[pid] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${cid} 0 R /Resources << /Font << /F1 ${3 + pageTexts.length * 2} 0 R >> >> >>`
    let y = 740
    const body = Array.isArray(text) ? text.join('\n') : text
    const lines = body.split('\n').map(line => {
      const op = `BT /F1 11 Tf 72 ${y} Td (${esc(line)}) Tj ET`
      y -= 16
      return op
    })
    const stream = lines.join('\n')
    objects[cid] = `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`
  })
  objects[3 + pageTexts.length * 2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'

  let out = '%PDF-1.4\n'
  const offsets = []
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = Buffer.byteLength(out)
    out += `${i} 0 obj\n${objects[i]}\nendobj\n`
  }
  const xrefPos = Buffer.byteLength(out)
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`
  for (let i = 1; i < objects.length; i++) {
    out += String(offsets[i]).padStart(10, '0') + ' 00000 n \n'
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`
  return Buffer.from(out, 'latin1')
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))

if (isMain) {
  const pdf = makePdf([
    ['Photosynthesis',
      'Photosynthesis is the process by which green plants convert light energy into chemical energy.',
      'It occurs in the chloroplasts, using the pigment chlorophyll to absorb light.',
      'The overall reaction consumes carbon dioxide and water and produces glucose and oxygen.',
      '',
      'Light-dependent reactions take place in the thylakoid membranes.',
      'The Calvin cycle takes place in the stroma and fixes carbon dioxide into glucose.'],
    ['Neurons',
      'A neuron is the basic functional unit of the nervous system.',
      'Neurons transmit electrical signals called action potentials along their axons.',
      'Synapses are junctions where neurons communicate using neurotransmitters.',
      '',
      'Myelin sheaths increase the speed of signal conduction via saltatory conduction.'],
    ['Memory',
      'Short-term memory holds small amounts of information for brief periods.',
      'Long-term memory consolidation depends on the hippocampus.',
      'Spaced repetition strengthens memory traces by reviewing material at increasing intervals.',
      'The forgetting curve describes how memory retention decays exponentially over time.']
  ])
  fs.mkdirSync(path.join(process.cwd(), 'data'), { recursive: true })
  fs.writeFileSync(path.join(process.cwd(), 'data', 'sample.pdf'), pdf)
  console.log('Wrote data/sample.pdf (' + pdf.length + ' bytes)')
}
