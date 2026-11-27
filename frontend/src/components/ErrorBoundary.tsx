import { Component, type ReactNode } from 'react'
import { trackError } from '../usage/tracker'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error) {
    trackError('boundary', error)
  }

  render() {
    if (this.state.error) {
      return (
        <div className="error-screen" role="alert">
          <h1 className="section-title">Qualcosa è andato storto</h1>
          <p>{this.state.error.message}</p>
          <button className="btn btn-primary" onClick={() => window.location.reload()}>Ricarica la pagina</button>
        </div>
      )
    }
    return this.props.children
  }
}
