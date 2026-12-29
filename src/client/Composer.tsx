import { type ClipboardEvent, type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react'
import { type ClientEvent, LIMITS } from '../shared/protocol'
import { LANGUAGES, languageFor } from './highlight'
import { Icon } from './ui'

const FENCE = /^```([\w+#-]*)\n([\s\S]*?)\n?```\s*$/
const touch = matchMedia('(pointer: coarse)')

type Props = {
  online: boolean
  send: (event: ClientEvent) => boolean
  addFiles: (files: Iterable<File>) => void
}

export function Composer({ online, send, addFiles }: Props) {
  const [draft, setDraft] = useState('')
  const [code, setCode] = useState(false)
  const [lang, setLang] = useState('text')
  const box = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const typedAt = useRef(0)

  useLayoutEffect(() => {
    const el = box.current!
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [draft, code])

  function submit() {
    if (!draft.trim() || !online) return
    if (draft.length > LIMITS.textChars) {
      addFiles([new File([draft], 'pasted.txt', { type: 'text/plain' })])
    } else {
      const fence = draft.trim().match(FENCE)
      const event: ClientEvent = fence?.[2]?.trim()
        ? { t: 'code', body: fence[2], lang: languageFor(fence[1] ?? '') }
        : code
          ? { t: 'code', body: draft.replace(/\s+$/, ''), lang }
          : { t: 'text', body: draft.trim() }
      if (!send(event)) return
    }
    setDraft('')
    setCode(false)
    box.current?.focus()
  }

  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    const wantsNewLine =
      e.shiftKey || ((touch.matches || code || draft.startsWith('```')) && !e.ctrlKey && !e.metaKey)
    if (wantsNewLine) return
    e.preventDefault()
    submit()
  }

  function onPaste(e: ClipboardEvent) {
    if (!e.clipboardData.files.length) return
    e.preventDefault()
    addFiles(e.clipboardData.files)
  }

  return (
    <form
      className={code ? 'composer coding' : 'composer'}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      {code && (
        <div className="codebar">
          <label>
            Language{' '}
            <select id="language" value={lang} onChange={(e) => setLang(e.target.value)}>
              {Object.entries(LANGUAGES).map(([id, { label }]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <span className="keys">Ctrl or ⌘ + Enter to send</span>
        </div>
      )}
      <div className="row">
        <button type="button" onClick={() => picker.current?.click()} title="Attach files">
          <Icon name="attach" />
          <span className="hidden">Attach files</span>
        </button>
        <input
          ref={picker}
          id="files"
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        <button
          type="button"
          aria-pressed={code}
          title="Write code"
          onClick={() => {
            setCode(!code)
            box.current?.focus()
          }}
        >
          <Icon name="code" />
          <span className="hidden">Write code</span>
        </button>
        <textarea
          ref={box}
          id="draft"
          rows={1}
          value={draft}
          placeholder={code ? 'Paste or write code' : 'Message'}
          aria-label="Message"
          spellCheck={!code}
          onPaste={onPaste}
          onKeyDown={onKey}
          onChange={(e) => {
            setDraft(e.target.value)
            if (Date.now() - typedAt.current > 2500 && e.target.value) {
              typedAt.current = Date.now()
              send({ t: 'typing' })
            }
          }}
        />
        <button type="submit" className="send" disabled={!online || !draft.trim()}>
          <Icon name="send" />
          <span className="hidden">Send</span>
        </button>
      </div>
    </form>
  )
}
