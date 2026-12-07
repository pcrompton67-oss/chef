import type { CancelMessage } from '@/lib/email-templates'

/**
 * Shapes shared by "Cancel this evening" in the console (browser) and
 * lib/event-cancel.ts (server), issue #46. No database code here.
 */

/** Someone with an order on the evening (one row per order). */
export type CancelPerson = {
  id: string
  name: string
  email: string // '' when they gave none: Eleanor phones them
  mobile: string
  language: 'en' | 'fr'
  diners: number
  status: string
  depositPaid: boolean
  /** Money still to give back (after cancelling), in cents. */
  refundCents: number
  /** The latest cancellation email to them: sent, failed, skipped, or null if none yet. */
  emailStatus: 'sent' | 'failed' | 'skipped' | null
}

export type CancelView =
  | { cancelled: false; canCancel: boolean; people: CancelPerson[] }
  | {
      cancelled: true
      canCancel: false
      cancelledAt: string | null
      message: CancelMessage | null
      people: CancelPerson[]
    }
