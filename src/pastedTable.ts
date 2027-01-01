import type { PastedCell } from './pasted.ts'

/**
 * The table a spreadsheet puts on the clipboard beside the plain text: the only place that still says which
 * cells were merged. Read in a document of its own that runs and loads nothing of what was pasted.
 */
export function tableFromHtml(html: string): PastedCell[][] | null {
  if (!/<table[\s>]/i.test(html)) return null
  const table = new DOMParser().parseFromString(html, 'text/html').querySelector('table')
  if (!table) return null
  return [...table.rows].map((line) =>
    [...line.cells].map((cell) => {
      // A line break inside a cell separates words.
      for (const br of cell.querySelectorAll('br')) br.replaceWith(' ')
      return { text: cell.textContent ?? '', rowSpan: cell.rowSpan, colSpan: cell.colSpan }
    }),
  )
}
