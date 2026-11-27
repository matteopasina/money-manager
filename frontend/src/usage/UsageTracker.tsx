import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { api } from '../api/client'
import { useTheme } from '../useTheme'
import { flush, normalizePage, safeSlug, setUsageEnabled, startUsageTracking, stopUsageTracking, track, trackError } from './tracker'

type PageRef = { current: { path: string; since: number; visible: number } | null }
type FormsRef = { current: Map<string, number> }

// Time on page counts only while the tab is visible; forms left half-filled count as abandoned.
function leavePage(page: PageRef, forms: FormsRef, keepPage = false) {
  const current = page.current
  if (!current) return
  current.visible += Date.now() - current.since
  current.since = Date.now()
  if (keepPage) return
  track({ kind: 'page_leave', page: current.path, duration_ms: current.visible })
  for (const [id, startedAt] of forms.current) track({ kind: 'form_abandon', page: current.path, target: id, duration_ms: Date.now() - startedAt })
  forms.current.clear()
}

/** Mounted once inside the router. Records page views, time on page, tracked
 *  clicks and forms, errors and the viewport/theme — see tracker.ts for what is
 *  never recorded. */
export default function UsageTracker() {
  const location = useLocation()
  const { visualStyle, isDark } = useTheme()
  const page = useRef<{ path: string; since: number; visible: number } | null>(null)
  const forms = useRef(new Map<string, number>())

  useEffect(() => {
    startUsageTracking()
    api.settings.all().then(s => setUsageEnabled(s.usage_tracking_enabled !== 'false')).catch(() => {})

    const onClick = (e: MouseEvent) => {
      const el = (e.target as Element | null)?.closest?.('[data-track]')
      const id = safeSlug(el?.getAttribute('data-track'))
      if (id) track({ kind: 'action', page: window.location.pathname, target: id })
    }
    const formId = (e: Event) => safeSlug((e.target as Element | null)?.closest?.('[data-track-form]')?.getAttribute('data-track-form'))
    const onInput = (e: Event) => {
      const id = formId(e)
      if (id && !forms.current.has(id)) {
        forms.current.set(id, Date.now())
        track({ kind: 'form_start', page: window.location.pathname, target: id })
      }
    }
    const onSubmit = (e: Event) => {
      const id = formId(e)
      if (!id) return
      forms.current.delete(id)
      track({ kind: 'form_submit', page: window.location.pathname, target: id })
    }
    const onError = (e: ErrorEvent) => trackError('window', e.error ?? 'message')
    const onRejection = (e: PromiseRejectionEvent) => trackError('promise', e.reason)
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        leavePage(page, forms, true)
        void flush(true)
      } else if (page.current) {
        page.current.since = Date.now()
      }
    }
    // Closing or reloading the tab: close the page (time + abandoned forms) and send with a beacon.
    const onPageHide = () => {
      leavePage(page, forms)
      page.current = null
      void flush(true)
    }
    // Back/forward cache restore: start counting the page again.
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return
      const path = normalizePage(window.location.pathname)
      page.current = { path, since: Date.now(), visible: 0 }
      track({ kind: 'page_view', page: path })
    }
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    document.addEventListener('click', onClick, true)
    document.addEventListener('input', onInput, true)
    document.addEventListener('change', onInput, true)
    document.addEventListener('submit', onSubmit, true)
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('input', onInput, true)
      document.removeEventListener('change', onInput, true)
      document.removeEventListener('submit', onSubmit, true)
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
      stopUsageTracking()
    }
  }, [])

  useEffect(() => {
    const path = normalizePage(location.pathname)
    if (page.current?.path === path) return
    const ref = page.current?.path
    leavePage(page, forms)
    page.current = { path, since: Date.now(), visible: 0 }
    track({ kind: 'page_view', page: path, ref })
  }, [location.pathname])

  useEffect(() => {
    const send = () => track({ kind: 'env', page: window.location.pathname, vw: window.innerWidth, vh: window.innerHeight, theme: `${visualStyle}/${isDark ? 'dark' : 'light'}` })
    send()
    let t: ReturnType<typeof setTimeout>
    const onResize = () => { clearTimeout(t); t = setTimeout(send, 1500) }
    window.addEventListener('resize', onResize)
    return () => { clearTimeout(t); window.removeEventListener('resize', onResize) }
  }, [visualStyle, isDark])

  return null
}
