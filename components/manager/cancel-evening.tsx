'use client'

import { useMemo, useState } from 'react'
import useSWR from 'swr'
import { fetcher, send } from '@/app/manager/manager-console'
import { buttonStyles } from '@/components/site/button-styles'
import { content } from '@/lib/content'
import { renderCancellation, sampleOrder, type CancelMessage } from '@/lib/email-templates'
import { formatMoney } from '@/lib/i18n'
import type { CancelPerson, CancelView } from '@/lib/cancel-editing'
import { cn } from '@/lib/utils'

/*
 * Console → Events → an evening → "Cancel this evening" (issue #46).
 * Eleanor writes a message (English and French), can send herself a test,
 * then cancels: the evening and all its orders are cancelled and everyone who
 * booked is emailed. Afterwards it shows who was reached and who to phone.
 */

type Loaded = CancelView & { frenchReady?: boolean; error?: string }

const inputClass =
  'w-full rounded-none border border-stone/40 bg-ivory px-3 py-2 text-base leading-relaxed text-charcoal outline-none transition-colors focus:border-gold'

const euros = (cents: number) => formatMoney(cents, 'en')

export function CancelEvening({
  id,
  title,
  date,
  disabled,
  onChanged,
}: {
  id: string
  title: string
  date: string
  disabled: boolean
  onChanged: () => void
}) {
  const remote = useSWR<Loaded>(`/api/manager/events/${id}/cancel`, fetcher)
  const view = remote.data
  const [open, setOpen] = useState(false)
  const [msg, setMsg] = useState<CancelMessage>({
    en: content.en.email.cancelled.message,
    fr: content.fr.email.cancelled.message,
  })
  const [previewLang, setPreviewLang] = useState<'en' | 'fr'>('en')
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState<'' | 'french' | 'test' | 'cancel' | 'resend'>('')
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const preview = useMemo(() => {
    const o = sampleOrder(previewLang)
    return renderCancellation({ ...o, event: { title, date: date || o.event.date } }, msg, o.depositCents)
  }, [msg, previewLang, title, date])

  if (!view || view.error) return null

  /* ---------- Already cancelled: what happened ---------- */
  if (view.cancelled) {
    const notReached = view.people.filter((p) => p.email && p.emailStatus !== 'sent')
    const noEmail = view.people.filter((p) => !p.email)
    const refunds = view.people.filter((p) => p.refundCents > 0)

    async function resend() {
      setBusy('resend')
      setNote(null)
      try {
        await send(`/api/manager/events/${id}/cancel`, 'POST', { action: 'resend' })
        await remote.mutate()
        setNote({ kind: 'ok', text: 'Sent again. The list below shows how it went.' })
      } catch (e) {
        setNote({ kind: 'error', text: (e as Error).message })
      } finally {
        setBusy('')
      }
    }

    return (
      <div className="space-y-4 border-t border-border pt-6">
        <p className="text-sm leading-relaxed text-charcoal">
          This evening was cancelled
          {view.cancelledAt ? ` on ${new Date(view.cancelledAt).toLocaleString('en-GB', { timeZone: 'Europe/Paris', dateStyle: 'long', timeStyle: 'short' })}` : ''}.
          {' '}Its page on the website says so and takes no orders.
        </p>
        {view.people.length ? (
          <>
            <PeopleList people={view.people} after />
            {noEmail.length ? (
              <p className="text-sm leading-relaxed text-gold-deep">
                {noEmail.length === 1 ? 'One person' : `${noEmail.length} people`} booked without an email: please phone them.
              </p>
            ) : null}
            {refunds.length ? (
              <p className="text-sm leading-relaxed text-stone">
                {refunds.length === 1 ? 'One order has' : `${refunds.length} orders have`} money to give back (
                {euros(refunds.reduce((s, p) => s + p.refundCents, 0))} in all). Once you have paid each one back, press
                “Refund sent” on it in Orders.
              </p>
            ) : null}
            {notReached.length ? (
              <button
                type="button"
                disabled={!!busy}
                onClick={resend}
                className={buttonStyles('outline', 'px-5 py-2')}
              >
                {busy === 'resend'
                  ? 'Sending…'
                  : `Send again to the ${notReached.length === 1 ? 'one person' : `${notReached.length} people`} not reached`}
              </button>
            ) : null}
          </>
        ) : (
          <p className="text-sm text-stone">Nobody had booked, so no emails were sent.</p>
        )}
        {view.message ? (
          <details className="text-sm text-stone">
            <summary className="cursor-pointer">The message you sent</summary>
            <p className="mt-3 whitespace-pre-line text-charcoal">{view.message.en}</p>
            {view.message.fr ? <p lang="fr" className="mt-3 whitespace-pre-line text-charcoal">{view.message.fr}</p> : null}
          </details>
        ) : null}
        <Note note={note} />
      </div>
    )
  }

  if (!view.canCancel) return null

  /* ---------- Live evening: the button, then the form ---------- */
  const people = view.people
  const withEmail = people.filter((p) => p.email)
  const noEmail = people.filter((p) => !p.email)
  const diners = people.reduce((s, p) => s + p.diners, 0)
  const paid = people.filter((p) => p.depositPaid)
  const french = withEmail.filter((p) => p.language === 'fr').length

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-6">
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen(true)}
          className={buttonStyles('outline', 'w-48 px-3 py-2')}
        >
          Cancel this evening…
        </button>
        <span className="flex-1 text-sm text-stone">
          Calls the evening off: cancels every order and emails everyone who booked. You write the message first.
        </span>
      </div>
    )
  }

  async function suggestFrench() {
    setBusy('french')
    setNote(null)
    try {
      const res = await send('/api/manager/emails/wording/french', 'POST', { texts: [msg.en] })
      if (res.french?.[0]) setMsg((m) => ({ ...m, fr: res.french[0] }))
      setNote({ kind: 'ok', text: 'French suggested by Claude. Please read it through and change anything you like.' })
    } catch (e) {
      setNote({ kind: 'error', text: (e as Error).message })
    } finally {
      setBusy('')
    }
  }

  async function test(locale: 'en' | 'fr') {
    setBusy('test')
    setNote(null)
    try {
      const res = await send(`/api/manager/events/${id}/cancel`, 'POST', { action: 'test', message: msg, locale })
      setNote(
        res.status === 'sent'
          ? { kind: 'ok', text: `A test (${locale === 'fr' ? 'French' : 'English'}) has been sent to your email.` }
          : res.status === 'skipped'
            ? { kind: 'error', text: 'Emails aren’t being sent (sending isn’t set up), so no test went out.' }
            : { kind: 'error', text: 'The test couldn’t be sent. Please try again.' },
      )
    } catch (e) {
      setNote({ kind: 'error', text: (e as Error).message })
    } finally {
      setBusy('')
    }
  }

  async function cancel() {
    if (!window.confirm(`Cancel “${title}” and email everyone who booked? This can’t be undone.`)) return
    setBusy('cancel')
    setNote(null)
    try {
      await send(`/api/manager/events/${id}/cancel`, 'POST', { action: 'cancel', message: msg })
      await remote.mutate()
      onChanged()
    } catch (e) {
      setNote({ kind: 'error', text: (e as Error).message })
      setBusy('')
    }
  }

  return (
    <div className="space-y-6 border-t border-border pt-6">
      <div className="space-y-2">
        <h4 className="font-display text-2xl text-charcoal">Cancel this evening</h4>
        <p className="text-sm leading-relaxed text-stone">
          When you press the button at the bottom, the evening is marked cancelled (its page says so and takes no more
          orders), every order on it is cancelled, and your message below is emailed to everyone who booked, in their
          language. Any deposit already paid shows as “refund to send” in Orders, for you to pay back.
        </p>
      </div>

      {/* Who is affected */}
      <div className="space-y-3">
        <p className="text-sm text-charcoal">
          {people.length
            ? `${people.length} order${people.length === 1 ? '' : 's'} · ${diners} diner${diners === 1 ? '' : 's'} · ${withEmail.length} will be emailed${paid.length ? ` · ${paid.length} paid a deposit` : ''}`
            : 'Nobody has booked yet, so no emails will be sent.'}
        </p>
        {people.length ? <PeopleList people={people} /> : null}
        {noEmail.length ? (
          <p className="text-sm leading-relaxed text-gold-deep">
            {noEmail.length === 1 ? 'One person' : `${noEmail.length} people`} booked without an email and won’t get the
            message: please phone them.
          </p>
        ) : null}
      </div>

      {/* The message */}
      {people.length ? (
        <div className="space-y-5">
          <p className="text-sm leading-relaxed text-stone">
            Write your message below. The email starts “Hello [name],” and ends with your usual sign-off; under your
            message it lists their booking and any amount to be refunded. You can type {'{name}'}, {'{evening}'} and{' '}
            {'{date}'}: they’re filled in for each person. Leave a blank line between paragraphs.
          </p>
          <label className="block space-y-1.5">
            <span className="block text-sm text-charcoal">Your message in English</span>
            <textarea
              rows={7}
              className={inputClass}
              value={msg.en}
              onChange={(e) => setMsg({ ...msg, en: e.target.value })}
            />
          </label>
          <label className="block space-y-1.5">
            <span className="block text-sm text-charcoal">Your message in French</span>
            <textarea
              lang="fr"
              rows={7}
              className={inputClass}
              value={msg.fr}
              onChange={(e) => setMsg({ ...msg, fr: e.target.value })}
            />
            <span className="block text-xs leading-relaxed text-stone">
              {french
                ? `${french} customer${french === 1 ? '' : 's'} ordered in French and will get this. `
                : 'Nobody ordered in French this time, but it’s there if needed. '}
              If you change the English, remember to change the French too
              {view.frenchReady ? ' (or press “Suggest French”)' : ''}. If it’s left empty, French customers get the English.
            </span>
          </label>
          <div className="flex flex-wrap gap-3">
            {view.frenchReady ? (
              <button
                type="button"
                disabled={!!busy || !msg.en.trim()}
                onClick={suggestFrench}
                className={buttonStyles('outline', 'px-5 py-2')}
              >
                {busy === 'french' ? 'Asking Claude…' : 'Suggest French'}
              </button>
            ) : null}
            <button
              type="button"
              disabled={!!busy || !msg.en.trim()}
              onClick={() => test('en')}
              className={buttonStyles('outline', 'px-5 py-2')}
            >
              Send me a test (English)
            </button>
            <button
              type="button"
              disabled={!!busy || !msg.en.trim()}
              onClick={() => test('fr')}
              className={buttonStyles('outline', 'px-5 py-2')}
            >
              Send me a test (French)
            </button>
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-4 text-sm">
              <span className="text-charcoal">Preview (made-up customer):</span>
              {(['en', 'fr'] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setPreviewLang(l)}
                  className={cn('underline-offset-4', previewLang === l ? 'text-gold-deep underline' : 'text-stone')}
                >
                  {l === 'en' ? 'English' : 'French'}
                </button>
              ))}
            </div>
            <iframe title="Email preview" srcDoc={preview.html} className="h-[36rem] w-full border border-border bg-white" />
          </div>
        </div>
      ) : null}

      {/* Confirm */}
      <div className="space-y-4 border border-gold bg-ivory px-4 py-5">
        <label className="flex cursor-pointer gap-3 text-sm leading-relaxed text-charcoal">
          <input type="checkbox" className="tick mt-0.5" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>
            I want to cancel “{title}”. I understand that all its orders are cancelled
            {withEmail.length ? ' and everyone is emailed straight away' : ''}, and that this can’t be undone.
          </span>
        </label>
        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            disabled={!agreed || !!busy || (people.length > 0 && !msg.en.trim())}
            onClick={cancel}
            className={buttonStyles('solid', 'px-6 py-3')}
          >
            {busy === 'cancel'
              ? 'Cancelling and sending…'
              : withEmail.length
                ? 'Cancel the evening and email everyone'
                : 'Cancel the evening'}
          </button>
          <button
            type="button"
            disabled={!!busy}
            onClick={() => {
              setOpen(false)
              setAgreed(false)
              setNote(null)
            }}
            className={buttonStyles('text')}
          >
            Keep the evening
          </button>
        </div>
        {busy === 'cancel' && withEmail.length > 5 ? (
          <p className="text-sm text-stone">Sending the emails one by one; this can take a minute. Please keep this page open.</p>
        ) : null}
      </div>
      <Note note={note} />
    </div>
  )
}

function PeopleList({ people, after = false }: { people: CancelPerson[]; after?: boolean }) {
  return (
    <ul className="divide-y divide-border border-y border-border text-sm">
      {people.map((p) => (
        <li key={p.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
          <span className="text-charcoal">
            {p.name} · {p.diners} diner{p.diners === 1 ? '' : 's'}
            {p.language === 'fr' ? ' · French' : ''}
            {!after && p.depositPaid ? ' · deposit paid' : ''}
            {after && p.refundCents > 0 ? ` · refund ${euros(p.refundCents)}` : ''}
          </span>
          <span className={cn('text-stone', (!p.email || (after && p.emailStatus !== 'sent')) && 'text-gold-deep')}>
            {!p.email
              ? `No email · phone ${p.mobile || '(no number)'}`
              : after
                ? p.emailStatus === 'sent'
                  ? `Emailed · ${p.email}`
                  : p.emailStatus === 'skipped'
                    ? `Not sent (emails off or test address) · ${p.email}`
                    : p.emailStatus === 'failed'
                      ? `Email failed · ${p.email}`
                      : `Not sent yet · ${p.email}`
                : p.email}
          </span>
        </li>
      ))}
    </ul>
  )
}

function Note({ note }: { note: { kind: 'ok' | 'error'; text: string } | null }) {
  if (!note) return null
  return (
    <p role={note.kind === 'error' ? 'alert' : 'status'} className={cn('text-sm', note.kind === 'error' ? 'text-gold-deep' : 'text-stone')}>
      {note.text}
    </p>
  )
}
