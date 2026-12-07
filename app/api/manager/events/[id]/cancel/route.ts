import { NextResponse, type NextRequest } from 'next/server'
import { checkRequestPin } from '@/lib/pins'
import { cancelEvening, cancelView, resendCancellation, testCancellation } from '@/lib/event-cancel'
import { frenchSuggestionsReady } from '@/lib/email-french'

// Emails go out one after another with a short pause: allow time for a full evening.
export const maxDuration = 300

type Ctx = { params: Promise<{ id: string }> }
const denied = () => NextResponse.json({ error: 'PIN required' }, { status: 401 })

/** Console → Events → "Cancel this evening" (issue #46): who would be told, or what happened. */
export async function GET(req: NextRequest, { params }: Ctx) {
  if (!checkRequestPin(req, 'manager')) return denied()
  const view = await cancelView((await params).id)
  return view ? NextResponse.json({ ...view, frenchReady: frenchSuggestionsReady() }) : NextResponse.json({ error: 'Not found' }, { status: 404 })
}

/**
 * action 'test': send Eleanor the message as a customer would get it.
 * action 'cancel': cancel the evening and its orders, and email everyone.
 * action 'resend': send again to anyone the email hasn't reached.
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  if (!checkRequestPin(req, 'manager')) return denied()
  const id = (await params).id
  const body = (await req.json().catch(() => ({}))) as { action?: string; message?: unknown; locale?: unknown }

  if (body.action === 'test') {
    const status = await testCancellation(id, body.message, body.locale)
    if (status === 'invalid') return NextResponse.json({ error: 'Please write your message first.' }, { status: 400 })
    return NextResponse.json({ status })
  }
  const result =
    body.action === 'cancel'
      ? await cancelEvening(id, body.message)
      : body.action === 'resend'
        ? await resendCancellation(id)
        : ({ ok: false, error: 'Unknown action.' } as const)
  return result.ok
    ? NextResponse.json(result.view)
    : NextResponse.json({ error: result.error }, { status: 400 })
}
