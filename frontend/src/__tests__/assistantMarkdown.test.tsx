import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderMessageMarkdown } from '../utils/messageMarkdown'

describe('assistant markdown tables', () => {
  it('renders a pipe table as a real table with alignment', () => {
    const text = [
      'Ecco le spese:',
      '',
      '| Mese | Spesa |',
      '|---|---:|',
      '| Gennaio | 98,96 € |',
      '| Novembre\\* | 15,19 € |',
      '',
      '\\* parziale',
    ].join('\n')
    const { container } = render(<div>{renderMessageMarkdown(text)}</div>)
    expect(container.querySelectorAll('th')).toHaveLength(2)
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2)
    const cells = container.querySelectorAll('tbody tr:last-child td')
    expect(cells[0].textContent).toBe('Novembre*')
    expect((cells[1] as HTMLElement).style.textAlign).toBe('right')
    expect(container.textContent).toContain('* parziale')
  })
})
