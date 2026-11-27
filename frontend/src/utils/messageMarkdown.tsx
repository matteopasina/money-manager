import type { ReactNode } from 'react'

function renderInlineMarkdown(text: string, keyPrefix = 'inline'): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /(\*\*.+?\*\*|`.+?`)/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    if (token.startsWith('**')) {
      nodes.push(<strong key={`${keyPrefix}-${match.index}`}>{token.slice(2, -2)}</strong>)
    } else {
      nodes.push(<code key={`${keyPrefix}-${match.index}`}>{token.slice(1, -1)}</code>)
    }
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }

  return nodes.map(node => (typeof node === 'string' ? node.replace(/\\([*_`|])/g, '$1') : node))
}

function splitTableRow(line: string): string[] {
  return line
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(cell => cell.trim())
}

export function renderMessageMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const lines = text.split('\n')
  let paragraph: string[] = []
  let listItems: string[] = []
  let listType: 'ul' | 'ol' | null = null

  function flushParagraph() {
    if (!paragraph.length) return
    const value = paragraph.join(' ').trim()
    if (value) {
      nodes.push(<p key={`p-${nodes.length}`}>{renderInlineMarkdown(value, `p-${nodes.length}`)}</p>)
    }
    paragraph = []
  }

  function flushList() {
    if (!listType || !listItems.length) return
    const Tag = listType
    nodes.push(
      <Tag key={`list-${nodes.length}`}>
        {listItems.map((item, i) => (
          <li key={i}>{renderInlineMarkdown(item, `li-${nodes.length}-${i}`)}</li>
        ))}
      </Tag>
    )
    listItems = []
    listType = null
  }

  let tableLines: string[] = []

  function flushTable() {
    if (!tableLines.length) return
    const rows = tableLines.map(splitTableRow)
    tableLines = []
    const hasHeader = rows.length >= 2 && rows[1].every(cell => /^:?-{2,}:?$/.test(cell))
    const aligns = hasHeader
      ? rows[1].map(cell => (cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : cell.startsWith(':') ? 'left' : undefined))
      : []
    const header = hasHeader ? rows[0] : null
    const body = hasHeader ? rows.slice(2) : rows
    const key = `table-${nodes.length}`
    nodes.push(
      <div key={key} className="helper-md-table-wrap">
        <table className="helper-md-table">
          {header && (
            <thead>
              <tr>
                {header.map((cell, c) => (
                  <th key={c} style={{ textAlign: aligns[c] }}>{renderInlineMarkdown(cell, `${key}-h${c}`)}</th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {body.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c} style={{ textAlign: aligns[c] }}>{renderInlineMarkdown(cell, `${key}-${r}-${c}`)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  lines.forEach((rawLine, lineIndex) => {
    const line = rawLine.trim()
    if (line.startsWith('|') && line.indexOf('|', 1) > 0) {
      flushParagraph()
      flushList()
      tableLines.push(line)
      return
    }
    flushTable()
    if (!line) {
      flushParagraph()
      flushList()
      return
    }

    const heading = line.match(/^(#{1,3})\s+(.+)$/)
    if (heading) {
      flushParagraph()
      flushList()
      const level = heading[1].length
      nodes.push(
        <div key={`h-${lineIndex}`} className={`helper-md-heading level-${level}`}>
          {renderInlineMarkdown(heading[2], `h-${lineIndex}`)}
        </div>
      )
      return
    }

    const bullet = line.match(/^[-*]\s+(.+)$/)
    if (bullet) {
      flushParagraph()
      if (listType && listType !== 'ul') flushList()
      listType = 'ul'
      listItems.push(bullet[1])
      return
    }

    const numbered = line.match(/^\d+\.\s+(.+)$/)
    if (numbered) {
      flushParagraph()
      if (listType && listType !== 'ol') flushList()
      listType = 'ol'
      listItems.push(numbered[1])
      return
    }

    flushList()
    paragraph.push(line)
  })

  flushTable()
  flushParagraph()
  flushList()

  return nodes.length ? nodes : [text]
}
