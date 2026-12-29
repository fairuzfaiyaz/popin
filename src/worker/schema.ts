import { z } from 'zod'
import {
  type ClientEvent,
  type JoinRequest,
  LIMITS,
  type PushTarget,
  type ReportRequest,
} from '../shared/protocol'
import { isPushService } from './push'

/** Nothing a browser sends is trusted until it has passed one of these. */

const body = z
  .string()
  .max(LIMITS.textChars)
  .refine((s) => s.trim().length > 0)
const cleanName = z.string().transform((s) =>
  s
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, LIMITS.nameChars),
)

export const clientEvent: z.ZodType<ClientEvent> = z.discriminatedUnion('t', [
  z.object({ t: z.literal('text'), body }),
  z.object({ t: z.literal('code'), body, lang: z.string().regex(/^[a-z0-9+#-]{1,20}$/) }),
  z.object({ t: z.literal('typing') }),
  z.object({ t: z.literal('rename'), name: cleanName }),
  z.object({ t: z.literal('delete'), id: z.number().int() }),
  z.object({ t: z.literal('lock'), locked: z.boolean() }),
  z.object({ t: z.literal('kick'), id: z.number().int() }),
  z.object({ t: z.literal('end') }),
  z.object({ t: z.literal('away'), away: z.boolean() }),
])

export const joinRequest: z.ZodType<JoinRequest> = z.union([
  z.object({ pin: z.string().regex(/^\d{4}$/) }),
  z.object({ key: z.string().regex(/^[\w-]{22}$/) }),
])

export const reportRequest: z.ZodType<ReportRequest> = z.object({
  reason: z.enum(['illegal', 'abuse', 'spam', 'other']),
  note: z.string().max(LIMITS.noteChars),
})

export const pushTarget: z.ZodType<PushTarget> = z.object({
  endpoint: z.string().max(1000).refine(isPushService),
  // An uncompressed P-256 point and a 16-byte secret.
  p256dh: z.string().regex(/^B[\w-]{86}$/),
  auth: z.string().regex(/^[\w-]{22}$/),
})

export const newFile = z.object({
  name: z
    .string()
    .transform((s) =>
      s
        .replace(/[\p{C}/\\]+/gu, '_')
        .trim()
        .slice(0, 200),
    )
    .pipe(z.string().min(1)),
  type: z.string().max(100),
  size: z.number().int().min(1).max(LIMITS.fileBytes),
})
