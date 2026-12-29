import { memo, type ReactNode, useEffect, useState } from 'react'
import type { ThemedToken } from 'shiki/core'
import type { FileInfo, Message } from '../shared/protocol'
import { bytes, time } from './format'
import { highlight, LANGUAGES } from './highlight'
import { ConfirmButton, CopyButton, Icon } from './ui'

type Props = {
  message: Message
  mine: boolean
  /** Same author as the line above, moments later: no need to repeat the name. */
  follows: boolean
  fileBase: string
  onDelete?: (id: number) => void
  onSettled?: () => void
}

export const MessageView = memo(function MessageView({
  message,
  mine,
  follows,
  fileBase,
  onDelete,
  onSettled,
}: Props) {
  if (message.kind === 'note') return <li className="note">{message.body}</li>
  return (
    <li className={`message ${mine ? 'mine' : ''} ${follows ? 'follows' : ''} is-${message.kind}`}>
      {!follows && (
        <p className="by">
          <b>{mine ? 'You' : message.name}</b> <time>{time(message.at)}</time>
        </p>
      )}
      <div className="body">
        {message.kind === 'text' && <p className="bubble">{linkify(message.body)}</p>}
        {message.kind === 'code' && (
          <CodeBlock code={message.body} lang={message.lang} onSettled={onSettled} />
        )}
        {message.kind === 'file' && <FileView file={message.file} base={fileBase} onSettled={onSettled} />}
        {onDelete && (
          <ConfirmButton className="delete" confirm="Delete?" onConfirm={() => onDelete(message.id)}>
            <Icon name="trash" />
            <span className="hidden">Delete message</span>
          </ConfirmButton>
        )}
      </div>
    </li>
  )
})

function linkify(text: string): ReactNode[] {
  return text.split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])/g).map((piece, i) =>
    i % 2 ? (
      <a key={i} href={piece} target="_blank" rel="noopener noreferrer nofollow">
        {piece}
      </a>
    ) : (
      piece
    ),
  )
}

function CodeBlock({ code, lang, onSettled }: { code: string; lang: string; onSettled?: () => void }) {
  const [lines, setLines] = useState<ThemedToken[][] | null>(null)
  useEffect(() => {
    let current = true
    highlight(code, lang)
      .then((tokens) => {
        if (current) setLines(tokens)
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [code, lang])
  useEffect(() => onSettled?.(), [lines])
  return (
    <figure className="code">
      <figcaption>
        <span>{LANGUAGES[lang]?.label ?? 'Plain text'}</span>
        <CopyButton text={code}>Copy</CopyButton>
      </figcaption>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard */}
      <pre tabIndex={0}>
        <code>
          {lines
            ? lines.map((line, i) => (
                <span key={i}>
                  {line.map((token) => (
                    <span key={token.offset} style={token.htmlStyle}>
                      {token.content}
                    </span>
                  ))}
                  {'\n'}
                </span>
              ))
            : code}
        </code>
      </pre>
    </figure>
  )
}

function FileView({ file, base, onSettled }: { file: FileInfo; base: string; onSettled?: () => void }) {
  const [broken, setBroken] = useState(false)
  const url = `${base}/${file.id}`
  const kind = broken
    ? ''
    : /^image\/(png|jpeg|gif|webp|avif)$/.test(file.type)
      ? 'image'
      : file.type.split('/')[0]
  return (
    <div className="file">
      {kind === 'image' && (
        <a href={url} target="_blank" rel="noopener">
          <img src={url} alt={file.name} onLoad={onSettled} onError={() => setBroken(true)} />
        </a>
      )}
      {/* biome-ignore-start lint/a11y/useMediaCaption: people's own clips come without captions */}
      {kind === 'video' && (
        <video
          src={url}
          controls
          preload="metadata"
          onLoadedMetadata={onSettled}
          onError={() => setBroken(true)}
        />
      )}
      {kind === 'audio' && <audio src={url} controls preload="metadata" onError={() => setBroken(true)} />}
      {/* biome-ignore-end lint/a11y/useMediaCaption: end */}
      <a className="download" href={`${url}?download`} download={file.name}>
        <Icon name="file" />
        <span className="name">{file.name}</span>
        <span className="size">{bytes(file.size)}</span>
        <Icon name="down" />
        <span className="hidden">Download</span>
      </a>
    </div>
  )
}
