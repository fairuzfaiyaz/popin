import { useState } from 'react'
import { LIMITS, REPORT_REASONS, type ReportReason } from '../shared/protocol'
import { api } from './api'

const REASONS = Object.entries(REPORT_REASONS) as [ReportReason, string][]

export function ReportForm({ roomId }: { roomId: string }) {
  const [step, setStep] = useState<'closed' | 'open' | 'sending' | 'sent'>('closed')
  const [reason, setReason] = useState<ReportReason | ''>('')
  const [note, setNote] = useState('')
  const [problem, setProblem] = useState('')

  if (step === 'sent') {
    return (
      <p className="fine" role="status">
        Reported. An admin can now look at this room. You can leave whenever you like.
      </p>
    )
  }
  if (step === 'closed') {
    return (
      <button type="button" className="plain" onClick={() => setStep('open')}>
        Report this room
      </button>
    )
  }
  return (
    <form
      className="report"
      onSubmit={async (e) => {
        e.preventDefault()
        setStep('sending')
        try {
          await api(`/rooms/${roomId}/report`, { method: 'POST', body: { reason, note } })
          setStep('sent')
        } catch (error) {
          setProblem((error as Error).message)
          setStep('open')
        }
      }}
    >
      <fieldset>
        <legend>What is wrong here?</legend>
        {REASONS.map(([value, label]) => (
          <label key={value}>
            <input
              type="radio"
              name="reason"
              value={value}
              required
              checked={reason === value}
              onChange={() => setReason(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <textarea
        id="report-note"
        rows={2}
        maxLength={LIMITS.noteChars}
        placeholder="Anything we should know? (optional)"
        aria-label="Anything we should know? Optional"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <p className="fine" role="status">
        {problem ||
          'Nobody here is told. Admins may keep the room for up to 24 hours after it closes, so they can look.'}
      </p>
      <div className="exits">
        <button type="button" onClick={() => setStep('closed')}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!reason || step === 'sending'}>
          Send report
        </button>
      </div>
    </form>
  )
}
