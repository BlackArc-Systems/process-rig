import { workbookText } from './workbook-attachment.js'

self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ text: await workbookText(data) })
  } catch (error) {
    self.postMessage({ error: error.message || 'The workbook could not be opened.' })
  }
}
