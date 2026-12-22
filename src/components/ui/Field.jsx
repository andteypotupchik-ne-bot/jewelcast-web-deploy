import { forwardRef, useId, useState } from 'react'

// Доступные поля формы в едином стиле JewelCast: Field (label + подсказка +
// ошибка + aria-связи), TextInput, TextArea, Select и PasswordField
// (показать/скрыть пароль, предупреждение о Caps Lock).

const controlBase =
  'w-full rounded-xl border bg-panelLight px-3 text-base desktop:text-sm text-text placeholder:text-muted/70 transition focus:outline-none focus-visible:outline-none focus:border-silver/60 focus:ring-2 focus:ring-silver/20 disabled:opacity-50 disabled:cursor-not-allowed'
const borderNormal = 'border-border hover:border-silver/25'
const borderError = 'border-danger/70 focus:border-danger focus:ring-danger/20'

export function fieldControlClass({ invalid = false, className = '' } = {}) {
  return `${controlBase} ${invalid ? borderError : borderNormal} ${className}`.trim()
}

export function Field({
  id,
  label,
  hint,
  error,
  required = false,
  optionalText,
  className = '',
  children,
}) {
  const autoId = useId()
  const fieldId = id || `field-${autoId.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const errorId = error ? `${fieldId}-error` : undefined
  const hintId = hint ? `${fieldId}-hint` : undefined
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined
  const control =
    typeof children === 'function'
      ? children({ id: fieldId, describedBy, invalid: Boolean(error), required: Boolean(required) })
      : children

  return (
    <div className={`space-y-1.5 ${className}`.trim()}>
      {label ? (
        <label htmlFor={fieldId} className="flex items-baseline justify-between gap-2 text-xs font-medium text-silver">
          <span>
            {label}
            {required ? (
              <span className="ml-0.5 text-danger" aria-hidden="true">
                *
              </span>
            ) : null}
          </span>
          {optionalText ? <span className="text-[11px] font-normal text-muted">{optionalText}</span> : null}
        </label>
      ) : null}
      {control}
      {error ? (
        <p id={errorId} role="alert" className="text-xs leading-snug text-danger">
          {error}
        </p>
      ) : null}
      {hint ? (
        <p id={hintId} className="text-xs leading-snug text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  )
}

export const TextInput = forwardRef(function TextInput(
  { invalid = false, className = '', type = 'text', ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      type={type}
      aria-invalid={invalid || undefined}
      className={fieldControlClass({ invalid, className: `h-11 ${className}` })}
      {...props}
    />
  )
})

export const TextArea = forwardRef(function TextArea(
  { invalid = false, className = '', rows = 3, ...props },
  ref,
) {
  return (
    <textarea
      ref={ref}
      rows={rows}
      aria-invalid={invalid || undefined}
      className={fieldControlClass({
        invalid,
        className: `min-h-[88px] resize-y py-2.5 leading-relaxed ${className}`,
      })}
      {...props}
    />
  )
})

export const Select = forwardRef(function Select(
  { invalid = false, className = '', children, ...props },
  ref,
) {
  return (
    <select
      ref={ref}
      aria-invalid={invalid || undefined}
      className={fieldControlClass({ invalid, className: `h-11 cursor-pointer pr-8 ${className}` })}
      {...props}
    >
      {children}
    </select>
  )
})

function EyeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

function EyeOffIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 3l18 18" />
      <path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3 3.7" />
      <path d="M6.4 7.6A16.6 16.6 0 0 0 2.5 12S6 18 12 18a9.6 9.6 0 0 0 4.4-1" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </svg>
  )
}

export const PasswordField = forwardRef(function PasswordField(
  {
    id,
    label,
    hint,
    error,
    required = false,
    className = '',
    inputClassName = '',
    autoComplete = 'current-password',
    capsLockHint = true,
    ...rest
  },
  ref,
) {
  const [visible, setVisible] = useState(false)
  const [capsLockOn, setCapsLockOn] = useState(false)
  const { onKeyDown, onKeyUp, onBlur, ...inputProps } = rest

  const syncCapsLock = (event) => {
    if (typeof event.getModifierState === 'function') {
      setCapsLockOn(event.getModifierState('CapsLock'))
    }
  }

  return (
    <Field id={id} label={label} hint={hint} error={error} required={required} className={className}>
      {({ id: fieldId, describedBy, invalid, required: isRequired }) => (
        <>
          <div className="relative">
            <input
              ref={ref}
              id={fieldId}
              type={visible ? 'text' : 'password'}
              autoComplete={autoComplete}
              {...inputProps}
              required={isRequired || undefined}
              aria-invalid={invalid || undefined}
              aria-describedby={describedBy}
              onKeyDown={(event) => {
                syncCapsLock(event)
                onKeyDown?.(event)
              }}
              onKeyUp={(event) => {
                syncCapsLock(event)
                onKeyUp?.(event)
              }}
              onBlur={(event) => {
                setCapsLockOn(false)
                onBlur?.(event)
              }}
              className={fieldControlClass({ invalid, className: `h-11 pr-12 ${inputClassName}` })}
            />
            <button
              type="button"
              onClick={() => setVisible((value) => !value)}
              aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
              aria-pressed={visible}
              className="absolute right-0 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted transition-colors hover:text-silver"
            >
              {visible ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          </div>
          {capsLockHint && capsLockOn ? (
            <p role="status" className="text-xs leading-snug text-amber-300">
              Caps Lock включён
            </p>
          ) : null}
        </>
      )}
    </Field>
  )
})

export default Field
