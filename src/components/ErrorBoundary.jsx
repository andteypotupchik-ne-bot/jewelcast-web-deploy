import { Component } from 'react'

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('JewelCast error boundary:', error, info)
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-bg text-text flex items-center justify-center px-6">
          <div className="max-w-md text-center" role="alert">
            <div className="text-[11px] uppercase tracking-[0.2em] text-muted">JewelCast</div>
            <h1 className="text-xl font-bold text-white mt-3">Что-то пошло не так</h1>
            <p className="text-sm text-muted mt-3 leading-relaxed">
              Произошла непредвиденная ошибка. Обновите страницу — если она повторится, попробуйте зайти позже.
            </p>
            <div className="mt-6 flex flex-col xs:flex-row justify-center gap-2.5">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="min-h-11 px-4 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
              >
                Обновить страницу
              </button>
              <button
                type="button"
                onClick={() => window.location.assign(`${import.meta.env.BASE_URL || '/'}#/`)}
                className="min-h-11 px-4 rounded-lg border border-border text-silver text-sm font-semibold hover:border-silver/50 transition"
              >
                На главную
              </button>
            </div>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
