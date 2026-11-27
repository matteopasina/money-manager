import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { BrowserRouter, Link, NavLink, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { PixelFlame, PixelNavIcon, PixelVisitor } from './components/arcade/PixelArt'
import { MoreHorizontal, X } from 'lucide-react'
import { primaryNavigation, settingsNavigation, mobileTabs, wealthSections, activitySections, settingsSections, legacyDestinations, navigationOwner } from './navigation/config'
import LegacyRedirect from './navigation/LegacyRedirect'
import SectionLayout from './components/workspace/SectionLayout'
import { ThemeProvider } from './ThemeContext'
import fuocoLogo from './assets/fuoco-logo.png'
import UsageTracker from './usage/UsageTracker'
import './styles/globals.css'
import './styles/workspace.css'
import './styles/home.css'
import './styles/arcade.css'
import './styles/themes.css'
import './styles/redesign.css'
import LoadingSpinner from './components/LoadingSpinner'
const Dashboard = lazy(() => import('./pages/Dashboard'))
const FinancialHelper = lazy(() => import('./pages/FinancialHelper'))
const Transactions = lazy(() => import('./pages/Transactions'))
const Import = lazy(() => import('./pages/Import'))
const Projections = lazy(() => import('./pages/Projections'))
const Predictions = lazy(() => import('./pages/Predictions'))
const GoalCalculator = lazy(() => import('./pages/GoalCalculator'))
const WealthOverview = lazy(() => import('./pages/wealth/WealthOverview'))
const WealthAccounts = lazy(() => import('./pages/wealth/WealthAccounts'))
const Investments = lazy(() => import('./pages/wealth/Investments'))
const Budgets = lazy(() => import('./pages/Budgets'))
const Movements = lazy(() => import('./pages/movements/Movements'))
const Accounts = lazy(() => import('./pages/Accounts'))
const Categories = lazy(() => import('./pages/Categories'))
const Connections = lazy(() => import('./pages/Connections'))
const Preferences = lazy(() => import('./pages/Preferences'))
const Usage = lazy(() => import('./pages/Usage'))

const DesignSystem = lazy(() => import('./pages/DesignSystem'))

/** Live text instead of a PNG: follows the theme's display font and colours (the PNG
 *  carried a cream background that showed as a box in dark mode). */
function Wordmark({ className }: { className: string }) {
  return <span className={`brand-wordmark ${className}`} role="img" aria-label="FUOCO">FUOC<span className="brand-wordmark-o" aria-hidden="true">O</span></span>
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const location = useLocation()
  const owner = navigationOwner(location.pathname, location.search)
  return <>
    <div className="nav-brand">
      <img className="nav-brand-mark" src={fuocoLogo} alt="" />
      <Wordmark className="nav-brand-wordmark" /><span className="arcade-brand"><PixelFlame /><span>fuoco</span></span>
    </div>
    <div className="nav-primary">{primaryNavigation.map(({ to, icon: Icon, label }) =>
      <Link key={to} to={to} onClick={onNavigate} aria-current={owner?.to === to ? 'page' : undefined} className={`nav-link${owner?.to === to ? ' active' : ''}`}>
        <Icon className="editorial-nav-icon" size={19} aria-hidden="true" /><PixelNavIcon path={to} />{label}
      </Link>)}</div>
    <div className="nav-footer"><PixelVisitor />{settingsNavigation.map(({ to, icon: Icon, label }) =>
      <Link key={to} to={to} onClick={onNavigate} aria-current={owner?.to === to ? 'page' : undefined} className={`nav-link${owner?.to === to ? ' active' : ''}`}>
        <Icon className="editorial-nav-icon" size={19} aria-hidden="true" /><PixelNavIcon path={to} />{label}
      </Link>)}<p>Un po’ più di spazio, ogni giorno.</p></div>
  </>
}

export function AppShell() {
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const location = useLocation()
  const [navPath, setNavPath] = useState(location.pathname)
  const main = useRef<HTMLElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const drawer = useRef<HTMLDivElement>(null)
  if (navPath !== location.pathname) {
    setNavPath(location.pathname)
    setMobileNavOpen(false)
  }

  const owner = navigationOwner(location.pathname, location.search)
  const currentLabel = location.pathname === '/import' ? 'Importa dati' : owner?.label ?? 'FUOCO'
  const moreActive = !!owner && !mobileTabs.some(tab => tab.to === owner.to)

  useEffect(() => { main.current?.scrollTo?.({ top: 0 }) }, [location.pathname])

  function closeMobileNav() {
    setMobileNavOpen(false)
  }

  useEffect(() => {
    if (!mobileNavOpen) return
    const trigger = menuButton.current
    const links = drawer.current?.querySelectorAll<HTMLElement>('a, button')
    links?.[0]?.focus()
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') closeMobileNav()
      if (event.key !== 'Tab' || !links?.length) return
      const first = links[0], last = links[links.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus()
      }
    }
    const desktop = window.matchMedia('(min-width: 921px)')
    function onResize() { if (desktop.matches) closeMobileNav() }
    desktop.addEventListener('change', onResize)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      desktop.removeEventListener('change', onResize)
      window.removeEventListener('keydown', onKeyDown)
      trigger?.focus()
    }
  }, [mobileNavOpen])

  return (
    <div className="layout">
      <a className="skip-link" href="#main-content">Salta al contenuto</a>
      <header className="mobile-topbar" inert={mobileNavOpen}>
        <div className="mobile-brand">
          <img className="mobile-brand-mark" src={fuocoLogo} alt="" />
          <Wordmark className="mobile-brand-wordmark" /><span className="arcade-brand"><PixelFlame /><span>fuoco</span></span>
        </div>
        <div className="mobile-route-label">{currentLabel}</div>
      </header>

      <nav className="sidebar" aria-label="Navigazione principale" inert={mobileNavOpen}>
        <Sidebar />
      </nav>

      <div
        className={`mobile-nav-backdrop${mobileNavOpen ? ' open' : ''}`}
        onClick={closeMobileNav}
        aria-hidden="true"
      />
      {mobileNavOpen && <div
        ref={drawer}
        id="mobile-navigation"
        className="mobile-sidebar open"
        role="dialog"
        aria-modal="true"
        aria-label="Altre sezioni"
      >
        <button className="mobile-menu-button drawer-close" aria-label="Chiudi navigazione" onClick={closeMobileNav}><X size={19} /></button>
        <nav aria-label="Navigazione mobile"><Sidebar onNavigate={closeMobileNav} /></nav>
      </div>}

      <nav className="bottom-tabs" aria-label="Navigazione rapida" inert={mobileNavOpen}>
        {mobileTabs.map(({ to, icon: Icon, label }) => <Link key={to} to={to} className={`bottom-tab${owner?.to === to ? ' active' : ''}`} aria-current={owner?.to === to ? 'page' : undefined}>
          <Icon size={21} aria-hidden="true" /><span>{label}</span>
        </Link>)}
        <button type="button" ref={menuButton} data-track="nav.more" className={`bottom-tab${moreActive ? ' active' : ''}`}
          aria-controls="mobile-navigation" aria-expanded={mobileNavOpen} onClick={() => setMobileNavOpen(true)}>
          <MoreHorizontal size={21} aria-hidden="true" /><span>Altro</span>
        </button>
      </nav>

      <main ref={main} id="main-content" tabIndex={-1} className="main-content" inert={mobileNavOpen}>
        <Suspense fallback={<LoadingSpinner />}><Routes>
          <Route path="/" element={<Navigate to="/dashboard" replace />} />
          <Route path="/design-system" element={<DesignSystem />} />
          <Route path="/dashboard"       element={<Dashboard />} />
          <Route path="/financial-helper" element={<FinancialHelper />} />
          <Route element={<SectionLayout title="Movimenti" description="Quello che entra, quello che esce. Tutto al suo posto." sections={activitySections} />}>
            <Route path="/transactions" element={<Transactions embedded />} />
            <Route path="/transactions/categories" element={<Categories embedded />} />
          </Route>
          <Route element={<SectionLayout title="Patrimonio" description="I tuoi conti, i tuoi investimenti e la strada fatta fin qui." sections={wealthSections} />}>
            <Route path="/wealth" element={<WealthOverview />} />
            <Route path="/wealth/accounts" element={<WealthAccounts />} />
            <Route path="/wealth/investments" element={<Investments />} />
          </Route>
          <Route element={<Projections />}>
            <Route path="/projections" element={<Predictions />} />
            <Route path="/projections/goals" element={<GoalCalculator />} />
          </Route>
          <Route element={<SectionLayout title="Impostazioni" description="Collega i conti e scegli come usare Fuoco." sections={settingsSections} />}>
            <Route path="/settings" element={<LegacyRedirect to="/settings/preferences" />} />
            <Route path="/settings/connections" element={<Connections embedded />} />
            <Route path="/settings/currencies" element={<Accounts mode="currencies" embedded />} />
            <Route path="/settings/preferences" element={<Preferences embedded />} />
            <Route path="/settings/usage" element={<Usage />} />
          </Route>
          <Route path="/import" element={<Import />} />
          <Route path="/budgets" element={<Budgets />} />
          <Route path="/movements" element={<Movements />} />
          {Object.entries(legacyDestinations).map(([from, to]) => <Route key={from} path={from} element={<LegacyRedirect to={to} />} />)}
          <Route path="*" element={<div className="card empty-state"><h1>Pagina non trovata</h1><p>Il link potrebbe essere vecchio o sbagliato.</p><NavLink className="btn btn-primary" to="/dashboard">Torna al tuo quadro</NavLink></div>} />
        </Routes></Suspense>
      </main>
    </div>
  )
}

export default function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <UsageTracker />
        <AppShell />
      </BrowserRouter>
    </ThemeProvider>
  )
}
