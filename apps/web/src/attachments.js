import { attachmentCountLimit, attachmentFormats, attachmentTextLimit, validAttachmentName } from '../../attachment-formats.mjs'

const sourceLimit = 5 * 1024 * 1024
const textTooLarge = 'The extracted attachment text exceeds the 48 KiB total limit.'

export function validateAttachmentSelection(files) {
  if (files.length > attachmentCountLimit || new Set(files.map(({ name }) => name)).size !== files.length ||
      files.some(({ name }) => !validAttachmentName(name))) {
    throw new Error('Attach up to six uniquely named files. Supported formats are ' + attachmentFormats + '.')
  }
  if (files.reduce((total, { size }) => total + size, 0) > sourceLimit) {
    throw new Error('Selected files exceed the 5 MiB total upload limit.')
  }
}

export function validateAttachmentText(files) {
  const encoder = new TextEncoder()
  if (files.reduce((total, { text }) => total + encoder.encode(text).byteLength, 0) > attachmentTextLimit) {
    throw new Error(textTooLarge)
  }
}

function readWorkbook(buffer) {
  const worker = new Worker(new URL('./workbook-worker.js', import.meta.url), { type: 'module' })
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(reject, new Error('Reading the workbook timed out.')), 15_000)
    function finish(done, result) {
      clearTimeout(timeout)
      worker.terminate()
      done(result)
    }
    worker.onmessage = ({ data }) => data.error ? finish(reject, new Error(data.error)) : finish(resolve, data.text)
    worker.onerror = () => finish(reject, new Error('The workbook could not be opened.'))
    worker.postMessage(buffer, [buffer])
  })
}

export async function readAttachments(files, existing = []) {
  validateAttachmentSelection([...existing, ...files])
  const attachments = [...existing]
  for (const file of files) {
    const extension = file.name.split('.').at(-1).toLowerCase()
    let text
    try {
      if (extension === 'xlsx') {
        text = await readWorkbook(await file.arrayBuffer())
      } else if (extension === 'pdf') {
        const { readPdf } = await import('./pdf-attachment.js')
        text = await readPdf(await file.arrayBuffer())
      } else {
        text = await file.text()
      }
    } catch (error) {
      throw new Error(file.name + ': ' + (error.message || 'The file could not be read.'))
    }
    attachments.push({ name: file.name, size: file.size, text })
    validateAttachmentText(attachments)
  }
  return attachments
}
