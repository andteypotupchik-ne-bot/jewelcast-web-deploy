import { useState } from 'react'

const COOKIE_NOTICE_KEY = 'jewelcast_cookie_notice_v1'

function hasAcceptedCookieNotice() {
  try {
    return localStorage.getItem(COOKIE_NOTICE_KEY) === '1'
  } catch {
    return false
  }
}

// Немодальная плашка о необходимых cookie и локальном хранилище. Показывается
// один раз на браузер; без них недоступны вход, ссылки и просмотр моделей.
export default function CookieConsent() {
  const [visible, setVisible] = useState(() => !hasAcceptedCookieNotice())

  if (!visible) return null

  const accept = () => {
    setVisible(false)
    try {
      localStorage.setItem(COOKIE_NOTICE_KEY, '1')
    } catch {
      // localStorage недоступен — плашка просто появится при следующем визите.
    }
  }

  return (
    <aside className="cookie-consent" role="region" aria-label="Уведомление о файлах cookie">
      <div className="cookie-consent__panel">
        <div className="cookie-consent__text">
          <div className="cookie-consent__title">Файлы cookie</div>
          <p>
            JewelCast использует файлы cookie и локальное хранилище браузера. Они необходимы для входа в кабинет,
            защиты сессии, работы ссылок и просмотра моделей — без них сайт не сможет работать.
          </p>
          <a href="#/privacy" className="cookie-consent__link">
            Политика конфиденциальности
          </a>
        </div>
        <button type="button" onClick={accept} className="cookie-consent__button">
          Понятно
        </button>
      </div>
    </aside>
  )
}
