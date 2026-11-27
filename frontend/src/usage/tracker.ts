/**
 * Local usage monitoring. Events go only to this app's own backend
 * (/api/usage/events, stored in SQLite) — no third parties, no cookies.
 *
 * What is recorded: route paths (never query strings), time on page, clicks on
 * elements marked with data-track="<id>", form start/submit/abandon for forms
 * marked data-track-form="<id>", error kinds, viewport size and theme.
 * What is never recorded: amounts, descriptions, account names, typed text,
 * query strings, coordinates. The backend re-validates every field.
 */

export type UsageEvent = {
  kind: 'page_view' | 'page_leave' | 'action' | 'form_start' | 'form_submit' | 'form_abandon' | 'error' | 'env'
  page: string
  target?: string
  ref?: string
  duration_ms?: number
  vw?: number
  vh?: number
  theme?: string
  source?: string
  status?: number
}

const ENDPOINT = '/api/usage/events'
const FLUSH_MS = 10_000
const MAX_QUEUE = 40
const SLUG = /^[a-z][a-z0-9_.-]{0,47}$/

let queue: (UsageEvent & { session: string })[] = []
let enabled = true
let started = false
let timer: ReturnType<typeof setInterval> | null = null
let session = ''

function newSession(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

/** Route path only: no query string or fragment, numeric segments as :id. */
export function normalizePage(pathname: string): string {
  const path = pathname.split(/[?#]/)[0].toLowerCase().replace(/\/+$/, '') || '/'
  return path.split('/').map(seg => /^\d+$/.test(seg) ? ':id' : seg).join('/')
}

/** Ids are code-defined slugs; anything that looks like free text or an amount is dropped. */
export function safeSlug(raw: string | null | undefined): string | null {
  if (!raw) return null
  const slug = raw.trim().toLowerCase()
  return SLUG.test(slug) && !/\d{3,}/.test(slug) ? slug : null
}

export function isUsageEnabled() { return enabled }

export function setUsageEnabled(value: boolean) {
  enabled = value
  if (!value) queue = []
}

export function track(event: UsageEvent) {
  if (!started || !enabled) return
  if (event.target !== undefined && safeSlug(event.target) === null) return
  queue.push({ ...event, page: normalizePage(event.page), session })
  if (queue.length >= MAX_QUEUE) void flush()
}

export function trackAction(id: string, page = window.location.pathname) {
  track({ kind: 'action', page, target: id })
}

export function trackError(source: 'window' | 'promise' | 'boundary' | 'api' | 'chart' | 'map', error: unknown, status?: number) {
  const name = error instanceof Error ? error.name : typeof error === 'string' ? 'message' : 'unknown'
  track({ kind: 'error', page: window.location.pathname, target: safeSlug(name) ?? 'unknown', source, status })
}

/** Send queued events. `beacon` is used when the page is being hidden or closed. */
export async function flush(beacon = false) {
  if (!queue.length || !enabled) return
  const events = queue.splice(0, 100)
  const body = JSON.stringify({ events })
  try {
    if (beacon && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }))
    } else {
      await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true })
    }
  } catch {
    // Usage data is best-effort: never retry in a loop or surface an error.
  }
}

/** Start the batching loop. Inert in tests unless a test calls it explicitly. */
export function startUsageTracking() {
  if (started) return
  started = true
  try { session = sessionStorage.getItem('usage-session') ?? '' } catch { session = '' }
  if (!/^[a-f0-9]{16}$/.test(session)) {
    session = newSession()
    try { sessionStorage.setItem('usage-session', session) } catch { /* private mode */ }
  }
  timer = setInterval(() => { void flush() }, FLUSH_MS)
}

export function stopUsageTracking() {
  if (timer) clearInterval(timer)
  timer = null
  started = false
  queue = []
}

/** Test helper: the queued events, without the session id. */
export function _pendingEvents(): UsageEvent[] {
  return queue.map(e => { const copy: Partial<typeof e> = { ...e }; delete copy.session; return copy as UsageEvent })
}
