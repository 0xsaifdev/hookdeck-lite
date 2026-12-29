import { useState, type ReactNode } from 'react'
import { Copy, Check, Webhook } from 'lucide-react'

export function Brand() {
  return (
    <strong className="brand">
      <Webhook size={29} /> Hookdeck <small>Lite</small>
    </strong>
  )
}
export function Loading({ error }: { error?: string }) {
  return error ? <Alert error={error} /> : <div role="status" aria-label="Loading" className="loading" />
}
export function Alert({ error, notice }: { error?: string; notice?: string }) {
  return error ? <p role="alert">{error}</p> : notice ? <p role="status">{notice}</p> : null
}
export function Badge({ value }: { value: string }) {
  return <span className={'badge ' + value}>{value.replaceAll('_', ' ')}</span>
}
export function CopyText({ text }: { text: string }) {
  const [state, set] = useState('')
  return (
    <div className="row">
      <code>{text}</code>
      <button
        type="button"
        aria-label="Copy"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            set('Copied')
          } catch {
            set('Select and copy manually')
          }
        }}
      >
        {state === 'Copied' ? <Check /> : <Copy />}
        {state}
      </button>
    </div>
  )
}
export function Secret({ value, close }: { value: string; close: () => void }) {
  return value ? (
    <section className="secret">
      <h3>Save this secret now</h3>
      <p>It will only be displayed once.</p>
      <CopyText text={value} />
      <button onClick={close}>Dismiss</button>
    </section>
  ) : null
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>
}
export function Name({ value = '' }: { value?: string }) {
  return (
    <label>
      Name
      <input name="name" defaultValue={value} required maxLength={100} pattern=".*\S.*" />
    </label>
  )
}
export const date = (iso: string) => new Date(iso).toLocaleString()
