export const attachmentExtensions = ['xlsx', 'pdf', 'csv', 'tsv', 'txt', 'md', 'json', 'yaml', 'yml']
export const attachmentAccept = attachmentExtensions.map((extension) => '.' + extension).join(',')
export const attachmentFormats = 'Excel (.xlsx), PDF, CSV, TSV, TXT, Markdown, JSON or YAML'
export const attachmentCountLimit = 6
export const attachmentTextLimit = 48 * 1024

export function validAttachmentName(name) {
  return typeof name === 'string' && name.length <= 120 && /^[^/\\\x00-\x1f]+\.[^.]+$/.test(name) &&
    attachmentExtensions.includes(name.split('.').at(-1).toLowerCase())
}
