import ExcelJS from 'exceljs'
import { attachmentTextLimit } from '../../attachment-formats.mjs'

function tsv(value) {
  return /[\t\r\n"]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value
}

function colorLabel(color) {
  if (color.argb) return '#' + color.argb.slice(-6)
  if (color.theme !== undefined) return 'theme ' + color.theme + (color.tint ? ' tint ' + color.tint : '')
  if (color.indexed !== undefined) return 'palette ' + color.indexed
  return ''
}

export async function workbookText(buffer) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  const lines = []
  const encoder = new TextEncoder()
  let size = 0
  function append(line) {
    size += encoder.encode(line).byteLength + 1
    if (size > attachmentTextLimit) throw new Error('The worksheet data exceeds the 48 KiB total limit.')
    lines.push(line)
  }

  let hasRows = false
  workbook.eachSheet((sheet) => {
    append('Worksheet: ' + JSON.stringify(sheet.name))
    append('Each row starts with its Excel row number, followed by tab-separated cells.')
    sheet.eachRow((row, rowNumber) => {
      hasRows = true
      const values = []
      const fills = []
      row.eachCell((cell, column) => {
        values[column - 1] = tsv(cell.formula && cell.result == null ? '=' + cell.formula : cell.text)
        const fill = cell.fill
        if (fill?.type === 'pattern' && fill.pattern !== 'none') {
          const color = fill.fgColor && colorLabel(fill.fgColor)
          if (color) fills.push(cell.address + '=' + color)
        }
      })
      append(rowNumber + '\t' + values.join('\t'))
      if (fills.length) append('Cell fills: ' + fills.join(', '))
    })
  })
  if (!hasRows) throw new Error('The workbook contains no worksheet data.')
  return lines.join('\n')
}
