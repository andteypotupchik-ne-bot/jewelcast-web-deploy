import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react'

// Доступное выпадающее меню (WAI-ARIA menu button): клик по триггеру,
// стрелки/Home/End/typeahead, Escape возвращает фокус на триггер,
// клик вне меню и выбор пункта закрывают его.
// trigger — ReactNode внутри кнопки по умолчанию или render-prop ({ open, ...triggerProps }).
// items — [{ id, label, icon, hint, onSelect, danger, disabled, separatorBefore }].

const ITEM_BASE =
  'flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm transition-colors focus:outline-none focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40'

export function MenuItem({ danger = false, className = '', children, ...props }) {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={`${ITEM_BASE} ${
        danger
          ? 'text-danger hover:bg-danger/10 focus:bg-danger/10'
          : 'text-silver hover:bg-panelLight hover:text-white focus:bg-panelLight focus:text-white'
      } ${className}`.trim()}
      {...props}
    >
      {children}
    </button>
  )
}

const ALIGN_CLASS = {
  left: 'left-0',
  right: 'right-0',
}

export function Menu({
  label = 'Меню',
  ariaLabel,
  trigger,
  triggerClassName = '',
  items = [],
  align = 'right',
  menuClassName = '',
  disabled = false,
  className = '',
  children,
  footer,
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const focusOnOpenRef = useRef('first')
  const autoId = useId()
  const menuId = `menu-${autoId.replace(/[^a-zA-Z0-9_-]/g, '')}`

  const getItems = useCallback(() => {
    const menu = menuRef.current
    if (!menu) return []
    return Array.from(menu.querySelectorAll('[role="menuitem"]')).filter(
      (element) => !element.disabled && element.getAttribute('aria-disabled') !== 'true',
    )
  }, [])

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false)
    if (restoreFocus && triggerRef.current && typeof triggerRef.current.focus === 'function') {
      try {
        triggerRef.current.focus({ preventScroll: true })
      } catch {
        triggerRef.current.focus()
      }
    }
  }, [])

  const openMenu = useCallback((focus = 'first') => {
    if (disabled) return
    focusOnOpenRef.current = focus
    setOpen(true)
  }, [disabled])

  // При открытии переводим фокус на первый/последний пункт.
  useEffect(() => {
    if (!open) return
    const menu = menuRef.current
    if (!menu) return
    const list = getItems()
    const target = focusOnOpenRef.current === 'last' ? list[list.length - 1] : list[0]
    if (target) target.focus({ preventScroll: true })
    else menu.focus({ preventScroll: true })
  }, [open, getItems])

  // Клик вне меню закрывает его; при ресайзе меню тоже прячем.
  useEffect(() => {
    if (!open) return undefined
    const handlePointerDown = (event) => {
      if (rootRef.current && event.target instanceof Node && !rootRef.current.contains(event.target)) {
        setOpen(false)
      }
    }
    const handleResize = () => setOpen(false)
    document.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('resize', handleResize)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('resize', handleResize)
    }
  }, [open])

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  const handleTriggerKeyDown = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (open) {
        const list = getItems()
        const target = event.key === 'ArrowUp' ? list[list.length - 1] : list[0]
        if (target) target.focus({ preventScroll: true })
      } else {
        openMenu(event.key === 'ArrowUp' ? 'last' : 'first')
      }
    }
  }

  const handleMenuKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeMenu(true)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      closeMenu(true)
      return
    }
    const list = getItems()
    if (list.length === 0) return
    const currentIndex = list.indexOf(document.activeElement)
    let nextIndex = currentIndex
    if (event.key === 'ArrowDown') {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % list.length
    } else if (event.key === 'ArrowUp') {
      nextIndex = currentIndex <= 0 ? list.length - 1 : currentIndex - 1
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = list.length - 1
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && /\S/.test(event.key)) {
      const char = event.key.toLowerCase()
      const ordered = currentIndex >= 0 ? [...list.slice(currentIndex + 1), ...list.slice(0, currentIndex + 1)] : list
      const match = ordered.find((element) => (element.textContent || '').trim().toLowerCase().startsWith(char))
      if (match) {
        event.preventDefault()
        match.focus()
      }
      return
    } else {
      return
    }
    event.preventDefault()
    list[nextIndex]?.focus()
  }

  const handleMenuClick = (event) => {
    const target = event.target instanceof Element ? event.target.closest('[role="menuitem"]') : null
    if (!target || target.disabled || target.getAttribute('aria-disabled') === 'true') return
    closeMenu(true)
  }

  const triggerProps = {
    ref: triggerRef,
    type: 'button',
    'aria-haspopup': 'menu',
    'aria-expanded': open,
    'aria-controls': open ? menuId : undefined,
    disabled: Boolean(disabled),
    onClick: () => {
      if (open) closeMenu(false)
      else openMenu('first')
    },
    onKeyDown: handleTriggerKeyDown,
  }

  const renderedTrigger =
    typeof trigger === 'function' ? (
      trigger({ open, ...triggerProps, close: () => closeMenu(true) })
    ) : (
      <button
        {...triggerProps}
        aria-label={ariaLabel || (typeof trigger === 'string' && trigger.trim() ? undefined : label)}
        className={
          triggerClassName ||
          'inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl border border-border px-3 text-sm text-silver transition hover:border-silver/50'
        }
      >
        {trigger ?? (
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="12" r="1.8" />
            <circle cx="12" cy="12" r="1.8" />
            <circle cx="19" cy="12" r="1.8" />
          </svg>
        )}
      </button>
    )

  return (
    <div ref={rootRef} className={`relative inline-flex ${className}`.trim()}>
      {renderedTrigger}
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          onKeyDown={handleMenuKeyDown}
          onClick={handleMenuClick}
          className={`absolute top-full z-50 mt-1.5 max-h-[min(70vh,24rem)] min-w-[11rem] max-w-[min(20rem,calc(100vw-1.5rem))] overflow-y-auto rounded-xl border border-border bg-panel p-1.5 shadow-2xl focus:outline-none ${
            ALIGN_CLASS[align] || ALIGN_CLASS.right
          } ${menuClassName}`.trim()}
        >
          {items.map((item, index) => {
            if (!item || item.separator) {
              return (
                <div
                  key={item?.id || `separator-${index}`}
                  role="separator"
                  className="my-1 h-px bg-border"
                />
              )
            }
            const content =
              item.content !== undefined ? (
                item.content
              ) : (
                <>
                  {item.icon ? (
                    <span className="shrink-0 opacity-80" aria-hidden="true">
                      {item.icon}
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.hint ? <span className="shrink-0 text-[11px] text-muted">{item.hint}</span> : null}
                </>
              )
            return (
              <Fragment key={item.id || item.label || index}>
                {item.separatorBefore ? <div role="separator" className="my-1 h-px bg-border" /> : null}
                <MenuItem
                  danger={Boolean(item.danger)}
                  disabled={Boolean(item.disabled)}
                  aria-disabled={item.disabled ? 'true' : undefined}
                  onClick={(event) => {
                    if (item.disabled) {
                      event.preventDefault()
                      event.stopPropagation()
                      return
                    }
                    item.onSelect?.(event)
                    // Пункт может отменить закрытие через event.preventDefault().
                    if (event.defaultPrevented) event.stopPropagation()
                  }}
                >
                  {content}
                </MenuItem>
              </Fragment>
            )
          })}
          {typeof children === 'function' ? children({ close: () => closeMenu(true) }) : children}
          {footer ? <div className="mt-1.5 border-t border-border pt-1.5">{footer}</div> : null}
        </div>
      ) : null}
    </div>
  )
}

export default Menu
