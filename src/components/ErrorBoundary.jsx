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
          <div className="max-w-md text-center">
            <div className="text-[11px] uppercase tracking-[0.2em] text-muted">JewelCast</div>
            <h1 className="text-xl font-bold text-white mt-3">Не удалось открыть модель</h1>
            <p className="text-sm text-muted mt-3 leading-relaxed">
              Файл не загрузился или соединение прервалось. Обновите страницу — если ошибка
              повторится, попросите у дизайнера новую ссылку.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-6 h-10 px-4 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
            >
              Обновить страницу
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
