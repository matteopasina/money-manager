import type { ButtonHTMLAttributes } from 'react'

/** Category label with neutral, readable text; the category colour is only a dot
 *  (colour-on-tint text failed WCAG contrast, and colour alone isn't meaning). */
export default function CategoryChip({ name, color, onClick, ...rest }: {
  name: string | null | undefined
  color?: string
  onClick?: () => void
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'color' | 'name' | 'onClick'>) {
  const label = name || 'Da classificare'
  const content = <>{name && <span className="category-dot" style={{ background: color ?? 'var(--ink-faint)' }} aria-hidden="true" />}{label}</>
  const className = `category-chip${name ? '' : ' uncategorised'}`
  return onClick
    ? <button type="button" className={className} onClick={onClick} {...rest}>{content}</button>
    : <span className={className}>{content}</span>
}
