import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { attachmentTextLimit } from '../../attachment-formats.mjs'

GlobalWorkerOptions.workerSrc = pdfWorkerUrl

export async function readPdf(buffer) {
  const task = getDocument({ data: buffer, isEvalSupported: false, useWasm: false })
  try {
    const pdf = await task.promise
    const pages = []
    const encoder = new TextEncoder()
    let size = 0
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number)
      const { items } = await page.getTextContent()
      const text = items.flatMap((item) => 'str' in item ? [item.str + (item.hasEOL ? '\n' : ' ')] : []).join('').trim()
      if (!text) continue
      const content = 'Page ' + number + '\n' + text
      size += encoder.encode(content).byteLength + 2
      if (size > attachmentTextLimit) throw new Error('The PDF text exceeds the 48 KiB total limit.')
      pages.push(content)
    }
    if (!pages.length) throw new Error('The PDF has no selectable text.')
    return pages.join('\n\n')
  } finally {
    await task.destroy()
  }
}
