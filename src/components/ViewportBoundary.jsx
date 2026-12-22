import { Component, Fragment } from 'react'

// Отдельный error boundary для 3D-области: если WebGL/Canvas падает,
// шапка, панели и остальная страница продолжают работать.
export default class ViewportBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null, attempt: 0 }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('JewelCast viewport boundary:', error, info)
  }

  handleRetry = () => {
    this.props.onRetry?.()
    this.setState((state) => ({ error: null, attempt: state.attempt + 1 }))
  }

  render() {
    if (this.state.error) {
      return (
        <div role="alert" className="absolute inset-0 z-20 flex items-center justify-center bg-bg px-4">
          <div className="max-w-sm text-center">
            <div className="text-sm font-semibold text-white">3D-просмотр недоступен в этом браузере</div>
            <p className="mt-2 text-xs text-muted leading-relaxed">
              Не удалось запустить WebGL. Обновите браузер или включите аппаратное ускорение.
            </p>
            <button
              type="button"
              onClick={this.handleRetry}
              className="mt-4 min-h-11 h-11 px-4 rounded-xl bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
            >
              Повторить
            </button>
          </div>
        </div>
      )
    }
    return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>
  }
}
