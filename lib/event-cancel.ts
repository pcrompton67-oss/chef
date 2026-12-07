import { query, transaction } from '@/lib/db'
import { CANCEL_SET } from '@/lib/manager-orders'
import { emailCancellation, sendCancellationTest } from '@/lib/emails'
import type { CancelMessage } from '@/lib/email-templates'
import type { CancelPerson, CancelView } from '@/lib/cancel-editing'

/**
 * "Cancel this evening" (issue #46), behind the manager PIN.
 *
 * Cancelling marks the evening 'cancelled' (its page says so and takes no
 * orders), cancels every order still holding places (anything paid becomes
 * "refund to send", as when one order is cancelled), then emails Eleanor's
 * message to each of those customers who gave an email. What was sent, and
 * to whom, is kept in `settings` (key `cancelled_evening_<id>`) so the console
 * can show it afterwards and send again to anyone the email didn't reach.
 */

const LIVE = ['open', 'sold_out', 'closed']

// Orders that hold places (same rule as everywhere else): an abandoned card
// payment whose hold has run out is left alone and isn't emailed.
const TAKES_PLACES = `(o.status = 'confirmed'
  OR (o.status IN ('held', 'awaiting_transfer')
      AND (o.hold_expires_at IS NULL OR o.hold_expires_at > now())))`

type CancelRecord = { cancelledAt: string; message: CancelMessage; orderIds: string[] }
const key = (eventId: string) => `cancelled_evening_${eventId}`

const MAX = 2000 // the same limit as "Suggest French"
function cleanMessage(raw: unknown): CancelMessage {
  const m = (raw ?? {}) as Partial<CancelMessage>
  const t = (v: unknown) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, MAX) : '')
  return { en: t(m.en), fr: t(m.fr) }
}

const PERSON = `o.id::text, o.name, COALESCE(o.email, '') AS email, COALESCE(o.mobile, '') AS mobile,
  o.language, o.diners, o.status,
  o.deposit_paid_at IS NOT NULL AND o.deposit_cents > 0 AS "depositPaid",
  CASE WHEN o.refund_status = 'requested' THEN o.refund_cents ELSE 0 END AS "refundCents",
  (SELECT l.status FROM email_log l WHERE l.order_id = o.id AND l.kind = 'cancelled'
    ORDER BY l.sent_at DESC, l.id DESC LIMIT 1) AS "emailStatus"`

/** What the console shows: who would be told (live evening), or what happened (cancelled). */
export async function cancelView(eventId: string): Promise<CancelView | null> {
  if (!/^\d+$/.test(eventId)) return null
  const [ev] = await query<{ status: string; title: string; titleFr: string | null; date: string; isTest: boolean }>(
    `SELECT status, title, title_fr AS "titleFr", event_date::text AS date, is_test AS "isTest"
       FROM events WHERE id = $1 AND kind = 'dine_at_home'`,
    [eventId],
  )
  if (!ev) return null

  if (ev.status !== 'cancelled') {
    const people = await query<CancelPerson>(
      `SELECT ${PERSON} FROM orders o WHERE o.event_id = $1 AND ${TAKES_PLACES} ORDER BY o.name, o.id`,
      [eventId],
    )
    return { cancelled: false, canCancel: LIVE.includes(ev.status), people }
  }

  const [row] = await query<{ value: CancelRecord }>(`SELECT value FROM settings WHERE key = $1`, [key(eventId)])
  const ids = row?.value?.orderIds ?? []
  const people = ids.length
    ? await query<CancelPerson>(
        `SELECT ${PERSON} FROM orders o WHERE o.id = ANY($1::bigint[]) ORDER BY o.name, o.id`,
        [ids],
      )
    : []
  return {
    cancelled: true,
    canCancel: false,
    cancelledAt: row?.value?.cancelledAt ?? null,
    message: row?.value?.message ?? null,
    people,
  }
}

export type CancelResult = { ok: true; view: CancelView } | { ok: false; error: string }

/** Cancels the evening and its orders, then emails everyone who booked. */
export async function cancelEvening(eventId: string, rawMessage: unknown): Promise<CancelResult> {
  if (!/^\d+$/.test(eventId)) return { ok: false, error: 'This evening no longer exists.' }
  const message = cleanMessage(rawMessage)
  if (!message.en) return { ok: false, error: 'Please write your message to customers (in English at least).' }

  // All or nothing: the evening and its orders are cancelled together. Locking
  // the evening's row first means no website order can slip in at the same time.
  const [evRows, orderRows] = await transaction([
    {
      text: `UPDATE events SET status = 'cancelled', updated_at = now()
              WHERE id = $1 AND kind = 'dine_at_home' AND status = ANY($2::text[]) RETURNING id`,
      params: [eventId, LIVE],
    },
    {
      text: `UPDATE orders o SET ${CANCEL_SET}
              WHERE o.event_id = $1 AND ${TAKES_PLACES}
                AND EXISTS (SELECT 1 FROM events e WHERE e.id = $1 AND e.status = 'cancelled')
              RETURNING o.id::text`,
      params: [eventId],
    },
  ])
  if (!evRows.length)
    return { ok: false, error: 'Only an evening that is open, sold out or closed to orders can be cancelled. Please refresh the page.' }

  const orderIds = (orderRows as { id: string }[]).map((r) => r.id)
  const record: CancelRecord = { cancelledAt: new Date().toISOString(), message, orderIds }
  await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key(eventId), JSON.stringify(record)],
  ).catch((err) => console.error('Saving the cancellation record failed', err))

  await sendAll(orderIds, message, 0)
  return { ok: true, view: (await cancelView(eventId))! }
}

/** Sends the message again to everyone it hasn't reached yet (failed, or not sent at all). */
export async function resendCancellation(eventId: string): Promise<CancelResult> {
  const view = await cancelView(eventId)
  if (!view?.cancelled || !view.message) return { ok: false, error: 'There is nothing to send again.' }
  const todo = view.people.filter((p) => p.email && p.emailStatus !== 'sent').map((p) => p.id)
  if (!todo.length) return { ok: false, error: 'Everyone with an email has already been sent the message.' }
  await sendAll(todo, view.message, Date.now())
  return { ok: true, view: (await cancelView(eventId))! }
}

/** "Send me a test": the message as one of this evening's customers would get it, in the chosen language. */
export async function testCancellation(
  eventId: string,
  rawMessage: unknown,
  locale: unknown,
): Promise<'sent' | 'failed' | 'skipped' | 'invalid'> {
  if (!/^\d+$/.test(eventId) || (locale !== 'en' && locale !== 'fr')) return 'invalid'
  const message = cleanMessage(rawMessage)
  if (!message.en) return 'invalid'
  const [o] = await query<{ id: string }>(
    `SELECT o.id::text FROM orders o WHERE o.event_id = $1 AND ${TAKES_PLACES}
      ORDER BY (o.deposit_paid_at IS NOT NULL) DESC, o.id LIMIT 1`,
    [eventId],
  )
  return sendCancellationTest(eventId, o?.id ?? null, locale, message)
}

// Resend takes a few emails a second; a short pause between them keeps well inside that.
const PAUSE_MS = 600

async function sendAll(orderIds: string[], message: CancelMessage, attempt: number) {
  for (const [i, id] of orderIds.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, PAUSE_MS))
    await emailCancellation(id, message, attempt)
  }
}
